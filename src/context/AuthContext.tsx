import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { isAuthRetryableFetchError } from '@supabase/supabase-js'
import type { Session, User } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import type { Profile } from '../lib/types'

type AuthValue = {
  session: Session | null
  user: User | null
  profile: Profile | null
  loading: boolean
  signIn: (email: string, password: string) => Promise<void>
  signUp: (email: string, password: string, displayName: string) => Promise<{ needsConfirm: boolean }>
  signOut: () => Promise<void>
  refreshProfile: () => Promise<void>
  /** Envoie le lien de reinitialisation par email. */
  sendReset: (email: string) => Promise<void>
  /** Change le mot de passe de la session en cours. */
  changePassword: (password: string) => Promise<void>
}

const AuthContext = createContext<AuthValue | null>(null)

/** Dernier compte ouvert sur cet appareil : sert a relire les copies locales sans reseau. */
export const LAST_ACCOUNT = 'bubutravel:dernier-compte'
function rememberAccount(id: string) {
  try {
    localStorage.setItem(LAST_ACCOUNT, id)
  } catch {
    // stockage bloque
  }
}

/** Session telle que Supabase l'a gardee sur l'appareil (meme expiree). */
function storedSession(): Session | null {
  try {
    for (const k of Object.keys(localStorage)) {
      if (!/^sb-.+-auth-token$/.test(k)) continue
      const s = JSON.parse(localStorage.getItem(k) ?? 'null') as Session | null
      if (s?.user?.id && s.refresh_token) return s
    }
  } catch {
    // illisible : pas de session gardee
  }
  return null
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)

  const user = session?.user ?? null

  const loadProfile = useCallback(async (account: User) => {
    const userId = account.id
    // Copie du profil sur le telephone : sans reseau l'app s'ouvre tout de suite
    const PROFILE_KEY = `bubutravel:profil:${userId}`
    let kept: Profile | null = null
    try {
      kept = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? 'null') as Profile | null
    } catch {
      kept = null
    }
    if (!navigator.onLine) {
      setProfile(kept)
      return
    }
    const timeout = new Promise<{ data: null; error: Error }>((resolve) =>
      setTimeout(() => resolve({ data: null, error: new Error('delai depasse') }), 8000),
    )
    const { data, error } = await Promise.race([
      supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
      timeout,
    ])

    if (error) {
      console.error('[auth] lecture du profil', error)
      setProfile(kept)
      return
    }

    if (data) {
      setProfile(data)
      try {
        localStorage.setItem(PROFILE_KEY, JSON.stringify(data))
      } catch {
        // stockage plein : sans importance
      }
      return
    }

    // Filet de securite : compte cree avant le trigger on_auth_user_created.
    // Sans cette ligne l'app resterait sans profil apres le login.
    const fallbackName =
      (account.user_metadata?.display_name as string | undefined) ??
      account.email?.split('@')[0] ??
      null
    const { data: created, error: insertError } = await supabase
      .from('profiles')
      .insert({ id: userId, display_name: fallbackName })
      .select()
      .single()

    if (insertError) {
      console.error('[auth] creation du profil manquant', insertError)
      setProfile(null)
      return
    }
    setProfile(created)
  }, [])

  useEffect(() => {
    let active = true
    // Session gardee hors ligne : sans reseau, Supabase ne peut pas renouveler
    // le jeton (valable 1 h) et renverrait vers la connexion, impossible sans
    // reseau. On garde la derniere session connue tant que la deconnexion
    // n'est pas reelle : le coffre et les copies locales restent ouverts.
    let stale = false

    // Sans reseau au demarrage : on ouvre tout de suite avec le compte garde
    // sur le telephone, sans attendre que Supabase abandonne son renouvellement.
    if (!navigator.onLine) {
      const kept = storedSession()
      if (kept) {
        stale = true
        setSession(kept)
        setLoading(false)
      }
    }

    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return
      if (stale && !data.session && !navigator.onLine) return
      if (!data.session && error && (isAuthRetryableFetchError(error) || !navigator.onLine)) {
        const kept = storedSession()
        if (kept) {
          stale = true
          setSession(kept)
          setLoading(false)
          return
        }
      }
      setSession(data.session)
      if (data.session) rememberAccount(data.session.user.id)
      if (!data.session) setLoading(false)
    })

    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      if (!active) return
      if (!next && stale && event !== 'SIGNED_OUT') return
      if (next) {
        stale = false
        rememberAccount(next.user.id)
      }
      setSession(next)
      if (!next) {
        setProfile(null)
        setLoading(false)
      }
    })

    // Retour du reseau : le jeton est renouvele, l'app repart normalement
    const onOnline = () => {
      if (!stale) return
      void supabase.auth.getSession().then(({ data }) => {
        if (!active || !data.session) return
        stale = false
        setSession(data.session)
      })
    }
    window.addEventListener('online', onOnline)

    return () => {
      active = false
      sub.subscription.unsubscribe()
      window.removeEventListener('online', onOnline)
    }
  }, [])

  useEffect(() => {
    if (!user) return
    let active = true
    setLoading(true)
    loadProfile(user).finally(() => {
      if (active) setLoading(false)
    })
    return () => {
      active = false
    }
  }, [user, loadProfile])

  const value = useMemo<AuthValue>(
    () => ({
      session,
      user,
      profile,
      loading,
      async signIn(email, password) {
        const { error } = await supabase.auth.signInWithPassword({ email, password })
        if (error) throw error
      },
      async signUp(email, password, displayName) {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { display_name: displayName } },
        })
        if (error) throw error
        // Si la confirmation par email est active, aucune session n'est ouverte
        return { needsConfirm: !data.session }
      },
      async signOut() {
        await supabase.auth.signOut()
      },
      async sendReset(email) {
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          // Le lien ramene sur cette page, ou la session de recuperation
          // permet de choisir un nouveau mot de passe.
          redirectTo: `${window.location.origin}/motdepasse`,
        })
        if (error) throw error
      },
      async changePassword(password) {
        const { error } = await supabase.auth.updateUser({ password })
        if (error) throw error
      },
      async refreshProfile() {
        if (user) await loadProfile(user)
      },
    }),
    [session, user, profile, loading, loadProfile],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth doit etre utilise dans AuthProvider')
  return ctx
}
