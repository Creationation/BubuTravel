import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePlaces } from '../../context/PlacesContext'
import { useScope } from '../../context/TripScope'
import { FAMILIES, emojiOf, familyOf, imageOf, pickDetails, placeName, type Family } from '../../lib/discover'
import { GeoError, currentPosition } from '../../lib/geolocation'
import { plannedMinutes, routeCached, straightLine, type Computed, type Mode, type RoutePoint } from '../../lib/routing'
import { durationOf, fmtMinutes, isStay, stopOnDay, toHHMM, toMinutes } from '../../lib/schedule'
import { haversineKm } from '../../lib/stats'
import { shortDate, todayIso } from '../../lib/tripDates'
import type { Place, Trip } from '../../lib/types'
import type { TripHub } from '../../lib/useTripHub'
import { fmtNum } from '../../i18n/current'
import { useI18n } from '../../i18n/I18nContext'
import PlaceSheet from '../PlaceSheet'
import Portal from '../Portal'

/** Rayon de recherche autour du point ou l'on se trouve, selon le moyen de transport. */
const RADIUS_KM: Record<Mode, number> = { foot: 3, bike: 8, car: 20 }
const MODES: [Mode, string, 'swipe.car' | 'route.foot' | 'route.bike'][] = [
  ['car', '🚕', 'swipe.car'],
  ['foot', '🚶', 'route.foot'],
  ['bike', '🚲', 'route.bike'],
]
const SWIPE = 105 // pixels pour valider un balayage
const pref = (k: string, d: string) => (typeof localStorage === 'undefined' ? d : (localStorage.getItem(`bubutravel:swipe:${k}`) ?? d))
const save = (k: string, v: string) => localStorage.setItem(`bubutravel:swipe:${k}`, v)

/** Horaires simples « 8:00 - 18:30 » / « 9h-23h » lus dans la fiche ; null si illisible (on ne devine pas). */
export function openingOf(p: Place): { open: number; close: number } | null {
  const h = pickDetails(p.details)?.hours ?? ''
  if (/24\s*h\s*\/\s*24|24\/7|24 ?hours|ouvert 24/i.test(h)) return { open: 0, close: 24 * 60 }
  const m = h.match(/(\d{1,2})\s*(?:[:h.]\s*(\d{2})?)?\s*(?:-|–|à|to)\s*(\d{1,2})\s*(?:[:h.]\s*(\d{2})?)?/i)
  if (!m || !/[:h.]/.test(m[0])) return null
  const open = Number(m[1]) * 60 + Number(m[2] ?? 0)
  let close = Number(m[3]) * 60 + Number(m[4] ?? 0)
  if (open >= 24 * 60 || close > 24 * 60) return null
  if (close <= open) close += 24 * 60 // ferme apres minuit
  return { open, close }
}

/** Heure d'arrivee reelle (on attend l'ouverture) et etat d'ouverture pendant la visite. */
export function timing(p: Place, reach: number) {
  const o = openingOf(p)
  const arrive = o && reach < o.open ? o.open : reach
  const leave = arrive + durationOf(p)
  const closed = o ? arrive >= o.close : false
  const short = o ? !closed && leave > o.close : false
  return { arrive, leave, wait: arrive - reach, closed, short, close: o?.close ?? null }
}

type Origin = RoutePoint & { accuracy?: number; gps: boolean }
type Picked = { place: Place; travel: number; approx: boolean; arrive: number; leave: number; before: { visit_date: string | null; plan_time: string | null; plan_minutes: number | null } }

/**
 * « Swipe ta journee » : les lieux du voyage les plus proches de l'endroit
 * ou l'on est, une carte a la fois. A droite = on y va (ajoute au programme
 * du jour, a l'heure d'arrivee calculee avec le trajet), a gauche = on passe.
 * Apres chaque choix, les propositions repartent du lieu choisi : on construit
 * la journee de proche en proche, retour a l'hebergement compris.
 */
export default function SwipeDay({ trip, hub, day, onClose }: { trip: Trip; hub: TripHub; day: string; onClose: () => void }) {
  const { t, locale } = useI18n()
  const { places, edit } = usePlaces()
  const scope = useScope()
  const isToday = day === todayIso()

  const [mode, setModeState] = useState<Mode>(() => (pref('mode', 'car') as Mode))
  const [endTime, setEndTimeState] = useState(() => pref('end', '21:00'))
  const setMode = (m: Mode) => (setModeState(m), save('mode', m))
  const setEndTime = (v: string) => (setEndTimeState(v), save('end', v))
  const [family, setFamily] = useState<Family | 'all'>('all')
  const [wide, setWide] = useState(1)
  const [skipped, setSkipped] = useState<string[]>([])
  const [picked, setPicked] = useState<Picked[]>([])
  const [routes, setRoutes] = useState<Record<string, Computed>>({})
  const [infoId, setInfoId] = useState<string | null>(null)
  const [showDay, setShowDay] = useState(false)
  const [busy, setBusy] = useState(false)

  // ---- ou l'on dort ce jour-la (pour le retour du soir)
  const stop = stopOnDay(day, hub.stops)
  const tripPlaces = useMemo(() => scope.places(places.filter((p) => p.trip_id === trip.id)), [places, trip.id, scope])
  const home: RoutePoint | null = useMemo(() => {
    const stay = tripPlaces
      .filter((p) => isStay(p) && p.visit_date && p.visit_date <= day && (!stop || stop.lat == null || stop.lng == null || haversineKm(p, { lat: stop.lat, lng: stop.lng }) < 40))
      .sort((a, b) => (b.visit_date ?? '').localeCompare(a.visit_date ?? ''))[0]
    if (stay) return { lat: stay.lat, lng: stay.lng, name: placeName(stay) }
    if (stop?.lat != null && stop.lng != null) return { lat: stop.lat, lng: stop.lng, name: stop.stay_name ?? stop.name }
    return null
  }, [tripPlaces, stop, day])

  // ---- ma position (GPS), sinon l'hebergement
  const [origin, setOrigin] = useState<Origin | null>(null)
  const [geoError, setGeoError] = useState<string | null>(null)
  const [locating, setLocating] = useState(false)
  const locate = useCallback(async () => {
    setLocating(true)
    setGeoError(null)
    try {
      const fix = await currentPosition(20000)
      setOrigin({ lat: fix.lat, lng: fix.lng, name: t('swipe.here'), accuracy: Math.round(fix.accuracy), gps: true })
    } catch (err) {
      setGeoError(err instanceof GeoError ? t(err.key) : t('route.noGps'))
    } finally {
      setLocating(false)
    }
  }, [t])
  useEffect(() => {
    if (isToday) void locate()
  }, [isToday, locate])
  const start: Origin | null = origin ?? (home && (!isToday || geoError) ? { ...home, gps: false } : null)

  // ---- ce qui est deja prevu ce jour-la (hors choix de cette seance)
  const pickedIds = new Set(picked.map((x) => x.place.id))
  const planned = tripPlaces
    .filter((p) => p.visit_date === day && !isStay(p) && !pickedIds.has(p.id))
    .sort((a, b) => (a.plan_time ?? '99').localeCompare(b.plan_time ?? '99'))
  const plannedEnd = planned.reduce((m, p) => (p.plan_time ? Math.max(m, toMinutes(p.plan_time) + durationOf(p)) : m), 0)
  const [now] = useState(() => {
    const d = new Date()
    return Math.ceil((d.getHours() * 60 + d.getMinutes()) / 5) * 5
  })
  const dayStart = Math.max(isToday ? now : 9 * 60, plannedEnd)
  const last = picked[picked.length - 1]
  const cursor = last ? last.leave : dayStart
  const here: RoutePoint | null = last ? { lat: last.place.lat, lng: last.place.lng, name: placeName(last.place) } : start

  // ---- les cartes : lieux du voyage pas encore places, du plus proche au plus loin
  const deck = useMemo(() => {
    if (!here) return []
    const out: { p: Place; km: number }[] = []
    for (const p of tripPlaces) {
      if (isStay(p) || p.status !== 'wishlist' || p.visit_date || pickedIds.has(p.id) || skipped.includes(p.id)) continue
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng) || (p.lat === 0 && p.lng === 0)) continue
      if (family !== 'all' && familyOf(p) !== family) continue
      const km = haversineKm(here, p)
      if (km <= RADIUS_KM[mode] * wide) out.push({ p, km })
    }
    // Ce qui sera ferme a l'arrivee passe apres le reste
    // Ouvert a l'arrivee d'abord, puis ce qui demande d'attendre plus de 45 min, puis ce qui sera ferme
    const rank = (p: Place) => {
      const tm = timing(p, cursor + plannedMinutes(straightLine(here, p, mode), mode))
      return tm.closed ? 2 : tm.wait > 45 ? 1 : 0
    }
    const ranked = out.map((x) => ({ ...x, r: rank(x.p) }))
    return ranked.sort((a, b) => a.r - b.r || a.km - b.km).slice(0, 30)
  }, [tripPlaces, here?.lat, here?.lng, mode, wide, family, skipped, picked]) // eslint-disable-line react-hooks/exhaustive-deps

  // Vrai temps de trajet (routes OpenStreetMap) pour les 3 premieres cartes
  const key = (p: Place) => `${here?.lat},${here?.lng}>${p.id}:${mode}`
  useEffect(() => {
    if (!here) return
    let alive = true
    for (const { p } of deck.slice(0, 3)) {
      const k = key(p)
      if (routes[k]) continue
      void routeCached(here, { lat: p.lat, lng: p.lng, name: p.name }, mode).then((r) => alive && setRoutes((m) => ({ ...m, [k]: r })))
    }
    return () => {
      alive = false
    }
  }, [deck, mode]) // eslint-disable-line react-hooks/exhaustive-deps

  const travelTo = (p: Place) => {
    const r = routes[key(p)] ?? (here ? straightLine(here, p, mode) : null)
    return r ? { minutes: plannedMinutes(r, mode), km: r.km, approx: r.approx } : null
  }
  const backHome = (p: { lat: number; lng: number }) => (home ? plannedMinutes(straightLine(p, home, mode), mode) : 0)

  // Retour a l'hebergement apres le dernier choix
  const [homeLeg, setHomeLeg] = useState<number | null>(null)
  useEffect(() => {
    setHomeLeg(null)
    if (!home || !last) return
    let alive = true
    void routeCached({ lat: last.place.lat, lng: last.place.lng, name: '' }, home, mode).then((r) => alive && setHomeLeg(plannedMinutes(r, mode)))
    return () => {
      alive = false
    }
  }, [last?.place.id, home?.lat, home?.lng, mode]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- choix
  async function like(p: Place) {
    const tr = travelTo(p)
    if (!tr || busy) return
    setBusy(true)
    const { arrive } = timing(p, cursor + tr.minutes)
    const dur = durationOf(p)
    try {
      await edit(p.id, { visit_date: day, plan_time: toHHMM(arrive), plan_minutes: dur })
      setPicked((l) => [...l, { place: p, travel: tr.minutes, approx: tr.approx, arrive, leave: arrive + dur, before: { visit_date: p.visit_date, plan_time: p.plan_time ?? null, plan_minutes: p.plan_minutes ?? null } }])
      navigator.vibrate?.(12)
    } finally {
      setBusy(false)
    }
  }
  const pass = (p: Place) => setSkipped((s) => [...s, p.id])
  const history = useRef<('pick' | 'skip')[]>([])
  async function undo() {
    const lastGesture = history.current[history.current.length - 1]
    const lastPick = picked[picked.length - 1]
    if (lastGesture === 'pick' && lastPick) {
      setBusy(true)
      try {
        await edit(lastPick.place.id, lastPick.before)
        setPicked((l) => l.slice(0, -1))
      } finally {
        setBusy(false)
      }
    } else if (lastGesture === 'skip') setSkipped((s) => s.slice(0, -1))
    history.current.pop()
  }

  // ---- geste de balayage sur la carte du dessus
  const [drag, setDrag] = useState<{ x0: number; y0: number; dx: number; dy: number } | null>(null)
  const [leaving, setLeaving] = useState<{ id: string; dir: 1 | -1 } | null>(null)
  const top = deck[0]?.p
  function decide(dir: 1 | -1) {
    if (!top || leaving || busy) return
    setLeaving({ id: top.id, dir })
    setDrag(null)
    window.setTimeout(() => {
      history.current.push(dir === 1 ? 'pick' : 'skip')
      if (dir === 1) void like(top)
      else pass(top)
      setLeaving(null)
    }, 230)
  }
  function down(e: React.PointerEvent) {
    if (leaving) return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    setDrag({ x0: e.clientX, y0: e.clientY, dx: 0, dy: 0 })
  }
  function move(e: React.PointerEvent) {
    if (drag) setDrag({ ...drag, dx: e.clientX - drag.x0, dy: e.clientY - drag.y0 })
  }
  function up() {
    if (!drag || !top) return
    if (drag.dx > SWIPE) decide(1)
    else if (drag.dx < -SWIPE) decide(-1)
    else {
      if (Math.abs(drag.dx) < 8 && Math.abs(drag.dy) < 8) setInfoId(top.id)
      setDrag(null)
    }
  }
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (infoId) return
      if (e.key === 'ArrowRight') decide(1)
      if (e.key === 'ArrowLeft') decide(-1)
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })
  useEffect(() => {
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = ''
    }
  }, [])

  const endMin = toMinutes(endTime) > dayStart ? toMinutes(endTime) : 24 * 60 + toMinutes(endTime)
  const homeAt = last ? last.leave + (homeLeg ?? backHome(last.place)) : null
  const dx = drag?.dx ?? 0

  return (
    <Portal>
      <div className="fixed inset-0 z-[2700] flex flex-col bg-bg" role="dialog" aria-modal="true">
        {/* En-tete */}
        <div className="border-b border-line bg-surface-solid px-4 pb-2.5 pt-[calc(0.7rem+env(safe-area-inset-top))]">
          <div className="flex items-center gap-3">
            <button onClick={onClose} className="btn btn-icon btn-quiet" aria-label={t('common.back')}>
              ←
            </button>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[16px] font-extrabold">🔥 {t('swipe.title')}</p>
              <p className="truncate text-[12px] capitalize text-text-muted">
                {shortDate(day, locale, true)}
                {stop ? ` · ${stop.name}` : ''}
              </p>
            </div>
            <label className="shrink-0 text-right">
              <span className="block text-[10.5px] font-semibold text-text-muted">{t('swipe.backBy')}</span>
              <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className="num w-[6.2rem] rounded-xl bg-[var(--halo)] px-1.5 py-1 text-center text-[14px] font-extrabold text-accent" />
            </label>
          </div>

          <div className="mt-2.5 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label={t('route.mode')}>
            {MODES.map(([m, icon, k]) => (
              <button
                key={m}
                role="radio"
                aria-checked={mode === m}
                onClick={() => setMode(m)}
                className={`truncate rounded-xl border px-1.5 py-1.5 text-[12px] font-bold transition-all active:scale-95 ${mode === m ? 'border-accent bg-[var(--halo)]' : 'border-line text-text-muted'}`}
              >
                {icon} {t(k)}
              </button>
            ))}
          </div>

          <div className="nav-scroll -mx-4 mt-2 flex gap-1.5 overflow-x-auto px-4">
            <button onClick={() => setFamily('all')} className={`pill shrink-0 text-[12px] ${family === 'all' ? 'pill-active' : ''}`}>
              ✨ {t('swipe.all')}
            </button>
            {FAMILIES.filter((f) => f.id !== 'other').map((f) => (
              <button key={f.id} onClick={() => setFamily(f.id)} className={`pill shrink-0 text-[12px] ${family === f.id ? 'pill-active' : ''}`}>
                {f.emoji} {t(f.label)}
              </button>
            ))}
          </div>

          {/* Position */}
          <div className="mt-2 flex items-center gap-2 text-[12px]">
            {locating ? (
              <span className="text-text-muted">
                <span className="ai-spin inline-block">📍</span> {t('swipe.locating')}
              </span>
            ) : origin && !origin.gps ? (
              <span className="min-w-0 flex-1 truncate text-text-muted">🏨 {t('swipe.fromHome', { name: origin.name })}</span>
            ) : origin ? (
              <span className="min-w-0 flex-1 truncate font-semibold text-[#3f9b6b]">
                📍 {t('swipe.located', { m: origin.accuracy ?? 0 })}
              </span>
            ) : (
              <span className="min-w-0 flex-1 truncate text-text-muted">
                {geoError ? `⚠️ ${geoError} ` : ''}
                {start ? `🏨 ${t('swipe.fromHome', { name: start.name })}` : ''}
              </span>
            )}
            {!locating && (
              <button onClick={() => void locate()} className="btn btn-xs shrink-0">
                📍 {origin?.gps ? t('swipe.relocate') : t('swipe.useGps')}
              </button>
            )}
          </div>
        </div>

        {/* Pile de cartes */}
        <div className="relative min-h-0 flex-1 overflow-hidden px-4 pt-3">
          {!here ? (
            <Empty icon="📍" text={locating ? t('swipe.locating') : (geoError ?? t('swipe.needGps'))}>
              <div className="flex flex-wrap justify-center gap-2">
                {!locating && (
                  <button onClick={() => void locate()} className="btn btn-accent">
                    📍 {t('swipe.useGps')}
                  </button>
                )}
                {home && (
                  <button onClick={() => setOrigin({ ...home, gps: false })} className="btn">
                    🏨 {t('swipe.fromHomeBtn', { name: home.name })}
                  </button>
                )}
              </div>
            </Empty>
          ) : deck.length === 0 ? (
            <Empty icon="🧭" text={t('swipe.nothing', { km: fmtNum(RADIUS_KM[mode] * wide, 0) })}>
              <div className="flex flex-wrap justify-center gap-2">
                {wide < 8 && (
                  <button onClick={() => setWide((w) => w * 2)} className="btn btn-accent">
                    🔭 {t('swipe.wider')}
                  </button>
                )}
                {skipped.length > 0 && (
                  <button onClick={() => setSkipped([])} className="btn">
                    🔁 {t('swipe.again', { n: skipped.length })}
                  </button>
                )}
                {family !== 'all' && (
                  <button onClick={() => setFamily('all')} className="btn">
                    ✨ {t('swipe.all')}
                  </button>
                )}
              </div>
            </Empty>
          ) : (
            <div className="relative mx-auto h-full max-w-[26rem]">
              {deck
                .slice(0, 3)
                .map(({ p, km }, i) => {
                  const tr = travelTo(p)
                  const tm = timing(p, cursor + (tr?.minutes ?? 0))
                  const { arrive, leave } = tm
                  const late = leave + backHome(p) > endMin
                  const isTop = i === 0
                  const out = leaving?.id === p.id ? leaving.dir : 0
                  const x = out ? out * 520 : isTop ? dx : 0
                  const style: React.CSSProperties = isTop
                    ? {
                        transform: `translate(${x}px, ${isTop && !out ? (drag?.dy ?? 0) * 0.25 : 0}px) rotate(${x / 18}deg)`,
                        transition: drag ? 'none' : 'transform .26s cubic-bezier(.22,1,.36,1)',
                        zIndex: 3,
                      }
                    : { transform: `translateY(${i * 10}px) scale(${1 - i * 0.04})`, transition: 'transform .3s', zIndex: 3 - i, opacity: i === 2 ? 0.6 : 1 }
                  return (
                    <SwipeCard
                      key={p.id}
                      p={p}
                      km={tr?.km ?? km}
                      travel={tr?.minutes ?? null}
                      approx={tr?.approx ?? true}
                      mode={mode}
                      arrive={arrive}
                      leave={leave}
                      late={late}
                      tm={tm}
                      endTime={endTime}
                      style={style}
                      like={isTop ? Math.max(0, Math.min(1, dx / SWIPE)) : 0}
                      nope={isTop ? Math.max(0, Math.min(1, -dx / SWIPE)) : 0}
                      handlers={isTop ? { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: () => setDrag(null) } : undefined}
                    />
                  )
                })
                .reverse()}
            </div>
          )}
        </div>

        {/* Boutons */}
        {here && deck.length > 0 && (
          <div className="flex items-center justify-center gap-4 py-3">
            <RoundBtn label={t('swipe.undo')} onClick={() => void undo()} disabled={!picked.length && !skipped.length} small>
              ↩
            </RoundBtn>
            <RoundBtn label={t('swipe.pass')} onClick={() => decide(-1)} tone="nope">
              ✕
            </RoundBtn>
            <RoundBtn label={t('swipe.info')} onClick={() => top && setInfoId(top.id)} small>
              ℹ
            </RoundBtn>
            <RoundBtn label={t('swipe.go')} onClick={() => decide(1)} tone="like">
              ♥
            </RoundBtn>
          </div>
        )}

        {/* Ma journee */}
        <div className="border-t border-line bg-surface-solid px-4 pb-[calc(0.7rem+env(safe-area-inset-bottom))] pt-2.5">
          <button onClick={() => setShowDay((v) => !v)} className="flex w-full items-center gap-2 text-left">
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-extrabold">
                🗓️ {t('swipe.myDay', { n: planned.length + picked.length })}
              </span>
              <span className={`num block truncate text-[12px] ${homeAt != null && homeAt > endMin ? 'font-bold text-[#c2452d]' : 'text-text-muted'}`}>
                {homeAt != null && home ? t('swipe.homeAt', { time: toHHMM(homeAt), name: home.name }) : t('swipe.startAt', { time: toHHMM(dayStart) })}
              </span>
            </span>
            <span className="text-[13px] text-text-muted">{showDay ? '▼' : '▲'}</span>
          </button>
          {showDay && (
            <ol className="mt-2 max-h-[38vh] space-y-1 overflow-y-auto text-[13px]">
              {planned.map((p) => (
                <li key={p.id} className="flex gap-2 text-text-muted">
                  <span className="num w-11 shrink-0 font-bold">{p.plan_time ?? '··'}</span>
                  <span className="truncate">
                    {emojiOf(familyOf(p))} {placeName(p)} · {fmtMinutes(durationOf(p))}
                  </span>
                </li>
              ))}
              {start && (
                <li className="flex gap-2">
                  <span className="num w-11 shrink-0 font-bold">{toHHMM(dayStart)}</span>
                  <span className="truncate">{start.gps ? `📍 ${t('swipe.here')}` : `🏨 ${start.name}`}</span>
                </li>
              )}
              {picked.map((x) => (
                <li key={x.place.id}>
                  <p className="num pl-[3.25rem] text-[11.5px] text-text-muted">
                    {MODES.find((m) => m[0] === mode)?.[1]} {fmtMinutes(x.travel)}
                    {x.approx ? ' ~' : ''}
                  </p>
                  <div className="flex gap-2">
                    <span className="num w-11 shrink-0 font-bold text-accent">{toHHMM(x.arrive)}</span>
                    <span className="truncate font-semibold">
                      {emojiOf(familyOf(x.place))} {placeName(x.place)} · {fmtMinutes(x.leave - x.arrive)}
                    </span>
                  </div>
                </li>
              ))}
              {last && home && homeAt != null && (
                <li>
                  <p className="num pl-[3.25rem] text-[11.5px] text-text-muted">
                    {MODES.find((m) => m[0] === mode)?.[1]} {fmtMinutes(homeAt - last.leave)}
                  </p>
                  <div className="flex gap-2">
                    <span className="num w-11 shrink-0 font-bold">{toHHMM(homeAt)}</span>
                    <span className="truncate">🏨 {home.name}</span>
                  </div>
                </li>
              )}
            </ol>
          )}
          {picked.length > 0 && (
            <button onClick={onClose} className="btn btn-accent mt-2.5 w-full">
              ✅ {t('swipe.done', { n: picked.length })}
            </button>
          )}
        </div>
      </div>
      {infoId && <PlaceSheet placeId={infoId} onClose={() => setInfoId(null)} />}
    </Portal>
  )
}

function SwipeCard({
  p,
  km,
  travel,
  approx,
  mode,
  arrive,
  leave,
  late,
  tm,
  endTime,
  style,
  like,
  nope,
  handlers,
}: {
  p: Place
  km: number
  travel: number | null
  approx: boolean
  mode: Mode
  arrive: number
  leave: number
  late: boolean
  tm: ReturnType<typeof timing>
  endTime: string
  style: React.CSSProperties
  like: number
  nope: number
  handlers?: Pick<React.HTMLAttributes<HTMLDivElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'>
}) {
  const { t } = useI18n()
  const img = imageOf(p)
  const d = pickDetails(p.details)
  const fam = familyOf(p)
  const famLabel = FAMILIES.find((f) => f.id === fam)?.label
  const icon = MODES.find((m) => m[0] === mode)?.[1]
  return (
    <div
      {...handlers}
      style={style}
      className={`absolute inset-x-0 top-0 bottom-2 flex touch-none select-none flex-col overflow-hidden rounded-[28px] border border-line bg-surface-solid shadow-[var(--shadow-lg)] ${handlers ? 'cursor-grab active:cursor-grabbing' : ''}`}
    >
      <div className="relative min-h-0 flex-1 bg-surface-2">
        {img ? (
          <img src={img} alt="" draggable={false} referrerPolicy="no-referrer" className="pointer-events-none h-full w-full object-cover" />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[5rem]">{emojiOf(fam)}</div>
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-transparent" />
        <span className="absolute left-3 top-3 rounded-full bg-black/45 px-2.5 py-1 text-[12px] font-bold text-white backdrop-blur">
          {emojiOf(fam)} {famLabel ? t(famLabel) : ''}
        </span>
        <span className="num absolute right-3 top-3 rounded-full bg-black/45 px-2.5 py-1 text-[12px] font-bold text-white backdrop-blur">
          {fmtNum(km, km < 10 ? 1 : 0)} km
        </span>
        {/* Tampons du geste */}
        <span style={{ opacity: like }} className="pointer-events-none absolute left-5 top-14 -rotate-12 rounded-xl border-4 border-[#3fbf7f] px-3 py-1 text-[1.6rem] font-extrabold text-[#3fbf7f]">
          {t('swipe.stampGo')}
        </span>
        <span style={{ opacity: nope }} className="pointer-events-none absolute right-5 top-14 rotate-12 rounded-xl border-4 border-[#ff5a5a] px-3 py-1 text-[1.6rem] font-extrabold text-[#ff5a5a]">
          {t('swipe.stampPass')}
        </span>
        <div className="absolute inset-x-0 bottom-0 p-4 text-white">
          <p className="text-[1.55rem] font-extrabold leading-tight drop-shadow">{placeName(p)}</p>
          {d?.summary && <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-white/85">{d.summary}</p>}
        </div>
      </div>
      <div className="space-y-1.5 px-4 py-3 text-[13px]">
        <div className="num flex flex-wrap gap-x-3 gap-y-1 font-bold">
          <span>
            {icon} {travel != null ? `${approx ? '~' : ''}${fmtMinutes(travel)}` : '…'}
          </span>
          <span>⏱ {fmtMinutes(leave - arrive)}</span>
          <span className="text-accent">
            🕐 {toHHMM(arrive)} → {toHHMM(leave)}
          </span>
        </div>
        {(d?.hours || d?.price) && (
          <p className="line-clamp-1 text-[12px] text-text-muted">
            {d?.hours ? `🕰️ ${d.hours}` : ''}
            {d?.hours && d?.price ? ' · ' : ''}
            {d?.price ? `💶 ${d.price}` : ''}
          </p>
        )}
        {tm.wait > 0 && <p className="text-[12px] font-semibold text-text-soft">⏳ {t('swipe.wait', { time: toHHMM(arrive), n: fmtMinutes(tm.wait) })}</p>}
        {tm.closed && <p className="text-[12px] font-bold text-[#c2452d]">🔒 {t('swipe.closed', { time: toHHMM(tm.close ?? 0) })}</p>}
        {tm.short && <p className="text-[12px] font-bold text-[#c98a00]">⏳ {t('swipe.short', { time: toHHMM(tm.close ?? 0) })}</p>}
        {late && <p className="text-[12px] font-bold text-[#c2452d]">⚠️ {t('swipe.late', { time: endTime })}</p>}
        <p className="text-[11.5px] text-text-muted">👆 {t('swipe.tapHint')}</p>
      </div>
    </div>
  )
}

function RoundBtn({ children, label, onClick, disabled, small, tone }: { children: React.ReactNode; label: string; onClick: () => void; disabled?: boolean; small?: boolean; tone?: 'like' | 'nope' }) {
  const color = tone === 'like' ? 'text-[#2fae6f] border-[#2fae6f]/40' : tone === 'nope' ? 'text-[#e2483d] border-[#e2483d]/40' : 'text-text-muted border-line'
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`flex items-center justify-center rounded-full border-2 bg-surface-solid font-extrabold shadow-[var(--shadow-md)] transition-transform active:scale-90 disabled:opacity-30 ${small ? 'h-12 w-12 text-[18px]' : 'h-16 w-16 text-[26px]'} ${color}`}
    >
      {children}
    </button>
  )
}

function Empty({ icon, text, children }: { icon: string; text: string; children?: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
      <span className="text-[3rem]">{icon}</span>
      <p className="max-w-[22rem] text-[14px] text-text-muted">{text}</p>
      {children}
    </div>
  )
}
