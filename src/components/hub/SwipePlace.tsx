import { useEffect, useMemo, useState } from 'react'
import { placeName } from '../../lib/discover'
import type { RoutePoint } from '../../lib/routing'
import { fmtMinutes, toHHMM, toMinutes } from '../../lib/schedule'
import { shortDate, todayIso } from '../../lib/tripDates'
import type { Place } from '../../lib/types'
import { useI18n } from '../../i18n/I18nContext'
import Portal from '../Portal'
import { useBackLayer, type Shift, type Timing } from './swipeLogic'

export type Slot = Timing & {
  key: string
  /** Le premier trou libre de la journee (la ou les cartes proposent d'aller). */
  gap: boolean
  label: string
  travel: number
  approx: boolean
  from: string
  shifts: Shift[]
  /** L'activite d'avant n'est pas finie a cette heure (heure precise seulement). */
  clash: string | null
  tooLate: boolean
  pairs: [RoutePoint, RoutePoint][]
}

/**
 * « Ou placer ce lieu ? » : le jour, la duree, et l'endroit exact dans la
 * journee (a la suite, avant ou entre deux activites, ou a une heure
 * precise). La suite de la journee est decalee si besoin, et tout reste
 * annulable avec ↩.
 */
export default function SwipePlace({
  place,
  days,
  day: initialDay,
  minutes: initialMinutes,
  slotsFor,
  atTime,
  need,
  onConfirm,
  onCancel,
}: {
  place: Place
  days: string[]
  day: string
  minutes: number
  slotsFor: (day: string, minutes: number) => Slot[]
  atTime: (day: string, time: number, minutes: number) => Slot
  need: (pairs: [RoutePoint, RoutePoint][]) => void
  onConfirm: (day: string, slot: Slot, minutes: number, shift: boolean) => void
  onCancel: () => void
}) {
  const { t, locale } = useI18n()
  const close = useBackLayer(onCancel)
  const [day, setDay] = useState(initialDay)
  const [minutes, setMinutes] = useState(initialMinutes)
  const slots = slotsFor(day, minutes)
  // Conseille : le premier trou libre ou le lieu tient sans rien decaler, sinon le dernier creneau possible
  const gi = Math.max(0, slots.findIndex((s) => s.gap))
  const suggested = (slots.slice(gi).find((s) => !s.tooLate && !s.closed && !s.shifts.length) ?? slots.filter((s) => !s.tooLate).at(-1))?.key ?? 'time'
  const [choice, setChoice] = useState<string | null>(null)
  const [time, setTime] = useState('')
  const [shift, setShift] = useState(true)
  const custom = time ? atTime(day, toMinutes(time), minutes) : null
  const picked = (choice ?? suggested) === 'time' ? custom : (slots.find((s) => s.key === (choice ?? suggested)) ?? null)
  const today = todayIso()

  // Vrais trajets pour toutes les options affichees
  const pairs = useMemo(() => [...slots, ...(custom ? [custom] : [])].flatMap((s) => s.pairs), [slots, custom])
  const pairKey = pairs.map(([a, b]) => `${a.lat},${a.lng}>${b.lat},${b.lng}`).join('|')
  useEffect(() => need(pairs), [pairKey]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  const changeDay = (d: string) => {
    setDay(d)
    setChoice(null)
  }

  return (
    <Portal>
      <div className="fixed inset-0 z-[2760] flex items-end justify-center" role="dialog" aria-modal="true" aria-label={t('swipe.whereTitle', { name: placeName(place) })}>
        <div className="fade-in absolute inset-0 bg-[#120d09]/55" onClick={() => close()} />
        <div className="sheet-in relative flex max-h-[92dvh] w-full max-w-xl flex-col rounded-t-[28px] bg-surface-solid shadow-[var(--shadow-lg)]">
          <div className="px-5 pt-3">
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line-strong" />
            <p className="text-[18px] font-extrabold leading-tight">📌 {t('swipe.whereTitle', { name: placeName(place) })}</p>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 pb-3 pt-3">
            {/* Jour */}
            <div className="nav-scroll -mx-5 flex gap-1.5 overflow-x-auto px-5">
              {days.map((d) => (
                <button key={d} onClick={() => changeDay(d)} className={`pill shrink-0 text-[12.5px] capitalize ${d === day ? 'pill-active' : ''}`}>
                  {d === today ? `${t('swipe.today')} · ` : ''}
                  {shortDate(d, locale, true)}
                </button>
              ))}
            </div>

            {/* Duree */}
            <div className="flex items-center justify-between rounded-2xl border border-line px-3 py-2">
              <span className="text-[13px] font-semibold text-text-muted">⏱ {t('swipe.duration')}</span>
              <div className="flex items-center gap-2">
                <button onClick={() => setMinutes((m) => Math.max(15, m - 15))} className="btn btn-icon btn-xs" aria-label="-15 min">
                  −
                </button>
                <span className="num w-16 text-center text-[15px] font-extrabold">{fmtMinutes(minutes)}</span>
                <button onClick={() => setMinutes((m) => Math.min(12 * 60, m + 15))} className="btn btn-icon btn-xs" aria-label="+15 min">
                  ＋
                </button>
              </div>
            </div>

            {/* Ou dans la journee */}
            <div className="space-y-2" role="radiogroup" aria-label={t('swipe.whereTitle', { name: placeName(place) })}>
              {slots.map((s) => (
                <Option key={s.key} on={(choice ?? suggested) === s.key} disabled={s.tooLate} onClick={() => setChoice(s.key)}>
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[14px] font-bold">{s.label}</span>
                    {s.key === suggested && <span className="chip chip-ok shrink-0 py-0 text-[10.5px]">{t('swipe.best')}</span>}
                  </span>
                  <span className="num mt-0.5 block text-[13px] font-extrabold text-accent">
                    🕐 {toHHMM(s.arrive)} → {toHHMM(s.leave)}
                    <span className="font-semibold text-text-muted">
                      {' '}
                      · {s.approx ? '~' : ''}
                      {fmtMinutes(s.travel)} {t('swipe.fromPlace', { name: s.from })}
                    </span>
                  </span>
                  {s.tooLate && <span className="block text-[12px] font-semibold text-[#c2452d]">{t('swipe.tooLate')}</span>}
                  {!s.tooLate && s.shifts.length > 0 && (
                    <span className="block text-[12px] font-semibold text-[#c98a00]">↪ {t('swipe.shifts', { n: s.shifts.length })}</span>
                  )}
                </Option>
              ))}
              <Option on={(choice ?? suggested) === 'time'} onClick={() => setChoice('time')}>
                <span className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 text-[14px] font-bold">🕐 {t('swipe.atTime')}</span>
                  <input
                    type="time"
                    value={time}
                    onChange={(e) => {
                      setTime(e.target.value)
                      setChoice('time')
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className="num w-[6.4rem] rounded-xl bg-[var(--halo)] px-1.5 py-1 text-center text-[14px] font-extrabold text-accent"
                  />
                </span>
                {custom && (
                  <span className="num mt-0.5 block text-[13px] font-semibold text-text-muted">
                    → {toHHMM(custom.leave)} · {custom.approx ? '~' : ''}
                    {fmtMinutes(custom.travel)} {t('swipe.fromPlace', { name: custom.from })}
                  </span>
                )}
              </Option>
            </div>

            {/* Ce que ca change */}
            {picked && (
              <div className="space-y-1 text-[12.5px]">
                {picked.wait > 0 && <p className="font-semibold text-text-soft">⏳ {t('swipe.wait', { time: toHHMM(picked.arrive), n: fmtMinutes(picked.wait) })}</p>}
                {picked.closed && <p className="font-bold text-[#c2452d]">🔒 {t('swipe.closed', { time: toHHMM(picked.close ?? 0) })}</p>}
                {picked.short && <p className="font-bold text-[#c98a00]">⏳ {t('swipe.short', { time: toHHMM(picked.close ?? 0) })}</p>}
                {picked.clash && <p className="font-bold text-[#c2452d]">⚠️ {t('swipe.clash', { name: picked.clash })}</p>}
                {picked.shifts.length > 0 && (
                  <div className="rounded-2xl border border-line p-3">
                    <label className="flex items-center gap-2 font-bold">
                      <input type="checkbox" checked={shift} onChange={(e) => setShift(e.target.checked)} className="h-4 w-4 accent-[var(--accent)]" />
                      {t('swipe.shiftRest')}
                    </label>
                    <ul className="mt-1.5 space-y-0.5 text-text-muted">
                      {picked.shifts.map((x) => (
                        <li key={x.id} className="num truncate">
                          {x.name} : {toHHMM(x.from)} → <b className="text-text">{toHHMM(x.to)}</b>
                        </li>
                      ))}
                    </ul>
                    {!shift && <p className="mt-1 font-semibold text-[#c2452d]">⚠️ {t('swipe.overlap')}</p>}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-[auto_1fr] gap-2 border-t border-line px-5 pb-[calc(0.8rem+env(safe-area-inset-bottom))] pt-3">
            <button onClick={() => close()} className="btn h-12">
              {t('common.cancel')}
            </button>
            <button
              disabled={!picked || picked.tooLate}
              onClick={() => picked && close(() => onConfirm(day, picked, minutes, shift))}
              className="btn btn-accent h-12 text-[15px] font-extrabold disabled:opacity-40"
            >
              ✓ {picked ? t('swipe.addAt', { time: toHHMM(picked.arrive) }) : t('swipe.pickTime')}
            </button>
          </div>
        </div>
      </div>
    </Portal>
  )
}

function Option({ on, disabled, onClick, children }: { on: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <div
      role="radio"
      aria-checked={on}
      aria-disabled={disabled}
      tabIndex={0}
      onClick={() => !disabled && onClick()}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !disabled && onClick()}
      className={`flex cursor-pointer gap-3 rounded-2xl border px-3 py-2.5 transition-colors ${on ? 'border-accent bg-[var(--halo)]' : 'border-line'} ${disabled ? 'opacity-45' : ''}`}
    >
      <span className={`mt-1 h-4 w-4 shrink-0 rounded-full border-2 ${on ? 'border-accent bg-accent shadow-[inset_0_0_0_2px_var(--surface-solid)]' : 'border-line-strong'}`} />
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  )
}
