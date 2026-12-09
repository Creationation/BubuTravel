import { useEffect, useRef, useState } from 'react'
import { emojiOf, familyOf, imageOf, placeName } from '../../lib/discover'
import { durationOf, fmtMinutes, toHHMM, toMinutes } from '../../lib/schedule'
import type { Place } from '../../lib/types'
import { useI18n } from '../../i18n/I18nContext'
import type { Issue } from './swipeLogic'

const HOLD_MS = 380 // appui long avant de pouvoir deplacer
const SLOP = 9 // pixels : au-dela, c'est un defilement, pas un appui long

/**
 * La journee, a reorganiser au doigt : appui long sur une activite (ou la
 * poignee ⠿), on la fait glisser sur une autre, celle-ci s'ecarte sur le
 * cote, et au lacher les deux echangent leur creneau. L'heure se change
 * directement ; ce qui ne va pas (trajet trop court, chevauchement, ferme)
 * est ecrit sous l'activite, avec de quoi corriger.
 */
export default function DayList({
  items,
  issues,
  travel,
  fresh = [],
  compact = false,
  onOpen,
  onSwap,
  onMove,
  onTime,
  onRemove,
  onFix,
}: {
  items: Place[]
  issues: Record<string, Issue[]>
  /** Trajet pour arriver a chaque activite depuis la precedente. */
  travel?: Record<string, string>
  fresh?: string[]
  compact?: boolean
  onOpen: (id: string) => void
  onSwap: (a: string, b: string) => void
  onMove?: (id: string, dir: -1 | 1) => void
  onTime: (p: Place, time: string) => void
  onRemove?: (p: Place) => void
  onFix?: () => void
}) {
  const { t } = useI18n()
  const list = useRef<HTMLOListElement>(null)
  const rows = useRef(new Map<string, HTMLElement>())
  const press = useRef<{ id: string; x: number; y: number; timer: number; pointerId: number; el: HTMLElement } | null>(null)
  const [drag, setDrag] = useState<{ id: string; y0: number; dy: number; rects: { id: string; top: number; bottom: number }[]; over: string | null } | null>(null)
  const dragging = useRef(false)
  /** Un appui long vient d'avoir lieu : le toucher qui suit n'ouvre pas la fiche. */
  const held = useRef(false)
  dragging.current = Boolean(drag)

  // Pendant un deplacement, le doigt ne fait plus defiler la page
  useEffect(() => {
    const el = list.current
    if (!el) return
    const block = (e: TouchEvent) => dragging.current && e.preventDefault()
    el.addEventListener('touchmove', block, { passive: false })
    return () => el.removeEventListener('touchmove', block)
  }, [])

  function begin(id: string, y: number, pointerId: number, el: HTMLElement) {
    try {
      el.setPointerCapture(pointerId)
    } catch {
      // le doigt est deja leve
      return
    }
    const rects = items.map((p) => {
      const r = rows.current.get(p.id)?.getBoundingClientRect()
      return { id: p.id, top: r?.top ?? 0, bottom: r?.bottom ?? 0 }
    })
    setDrag({ id, y0: y, dy: 0, rects, over: null })
    held.current = true
    navigator.vibrate?.(15)
  }
  function down(e: React.PointerEvent<HTMLElement>, id: string) {
    if ((e.target as HTMLElement).closest('input,select,textarea,[data-grip]')) return
    const el = e.currentTarget
    const { clientX: x, clientY: y, pointerId } = e
    const timer = window.setTimeout(() => {
      press.current = null
      begin(id, y, pointerId, el)
    }, HOLD_MS)
    press.current = { id, x, y, timer, pointerId, el }
  }
  function grab(e: React.PointerEvent, id: string) {
    e.preventDefault()
    e.stopPropagation()
    begin(id, e.clientY, e.pointerId, rows.current.get(id) ?? (e.currentTarget as HTMLElement))
  }
  function move(e: React.PointerEvent) {
    const p = press.current
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP) {
      window.clearTimeout(p.timer)
      press.current = null
    }
    if (!drag) return
    const y = e.clientY
    const over = drag.rects.find((r) => r.id !== drag.id && y >= r.top && y <= r.bottom)?.id ?? null
    setDrag({ ...drag, dy: y - drag.y0, over })
  }
  function up() {
    if (press.current) {
      window.clearTimeout(press.current.timer)
      press.current = null
    }
    if (!drag) return
    const { id, over } = drag
    setDrag(null)
    if (over) onSwap(id, over)
  }

  if (items.length === 0) return null
  // Le bouton ne regle que les trajets et chevauchements (un lieu ferme, c'est a l'utilisateur de choisir une autre heure)
  const someIssue = Object.values(issues).some((l) => l.some((x) => x.key === 'day.issue.travel' || x.key === 'day.issue.overlap'))

  return (
    <div className="space-y-2">
      <p className="text-[11.5px] text-text-muted">👆 {t('day.swapHint')}</p>
      <ol ref={list} className={`relative ${compact ? 'space-y-1.5' : 'space-y-2.5'}`}>
        {items.map((p, i) => {
          const isDrag = drag?.id === p.id
          const isOver = drag?.over === p.id
          const img = imageOf(p)
          const probs = issues[p.id] ?? []
          return (
            <li key={p.id}>
              {travel?.[p.id] && <p className={`num pl-3 ${compact ? 'pb-1' : 'pb-1.5'} text-[11.5px] ${probs.some((x) => x.key === 'day.issue.travel' || x.key === 'day.issue.overlap') ? 'font-bold text-[#c2452d]' : 'text-text-muted'}`}>{travel[p.id]}</p>}
              <div
                ref={(el) => {
                  if (el) rows.current.set(p.id, el)
                }}
                onPointerDown={(e) => {
                  held.current = false
                  down(e, p.id)
                }}
                onClickCapture={(e) => {
                  if (held.current) {
                    e.preventDefault()
                    e.stopPropagation()
                    held.current = false
                  }
                }}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                onContextMenu={(e) => e.preventDefault()}
                className={`relative select-none rounded-[20px] border bg-surface ${compact ? 'p-2' : 'p-2.5'} ${
                  isDrag ? 'z-10 border-accent bg-surface-solid shadow-[var(--shadow-lg)]' : isOver ? 'border-dashed border-accent bg-[var(--halo)]' : probs.length ? 'border-[#c2452d]/50' : 'border-line shadow-[var(--shadow-sm)]'
                }`}
                style={{
                  transform: isDrag ? `translateY(${drag!.dy}px) scale(1.03) rotate(-0.6deg)` : isOver ? 'translateX(26px) scale(0.98)' : 'none',
                  transition: isDrag ? 'box-shadow .2s' : 'transform .25s cubic-bezier(.22,1,.36,1)',
                  WebkitTouchCallout: 'none',
                }}
              >
                {isOver && <span className="absolute -left-7 top-1/2 -translate-y-1/2 text-[18px] text-accent">⇅</span>}
                <div className="flex items-center gap-2.5">
                  <input
                    type="time"
                    value={p.plan_time ?? ''}
                    onChange={(e) => e.target.value && onTime(p, e.target.value)}
                    aria-label={t('day.setTime', { name: placeName(p) })}
                    className={`num shrink-0 rounded-xl bg-[var(--halo)] px-1 text-center font-extrabold text-accent ${compact ? 'min-w-[5.4rem] py-1 text-[13px]' : 'min-w-[5.6rem] py-2 text-[14px]'}`}
                  />
                  <button onClick={() => onOpen(p.id)} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
                    {!compact && (
                      <span className="h-12 w-12 shrink-0 overflow-hidden rounded-2xl bg-surface-2">
                        {img ? (
                          <img src={img} alt="" loading="lazy" referrerPolicy="no-referrer" draggable={false} className="h-full w-full object-cover" />
                        ) : (
                          <span className="flex h-full w-full items-center justify-center text-xl">{emojiOf(familyOf(p))}</span>
                        )}
                      </span>
                    )}
                    <span className="min-w-0">
                      <span className={`block truncate font-bold ${compact ? 'text-[13.5px]' : 'text-[15px]'}`}>
                        {compact ? `${emojiOf(familyOf(p))} ` : ''}
                        {placeName(p)}
                        {fresh.includes(p.id) ? ' ✨' : ''}
                      </span>
                      <span className="num block text-[12px] text-text-muted">
                        {fmtMinutes(durationOf(p))}
                        {p.plan_time && ` · ${t('day.until', { time: toHHMM(toMinutes(p.plan_time) + durationOf(p)) })}`}
                      </span>
                    </span>
                  </button>
                  {onMove && !compact && (
                    <div className="flex shrink-0 flex-col">
                      <button onClick={() => onMove(p.id, -1)} disabled={i === 0} className="px-1 text-[13px] text-text-muted disabled:opacity-20" aria-label={t('day.up')}>
                        ▲
                      </button>
                      <button onClick={() => onMove(p.id, 1)} disabled={i === items.length - 1} className="px-1 text-[13px] text-text-muted disabled:opacity-20" aria-label={t('day.down')}>
                        ▼
                      </button>
                    </div>
                  )}
                  <span
                    data-grip
                    onPointerDown={(e) => grab(e, p.id)}
                    className="flex h-10 w-7 shrink-0 cursor-grab touch-none select-none items-center justify-center text-[18px] text-text-muted active:cursor-grabbing"
                    aria-label={t('day.drag')}
                  >
                    ⠿
                  </span>
                </div>
                {probs.map((x) => (
                  <p key={x.key} className="mt-1.5 text-[12px] font-bold leading-snug text-[#c2452d]">
                    ⚠️ {t(x.key, x.vars)}
                  </p>
                ))}
                {onRemove && (
                  <button onClick={() => onRemove(p)} className="absolute -right-1.5 -top-1.5 hidden h-6 w-6 items-center justify-center rounded-full border border-line bg-surface-solid text-[11px] text-text-muted shadow sm:flex" aria-label={t('day.remove')}>
                    ✕
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ol>
      {someIssue && onFix && (
        <button onClick={onFix} className="btn btn-accent btn-xs w-full">
          🛠️ {t('day.fix')}
        </button>
      )}
    </div>
  )
}
