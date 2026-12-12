import { useState } from 'react'
import { useI18n } from '../i18n/I18nContext'
import { saveFile } from '../lib/saveFile'

type File = { url: string | null; name: string }

/**
 * Bouton « ⬇ Enregistrer » : range un ou plusieurs fichiers (photos, PDF)
 * dans Telechargements/BuBuTravel sur le telephone.
 */
export default function SaveButton({
  files,
  compact = false,
  className = '',
}: {
  /** Fichiers a enregistrer, ou fonction qui les prepare (lien signe, copie hors ligne) */
  files: File[] | (() => Promise<File[]>)
  compact?: boolean
  className?: string
}) {
  const { t } = useI18n()
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'opened' | 'update' | 'error'>('idle')

  async function run(e: React.MouseEvent) {
    e.stopPropagation()
    if (state === 'busy') return
    setState('busy')
    try {
      const list = (typeof files === 'function' ? await files() : files).filter((f) => f.url)
      if (!list.length) throw new Error('no file')
      let last: 'saved' | 'opened' | 'update' = 'saved'
      for (const f of list) {
        last = await saveFile(f.url as string, f.name)
        if (last === 'update') break
      }
      setState(last)
    } catch {
      setState('error')
    }
    window.setTimeout(() => setState('idle'), 4000)
  }

  const label = state === 'busy' ? t('common.wait') : state !== 'idle' ? t(`save.${state}`) : compact ? '⬇' : `⬇ ${t('save.button')}`
  return (
    <button
      type="button"
      onClick={(e) => void run(e)}
      disabled={state === 'busy'}
      aria-label={t('save.button')}
      className={className || (compact ? 'flex h-10 min-w-10 shrink-0 items-center justify-center rounded-full bg-surface-2 px-2 text-[15px] active:scale-95' : 'btn btn-xs')}
    >
      {compact && state !== 'idle' && state !== 'busy' ? (state === 'saved' ? '✓' : '!') : label}
    </button>
  )
}
