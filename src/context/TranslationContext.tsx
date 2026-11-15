import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { supabase } from '../lib/supabase'
import { guessLang, isTranslatable, textHash } from '../lib/translate'
import type { Json, Lang } from '../lib/types'
import { useI18n } from '../i18n/I18nContext'
import { useAuth } from './AuthContext'

/**
 * Traduction du CONTENU (notes, titres, fiches IA...) dans la langue de celui
 * qui regarde : Diego lit tout en francais, Vesna tout en anglais, quel que
 * soit celui qui l'a ecrit. Le texte d'origine ne change jamais en base.
 *
 * Chaque texte est traduit UNE seule fois, puis range en base dans les deux
 * langues (table translations, migration 029) :
 *  1. tx(texte) cherche d'abord dans le cache de l'appareil ;
 *  2. sinon dans la table (get_translations, par lots, sans IA) ;
 *  3. seulement si le texte n'y est pas encore : une demande « translate »
 *     a l'analyseur du VPS (Claude Haiku), qui range les deux versions en base.
 * Un texte qu'on vient d'ecrire dans sa propre langue est aussi envoye une
 * fois, pour que la traduction soit deja prete pour l'autre voyageur.
 */

type Item = { h: string; text: string }
type TxFn = <T extends string | null | undefined>(text: T) => T
type Pair = { h: string; fr?: string; en?: string; text?: string }

const CACHE_KEY = 'bubutravel:tx:v1'
const MAX_CACHE = 8000
const BATCH = 40
const RETRY_MS = 10 * 60 * 1000
const POLL_MS = 3000
const OTHER: Record<Lang, Lang> = { fr: 'en', en: 'fr' }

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

type JobRow = { id: string; status: string; input: { lang?: Lang; items?: Item[] } | null; result: { items?: Pair[] } | null }

export function TranslationProvider({ children }: { children: ReactNode }) {
  const { lang } = useI18n()
  const { user } = useAuth()
  const cache = useRef<Map<string, string>>(new Map(Object.entries(readCache())))
  /** Empreinte deja cherchee/demandee -> moment (pour ne pas redemander en boucle). */
  const asked = useRef<Map<string, number>>(new Map())
  /** Demandes a l'analyseur en cours : id -> langue de celui qui a demande. */
  const inflight = useRef<Map<string, Lang>>(new Map())
  /** Textes a chercher dans la table au prochain lot. */
  const lookup = useRef<Map<string, Item>>(new Map())
  const lookupTimer = useRef<number | undefined>(undefined)
  const pollTimer = useRef<number | undefined>(undefined)
  const rpcOk = useRef(true)
  const disabled = useRef(false)
  const [version, setVersion] = useState(0)

  /** Range une traduction (les deux langues si on les a). */
  const store = useCallback((pairs: Pair[], fallbackLang?: Lang) => {
    let changed = false
    const put = (key: string, val: string) => {
      if (cache.current.get(key) === val) return
      cache.current.delete(key)
      cache.current.set(key, val)
      changed = true
    }
    for (const p of pairs) {
      if (!p?.h) continue
      if (typeof p.fr === 'string' && p.fr) put(`fr:${p.h}`, p.fr)
      if (typeof p.en === 'string' && p.en) put(`en:${p.h}`, p.en)
      if (typeof p.text === 'string' && p.text && fallbackLang) put(`${fallbackLang}:${p.h}`, p.text)
    }
    if (changed) {
      writeCache(cache.current)
      setVersion((v) => v + 1)
    }
  }, [])

  const absorb = useCallback(
    (rows: JobRow[]) => {
      for (const row of rows) {
        if (row.status === 'ready') {
          store(row.result?.items ?? [], row.input?.lang)
          inflight.current.delete(row.id)
        } else if (row.status === 'error') {
          inflight.current.delete(row.id)
        } else {
          inflight.current.set(row.id, row.input?.lang ?? 'fr')
          for (const it of row.input?.items ?? []) asked.current.set(it.h, Date.now())
        }
      }
    },
    [store],
  )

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

  // Au demarrage : les demandes encore en cours (app fermee pendant la traduction)
  useEffect(() => {
    if (!user) return
    let active = true
    const since = new Date(Date.now() - 2 * 86400000).toISOString()
    void supabase
      .from('ai_jobs')
      .select('id, status, input, result')
      .eq('user_id', user.id)
      .eq('kind', 'translate')
      .gt('created_at', since)
      .order('created_at', { ascending: true })
      .limit(100)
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
    window.clearTimeout(lookupTimer.current)
    window.clearTimeout(pollTimer.current)
  }, [])

  /** Textes absents de la table : une demande a l'analyseur, par lots. */
  const askAnalyzer = useCallback(
    async (items: Item[]) => {
      if (!user || disabled.current || !items.length) return
      for (let i = 0; i < items.length; i += BATCH) {
        const chunk = items.slice(i, i + BATCH)
        const { data, error } = await supabase
          .from('ai_jobs')
          .insert({ kind: 'translate', trip_id: null, input: { lang, both: true, items: chunk } as unknown as Json })
          .select('id')
          .single()
        if (error) {
          // Pas de file IA (hors ligne, droits) : on n'insiste pas pendant la session
          disabled.current = true
          return
        }
        inflight.current.set((data as { id: string }).id, lang)
      }
      void poll()
    },
    [user, lang, poll],
  )

  /** Lot de recherche dans la table des traductions (aucun appel a l'IA). */
  const flushLookup = useCallback(async () => {
    const items = [...lookup.current.values()]
    lookup.current.clear()
    if (!items.length) return
    let missing = items
    if (rpcOk.current) {
      const found = new Set<string>()
      for (let i = 0; i < items.length; i += 400) {
        const chunk = items.slice(i, i + 400)
        const rpc = supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: { hash: string; fr: string; en: string }[] | null; error: unknown }>
        const { data, error } = await rpc('get_translations', { p_hashes: chunk.map((x) => x.h) })
        if (error) {
          // Migration 029 pas encore appliquee : on passe directement par l'analyseur
          rpcOk.current = false
          break
        }
        const rows = (data ?? []).map((r) => ({ h: r.hash, fr: r.fr, en: r.en }))
        store(rows)
        for (const r of rows) found.add(r.h)
      }
      missing = items.filter((x) => !found.has(x.h))
    }
    await askAnalyzer(missing)
  }, [store, askAnalyzer])

  const queueLookup = useCallback(
    (item: Item) => {
      const at = asked.current.get(item.h)
      if (at && Date.now() - at < RETRY_MS) return
      asked.current.set(item.h, Date.now())
      lookup.current.set(item.h, item)
      window.clearTimeout(lookupTimer.current)
      lookupTimer.current = window.setTimeout(() => void flushLookup(), 400)
    },
    [flushLookup],
  )

  const tx = useCallback<TxFn>(
    <T extends string | null | undefined>(text: T): T => {
      if (typeof text !== 'string' || !isTranslatable(text)) return text
      const source = text.trim().slice(0, 6000)
      const h = textHash(source)
      const hit = cache.current.get(`${lang}:${h}`)
      if (hit !== undefined) return (hit || text) as T
      const guess = guessLang(source)
      if (guess === lang) {
        // Deja dans ma langue : rien a afficher de plus, mais on s'assure une
        // seule fois que la version de l'autre voyageur existe en base
        if (user && !cache.current.has(`${OTHER[lang]}:${h}`)) queueLookup({ h, text: source })
        return text
      }
      if (user) queueLookup({ h, text: source })
      return text
    },
    // version : une nouvelle traduction arrivee doit redonner une fonction neuve
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lang, user, queueLookup, version],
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

/**
 * Formulaires de modification : les champs s'ouvrent dans la langue de celui
 * qui modifie (show), et a l'enregistrement un champ laisse tel quel garde
 * le texte d'origine (keep), pour ne jamais remplacer l'original par sa
 * traduction sans raison.
 *
 *   const { show, keep } = useTxForm()
 *   const [notes, setNotes] = useState(show(stop.notes) ?? '')
 *   ...save({ notes: keep(stop.notes, notes) })
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useTxForm() {
  const tx = useTx()
  // Ce qui a ete affiche a l'ouverture, par texte d'origine
  const shown = useRef(new Map<string, string>())
  const show = useCallback(
    <T extends string | null | undefined>(original: T): T => {
      if (typeof original !== 'string') return original
      const out = tx(original)
      if (out !== original) shown.current.set(original, out)
      return out
    },
    [tx],
  )
  const keep = useCallback(<C extends string | null | undefined>(original: string | null | undefined, current: C): C => {
    if (typeof original === 'string' && typeof current === 'string') {
      const was = shown.current.get(original)
      if (was !== undefined && current.trim() === was.trim()) return original as C
    }
    return current
  }, [])
  return { show, keep }
}

/** Pour un rendu simple : <Tx>{note}</Tx> */
export function Tx({ children }: { children: string | null | undefined }) {
  const tx = useTx()
  return <>{tx(children)}</>
}
