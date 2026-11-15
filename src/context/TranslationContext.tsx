import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { supabase } from '../lib/supabase'
import { needsTranslation, textHash } from '../lib/translate'
import type { Json, Lang } from '../lib/types'
import { useI18n } from '../i18n/I18nContext'
import { useAuth } from './AuthContext'

/**
 * Traduction du CONTENU (notes, titres, fiches IA...) dans la langue de celui
 * qui regarde : Diego lit tout en francais, Vesna tout en anglais, quel que
 * soit celui qui l'a ecrit. Le texte d'origine ne change jamais en base.
 *
 * - tx(texte) rend la traduction si on l'a deja, sinon le texte tel quel et
 *   demande la traduction en fond (une demande IA « translate », par lots).
 * - L'analyseur du VPS traduit avec Claude (Haiku) et range le resultat dans
 *   la demande ; l'app le lit et le garde en cache sur l'appareil.
 */

type Item = { h: string; text: string }
type TxFn = <T extends string | null | undefined>(text: T) => T

const CACHE_KEY = 'bubutravel:tx:v1'
const MAX_CACHE = 6000
const BATCH = 40
const RETRY_MS = 10 * 60 * 1000
const POLL_MS = 3000

const Ctx = createContext<{ tx: TxFn; version: number } | null>(null)

function readCache(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY)
    const v = raw ? (JSON.parse(raw) as Record<string, string>) : {}
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

function writeCache(cache: Map<string, string>) {
  try {
    const entries = [...cache.entries()]
    // On garde les plus recentes (l'ordre d'insertion d'une Map est conserve)
    const kept = entries.slice(Math.max(0, entries.length - MAX_CACHE))
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(kept)))
  } catch {
    // Stockage plein ou bloque : le cache reste en memoire pour la session
  }
}

type JobRow = { id: string; status: string; input: { lang?: Lang; items?: Item[] } | null; result: { items?: Item[] } | null }

export function TranslationProvider({ children }: { children: ReactNode }) {
  const { lang } = useI18n()
  const { user } = useAuth()
  const cache = useRef<Map<string, string>>(new Map(Object.entries(readCache())))
  /** Cle demandee -> moment de la demande (pour ne pas redemander en boucle). */
  const asked = useRef<Map<string, number>>(new Map())
  /** Demandes en cours : id de la demande -> langue. */
  const inflight = useRef<Map<string, Lang>>(new Map())
  const wanted = useRef<Map<string, Item & { lang: Lang }>>(new Map())
  const flushTimer = useRef<number | undefined>(undefined)
  const pollTimer = useRef<number | undefined>(undefined)
  const disabled = useRef(false)
  const [version, setVersion] = useState(0)

  const absorb = useCallback((rows: JobRow[]) => {
    let changed = false
    for (const row of rows) {
      const l = row.input?.lang
      if (!l) continue
      if (row.status === 'ready') {
        for (const it of row.result?.items ?? []) {
          if (!it?.h || typeof it.text !== 'string') continue
          const key = `${l}:${it.h}`
          if (cache.current.get(key) !== it.text) {
            cache.current.delete(key)
            cache.current.set(key, it.text)
            changed = true
          }
        }
        inflight.current.delete(row.id)
      } else if (row.status === 'error') {
        inflight.current.delete(row.id)
      } else {
        inflight.current.set(row.id, l)
        for (const it of row.input?.items ?? []) asked.current.set(`${l}:${it.h}`, Date.now())
      }
    }
    if (changed) {
      writeCache(cache.current)
      setVersion((v) => v + 1)
    }
  }, [])

  const poll = useCallback(async () => {
    window.clearTimeout(pollTimer.current)
    const ids = [...inflight.current.keys()]
    if (!ids.length) return
    if (document.visibilityState === 'visible') {
      const { data } = await supabase.from('ai_jobs').select('id, status, input, result').in('id', ids)
      absorb((data ?? []) as unknown as JobRow[])
    }
    if (inflight.current.size) pollTimer.current = window.setTimeout(() => void poll(), POLL_MS)
  }, [absorb])

  // Au demarrage : les traductions des derniers jours (autre appareil, app
  // fermee pendant la traduction) et les demandes encore en cours.
  useEffect(() => {
    if (!user) return
    let active = true
    const since = new Date(Date.now() - 7 * 86400000).toISOString()
    void supabase
      .from('ai_jobs')
      .select('id, status, input, result')
      .eq('user_id', user.id)
      .eq('kind', 'translate')
      .gt('created_at', since)
      .order('created_at', { ascending: true })
      .limit(200)
      .then(({ data }) => {
        if (!active) return
        absorb((data ?? []) as unknown as JobRow[])
        void poll()
      })
    return () => {
      active = false
    }
  }, [user, absorb, poll])

  useEffect(() => () => {
    window.clearTimeout(flushTimer.current)
    window.clearTimeout(pollTimer.current)
  }, [])

  const flush = useCallback(async () => {
    if (!user || disabled.current) return
    const items = [...wanted.current.values()]
    wanted.current.clear()
    const byLang = new Map<Lang, Item[]>()
    for (const it of items) {
      const list = byLang.get(it.lang) ?? []
      list.push({ h: it.h, text: it.text })
      byLang.set(it.lang, list)
    }
    for (const [l, list] of byLang) {
      for (let i = 0; i < list.length; i += BATCH) {
        const chunk = list.slice(i, i + BATCH)
        const { data, error } = await supabase
          .from('ai_jobs')
          .insert({ kind: 'translate', trip_id: null, input: { lang: l, items: chunk } as unknown as Json })
          .select('id')
          .single()
        if (error) {
          // Pas de file IA (hors ligne, droits) : on n'insiste pas pendant la session
          disabled.current = true
          return
        }
        inflight.current.set((data as { id: string }).id, l)
      }
    }
    void poll()
  }, [user, poll])

  const request = useCallback(
    (key: string, item: Item & { lang: Lang }) => {
      const at = asked.current.get(key)
      if (at && Date.now() - at < RETRY_MS) return
      asked.current.set(key, Date.now())
      wanted.current.set(key, item)
      window.clearTimeout(flushTimer.current)
      flushTimer.current = window.setTimeout(() => void flush(), 700)
    },
    [flush],
  )

  const tx = useCallback<TxFn>(
    <T extends string | null | undefined>(text: T): T => {
      if (typeof text !== 'string' || !needsTranslation(text, lang)) return text
      const source = text.trim().slice(0, 6000)
      const h = textHash(source)
      const key = `${lang}:${h}`
      const hit = cache.current.get(key)
      if (hit !== undefined) return (hit || text) as T
      if (user) request(key, { h, text: source, lang })
      return text
    },
    // version : une nouvelle traduction arrivee doit redonner une fonction neuve
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lang, user, request, version],
  )

  const value = useMemo(() => ({ tx, version }), [tx, version])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/**
 * tx(texte) : le contenu dans la langue de l'utilisateur. A utiliser pour tout
 * texte venu de la base (ecrit par un voyageur ou genere par l'IA), jamais
 * pour l'interface (qui passe par t()).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useTx(): TxFn {
  const ctx = useContext(Ctx)
  return ctx ? ctx.tx : identity
}

const identity: TxFn = (text) => text

/** Pour un rendu simple : <Tx>{note}</Tx> */
export function Tx({ children }: { children: string | null | undefined }) {
  const tx = useTx()
  return <>{tx(children)}</>
}
