import { useRef, useState } from 'react'
import type { StopHost } from '../../lib/types'
import { useAiJobs } from '../../context/AiJobsContext'
import { useFeedback } from '../../context/FeedbackContext'
import { useTx, useTxForm } from '../../context/TranslationContext'
import { useI18n, useT } from '../../i18n/I18nContext'
import { compressImage } from '../../lib/images'
import { createDocument } from '../../lib/tripApi'
import EditButton from '../EditButton'

export const EMPTY_HOST: StopHost = { stay: '', name: '', phone: '', email: '', note: '' }

const digits = (phone: string) => phone.replace(/[^\d+]/g, '')

type ScanStop = { id: string; trip_id: string; name: string }

/**
 * « Lire mes captures » : on choisit des captures d'ecran ou le PDF de la
 * reservation (Airbnb, Booking, messages de l'hote...). Chaque fichier est
 * range dans les documents de l'hebergement (on le retrouve sur la fiche),
 * puis l'IA le lit et remplit l'hote : nom, telephone, email, adresse,
 * heures et consignes d'arrivee. Marche aussi appli fermee.
 */
export function StayScan({
  stop,
  index,
  stay,
  compact = false,
  onDone,
}: {
  stop: ScanStop
  /** Hote a completer ; null = un nouvel hebergement sera cree depuis les captures */
  index: number | null
  stay: string
  compact?: boolean
  onDone?: () => void
}) {
  const { t, lang } = useI18n()
  const tx = useTx()
  const { jobs, queue, retry } = useAiJobs()
  const fb = useFeedback()
  const input = useRef<HTMLInputElement>(null)
  const [sending, setSending] = useState(false)

  const job = jobs.find((j) => j.kind === 'stay_scan' && j.input?.stop_id === stop.id && (index === null ? j.input?.index == null : j.input?.index === index))
  const running = sending || (job && (job.status === 'pending' || job.status === 'processing'))
  const res = job?.status === 'ready' ? (job.result as { applied?: string[]; summary?: string } | null) : null

  async function send(list: FileList | null) {
    const files = [...(list ?? [])].filter((f) => f.type.startsWith('image/') || f.type === 'application/pdf').slice(0, 10)
    if (!files.length) return
    setSending(true)
    try {
      const ids: string[] = []
      for (const [i, f] of files.entries()) {
        const { file } = await compressImage(f)
        const doc = await createDocument(
          { trip_id: stop.trip_id, stop_id: stop.id, kind: 'stay', title: `${stay || stop.name} · ${i + 1}` },
          file,
        )
        ids.push(doc.id)
      }
      await queue('stay_scan', { stop_id: stop.id, index, stay, doc_ids: ids, lang }, stop.trip_id)
      fb.toast(t('host.scanLaunched'), { icon: '📷' })
      onDone?.()
    } catch (err) {
      fb.toast(err instanceof Error ? err.message : String(err), { icon: '⚠️', tone: 'bad' })
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="space-y-1.5">
      <input
        ref={input}
        type="file"
        accept="image/*,application/pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          void send(e.target.files)
          e.target.value = ''
        }}
      />
      {running ? (
        <p className="rounded-xl bg-surface-2 px-3 py-2 text-[12.5px] font-semibold text-text-soft">
          <span className="ai-spin inline-block">📷</span> {t('host.scanning')}
        </p>
      ) : job?.status === 'error' ? (
        <div className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2">
          <p className="min-w-0 flex-1 text-[12.5px] font-semibold text-[#b4533f]">⚠️ {t('host.scanFailed')}</p>
          <button onClick={() => void retry(job).catch(() => undefined)} className="btn btn-xs btn-accent">
            ↻ {t('tc.retry')}
          </button>
        </div>
      ) : (
        <button onClick={() => input.current?.click()} className={`btn btn-xs w-full ${compact ? 'btn-quiet' : 'btn-accent'}`} title={t('host.scanHint')}>
          📷 {t('host.scan')}
        </button>
      )}
      {res && (
        <p className="text-[12px] leading-snug text-text-muted">
          {res.applied?.length ? `✅ ${t('host.scanDone', { n: res.applied.length })}` : `ℹ️ ${t('host.scanNothing')}`}
          {res.summary ? ` · ${tx(res.summary)}` : ''}
        </p>
      )}
    </div>
  )
}

/**
 * Contacts des hotes d'une etape : un tap pour appeler, WhatsApp ou ecrire.
 * Avec `onSave`, chaque carte se modifie sur place (bouton Modifier, ou le
 * rappel rouge « contact a ajouter ») : nom, telephone, email, note.
 */
export function HostCards({
  hosts,
  compact = false,
  onSave,
  stop,
}: {
  hosts: StopHost[] | null | undefined
  compact?: boolean
  onSave?: (next: StopHost[]) => Promise<void>
  /** Etape concernee : active la recherche des coordonnees avec l'IA (Haiku, en arriere-plan) */
  stop?: { id: string; trip_id: string; name?: string }
}) {
  const t = useT()
  const tx = useTx()
  const { show, keep } = useTxForm()
  const { lang } = useI18n()
  const { jobs, queue, retry } = useAiJobs()
  const fb = useFeedback()
  const all = hosts ?? []
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState<StopHost>(EMPTY_HOST)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const shown = all.map((h, index) => ({ h, index })).filter(({ h }) => h.stay || h.name || h.phone || h.email)
  if (shown.length === 0) return null

  /** Derniere recherche de cet hebergement (en cours, terminee ou echouee) */
  function searchOf(h: StopHost) {
    if (!stop || !h.stay) return undefined
    return jobs.find((j) => j.kind === 'host_search' && j.input?.stop_id === stop.id && j.input?.stay === h.stay)
  }

  async function search(index: number, h: StopHost) {
    if (!stop) return
    try {
      await queue('host_search', { stop_id: stop.id, index, stay: h.stay, lang }, stop.trip_id)
      fb.toast(t('host.searchLaunched'), { icon: '🔎' })
    } catch (err) {
      fb.toast(err instanceof Error ? err.message : String(err), { icon: '⚠️', tone: 'bad' })
    }
  }

  function searchUi(h: StopHost, index: number) {
    if (!stop || !onSave || !h.stay.trim()) return null
    const job = searchOf(h)
    const running = job && (job.status === 'pending' || job.status === 'processing')
    const res = job?.status === 'ready' ? (job.result as { found?: boolean; applied?: string[]; summary?: string } | null) : null
    return (
      <div className="mt-2.5 space-y-1.5">
        {running ? (
          <p className="rounded-xl bg-surface-2 px-3 py-2 text-[12.5px] font-semibold text-text-soft">
            <span className="ai-spin inline-block">🔎</span> {t('host.searching')}
          </p>
        ) : job?.status === 'error' ? (
          <div className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2">
            <p className="min-w-0 flex-1 text-[12.5px] font-semibold text-[#b4533f]">⚠️ {t('host.failed')}</p>
            <button onClick={() => void retry(job).catch(() => undefined)} className="btn btn-xs btn-accent">
              ↻ {t('tc.retry')}
            </button>
          </div>
        ) : (
          <button onClick={() => void search(index, h)} className={`btn btn-xs w-full ${h.phone || h.email ? 'btn-quiet' : 'btn-accent'}`}>
            🔎 {job ? t('host.searchAgain') : t('host.search')}
          </button>
        )}
        {res && (
          <p className="text-[12px] leading-snug text-text-muted">
            {res.found && res.applied?.length ? `✅ ${t('host.found', { n: res.applied.length })} · ` : res.found ? '' : `ℹ️ ${t('host.notFound')} · `}
            {tx(res.summary)}
          </p>
        )}
        <StayScan stop={{ ...stop, name: stop.name ?? h.stay }} index={index} stay={h.stay} compact />
      </div>
    )
  }

  async function remove(index: number) {
    if (!onSave) return
    const before = all
    const ok = await fb.confirmDelete({
      title: t('host.deleteTitle'),
      subject: [all[index]?.stay, all[index]?.name].filter(Boolean).join(' · ') || t('host.stay'),
      done: t('host.deleted'),
      run: () => onSave(all.filter((_, i) => i !== index)),
      undo: () => onSave(before),
    })
    if (ok) setEditing(null)
  }

  function edit(index: number) {
    setDraft({ ...EMPTY_HOST, ...all[index], note: show(all[index]?.note) ?? '' })
    setEditing(index)
    setError(null)
  }

  async function save() {
    if (editing === null || !onSave) return
    setBusy(true)
    setError(null)
    try {
      await onSave(all.map((h, i) => (i === editing ? { ...draft, name: draft.name.trim(), phone: draft.phone.trim(), email: draft.email.trim(), stay: draft.stay.trim(), note: keep(h.note, draft.note.trim()) } : h)))
      setEditing(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={compact ? 'space-y-2' : 'mt-3 space-y-2'}>
      {shown.map(({ h, index }) => {
        const missing = !h.phone && !h.email
        if (editing === index) {
          const set = (patch: Partial<StopHost>) => setDraft((d) => ({ ...d, ...patch }))
          return (
            <div key={index} className="fade-in space-y-2 rounded-2xl border-2 border-accent/50 bg-surface p-3.5">
              <p className="text-[14px] font-extrabold">🔑 {draft.stay || t('host.stay')}</p>
              <label className="block">
                <span className="label">{t('host.stayPh')}</span>
                <input className="field" value={draft.stay} onChange={(e) => set({ stay: e.target.value })} />
              </label>
              <label className="block">
                <span className="label">{t('host.namePh')}</span>
                <input className="field" value={draft.name} onChange={(e) => set({ name: e.target.value })} autoComplete="off" />
              </label>
              <label className="block">
                <span className="label">{t('host.phonePh')}</span>
                <input className="field" type="tel" inputMode="tel" value={draft.phone} onChange={(e) => set({ phone: e.target.value })} />
              </label>
              <label className="block">
                <span className="label">{t('host.emailPh')}</span>
                <input className="field" type="email" inputMode="email" value={draft.email} onChange={(e) => set({ email: e.target.value })} />
              </label>
              <label className="block">
                <span className="label">{t('host.notePh')}</span>
                <input className="field" value={draft.note} onChange={(e) => set({ note: e.target.value })} />
              </label>
              {error && <p className="notice notice-bad">{error}</p>}
              <div className="flex gap-2 pt-1">
                <button onClick={() => void save()} disabled={busy} className="btn btn-accent flex-1">
                  {busy ? t('common.saving') : t('common.save')}
                </button>
                <button onClick={() => setEditing(null)} disabled={busy} className="btn">
                  {t('common.cancel')}
                </button>
              </div>
              <button onClick={() => void remove(index)} disabled={busy} className="btn btn-quiet btn-xs w-full !text-[#b4533f]">
                🗑️ {t('host.delete')}
              </button>
            </div>
          )
        }
        return (
          <div key={index} className="rounded-2xl border border-line bg-surface p-3.5">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--halo)] text-xl">🔑</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-bold">{h.stay || t('host.stay')}</p>
                <p className="text-[13px] text-text-muted">{h.name ? t('host.named', { name: h.name }) : t('host.noName')}</p>
                {h.note && <p className="mt-1 whitespace-pre-line text-[12px] text-text-muted">{tx(h.note)}</p>}
              </div>
              {onSave && (
                <EditButton onClick={() => edit(index)} />
              )}
            </div>
            {missing ? (
              onSave ? (
                <button onClick={() => edit(index)} className="mt-2.5 w-full rounded-xl border border-dashed border-[#b4533f]/60 px-3 py-2.5 text-left text-[13px] font-semibold text-[#b4533f] active:scale-[0.98]">
                  ＋ {t('host.missing')}
                </button>
              ) : (
                <p className="mt-2.5 text-[12px] font-semibold text-[#b4533f]">{t('host.missing')}</p>
              )
            ) : (
              <div className="mt-3 flex flex-wrap gap-2">
                {h.phone && (
                  <a href={`tel:${digits(h.phone)}`} className="btn btn-xs">
                    📞 {t('host.call')}
                  </a>
                )}
                {h.phone && (
                  <a href={`https://wa.me/${digits(h.phone).replace(/^\+/, '')}`} target="_blank" rel="noreferrer" className="btn btn-xs">
                    💬 WhatsApp
                  </a>
                )}
                {h.email && (
                  <a href={`mailto:${h.email}`} className="btn btn-xs">
                    ✉️ {t('host.write')}
                  </a>
                )}
              </div>
            )}
            {(h.phone || h.email) && <p className="num mt-2 text-[12px] text-text-muted">{[h.phone, h.email].filter(Boolean).join(' · ')}</p>}
            {searchUi(h, index)}
          </div>
        )
      })}
    </div>
  )
}

/** Edition de la liste des hebergements et de leurs hotes. */
export function HostsEditor({ hosts, onChange }: { hosts: StopHost[]; onChange: (next: StopHost[]) => void }) {
  const t = useT()
  const update = (i: number, patch: Partial<StopHost>) => onChange(hosts.map((h, j) => (j === i ? { ...h, ...patch } : h)))
  return (
    <div className="space-y-3">
      {hosts.map((h, i) => (
        <div key={i} className="space-y-2 rounded-2xl bg-surface-2 p-3">
          <div className="flex items-center gap-2">
            <input
              className="field flex-1"
              value={h.stay}
              placeholder={t('host.stayPh')}
              onChange={(e) => update(i, { stay: e.target.value })}
            />
            <button
              type="button"
              onClick={() => onChange(hosts.filter((_, j) => j !== i))}
              className="btn btn-quiet btn-xs"
              aria-label={t('common.erase')}
            >
              ✕
            </button>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <input className="field" value={h.name} placeholder={t('host.namePh')} onChange={(e) => update(i, { name: e.target.value })} />
            <input
              className="field"
              type="tel"
              inputMode="tel"
              value={h.phone}
              placeholder={t('host.phonePh')}
              onChange={(e) => update(i, { phone: e.target.value })}
            />
            <input
              className="field"
              type="email"
              value={h.email}
              placeholder={t('host.emailPh')}
              onChange={(e) => update(i, { email: e.target.value })}
            />
          </div>
          <input className="field" value={h.note} placeholder={t('host.notePh')} onChange={(e) => update(i, { note: e.target.value })} />
        </div>
      ))}
      <button type="button" onClick={() => onChange([...hosts, { ...EMPTY_HOST }])} className="btn btn-xs">
        ＋ {t('host.add')}
      </button>
    </div>
  )
}
