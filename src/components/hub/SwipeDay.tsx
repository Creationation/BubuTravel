import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePlaces } from '../../context/PlacesContext'
import { useScope } from '../../context/TripScope'
import { FAMILIES, emojiOf, familyOf, photosOf, pickDetails, placeName, type Family } from '../../lib/discover'
import { GeoError, geoPermission, locateFast } from '../../lib/geolocation'
import { findPlaceImage } from '../../lib/placeImage'
import { type Mode, type RoutePoint } from '../../lib/routing'
import { durationOf, fmtMinutes, isStay, stopOnDay, toHHMM } from '../../lib/schedule'
import { haversineKm } from '../../lib/stats'
import { shortDate, todayIso } from '../../lib/tripDates'
import type { Place, Trip } from '../../lib/types'
import type { TripHub } from '../../lib/useTripHub'
import { fmtNum } from '../../i18n/current'
import { useI18n } from '../../i18n/I18nContext'
import SwipeInfo from './SwipeInfo'
import DayList from './DayList'
import PlaceSheet from '../PlaceSheet'
import SwipePlace, { type Slot } from './SwipePlace'
import { cascade, issuesOf, pointOf, pushOverlaps, swapPlan, timedOf, timing, useLegs, type Item, type Timing } from './swipeLogic'

/** Rayon de recherche autour du point de depart, selon le moyen de transport. */
const RADIUS_KM: Record<Mode, number> = { foot: 3, bike: 8, car: 20 }
const MODES: [Mode, string, 'swipe.car' | 'route.foot' | 'route.bike'][] = [
  ['car', '🚕', 'swipe.car'],
  ['foot', '🚶', 'route.foot'],
  ['bike', '🚲', 'route.bike'],
]
const SWIPE = 105 // pixels pour valider un balayage
const DAY_FROM = 9 * 60 // debut de journee quand ce n'est pas aujourd'hui
const GAP = 60 // minutes libres qu'il faut pour caser une activite avant la suivante
const pref = (k: string, d: string) => (typeof localStorage === 'undefined' ? d : (localStorage.getItem(`bubutravel:swipe:${k}`) ?? d))
const save = (k: string, v: string) => localStorage.setItem(`bubutravel:swipe:${k}`, v)
const nowMin = () => {
  const d = new Date()
  return Math.ceil((d.getHours() * 60 + d.getMinutes()) / 5) * 5
}
const isApp = () => Boolean((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.())

type Origin = RoutePoint & { accuracy?: number; gps: boolean }
type Before = { id: string; visit_date: string | null; plan_time: string | null; plan_minutes: number | null }
type Entry = { kind: 'skip'; id: string } | { kind: 'pick'; id: string; edits: Before[] } | { kind: 'edit'; id: string; edits: Before[] }
/** Ce qu'on a fait dans cette seance, garde si on quitte la page et qu'on revient. */
type Sess = { skipped: string[]; history: Entry[]; added: string[] }
const EMPTY: Sess = { skipped: [], history: [], added: [] }
const readSess = (k: string): Sess => {
  try {
    return { ...EMPTY, ...(JSON.parse(sessionStorage.getItem(k) ?? 'null') ?? {}) }
  } catch {
    return EMPTY
  }
}

/**
 * « Swipe ta journee » : les lieux du voyage les plus proches, une carte a la
 * fois. A droite = on y va (on choisit ou le placer dans la journee), a
 * gauche = on passe, toucher la carte = la fiche complete. Les propositions
 * partent de la derniere activite de la journee (sinon de ma position) et
 * tout est ecrit dans le programme du jour, synchronise avec l'onglet Jour.
 */
export default function SwipeDay({
  trip,
  hub,
  day,
  days,
  onDay,
  onBack,
  onSeeDay,
}: {
  trip: Trip
  hub: TripHub
  day: string
  days: string[]
  onDay: (d: string) => void
  onBack: () => void
  onSeeDay: () => void
}) {
  const { t, locale } = useI18n()
  const { places, edit } = usePlaces()
  const scope = useScope()
  const today = todayIso()
  const isToday = day === today

  const [mode, setModeState] = useState<Mode>(() => pref('mode', 'car') as Mode)
  const [endTime, setEndTimeState] = useState(() => pref('end', '21:00'))
  const setMode = (m: Mode) => (setModeState(m), save('mode', m))
  const setEndTime = (v: string) => (setEndTimeState(v), save('end', v))
  const [family, setFamily] = useState<Family | 'all'>('all')
  const [wide, setWide] = useState(1)
  const [infoId, setInfoId] = useState<string | null>(null)
  const [placing, setPlacing] = useState<Place | null>(null)
  const [showDay, setShowDay] = useState(false)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(nowMin)
  useEffect(() => {
    const id = window.setInterval(() => setNow(nowMin()), 60_000)
    return () => window.clearInterval(id)
  }, [])
  const legs = useLegs(mode)

  // ---- seance (passes, annulations), par voyage et par jour
  const sk = `bubutravel:swipe:${trip.id}:${day}`
  const [sessions, setSessions] = useState<Record<string, Sess>>({})
  const sess = sessions[sk] ?? readSess(sk)
  const update = (f: (s: Sess) => Sess) =>
    setSessions((m) => {
      const next = f(m[sk] ?? readSess(sk))
      sessionStorage.setItem(sk, JSON.stringify(next))
      return { ...m, [sk]: next }
    })

  // ---- ou l'on dort tel jour (depart du matin, retour du soir)
  const tripPlaces = useMemo(() => scope.places(places.filter((p) => p.trip_id === trip.id)), [places, trip.id, scope])
  const homeFor = useCallback(
    (d: string): RoutePoint | null => {
      const stop = stopOnDay(d, hub.stops)
      const stay = tripPlaces
        .filter((p) => isStay(p) && p.visit_date && p.visit_date <= d && (!stop || stop.lat == null || stop.lng == null || haversineKm(p, { lat: stop.lat, lng: stop.lng }) < 40))
        .sort((a, b) => (b.visit_date ?? '').localeCompare(a.visit_date ?? ''))[0]
      if (stay) return pointOf(stay, placeName(stay))
      if (stop?.lat != null && stop.lng != null) return { lat: stop.lat, lng: stop.lng, name: stop.stay_name ?? stop.name }
      return null
    },
    [tripPlaces, hub.stops],
  )
  const stop = stopOnDay(day, hub.stops)
  const home = useMemo(() => homeFor(day), [homeFor, day])

  // ---- ma position : rapide puis precise, suivie tant que la page est ouverte
  const [origin, setOrigin] = useState<Origin | null>(null)
  const [geoError, setGeoError] = useState<GeoError | null>(null)
  const [locating, setLocating] = useState(false)
  const originRef = useRef<Origin | null>(null)
  originRef.current = origin
  const locate = useCallback(async () => {
    setLocating(true)
    setGeoError(null)
    try {
      await locateFast((fix) => setOrigin({ lat: fix.lat, lng: fix.lng, name: t('swipe.here'), accuracy: Math.round(fix.accuracy), gps: true }))
    } catch (err) {
      setGeoError(err instanceof GeoError ? err : new GeoError('geo.unavailable'))
    } finally {
      setLocating(false)
    }
  }, [t])
  useEffect(() => {
    // Aujourd'hui : on cherche tout de suite. Un autre jour : seulement si deja autorise (pas d'invite surprise)
    if (isToday) void locate()
    else void geoPermission().then((s) => {
      if (s === 'granted') void locate()
    })
  }, [isToday, locate])
  const gpsOn = origin?.gps === true
  // On ecoute le GPS une fois la position trouvee, et aussi apres un delai depasse
  // (GPS lent au demarrage) : la premiere position qui arrive remplace l'hotel toute seule.
  const watchOn = gpsOn || (geoError != null && geoError.key !== 'geo.denied')
  useEffect(() => {
    if (!watchOn || !('geolocation' in navigator)) return
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        const o = originRef.current
        const fix = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy) }
        // On ne bouge le point de depart (et donc les cartes) que si l'on s'est vraiment deplace
        if (!o || !o.gps || haversineKm(o, fix) > 0.25 || (o.accuracy != null && o.accuracy > 100 && fix.accuracy < o.accuracy / 2)) {
          setOrigin({ ...fix, name: t('swipe.here'), gps: true })
          setGeoError(null)
        }
      },
      () => undefined,
      { enableHighAccuracy: true, maximumAge: 30_000, timeout: 60_000 },
    )
    return () => navigator.geolocation.clearWatch(id)
  }, [watchOn, t])
  const start: Origin | null = origin ?? (home && (!isToday || geoError) ? { ...home, gps: false } : null)

  // ---- la journee telle qu'elle est dans le programme
  const items = useMemo(() => timedOf(tripPlaces, day, isStay), [tripPlaces, day])
  const untimed = tripPlaces.filter((p) => p.visit_date === day && !p.plan_time && !isStay(p))
  /**
   * Premier moment libre de la journee : on part de maintenant (ou 9:00) et
   * de ma position (ou l'hebergement), on saute ce qui est deja prevu tant
   * qu'il n'y a pas au moins GAP minutes de libre avant l'activite suivante.
   * Les cartes proposent de remplir ce trou ; `index` = place dans la liste.
   */
  const chainOf = (d: string, list: Item[]) => {
    const dIsToday = d === today
    let pos: RoutePoint | null = dIsToday ? start : (homeFor(d) ?? start)
    let time = dIsToday ? now : DAY_FROM
    let from: Item | null = null
    for (let i = 0; i < list.length; i++) {
      const it = list[i]
      if (it.end <= time) continue // deja fini
      if (it.start - time >= GAP) return { index: i, pos, time, from }
      pos = pointOf(it.p, placeName(it.p))
      time = Math.max(time, it.end)
      from = it
    }
    return { index: list.length, pos, time, from }
  }
  const chain = chainOf(day, items)
  const anchor = chain.from
  const here: RoutePoint | null = chain.pos
  const cursor = chain.time

  // ---- les cartes : lieux du voyage pas encore places, du plus proche au plus loin
  const deck = useMemo(() => {
    if (!here) return []
    const out: { p: Place; km: number }[] = []
    for (const p of tripPlaces) {
      if (isStay(p) || p.status !== 'wishlist' || p.visit_date || sess.skipped.includes(p.id) || p.id === placing?.id) continue
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng) || (p.lat === 0 && p.lng === 0)) continue
      if (family !== 'all' && familyOf(p) !== family) continue
      const km = haversineKm(here, p)
      if (km <= RADIUS_KM[mode] * wide) out.push({ p, km })
    }
    // Ouvert a l'arrivee d'abord, puis ce qui demande d'attendre plus de 45 min, puis ce qui sera ferme
    const rank = (p: Place) => {
      const tm = timing(p, cursor + legs.get(here, pointOf(p)).minutes)
      return tm.closed ? 2 : tm.wait > 45 ? 1 : 0
    }
    return out
      .map((x) => ({ ...x, r: rank(x.p) }))
      .sort((a, b) => a.r - b.r || a.km - b.km)
      .slice(0, 30)
  }, [tripPlaces, here?.lat, here?.lng, mode, wide, family, sess.skipped, placing?.id, cursor]) // eslint-disable-line react-hooks/exhaustive-deps

  // Vrais trajets pour les 3 premieres cartes, et retour a l'hebergement
  const deckKey = deck.slice(0, 3).map((x) => x.p.id).join(',')
  useEffect(() => {
    if (!here) return
    legs.need(deck.slice(0, 3).flatMap(({ p }) => [[here, pointOf(p)] as [RoutePoint, RoutePoint], ...(home ? [[pointOf(p), home] as [RoutePoint, RoutePoint]] : [])]))
  }, [deckKey, here?.lat, here?.lng, mode]) // eslint-disable-line react-hooks/exhaustive-deps

  // Photos : un lieu sans aucune photo en recoit une (Wikipedia), enregistree pour toujours
  const looked = useRef(new Set<string>())
  const [searching, setSearching] = useState<string[]>([])
  useEffect(() => {
    for (const { p } of deck.slice(0, 5)) {
      if (photosOf(p).length || p.image_url === '' || looked.current.has(p.id)) continue
      looked.current.add(p.id)
      setSearching((s) => [...s, p.id])
      void findPlaceImage(p.name, p.city, p.country)
        .then((url) => edit(p.id, { image_url: url }))
        .catch(() => undefined)
        .finally(() => setSearching((s) => s.filter((x) => x !== p.id)))
    }
  }, [deckKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const travelTo = (p: Place) => (here ? legs.get(here, pointOf(p)) : null)
  const backHome = (p: Place) => (home ? legs.get(pointOf(p), home).minutes : 0)
  // « Retour vers 01:00 » = la nuit suivante
  const endMin = (() => {
    const e = Number(endTime.slice(0, 2)) * 60 + Number(endTime.slice(3, 5))
    return e <= 5 * 60 ? e + 24 * 60 : e
  })()

  // ---- ou placer le lieu choisi : les creneaux de la journee
  const slotsFor = (p: Place) => (d: string, minutes: number): Slot[] => {
    const list = timedOf(tripPlaces, d, isStay, p.id)
    const dIsToday = d === today
    const base: RoutePoint | null = dIsToday ? (start ?? homeFor(d)) : (homeFor(d) ?? start)
    const baseName = dIsToday && origin?.gps ? t('swipe.here') : (base?.name ?? '')
    const target = pointOf(p)
    const gap = chainOf(d, list).index
    const out: Slot[] = []
    for (let i = 0; i <= list.length; i++) {
      const prev: Item | undefined = list[i - 1]
      const next: Item | undefined = list[i]
      if (dIsToday && next && next.start < now) continue // creneau deja passe
      const prevDone = prev && dIsToday && prev.end <= now
      const from = prev && !prevDone ? pointOf(prev.p, placeName(prev.p)) : base
      const t0 = Math.max(prev ? prev.end : dIsToday ? now : DAY_FROM, dIsToday ? now : 0)
      const leg = from ? legs.get(from, target) : { minutes: 0, approx: true }
      const tm = timing(p, t0 + leg.minutes, minutes)
      const label = !prev || prevDone ? (next ? t('swipe.before', { name: placeName(next.p) }) : t('swipe.inDay')) : next ? t('swipe.between', { a: placeName(prev.p), b: placeName(next.p) }) : t('swipe.after', { name: placeName(prev.p) })
      out.push({
        ...tm,
        key: `slot-${i}`,
        gap: i === gap,
        label,
        travel: leg.minutes,
        approx: leg.approx,
        from: from === base ? baseName : (from?.name ?? ''),
        shifts: cascade(list.slice(i), target, tm.leave, legs),
        clash: null,
        tooLate: tm.leave > 24 * 60,
        pairs: [...(from ? [[from, target] as [RoutePoint, RoutePoint]] : []), ...(next ? [[target, pointOf(next.p)] as [RoutePoint, RoutePoint]] : [])],
      })
    }
    return out
  }
  const atTime = (p: Place) => (d: string, time: number, minutes: number): Slot => {
    const list = timedOf(tripPlaces, d, isStay, p.id)
    const target = pointOf(p)
    const i = list.findIndex((it) => it.start >= time)
    const after = i === -1 ? [] : list.slice(i)
    const prev = (i === -1 ? list : list.slice(0, i)).at(-1)
    const base = d === today ? (start ?? homeFor(d)) : (homeFor(d) ?? start)
    const from = prev ? pointOf(prev.p, placeName(prev.p)) : base
    const leg = from ? legs.get(from, target) : { minutes: 0, approx: true }
    const tm: Timing = { arrive: time, leave: time + minutes, wait: 0, closed: false, short: false, close: null }
    const o = timing(p, time, minutes)
    return {
      ...tm,
      closed: o.closed,
      short: o.short,
      close: o.close,
      key: 'time',
      gap: false,
      label: t('swipe.atTime'),
      travel: leg.minutes,
      approx: leg.approx,
      from: from === base && d === today && origin?.gps ? t('swipe.here') : (from?.name ?? ''),
      shifts: cascade(after, target, time + minutes, legs),
      clash: prev && prev.end + leg.minutes > time ? placeName(prev.p) : null,
      tooLate: time + minutes > 24 * 60,
      pairs: [...(from ? [[from, target] as [RoutePoint, RoutePoint]] : []), ...(after[0] ? [[target, pointOf(after[0].p)] as [RoutePoint, RoutePoint]] : [])],
    }
  }

  const beforeOf = (x: Place): Before => ({ id: x.id, visit_date: x.visit_date, plan_time: x.plan_time ?? null, plan_minutes: x.plan_minutes ?? null })
  async function confirmPlace(p: Place, d: string, slot: Slot, minutes: number, shift: boolean) {
    setPlacing(null)
    setBusy(true)
    const edits: Before[] = [beforeOf(p)]
    try {
      await edit(p.id, { visit_date: d, plan_time: toHHMM(slot.arrive), plan_minutes: minutes })
      if (shift)
        for (const s of slot.shifts) {
          const x = tripPlaces.find((q) => q.id === s.id)
          if (!x) continue
          edits.push(beforeOf(x))
          await edit(x.id, { plan_time: toHHMM(s.to) })
        }
      update((s) => ({ ...s, history: [...s.history, { kind: 'pick', id: p.id, edits }], added: [...s.added, p.id] }))
      navigator.vibrate?.(12)
    } finally {
      setBusy(false)
    }
  }
  async function undo() {
    const last = sess.history.at(-1)
    if (!last || busy) return
    if (last.kind !== 'skip') {
      setBusy(true)
      try {
        for (const b of [...last.edits].reverse()) await edit(b.id, { visit_date: b.visit_date, plan_time: b.plan_time, plan_minutes: b.plan_minutes })
      } finally {
        setBusy(false)
      }
    }
    update((s) => ({
      skipped: last.kind === 'skip' ? s.skipped.filter((x) => x !== last.id) : s.skipped,
      added: last.kind === 'pick' ? s.added.filter((x) => x !== last.id) : s.added,
      history: s.history.slice(0, -1),
    }))
  }

  /** Changements faits dans « Ma journee » (echange, heure, decalage) : annulables avec ↩. */
  async function applyEdits(changes: { id: string; plan_time: string }[]) {
    if (!changes.length || busy) return
    setBusy(true)
    const edits: Before[] = []
    try {
      for (const c of changes) {
        const x = tripPlaces.find((q) => q.id === c.id)
        if (!x || x.plan_time === c.plan_time) continue
        edits.push(beforeOf(x))
        await edit(x.id, { plan_time: c.plan_time })
      }
    } finally {
      setBusy(false)
    }
    if (edits.length) update((s) => ({ ...s, history: [...s.history, { kind: 'edit', id: edits[0].id, edits }] }))
  }
  async function swapDay(a: string, b: string) {
    const A = tripPlaces.find((x) => x.id === a)
    const B = tripPlaces.find((x) => x.id === b)
    if (!A || !B) return
    if (!A.plan_time || !B.plan_time) {
      // Une activite sans heure prend celle de l'autre
      const time = A.plan_time ?? B.plan_time
      if (time) await applyEdits([{ id: A.plan_time ? b : a, plan_time: time }])
      return
    }
    await applyEdits(swapPlan(items, a, b, legs).map((x) => ({ id: x.id, plan_time: toHHMM(x.start) })))
  }
  const [sheetId, setSheetId] = useState<string | null>(null)

  // ---- geste de balayage sur la carte du dessus
  const [drag, setDrag] = useState<{ x0: number; y0: number; dx: number; dy: number } | null>(null)
  const [leaving, setLeaving] = useState<{ id: string; dir: 1 | -1 } | null>(null)
  const top = deck[0]?.p
  function decide(dir: 1 | -1, p: Place | undefined = top) {
    if (!p || leaving || busy || placing) return
    setLeaving({ id: p.id, dir })
    setDrag(null)
    window.setTimeout(() => {
      setLeaving(null)
      if (dir === 1) setPlacing(p)
      else update((s) => ({ ...s, skipped: [...s.skipped, p.id], history: [...s.history, { kind: 'skip', id: p.id }] }))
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
      if (infoId || placing || sheetId) return
      if (e.key === 'ArrowRight') decide(1)
      if (e.key === 'ArrowLeft') decide(-1)
      if (e.key === 'Escape') onBack()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  const facts = (p: Place, km: number) => {
    const tr = travelTo(p)
    const tm = timing(p, cursor + (tr?.minutes ?? 0))
    return {
      icon: MODES.find((m) => m[0] === mode)?.[1] ?? '',
      travel: tr?.minutes ?? null,
      approx: tr?.approx ?? true,
      km: tr?.km ?? km,
      from: here?.name ?? '',
      tm,
      late: tm.leave + backHome(p) > endMin,
      endTime,
    }
  }

  // ---- ma journee : programme du jour avec les trajets, puis le retour
  const lastItem = items.reduce<Item | undefined>((m, it) => (!m || it.end >= m.end ? it : m), undefined)
  const homeAt = lastItem && home ? lastItem.end + legs.get(pointOf(lastItem.p), home).minutes : null
  useEffect(() => {
    if (!showDay) return
    const pts = items.map((it) => pointOf(it.p))
    legs.need([...pts.slice(1).map((b, i) => [pts[i], b] as [RoutePoint, RoutePoint]), ...(lastItem && home ? [[pointOf(lastItem.p), home] as [RoutePoint, RoutePoint]] : [])])
  }, [showDay, items, home, mode]) // eslint-disable-line react-hooks/exhaustive-deps

  const dx = drag?.dx ?? 0
  const di = days.indexOf(day)
  const info = infoId ? tripPlaces.find((p) => p.id === infoId) : null
  const denied = geoError?.key === 'geo.denied'

  return (
    <div className="fixed inset-0 z-[1200] flex flex-col bg-bg">
      {/* En-tete */}
      <div className="border-b border-line bg-surface-solid px-4 pb-2.5 pt-[calc(0.6rem+env(safe-area-inset-top))]">
        <div className="flex items-center gap-2">
          <button onClick={onBack} className="btn btn-icon btn-quiet shrink-0" aria-label={t('common.back')}>
            ←
          </button>
          <div className="min-w-0 flex-1 text-center">
            <p className="truncate text-[12px] font-bold text-text-muted">
              🔥 {isToday ? t('swipe.today') : t('swipe.title')} · {stop?.name ?? trip.title}
            </p>
            <div className="flex items-center justify-center gap-1">
              <button onClick={() => di > 0 && onDay(days[di - 1])} disabled={di <= 0} className="btn btn-icon btn-quiet btn-xs disabled:opacity-25" aria-label={t('swipe.prevDay')}>
                ‹
              </button>
              <p className="min-w-0 truncate text-[15px] font-extrabold first-letter:uppercase">
                {shortDate(day, locale, true)}
              </p>
              <button onClick={() => di < days.length - 1 && onDay(days[di + 1])} disabled={di === -1 || di >= days.length - 1} className="btn btn-icon btn-quiet btn-xs disabled:opacity-25" aria-label={t('swipe.nextDay')}>
                ›
              </button>
            </div>
          </div>
          <label className="shrink-0 text-right">
            <span className="block text-[10.5px] font-semibold text-text-muted">{t('swipe.backBy')}</span>
            <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className="num w-[6.2rem] rounded-xl bg-[var(--halo)] px-1.5 py-1 text-center text-[14px] font-extrabold text-accent" />
          </label>
        </div>

        <div className="mt-2 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label={t('route.mode')}>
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

        {/* Position et point de depart des propositions */}
        <div className="mt-2 flex items-center gap-2 text-[12px]">
          <span className="min-w-0 flex-1 truncate">
            {locating && !origin ? (
              <span className="text-text-muted">
                <span className="ai-spin inline-block">📍</span> {t('swipe.locating')}
              </span>
            ) : origin?.gps ? (
              <span className="font-semibold text-[#3f9b6b]">📍 {t('swipe.located', { m: origin.accuracy ?? 0 })}</span>
            ) : geoError ? (
              <span className="font-semibold text-[#c2452d]">⚠️ {t(geoError.key)}</span>
            ) : start ? (
              <span className="text-text-muted">🏨 {t('swipe.fromHome', { name: start.name })}</span>
            ) : null}
          </span>
          {!locating && (
            <button onClick={() => void locate()} className="btn btn-xs shrink-0">
              📍 {origin?.gps ? t('swipe.relocate') : t('swipe.useGps')}
            </button>
          )}
        </div>
        {anchor && <p className="num mt-1 truncate text-[12px] text-text-muted">🗓️ {t('swipe.afterAnchor', { name: placeName(anchor.p), time: toHHMM(cursor) })}</p>}
        {denied && <p className="mt-1.5 rounded-xl bg-[#c2452d]/10 px-2.5 py-1.5 text-[11.5px] font-semibold leading-snug text-[#c2452d]">{t(isApp() ? 'swipe.deniedApp' : 'swipe.deniedWeb')}</p>}
      </div>

      {/* Pile de cartes (cachee quand « Ma journee » est ouverte en grand) */}
      <div className={`relative min-h-0 flex-1 overflow-hidden px-4 pt-3 ${showDay ? 'hidden' : ''}`}>
        {!here ? (
          <Empty icon="📍" text={locating ? t('swipe.locating') : geoError ? t(geoError.key) : t('swipe.needGps')}>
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
              {sess.skipped.length > 0 && (
                <button onClick={() => update((s) => ({ ...s, skipped: [], history: s.history.filter((h) => h.kind === 'pick') }))} className="btn">
                  🔁 {t('swipe.again', { n: sess.skipped.length })}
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
                const f = facts(p, km)
                const isTop = i === 0
                const out = leaving?.id === p.id ? leaving.dir : 0
                const x = out ? out * 520 : isTop ? dx : 0
                const style: React.CSSProperties = isTop
                  ? {
                      transform: `translate(${x}px, ${!out ? (drag?.dy ?? 0) * 0.25 : 0}px) rotate(${x / 18}deg)`,
                      transition: drag ? 'none' : 'transform .26s cubic-bezier(.22,1,.36,1)',
                      zIndex: 3,
                    }
                  : { transform: `translateY(${i * 10}px) scale(${1 - i * 0.04})`, transition: 'transform .3s', zIndex: 3 - i, opacity: i === 2 ? 0.6 : 1 }
                return (
                  <SwipeCard
                    key={p.id}
                    p={p}
                    f={f}
                    searching={searching.includes(p.id)}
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
      {here && deck.length > 0 && !showDay && (
        <div className="flex items-center justify-center gap-4 py-3">
          <RoundBtn label={t('swipe.undo')} onClick={() => void undo()} disabled={!sess.history.length || busy} small>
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
      <div className={`border-t border-line bg-surface-solid px-4 pb-[calc(0.7rem+env(safe-area-inset-bottom))] pt-2.5 ${showDay ? 'flex min-h-0 flex-1 flex-col' : ''}`}>
        <div className="flex items-center gap-2">
          <button onClick={() => setShowDay((v) => !v)} className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={showDay}>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-extrabold">🗓️ {t('swipe.myDay', { n: items.length + untimed.length })}</span>
              <span className={`num block truncate text-[12px] ${homeAt != null && homeAt > endMin ? 'font-bold text-[#c2452d]' : 'text-text-muted'}`}>
                {homeAt != null && home ? t('swipe.homeAt', { time: toHHMM(homeAt), name: home.name }) : t('swipe.startAt', { time: toHHMM(cursor) })}
              </span>
            </span>
            <span className="shrink-0 text-[12.5px] font-bold text-text-muted">{showDay ? `▼ ${t('swipe.cards')}` : '▲'}</span>
          </button>
          {showDay && (
            <button onClick={() => void undo()} disabled={!sess.history.length || busy} aria-label={t('swipe.undo')} title={t('swipe.undo')} className="btn btn-icon btn-xs shrink-0 disabled:opacity-30">
              ↩
            </button>
          )}
        </div>
        {showDay && (
          <div className="mt-2 min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain pb-1 text-[13px]">
            <DayList
              compact
              items={[...items.map((it) => it.p), ...untimed]}
              issues={issuesOf(items, legs, fmtMinutes, toHHMM)}
              travel={Object.fromEntries(
                items.slice(1).map((it, i) => {
                  const l = legs.get(pointOf(items[i].p), pointOf(it.p))
                  return [it.p.id, `${MODES.find((m) => m[0] === mode)?.[1]} ${l.approx ? '~' : ''}${fmtMinutes(l.minutes)}`]
                }),
              )}
              fresh={sess.added}
              onOpen={setSheetId}
              onSwap={(a, b) => void swapDay(a, b)}
              onTime={(p, time) => void applyEdits([{ id: p.id, plan_time: time }])}
              onFix={() => void applyEdits(pushOverlaps(items, legs).map((x) => ({ id: x.id, plan_time: toHHMM(x.start) })))}
            />
            {lastItem && home && homeAt != null && (
              <div className={`num flex gap-2 pl-3 ${homeAt > endMin ? 'font-bold text-[#c2452d]' : 'text-text-muted'}`}>
                <span>
                  {MODES.find((m) => m[0] === mode)?.[1]} {fmtMinutes(homeAt - lastItem.end)} · {toHHMM(homeAt)} 🏨 {home.name}
                </span>
              </div>
            )}
            {!items.length && !untimed.length && <p className="text-text-muted">{t('swipe.emptyDay')}</p>}
          </div>
        )}
        {(sess.added.length > 0 || showDay) && (
          <button onClick={onSeeDay} className="btn btn-accent mt-2.5 w-full">
            🗓️ {sess.added.length ? t('swipe.done', { n: sess.added.length }) : t('swipe.seeDay')}
          </button>
        )}
      </div>

      {info && (
        <SwipeInfo
          place={info}
          facts={facts(info, here ? haversineKm(here, info) : 0)}
          onClose={() => setInfoId(null)}
          onPass={() => {
            setInfoId(null)
            decide(-1, info)
          }}
          onGo={() => {
            setInfoId(null)
            decide(1, info)
          }}
        />
      )}
      {sheetId && <PlaceSheet placeId={sheetId} onClose={() => setSheetId(null)} />}
      {placing && (
        <SwipePlace
          place={placing}
          days={days.length ? days : [day]}
          day={day}
          minutes={durationOf(placing)}
          slotsFor={slotsFor(placing)}
          atTime={atTime(placing)}
          need={legs.need}
          onConfirm={(d, slot, minutes, shift) => void confirmPlace(placing, d, slot, minutes, shift)}
          onCancel={() => setPlacing(null)}
        />
      )}
    </div>
  )
}

function SwipeCard({
  p,
  f,
  searching,
  style,
  like,
  nope,
  handlers,
}: {
  p: Place
  f: { icon: string; travel: number | null; approx: boolean; km: number; from: string; tm: Timing; late: boolean; endTime: string }
  searching: boolean
  style: React.CSSProperties
  like: number
  nope: number
  handlers?: Pick<React.HTMLAttributes<HTMLDivElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'>
}) {
  const { t } = useI18n()
  const photos = photosOf(p)
  const [broken, setBroken] = useState<string[]>([])
  const img = photos.find((u) => !broken.includes(u))
  const d = pickDetails(p.details)
  const fam = familyOf(p)
  const famLabel = FAMILIES.find((x) => x.id === fam)?.label
  const { tm } = f
  return (
    <div
      {...handlers}
      style={style}
      className={`absolute inset-x-0 top-0 bottom-2 flex touch-none select-none flex-col overflow-hidden rounded-[28px] border border-line bg-surface-solid shadow-[var(--shadow-lg)] ${handlers ? 'cursor-grab active:cursor-grabbing' : ''}`}
    >
      <div className="relative min-h-0 flex-1 bg-surface-2">
        {img ? (
          <img src={img} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setBroken((b) => [...b, img])} className="pointer-events-none h-full w-full object-cover" />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-[5rem]">
            {emojiOf(fam)}
            {searching && <span className="text-[12px] font-semibold text-text-muted">📷 {t('swipe.findingPhoto')}</span>}
          </div>
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-transparent" />
        <span className="absolute left-3 top-3 rounded-full bg-black/45 px-2.5 py-1 text-[12px] font-bold text-white backdrop-blur">
          {emojiOf(fam)} {famLabel ? t(famLabel) : ''}
        </span>
        <span className="num absolute right-3 top-3 rounded-full bg-black/45 px-2.5 py-1 text-[12px] font-bold text-white backdrop-blur">
          {fmtNum(f.km, f.km < 10 ? 1 : 0)} km
        </span>
        {photos.length > 1 && (
          <span className="num absolute right-3 top-11 rounded-full bg-black/45 px-2.5 py-1 text-[12px] font-bold text-white backdrop-blur">📷 {photos.length}</span>
        )}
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
        <p className="num truncate font-bold">
          {f.icon} {f.travel != null ? `${f.approx ? '~' : ''}${fmtMinutes(f.travel)}` : '…'}
          <span className="font-semibold text-text-muted"> {t('swipe.fromPlace', { name: f.from })}</span>
        </p>
        <div className="num flex flex-wrap gap-x-3 gap-y-1 font-bold">
          <span>⏱ {fmtMinutes(tm.leave - tm.arrive)}</span>
          <span className="text-accent">
            🕐 {toHHMM(tm.arrive)} → {toHHMM(tm.leave)}
          </span>
        </div>
        {(d?.hours || d?.price) && (
          <p className="line-clamp-1 text-[12px] text-text-muted">
            {d?.hours ? `🕰️ ${d.hours}` : ''}
            {d?.hours && d?.price ? ' · ' : ''}
            {d?.price ? `💶 ${d.price}` : ''}
          </p>
        )}
        {tm.wait > 0 && <p className="text-[12px] font-semibold text-text-soft">⏳ {t('swipe.wait', { time: toHHMM(tm.arrive), n: fmtMinutes(tm.wait) })}</p>}
        {tm.closed && <p className="text-[12px] font-bold text-[#c2452d]">🔒 {t('swipe.closed', { time: toHHMM(tm.close ?? 0) })}</p>}
        {tm.short && <p className="text-[12px] font-bold text-[#c98a00]">⏳ {t('swipe.short', { time: toHHMM(tm.close ?? 0) })}</p>}
        {f.late && <p className="text-[12px] font-bold text-[#c2452d]">⚠️ {t('swipe.late', { time: f.endTime })}</p>}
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
