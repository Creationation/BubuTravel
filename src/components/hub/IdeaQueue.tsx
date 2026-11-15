import { useEffect, useRef, useState } from 'react'
import { useFeedback } from '../../context/FeedbackContext'
import { deleteIdea, inQueue, isStuck, retryIdea, useAnalyzerOnline } from '../../lib/ideas'
import { errorMessage, recordAppError } from '../../lib/errors'
import type { LinkIdea } from '../../lib/types'
import { useI18n } from '../../i18n/I18nContext'
import { useTx } from '../../context/TranslationContext'

const PLATFORM_ICON: Record<string, string> = { tiktok: '🎵', instagram: '📸', youtube: '▶️', maps: '🗺️', web: '🌐' }
/** Duree moyenne constatee d'une analyse (video + voix + recherche web). */
const AVG_MIN = 1.5
const LOGGED_KEY = 'bubutravel:idea-errors-logged'

function mmss(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * File d'attente des liens envoyes : ce qui est en cours (avec le temps ecoule), ce qui attend
 * (avec la position et l'attente estimee), et ce qui a echoue (avec la raison, Reessayer, Supprimer).
 * Previent aussi par un message quand une analyse se termine ou echoue, et note chaque echec
 * dans le journal d'erreurs du profil.
 */
export default function IdeaQueue({ ideas }: { ideas: LinkIdea[] }) {
  const { t } = useI18n()
  const tx = useTx()
  const fb = useFeedback()
  const online = useAnalyzerOnline()
  const [, setTick] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const prev = useRef<Map<string, string> | null>(null)

  const queue = ideas
    .filter(inQueue)
    .sort((a, b) => (a.status === b.status ? (a.created_at < b.created_at ? -1 : 1) : a.status === 'processing' ? -1 : 1))
  const failed = ideas.filter((x) => x.status === 'error')

  // Chrono qui avance tant qu'il y a une file
  useEffect(() => {
    if (!queue.length) return
    const id = window.setInterval(() => setTick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [queue.length])

  // Fin d'analyse / echec : un message, et chaque echec une seule fois dans le journal d'erreurs
  useEffect(() => {
    const now = new Map(ideas.map((x) => [x.id, x.status as string]))
    const before = prev.current
    prev.current = now
    let logged: string[] = []
    try {
      logged = JSON.parse(localStorage.getItem(LOGGED_KEY) ?? '[]')
    } catch {
      /* stockage indisponible */
    }
    const fresh = failed.filter((x) => !logged.includes(x.id))
    for (const x of fresh) {
      recordAppError(new Error(x.error || t('idea.queue.unknownError')), 'analyse-idee', `${x.url}${x.note ? `\n« ${x.note} »` : ''}\nessais : ${x.attempts}`)
    }
    if (fresh.length) {
      try {
        localStorage.setItem(LOGGED_KEY, JSON.stringify([...fresh.map((x) => x.id), ...logged].slice(0, 300)))
      } catch {
        /* rien */
      }
    }
    if (!before) return
    for (const x of ideas) {
      const was = before.get(x.id)
      if (!was || was === x.status) continue
      if (x.status === 'error') fb.toast(t('idea.queue.failedToast', { name: tx(x.note) || tx(x.title) || x.url }), { icon: '⚠️', tone: 'bad' })
      else if ((x.status === 'ready' || x.status === 'archived') && (was === 'processing' || was === 'pending'))
        fb.toast(t('idea.queue.doneToast', { name: tx(x.analysis?.name) || tx(x.title) || tx(x.note) || '' }), { icon: x.place_id ? '📍' : '✅' })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ideas])

  async function act(id: string, fn: () => Promise<unknown>) {
    setBusy(id)
    try {
      await fn()
    } catch (err) {
      fb.toast(errorMessage(err), { icon: '⚠️', tone: 'bad' })
    } finally {
      setBusy(null)
    }
  }

  if (!queue.length && !failed.length) return null

  return (
    <div className="space-y-4">
      {queue.length > 0 && (
        <section className="card-feature p-4 sm:p-5">
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 className="text-[1.1rem] font-extrabold">⏳ {t('idea.queue.title', { n: queue.length })}</h3>
            {online === false ? (
              <span className="chip chip-warn text-[11px]">{t('idea.queue.offline')}</span>
            ) : (
              <span className="text-[12.5px] text-text-muted">
                {t('idea.queue.eta', { min: Math.max(1, Math.ceil(queue.length * AVG_MIN)) })}
              </span>
            )}
          </div>
          <ul className="mt-3 space-y-2">
            {queue.map((x) => {
              const pos = queue.filter((y) => y.status === 'pending').indexOf(x) + 1
              const stuck = isStuck(x)
              return (
                <li key={x.id} className="flex items-center gap-3 rounded-2xl border border-line bg-surface px-3 py-2.5">
                  <span className={`text-xl ${x.status === 'processing' && !stuck ? 'animate-pulse' : ''}`}>
                    {PLATFORM_ICON[x.platform ?? 'web'] ?? '🌐'}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-bold">{tx(x.note) || tx(x.title) || x.url}</span>
                    <span className="block text-[12px] text-text-muted">
                      {stuck
                        ? t('idea.queue.stuck')
                        : x.status === 'processing'
                          ? t('idea.queue.running', { time: mmss(Date.now() - new Date(x.updated_at).getTime()) })
                          : t('idea.queue.waiting', { pos, min: Math.max(1, Math.ceil(pos * AVG_MIN)) })}
                    </span>
                    {x.status === 'processing' && !stuck && (
                      <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-surface-2">
                        <span
                          className="block h-full rounded-full bg-[var(--color-accent)] transition-all"
                          style={{ width: `${Math.min(95, ((Date.now() - new Date(x.updated_at).getTime()) / (AVG_MIN * 60_000)) * 90)}%` }}
                        />
                      </span>
                    )}
                  </span>
                  {stuck ? (
                    <button onClick={() => void act(x.id, () => retryIdea(x.id))} disabled={busy !== null} className="btn btn-accent btn-xs">
                      ↻ {t('idea.retry')}
                    </button>
                  ) : (
                    x.status === 'pending' && (
                      <button
                        onClick={() => void act(x.id, () => deleteIdea(x.id))}
                        disabled={busy !== null}
                        className="btn btn-quiet btn-xs"
                        aria-label={t('idea.cancel')}
                      >
                        ✕
                      </button>
                    )
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {failed.length > 0 && (
        <section className="rounded-[22px] border border-[#b4533f]/40 bg-surface p-4 sm:p-5">
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 className="text-[1.1rem] font-extrabold">⚠️ {t('idea.queue.failed', { n: failed.length })}</h3>
            {failed.length > 1 && (
              <button
                onClick={() => void act('all', async () => { for (const x of failed) await retryIdea(x.id) })}
                disabled={busy !== null}
                className="btn btn-xs ml-auto"
              >
                ↻ {t('idea.queue.retryAll', { n: failed.length })}
              </button>
            )}
          </div>
          <p className="mt-1 text-[12px] text-text-muted">{t('idea.queue.inLog')}</p>
          <ul className="mt-3 space-y-2">
            {failed.map((x) => (
              <li key={x.id} className="rounded-2xl border border-line bg-surface-2 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="text-lg">{PLATFORM_ICON[x.platform ?? 'web'] ?? '🌐'}</span>
                  <a href={x.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-[14px] font-bold">
                    {tx(x.note) || tx(x.title) || x.url}
                  </a>
                </div>
                <p className="mt-1 line-clamp-3 text-[12.5px] text-text-soft">{tx(x.error) || t('idea.queue.unknownError')}</p>
                <div className="mt-2 flex items-center gap-2">
                  <button onClick={() => void act(x.id, () => retryIdea(x.id))} disabled={busy !== null} className="btn btn-accent btn-xs">
                    ↻ {t('idea.retry')}
                  </button>
                  <button onClick={() => void act(x.id, () => deleteIdea(x.id))} disabled={busy !== null} className="btn btn-quiet btn-xs">
                    {t('idea.deleteYes')}
                  </button>
                  <span className="num ml-auto text-[11px] text-text-muted">
                    {t('idea.queue.tries', { n: x.attempts })}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
