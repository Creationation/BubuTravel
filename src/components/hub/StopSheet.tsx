import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import Portal from '../Portal'
import ClampText from '../ClampText'
import EditButton from '../EditButton'
import StopProgramme from './StopProgramme'
import { HostCards } from './HostContacts'
import { modeKey } from './StopForm'
import { BedIcon, ExternalIcon, TransportIcon } from './icons'
import { useTx } from '../../context/TranslationContext'
import { useFeedback } from '../../context/FeedbackContext'
import { flagOf } from '../../lib/countries'
import { countryName } from '../../lib/countryName'
import { errorMessage } from '../../lib/errors'
import { supabase } from '../../lib/supabase'
import { countdown, mapsLink, nightsOf, shortDate, shortDateTime } from '../../lib/tripDates'
import { forgetOffline, keepOffline, offlineIds, openDocumentUrl, updateStop } from '../../lib/tripApi'
import type { Expense, Place, Trip, TripDocument, TripStop } from '../../lib/types'
import type { TripHub } from '../../lib/useTripHub'
import { useI18n } from '../../i18n/I18nContext'

const digits = (phone: string) => phone.replace(/[^\d+]/g, '')

/** Jour local (AAAA-MM-JJ) d'une date ISO. */
const dayOf = (iso: string) => {
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}

/**
 * La fiche d'une etape, en plein ecran : comment on arrive, ou l'on dort,
 * qui contacter, les PDF a montrer au comptoir, ce que ca coute, le
 * programme, et comment on repart. Tout ce qui sert sur place, en un ecran.
 */
export default function StopSheet({
  trip,
  hub,
  stop,
  places,
  onClose,
  onEdit,
  onDirections,
  onOpenPlace,
}: {
  trip: Trip
  hub: TripHub
  stop: TripStop
  places: Place[]
  onClose: () => void
  onEdit: () => void
  onDirections: (to: { lat: number; lng: number; name: string }) => void
  onOpenPlace: (id: string) => void
}) {
  const { t, locale } = useI18n()
  const tx = useTx()
  const fb = useFeedback()
  const closeRef = useRef<HTMLButtonElement>(null)
  const [costs, setCosts] = useState<Expense[]>([])
  const [offline, setOffline] = useState<Set<string>>(new Set())

  const stops = hub.stops
  const index = stops.findIndex((s) => s.id === stop.id)
  const prev = index > 0 ? stops[index - 1] : null
  const next = index >= 0 && index < stops.length - 1 ? stops[index + 1] : null
  const nights = nightsOf(stop)
  const cd = countdown(stop.arrive_date, stop.leave_date)

  useEffect(() => {
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = ''
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  useEffect(() => {
    void offlineIds().then(setOffline).catch(() => undefined)
    void supabase
      .from('expenses')
      .select('*')
      .eq('trip_id', trip.id)
      .then(({ data }) => setCosts((data ?? []) as Expense[]))
  }, [trip.id])

  // Les PDF de l'etape : ceux ranges ici + les billets des trajets d'arrivee et de depart
  const docs = useMemo(() => {
    const refs = [prev?.transport_ref, stop.transport_ref].filter(Boolean)
    // Meme logement sur plusieurs etapes (on part puis on revient) : ses documents suivent
    const sameStay = stops.filter((s) => s.stay_name && s.stay_name === stop.stay_name).map((s) => s.id)
    const list = hub.docs.filter(
      (d) =>
        d.stop_id === stop.id ||
        (d.kind === 'stay' && d.stop_id != null && sameStay.includes(d.stop_id)) ||
        (d.kind === 'flight' || d.kind === 'transport' ? refs.includes(d.reference) : false),
    )
    return [...new Map(list.map((d) => [d.id, d])).values()].sort(
      (a, b) => (a.doc_date ?? '9999').localeCompare(b.doc_date ?? '9999') || a.created_at.localeCompare(b.created_at),
    )
  }, [hub.docs, stops, stop.id, stop.stay_name, stop.transport_ref, prev?.transport_ref])

  // Depenses de l'etape : celles datees du jour d'arrivee jusqu'a la veille du depart
  const stopCosts = useMemo(() => {
    if (!stop.arrive_date) return []
    const end = stop.leave_date && stop.leave_date > stop.arrive_date ? stop.leave_date : stop.arrive_date
    return costs
      .filter((c) => {
        const d = dayOf(c.spent_at)
        return d >= stop.arrive_date! && (d < end || (end === stop.arrive_date && d === end))
      })
      .sort((a, b) => a.spent_at.localeCompare(b.spent_at))
  }, [costs, stop.arrive_date, stop.leave_date])

  const money = (v: number, code: string) => {
    try {
      return new Intl.NumberFormat(locale, { style: 'currency', currency: code, maximumFractionDigits: 2 }).format(v)
    } catch {
      return `${v.toFixed(2)} ${code}`
    }
  }
  const totals = new Map<string, number>()
  for (const c of stopCosts) totals.set(c.currency, (totals.get(c.currency) ?? 0) + c.amount)

  const host = (stop.hosts ?? []).find((h) => h.phone)
  const stayDoc = docs.find((d) => d.kind === 'stay' && d.path)
  const flagEmoji = flagOf(stop.country)

  async function copy(text: string) {
    try {
      await navigator.clipboard?.writeText(text)
      fb.toast(t('doc.copied'), { icon: '📋' })
    } catch {
      // presse-papiers bloque : rien de grave
    }
  }

  async function open(doc: TripDocument) {
    const win = window.open('', '_blank')
    try {
      const url = await openDocumentUrl(doc)
      if (url && win) win.location.href = url
      else win?.close()
    } catch (err) {
      win?.close()
      fb.toast(errorMessage(err), { icon: '⚠️', tone: 'bad' })
    }
  }

  async function toggleOffline(doc: TripDocument) {
    try {
      if (offline.has(doc.id)) await forgetOffline(doc.id)
      else await keepOffline(doc)
      setOffline(await offlineIds())
    } catch (err) {
      fb.toast(errorMessage(err), { icon: '⚠️', tone: 'bad' })
    }
  }

  const countdownLabel =
    cd.kind === 'before'
      ? cd.days === 1
        ? t('sheet.tomorrow')
        : t('sheet.in', { n: cd.days })
      : cd.kind === 'during'
        ? cd.total > 0
          ? t('sheet.now', { day: cd.day, total: cd.total })
          : t('sheet.today')
        : cd.kind === 'after'
          ? t('sheet.past')
          : null

  let order = 0
  const step = (): CSSProperties => ({ animationDelay: `${120 + order++ * 70}ms` })

  return (
    <Portal>
      <div
        className="fixed inset-0 z-[2700] flex flex-col bg-bg/70 backdrop-blur-sm fade-in"
        role="dialog"
        aria-modal="true"
        aria-label={stop.name}
        onClick={(e) => e.target === e.currentTarget && onClose()}
      >
        <div className="sheet-in mx-auto flex h-full w-full max-w-3xl flex-col overflow-hidden bg-bg sm:my-6 sm:h-[calc(100%-3rem)] sm:rounded-[28px] sm:border sm:border-line sm:shadow-[var(--shadow-lg)]">
          {/* En-tete */}
          <header className="relative shrink-0 overflow-hidden px-5 pb-6 pt-5 sm:px-8 sm:pt-7">
            <div
              className="pointer-events-none absolute inset-0 opacity-90"
              style={{
                background:
                  'radial-gradient(120% 90% at 0% 0%, color-mix(in srgb, var(--accent) 30%, transparent), transparent 60%), radial-gradient(90% 80% at 100% 10%, color-mix(in srgb, var(--color-ochre) 30%, transparent), transparent 65%)',
              }}
              aria-hidden
            />
            <div className="relative flex items-center justify-between gap-3">
              <p className="eyebrow num">{t('sheet.step', { n: index + 1, total: stops.length })}</p>
              <div className="flex items-center gap-1.5">
                <EditButton onClick={onEdit} />
                <button ref={closeRef} onClick={onClose} className="btn btn-quiet btn-icon" aria-label={t('common.close')}>
                  ✕
                </button>
              </div>
            </div>
            <div className="relative mt-4 flex items-end gap-4">
              <span className="text-[3.2rem] leading-none drop-shadow-sm sheet-flag" aria-hidden>
                {flagEmoji}
              </span>
              <div className="min-w-0">
                <h2 className="display text-[clamp(2.2rem,8vw,3.6rem)] leading-[0.95]">{stop.name}</h2>
                <p className="mt-2 text-[15px] font-medium text-text-soft">
                  {stop.arrive_date ? shortDate(stop.arrive_date, locale, true) : t('stop.noDates')}
                  {stop.leave_date && stop.leave_date !== stop.arrive_date && <> → {shortDate(stop.leave_date, locale, true)}</>}
                </p>
              </div>
            </div>
            <div className="relative mt-4 flex flex-wrap gap-2">
              {stop.country && <span className="chip">{countryName(stop.country)}</span>}
              {nights !== null && nights > 0 && (
                <span className="chip chip-accent num">{nights === 1 ? t('hub.night') : t('hub.nights', { n: nights })}</span>
              )}
              {countdownLabel && <span className={`chip num ${cd.kind === 'during' ? 'chip-ok' : ''}`}>{countdownLabel}</span>}
            </div>

            {/* Actions en un geste */}
            <div className="relative mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {host && (
                <a href={`tel:${digits(host.phone)}`} className="btn btn-accent justify-center">
                  📞 {t('sheet.call')}
                </a>
              )}
              {stop.lat != null && stop.lng != null && (
                <button
                  onClick={() => onDirections({ lat: stop.lat!, lng: stop.lng!, name: stop.stay_name || stop.name })}
                  className="btn justify-center"
                >
                  🧭 {t('dir.title')}
                </button>
              )}
              {stayDoc && (
                <button onClick={() => void open(stayDoc)} className="btn justify-center">
                  📄 {t('sheet.bookingPdf')}
                </button>
              )}
              <a href={mapsLink(stop)} target="_blank" rel="noreferrer" className="btn btn-quiet justify-center">
                🗺️ Maps
              </a>
            </div>
          </header>

          <div className="flex-1 space-y-4 overflow-y-auto px-4 pb-24 pt-1 sm:px-8">
            {/* Arrivee */}
            {index > 0 && (
              <Section title={t('sheet.arrival')} icon="🛬" style={step()}>
                {prev && (prev.transport_mode || prev.transport_departs) ? (
                  <Leg from={prev} to={stop} onCopy={copy} />
                ) : (
                  <p className="text-[14px] text-text-muted">{t('sheet.noArrival', { name: prev?.name ?? '' })}</p>
                )}
              </Section>
            )}

            {/* Hebergement */}
            <Section title={t('sheet.stay')} icon="🛏️" style={step()}>
              {stop.stay_name || stop.stay_address ? (
                <div className="flex items-start gap-3">
                  <span className="glyph h-10 w-10 shrink-0">
                    <BedIcon size={18} />
                  </span>
                  <div className="min-w-0 flex-1">
                    {stop.stay_name && <p className="text-[17px] font-semibold leading-snug">{tx(stop.stay_name)}</p>}
                    {stop.stay_address && (
                      <button
                        onClick={() => void copy(stop.stay_address!)}
                        className="mt-1 block text-left text-[14px] text-text-soft underline decoration-dotted underline-offset-4"
                        title={t('sheet.copyAddress')}
                      >
                        {stop.stay_address}
                      </button>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {stop.stay_ref && <RefChip label={t('stop.booking')} value={stop.stay_ref} onCopy={copy} />}
                      {stop.stay_url && (
                        <a href={stop.stay_url} target="_blank" rel="noreferrer" className="btn btn-quiet btn-xs">
                          <ExternalIcon size={13} />
                          {t('sheet.link')}
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-[14px] text-text-muted">{t('sheet.noStay')}</p>
              )}
              {(stop.hosts ?? []).length > 0 && (
                <div className="mt-4">
                  <p className="eyebrow mb-2">{t('sheet.hosts')}</p>
                  <HostCards
                    hosts={stop.hosts}
                    stop={stop}
                    onSave={async (nextHosts) => {
                      await updateStop(stop.id, { hosts: nextHosts })
                      await hub.reload()
                    }}
                  />
                </div>
              )}
            </Section>

            {/* Documents */}
            <Section title={t('sheet.docs')} icon="📄" count={docs.length} style={step()}>
              {docs.length === 0 ? (
                <p className="text-[14px] text-text-muted">{t('sheet.noDocs')}</p>
              ) : (
                <ul className="space-y-2">
                  {docs.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-surface-2 p-3">
                      <span className="text-[1.4rem]" aria-hidden>
                        {d.kind === 'flight' ? '✈️' : d.kind === 'stay' ? '🏨' : d.kind === 'transport' ? '🚌' : '📎'}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-[14px] font-semibold leading-snug">{tx(d.title)}</p>
                        <p className="num text-[12px] text-text-muted">
                          {[d.doc_date && shortDate(d.doc_date, locale, true), d.reference].filter(Boolean).join(' · ')}
                        </p>
                        {d.notes && <ClampText text={tx(d.notes)} lines={2} className="mt-1 text-[12.5px] text-text-soft" />}
                      </div>
                      <div className="flex w-full gap-1.5 sm:w-auto">
                        {d.reference && (
                          <button onClick={() => void copy(d.reference!)} className="btn btn-quiet btn-xs">
                            {t('doc.copy')}
                          </button>
                        )}
                        {(d.path || offline.has(d.id)) && (
                          <button onClick={() => void open(d)} className="btn btn-accent btn-xs">
                            {t('sheet.openPdf')}
                          </button>
                        )}
                        {d.path && (
                          <button
                            onClick={() => void toggleOffline(d)}
                            className={`btn btn-xs ${offline.has(d.id) ? 'pill-active' : 'btn-quiet'}`}
                            title={t('doc.offlineHint')}
                          >
                            {offline.has(d.id) ? t('doc.offlineOn') : t('doc.offline')}
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {/* Depenses */}
            <Section title={t('sheet.costs')} icon="💶" style={step()}>
              {stopCosts.length === 0 ? (
                <p className="text-[14px] text-text-muted">{t('sheet.noCosts')}</p>
              ) : (
                <>
                  <ul className="divide-y divide-line">
                    {stopCosts.map((c) => (
                      <li key={c.id} className="flex items-baseline justify-between gap-3 py-2">
                        <span className="min-w-0">
                          <span className="block truncate text-[14px] font-medium">{tx(c.merchant)}</span>
                          {c.category && <span className="block text-[12px] text-text-muted">{tx(c.category)}</span>}
                        </span>
                        <span className="num shrink-0 text-[14px] font-semibold">{money(c.amount, c.currency)}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 flex justify-between border-t border-line-strong pt-2 text-[15px] font-semibold">
                    <span>{t('sheet.total')}</span>
                    <span className="num">{[...totals.entries()].map(([code, v]) => money(v, code)).join(' + ')}</span>
                  </p>
                </>
              )}
            </Section>

            {/* A savoir */}
            {stop.notes && (
              <Section title={t('sheet.notes')} icon="💡" style={step()}>
                <p className="whitespace-pre-line text-[14px] leading-relaxed text-text-soft">{tx(stop.notes)}</p>
              </Section>
            )}

            {/* Programme */}
            <Section title={t('sheet.programme')} icon="🗓️" style={step()}>
              <StopProgramme stop={stop} stops={stops} places={places} onOpen={onOpenPlace} />
            </Section>

            {/* Depart */}
            {next && (
              <Section title={t('sheet.departure')} icon="🛫" style={step()}>
                {stop.transport_mode || stop.transport_departs ? (
                  <Leg from={stop} to={next} onCopy={copy} />
                ) : (
                  <p className="text-[14px] text-text-muted">{t('sheet.noDeparture', { name: next.name })}</p>
                )}
              </Section>
            )}
          </div>
        </div>
      </div>
    </Portal>
  )

  function Leg({ from, to, onCopy }: { from: TripStop; to: TripStop; onCopy: (v: string) => Promise<void> }) {
    return (
      <div className="relative overflow-hidden rounded-2xl border border-dashed border-line-strong bg-surface-2 p-4">
        <div className="flex items-center gap-3">
          <span className="glyph h-10 w-10 shrink-0">
            <TransportIcon mode={from.transport_mode} size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold">
              {from.name} → {to.name}
            </p>
            <p className="text-[12.5px] text-text-muted">{t(modeKey(from.transport_mode ?? 'other'))}</p>
          </div>
          {from.transport_ref && <RefChip value={from.transport_ref} onCopy={onCopy} />}
        </div>
        {(from.transport_departs || from.transport_arrives) && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <div className="rounded-xl bg-surface px-3 py-2">
              <p className="text-[11px] uppercase tracking-wide text-text-muted">{t('sheet.departs')}</p>
              <p className="num text-[14px] font-semibold">{shortDateTime(from.transport_departs, locale)}</p>
            </div>
            <div className="rounded-xl bg-surface px-3 py-2">
              <p className="text-[11px] uppercase tracking-wide text-text-muted">{t('sheet.arrives')}</p>
              <p className="num text-[14px] font-semibold">{shortDateTime(from.transport_arrives, locale)}</p>
            </div>
          </div>
        )}
        {from.transport_details && <p className="mt-3 text-[13.5px] leading-relaxed text-text-soft">{tx(from.transport_details)}</p>}
      </div>
    )
  }
}

function Section({
  title,
  icon,
  count,
  style,
  children,
}: {
  title: string
  icon: string
  count?: number
  style?: CSSProperties
  children: ReactNode
}) {
  return (
    <section className="card reveal reveal-in p-4 sm:p-5" style={style}>
      <h3 className="mb-3 flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.08em] text-text-muted">
        <span className="text-[1.1rem]" aria-hidden>
          {icon}
        </span>
        {title}
        {count !== undefined && count > 0 && <span className="num normal-case tracking-normal">{count}</span>}
      </h3>
      {children}
    </section>
  )
}

function RefChip({ label, value, onCopy }: { label?: string; value: string; onCopy: (v: string) => Promise<void> }) {
  return (
    <button
      onClick={() => void onCopy(value)}
      className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-[12.5px] hover:border-accent"
    >
      {label && <span className="text-text-muted">{label}</span>}
      <span className="num font-mono font-semibold tracking-wide">{value}</span>
      <span aria-hidden>📋</span>
    </button>
  )
}
