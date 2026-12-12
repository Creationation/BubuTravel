import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import AssistantChat from '../components/hub/AssistantChat'
import Portal from '../components/Portal'
import { useAiJobs } from '../context/AiJobsContext'
import { useAuth } from '../context/AuthContext'
import { usePlaces } from '../context/PlacesContext'
import { supabase } from '../lib/supabase'
import { useTripHub } from '../lib/useTripHub'
import { isWatchTitle, markWatchSeen } from '../lib/tripWatch'
import { useI18n } from '../i18n/I18nContext'

type Conversation = { id: string; title: string; summary: string; updated_at: string }

const db = () => supabase as unknown as { from: (t: string) => ReturnType<typeof supabase.from> }

/**
 * L'assistant sur sa propre page (/voyages/:id/assistant?c=<conversation>).
 * Plusieurs conversations sauvegardees par voyage (chacun les siennes), la
 * plus recente s'ouvre ; « ＋ » en commence une nouvelle. Texte dans Supabase,
 * photos dans BubuCloud (Cloudflare R2), resume tenu a jour par l'assistant.
 */
export default function AssistantPage() {
  const { lang, locale } = useI18n()
  const fr = lang === 'fr'
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const { user } = useAuth()
  const { trips, loading } = usePlaces()
  const trip = trips.find((x) => x.id === id)
  const hub = useTripHub(trip?.id)
  const { jobs } = useAiJobs()
  const [list, setList] = useState<Conversation[] | null>(null)
  const [drawer, setDrawer] = useState(false)
  const [confirmDel, setConfirmDel] = useState<string | null>(null)
  const [memory, setMemory] = useState<Conversation | null>(null)
  const memLines = (memory?.summary ?? '').split('\n').map((l) => l.trim()).filter(Boolean)

  async function forget(i: number) {
    if (!memory) return
    const next = memLines.filter((_, k) => k !== i).join('\n')
    setMemory({ ...memory, summary: next })
    await db().from('assistant_conversations').update({ summary: next } as never).eq('id', memory.id)
  }

  const asked = params.get('c')
  const current = asked === 'new' ? null : (asked ?? list?.[0]?.id ?? null)
  const conv = list?.find((c) => c.id === current) ?? null

  const reload = useCallback(async () => {
    if (!user || !id) return
    const { data } = await db()
      .from('assistant_conversations')
      .select('id,title,summary,updated_at')
      .eq('trip_id', id)
      .eq('user_id', user.id)
      .order('updated_at', { ascending: false })
      .limit(100)
    // « 🔔 Points à vérifier » toujours en haut
    const all = (data ?? []) as unknown as Conversation[]
    // « 🧠 Mémoire » : pas une conversation, la memoire durable de l'assistant
    setMemory(all.find((c) => c.title.startsWith('🧠')) ?? null)
    const rows = all.filter((c) => !c.title.startsWith('🧠'))
    setList([...rows.filter((c) => isWatchTitle(c.title)), ...rows.filter((c) => !isWatchTitle(c.title))])
  }, [user, id])

  useEffect(() => {
    void reload()
  }, [reload])

  // Une reponse arrive : le titre et le resume de la conversation ont change
  const lastChat = jobs.find((j) => j.kind === 'chat' && j.trip_id === id && j.status !== 'pending' && j.status !== 'processing')?.id
  useEffect(() => {
    if (lastChat) void reload()
  }, [lastChat, reload])

  // La conversation 🔔 ouverte : ses points sont lus (pastille effacee)
  useEffect(() => {
    if (conv && isWatchTitle(conv.title)) markWatchSeen(conv.id)
  }, [conv, lastChat])

  const open = (c: string) => {
    setParams({ c }, { replace: true })
    setDrawer(false)
  }

  async function remove(c: string) {
    await db().from('assistant_conversations').delete().eq('id', c)
    setConfirmDel(null)
    if (c === current) setParams({}, { replace: true })
    void reload()
  }

  const back = () => {
    const idx = (history.state as { idx?: number } | null)?.idx ?? 0
    if (idx > 0) navigate(-1)
    else navigate(`/voyages/${id}`)
  }

  if (!trip) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <span className="text-[3rem]">🧭</span>
        <p className="text-[14px] text-text-muted">{loading ? (fr ? 'Chargement…' : 'Loading…') : fr ? 'Voyage introuvable.' : 'Trip not found.'}</p>
        {!loading && (
          <Link to="/voyages" className="btn btn-accent">
            {fr ? 'Mes voyages' : 'My trips'}
          </Link>
        )}
      </div>
    )
  }

  const when = (iso: string) =>
    new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short' }) +
    ' · ' +
    new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })

  return (
    <div className="min-h-dvh bg-bg">
      <header className="sticky top-0 z-20 border-b border-line bg-surface-solid/90 px-3 pb-2.5 pt-[calc(0.6rem+env(safe-area-inset-top))] backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center gap-2">
          <button onClick={back} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-2 text-lg active:scale-95" aria-label={fr ? 'Retour' : 'Back'}>
            ←
          </button>
          <button onClick={() => setDrawer(true)} className="min-w-0 flex-1 text-left active:opacity-70">
            <span className="block truncate text-[15px] font-extrabold">{conv && isWatchTitle(conv.title) ? '' : '🧭 '}{conv?.title || (fr ? 'Nouvelle conversation' : 'New conversation')}</span>
            <span className="block truncate text-[12px] text-text-muted">
              {trip.title} · {fr ? `${list?.length ?? 0} conversation${(list?.length ?? 0) > 1 ? 's' : ''}` : `${list?.length ?? 0} chat${(list?.length ?? 0) > 1 ? 's' : ''}`} ▾
            </span>
          </button>
          <button onClick={() => setDrawer(true)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-2 text-lg active:scale-95" aria-label={fr ? 'Conversations' : 'Chats'}>
            🗂️
          </button>
          <button onClick={() => setParams({ c: 'new' }, { replace: true })} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-xl font-bold text-accent-ink active:scale-95" aria-label={fr ? 'Nouvelle conversation' : 'New chat'}>
            ＋
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 pt-4">
        {list !== null && (
          <AssistantChat
            key={current ?? 'new'}
            trip={trip}
            hub={hub}
            conversationId={current}
            page
            onConversation={(c) => {
              setParams({ c }, { replace: true })
              void reload()
            }}
          />
        )}
      </main>

      {drawer && (
        <Portal>
          <div className="fixed inset-0 z-50 flex flex-col bg-black/40" onClick={() => setDrawer(false)}>
            <div
              className="mt-auto max-h-[80dvh] overflow-y-auto rounded-t-[28px] bg-surface-solid p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-[var(--shadow-md)] sm:mx-auto sm:mb-auto sm:mt-[10dvh] sm:w-[30rem] sm:rounded-[28px]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-3 flex items-center justify-between">
                <p className="text-[1.1rem] font-extrabold">🗂️ {fr ? 'Mes conversations' : 'My chats'}</p>
                <button onClick={() => setDrawer(false)} className="h-9 w-9 rounded-full bg-surface-2" aria-label={fr ? 'Fermer' : 'Close'}>
                  ✕
                </button>
              </div>
              <button
                onClick={() => {
                  setParams({ c: 'new' }, { replace: true })
                  setDrawer(false)
                }}
                className="btn btn-accent mb-3 w-full justify-center"
              >
                ＋ {fr ? 'Nouvelle conversation' : 'New chat'}
              </button>
              {memLines.length > 0 && (
                <details className="mb-3 rounded-2xl border border-line bg-surface p-3">
                  <summary className="cursor-pointer text-[14px] font-bold">
                    🧠 {fr ? `Ce que l’assistant retient (${memLines.length})` : `What the assistant remembers (${memLines.length})`}
                  </summary>
                  <p className="mt-1 text-[12px] text-text-muted">
                    {fr ? 'Valable pour toutes tes conversations : il ne te redemande pas ces infos. Dis-lui dans le chat si quelque chose change.' : 'Used in all your chats so it never asks again. Tell it in the chat if something changes.'}
                  </p>
                  <ul className="mt-2 space-y-1">
                    {memLines.map((l, i) => (
                      <li key={i} className="flex items-start gap-2 text-[13px] leading-snug">
                        <span className="min-w-0 flex-1">• {l}</span>
                        <button onClick={() => void forget(i)} className="shrink-0 rounded-full bg-surface-2 px-2 text-[12px]" aria-label={fr ? 'Oublier' : 'Forget'}>
                          ✕
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {(list ?? []).length === 0 && <p className="py-4 text-center text-[13px] text-text-muted">{fr ? 'Aucune conversation pour l’instant.' : 'No chats yet.'}</p>}
              <div className="space-y-2">
                {(list ?? []).map((c) => (
                  <div key={c.id} className={`flex items-center gap-2 rounded-2xl border p-3 ${c.id === current ? 'border-accent bg-[var(--halo)]' : 'border-line bg-surface'}`}>
                    <button onClick={() => open(c.id)} className="min-w-0 flex-1 text-left">
                      <span className="block truncate text-[14px] font-bold">{c.title || (fr ? 'Conversation' : 'Chat')}</span>
                      <span className="num block text-[11px] text-text-muted">{when(c.updated_at)}</span>
                      {c.summary && <span className="mt-1 line-clamp-2 block text-[12px] text-text-muted">{c.summary}</span>}
                    </button>
                    {confirmDel === c.id ? (
                      <button onClick={() => void remove(c.id)} className="shrink-0 rounded-full bg-[var(--color-bad,#c0392b)] px-3 py-1.5 text-[12px] font-bold text-white">
                        {fr ? 'Supprimer' : 'Delete'}
                      </button>
                    ) : (
                      <button onClick={() => setConfirmDel(c.id)} className="h-9 w-9 shrink-0 rounded-full bg-surface-2 text-[14px]" aria-label={fr ? 'Supprimer' : 'Delete'}>
                        🗑
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </Portal>
      )}
    </div>
  )
}
