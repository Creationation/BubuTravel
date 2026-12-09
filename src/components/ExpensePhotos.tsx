import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cloudUrl, cloudUrlNow, removeFromCloud, uploadToCloud, type CloudPhoto } from '../lib/bubucloud'
import { supabase } from '../lib/supabase'
import { errorMessage } from '../lib/errors'
import { useT } from '../i18n/I18nContext'
import Lightbox from './Lightbox'

/** Miniature BubuCloud : lien en cache sur l'appareil, sinon demande groupee avec les autres */
function Thumb({ photo, onOpen }: { photo: CloudPhoto; onOpen: () => void }) {
  const key = photo.thumb_key || photo.key
  const [src, setSrc] = useState<string | null>(() => cloudUrlNow(key))
  useEffect(() => {
    if (src) return
    let alive = true
    void cloudUrl(key).then((u) => { if (alive) setSrc(u) })
    return () => { alive = false }
  }, [key, src])
  return (
    <button type="button" onClick={onOpen} className="h-11 w-11 shrink-0 overflow-hidden rounded-xl border border-line bg-surface-2" aria-label={photo.name}>
      {src ? <img src={src} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" /> : <span className="block h-full w-full animate-pulse" />}
    </button>
  )
}

/**
 * Photos du ticket d'une depense : miniatures, ajout (appareil photo / galerie), visionneuse.
 * Les octets vont dans BubuCloud ; la depense ne garde que la reference (colonne photos).
 */
export default function ExpensePhotos({ expenseId, photos, onChange, editable = true }: {
  expenseId: string; photos: CloudPhoto[]; onChange?: (next: CloudPhoto[]) => void; editable?: boolean
}) {
  const t = useT()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<{ urls: string[]; index: number } | null>(null)

  async function save(next: CloudPhoto[]) {
    const { error: err } = await supabase.from('expenses').update({ photos: next }).eq('id', expenseId)
    if (err) throw err
    onChange?.(next)
  }

  async function add(files: FileList | null) {
    if (!files?.length) return
    setBusy(true); setError(null)
    try {
      let next = [...photos]
      for (const f of Array.from(files)) {
        const p = await uploadToCloud(f)
        if (!next.some((x) => x.key === p.key)) next = [...next, p]
      }
      await save(next)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  async function view(i: number) {
    // l'original (pleine qualite) n'est charge que maintenant
    const urls = await Promise.all(photos.map((p) => cloudUrl(p.key)))
    if (urls.every(Boolean)) setOpen({ urls: urls as string[], index: i })
    else setError(t('expPhotos.unavailable'))
  }

  async function remove(i: number) {
    const p = photos[i]
    setOpen(null)
    try {
      await removeFromCloud(p.key).catch(() => undefined) // corbeille BubuCloud ; la reference part de toute facon
      await save(photos.filter((_, j) => j !== i))
    } catch (e) { setError(errorMessage(e)) }
  }

  if (!photos.length && !editable) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {photos.map((p, i) => <Thumb key={p.key} photo={p} onOpen={() => void view(i)} />)}
      {editable && (
        <>
          <input ref={input} type="file" accept="image/*" multiple className="hidden" onChange={(e) => void add(e.target.files)} />
          <button type="button" onClick={() => input.current?.click()} disabled={busy}
            className="flex h-11 min-w-11 items-center justify-center rounded-xl border border-dashed border-line px-2 text-[12px] text-text-muted"
            title={t('expPhotos.add')} aria-label={t('expPhotos.add')}>
            {busy ? '…' : photos.length ? '＋' : `📎 ${t('expPhotos.ticket')}`}
          </button>
        </>
      )}
      {error && <span className="w-full text-[11px] text-bad">{error}</span>}
      {open && (
        <>
          <Lightbox urls={open.urls} index={open.index} onIndexChange={(index) => setOpen((o) => (o ? { ...o, index } : o))} onClose={() => setOpen(null)} caption={photos[open.index]?.name} />
          {editable && createPortal(
            <button type="button" onClick={() => { if (window.confirm(t('expPhotos.removeQ'))) void remove(open.index) }}
              className="btn btn-xs fixed bottom-24 left-1/2 z-[3001] -translate-x-1/2">{t('expPhotos.remove')}</button>, document.body,
          )}
        </>
      )}
    </div>
  )
}
