import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAiJobs } from '../../context/AiJobsContext'
import { useAuth } from '../../context/AuthContext'
import { useI18n } from '../../i18n/I18nContext'
import { todayIso } from '../../lib/tripDates'
import type { Trip } from '../../lib/types'
import { loadWatch, runWatch, watchDue, watchItems, watchUnseen } from '../../lib/tripWatch'
import type { WatchState } from '../../lib/tripWatch'

/**
 * Carte « 🔔 Points à vérifier » : ce que l'assistant a repere dans le voyage.
 * Elle relance d'elle-meme la verification une fois par jour (tant que le
 * voyage n'est pas fini) et mene a la conversation pour en parler et corriger.
 */
export default function WatchCard({ trip, light = false }: { trip: Trip; light?: boolean }) {
  const { lang } = useI18n()
  const fr = lang === 'fr'
  const { user } = useAuth()
  const { queue, jobs } = useAiJobs()
  const navigate = useNavigate()
  const [state, setState] = useState<WatchState | null>(null)
  const [busy, setBusy] = useState(false)

  const reload = useCallback(async () => {
    if (!user) return
    try {
      setState(await loadWatch(trip.id, user.id))
    } catch {
      setState(null)
    }
  }, [user, trip.id])

  useEffect(() => {
    void reload()
  }, [reload])

  // Une reponse de l'assistant arrive : on relit
  const lastChat = jobs.find((j) => j.kind === 'chat' && j.trip_id === trip.id && j.status !== 'pending' && j.status !== 'processing')?.id
  useEffect(() => {
    if (lastChat) void reload()
  }, [lastChat, reload])

  const check = useCallback(
    async (auto: boolean) => {
      if (!state || busy) return
      setBusy(true)
      try {
        const conv = await runWatch(trip.id, lang, state.convId, queue)
        await reload()
        if (!auto) navigate(`/voyages/${trip.id}/assistant?c=${conv}`)
      } catch {
        // Hors ligne ou analyseur absent : on reessaiera a la prochaine ouverture
      } finally {
        setBusy(false)
      }
    },
    [state, busy, trip.id, lang, queue, reload, navigate],
  )

  // Une fois par jour, toute seule (une seule fois par ouverture de l'app)
  useEffect(() => {
    if (!state || !navigator.onLine) return
    const key = `bubu-watch-auto:${trip.id}`
    if (sessionStorage.getItem(key)) return
    if (!watchDue(state, trip.end_date, todayIso())) return
    sessionStorage.setItem(key, '1')
    void check(true)
  }, [state, trip.id, trip.end_date, check])

  if (!state) return null
  const items = watchItems(state.reply?.content)
  const unseen = watchUnseen(state)
  const checking = state.checking || busy
  const ago = state.reply ? Math.max(0, Math.round((Date.now() - new Date(state.reply.created_at).getTime()) / 3600000)) : null
  const sub = checking
    ? fr ? 'L’assistant repasse sur tout le voyage…' : 'The assistant is going through the whole trip…'
    : !state.reply
      ? fr ? 'L’assistant va repasser sur tout le voyage.' : 'The assistant will go through the whole trip.'
      : items.length === 0
        ? fr ? 'Rien à signaler pour l’instant.' : 'Nothing to report for now.'
        : fr ? `${items.length} point${items.length > 1 ? 's' : ''} · touche pour en parler` : `${items.length} point${items.length > 1 ? 's' : ''} · tap to discuss`

  const open = () => (state.convId ? navigate(`/voyages/${trip.id}/assistant?c=${state.convId}`) : void check(false))

  return (
    <div className={`flex w-full items-start gap-3 rounded-[22px] border p-4 text-left ${light ? 'border-white/25 bg-black/35 text-[#fbf3e8] backdrop-blur-sm' : unseen ? 'border-accent bg-[var(--halo)]' : 'border-line bg-surface'}`}>
      <button onClick={open} className="flex min-w-0 flex-1 items-start gap-3 text-left active:opacity-70">
        <span className="relative text-2xl">
          🔔
          {unseen && items.length > 0 && (
            <span className="num absolute -right-2 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#d64545] px-1 text-[11px] font-bold text-white">{items.length}</span>
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-extrabold">{fr ? 'Points à vérifier' : 'Things to check'}</span>
          <span className={`block text-[12.5px] leading-snug ${light ? 'opacity-80' : 'text-text-muted'}`}>
            {sub}
            {!checking && ago !== null && (fr ? ` · vérifié il y a ${ago < 1 ? 'moins d’1 h' : `${ago} h`}` : ` · checked ${ago < 1 ? 'under 1 h' : `${ago} h`} ago`)}
          </span>
          {!checking &&
            items.slice(0, 3).map((it, i) => (
              <span key={i} className="mt-1 line-clamp-1 block text-[13px] leading-snug">
                • {it}
              </span>
            ))}
        </span>
      </button>
      <button
        onClick={() => void check(false)}
        disabled={checking}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[15px] active:scale-95 disabled:opacity-50 ${light ? 'bg-white/15' : 'bg-surface-2'}`}
        aria-label={fr ? 'Revérifier maintenant' : 'Check again now'}
      >
        <span className={checking ? 'inline-block animate-spin' : ''}>🔄</span>
      </button>
    </div>
  )
}
