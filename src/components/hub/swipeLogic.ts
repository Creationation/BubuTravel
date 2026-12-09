import { useCallback, useEffect, useRef, useState } from 'react'
import { pickDetails } from '../../lib/discover'
import { plannedMinutes, routeCached, straightLine, type Computed, type Mode, type RoutePoint } from '../../lib/routing'
import { durationOf, toMinutes } from '../../lib/schedule'
import type { Place } from '../../lib/types'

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

export type Timing = { arrive: number; leave: number; wait: number; closed: boolean; short: boolean; close: number | null }

/** Heure d'arrivee reelle (on attend l'ouverture) et etat d'ouverture pendant la visite. */
export function timing(p: Place, reach: number, minutes = durationOf(p)): Timing {
  const o = openingOf(p)
  const arrive = o && reach < o.open ? o.open : reach
  const leave = arrive + minutes
  const closed = o ? arrive >= o.close : false
  const short = o ? !closed && leave > o.close : false
  return { arrive, leave, wait: arrive - reach, closed, short, close: o?.close ?? null }
}

/** Une activite deja placee dans la journee, avec ses heures en minutes. */
export type Item = { p: Place; start: number; end: number }

export function timedOf(places: Place[], day: string, isStay: (p: Place) => boolean, exceptId?: string): Item[] {
  return places
    .filter((p) => p.visit_date === day && p.plan_time && !isStay(p) && p.id !== exceptId)
    .map((p) => ({ p, start: toMinutes(p.plan_time!), end: toMinutes(p.plan_time!) + durationOf(p) }))
    .sort((a, b) => a.start - b.start)
}

export const pointOf = (p: Place, name = p.name): RoutePoint => ({ lat: p.lat, lng: p.lng, name })

/**
 * Temps de trajet entre deux points : estimation immediate (ligne droite),
 * remplacee par le vrai trajet routier des qu'il arrive. Marge comprise
 * (voir plannedMinutes).
 */
export function useLegs(mode: Mode) {
  const [cache, setCache] = useState<Record<string, Computed>>({})
  const asked = useRef(new Set<string>())
  const k = (a: RoutePoint, b: RoutePoint) => `${a.lat.toFixed(4)},${a.lng.toFixed(4)}>${b.lat.toFixed(4)},${b.lng.toFixed(4)}:${mode}`
  const get = (a: RoutePoint, b: RoutePoint) => {
    const r = cache[k(a, b)] ?? straightLine(a, b, mode)
    return { minutes: plannedMinutes(r, mode), km: r.km, approx: r.approx }
  }
  const need = useCallback(
    (pairs: [RoutePoint, RoutePoint][]) => {
      for (const [a, b] of pairs) {
        const key = `${a.lat.toFixed(4)},${a.lng.toFixed(4)}>${b.lat.toFixed(4)},${b.lng.toFixed(4)}:${mode}`
        if (asked.current.has(key)) continue
        asked.current.add(key)
        void routeCached(a, b, mode).then((r) => setCache((m) => ({ ...m, [key]: r })))
      }
    },
    [mode],
  )
  return { get, need }
}

export type Legs = ReturnType<typeof useLegs>

export type Shift = { id: string; name: string; from: number; to: number }

/**
 * Pousse la suite de la journee si l'activite inseree la chevauche : chaque
 * activite suivante commence au plus tot a la fin de la precedente + trajet.
 * Celles qui ont deja assez de marge ne bougent pas.
 */
export function cascade(after: Item[], from: RoutePoint, end: number, legs: Legs): Shift[] {
  const out: Shift[] = []
  let point = from
  let prevEnd = end
  for (const it of after) {
    const need = prevEnd + legs.get(point, pointOf(it.p)).minutes
    const start = Math.max(it.start, need)
    if (start !== it.start) out.push({ id: it.p.id, name: it.p.name, from: it.start, to: start })
    prevEnd = start + (it.end - it.start)
    point = pointOf(it.p)
  }
  return out
}

/**
 * Le bouton retour du telephone ferme la couche ouverte (fiche, choix de
 * l'heure) au lieu de quitter la page. Renvoie `close` pour les boutons de
 * l'ecran : `close()` = comme le retour, `close(fn)` = fermer puis faire fn.
 */
export function useBackLayer(onBack: () => void) {
  const cb = useRef(onBack)
  cb.current = onBack
  const closed = useRef(false)
  useEffect(() => {
    closed.current = false
    history.pushState({ ...(history.state ?? {}), swipeLayer: Date.now() }, '')
    const pop = () => {
      if (closed.current) return
      closed.current = true
      cb.current()
    }
    window.addEventListener('popstate', pop)
    return () => {
      window.removeEventListener('popstate', pop)
      if (!closed.current) {
        closed.current = true
        history.back()
      }
    }
  }, [])
  return (then?: () => void) => {
    if (closed.current) return
    closed.current = true
    history.back()
    ;(then ?? cb.current)()
  }
}

/* ------------------------------------------------ la journee : echanges et alertes */

/** Ce qui ne va pas pour une activite a l'heure prevue (cle de traduction + valeurs). */
export type Issue = { key: 'day.issue.overlap' | 'day.issue.travel' | 'day.issue.notOpen' | 'day.issue.closed' | 'day.issue.closesEarly'; vars: Record<string, string | number> }

export function issuesOf(list: Item[], legs: Legs, fmt: (m: number) => string, hhmm: (m: number) => string): Record<string, Issue[]> {
  const out: Record<string, Issue[]> = {}
  list.forEach((it, i) => {
    const mine: Issue[] = []
    const prev = list[i - 1]
    if (prev) {
      const leg = legs.get(pointOf(prev.p), pointOf(it.p)).minutes
      if (it.start < prev.end) mine.push({ key: 'day.issue.overlap', vars: { name: prev.p.name } })
      else if (it.start < prev.end + leg) mine.push({ key: 'day.issue.travel', vars: { n: fmt(leg), name: prev.p.name, m: fmt(prev.end + leg - it.start) } })
    }
    const o = openingOf(it.p)
    if (o) {
      if (it.start >= o.close) mine.push({ key: 'day.issue.closed', vars: { time: hhmm(o.close) } })
      else if (it.start < o.open) mine.push({ key: 'day.issue.notOpen', vars: { time: hhmm(o.open) } })
      else if (it.end > o.close) mine.push({ key: 'day.issue.closesEarly', vars: { time: hhmm(o.close) } })
    }
    if (mine.length) out[it.p.id] = mine
  })
  return out
}

/**
 * Pousse ce qui chevauche ou n'a pas le temps du trajet : chaque activite
 * commence au plus tot a la fin de la precedente + trajet. Rien n'avance,
 * les marges existantes sont gardees. Renvoie les nouvelles heures.
 */
export function pushOverlaps(list: Item[], legs: Legs): { id: string; start: number }[] {
  const out: { id: string; start: number }[] = []
  let prev: Item | null = null
  for (const it of list) {
    let start = it.start
    if (prev) start = Math.max(start, prev.end + legs.get(pointOf(prev.p), pointOf(it.p)).minutes)
    const moved = { ...it, start, end: start + (it.end - it.start) }
    if (start !== it.start) out.push({ id: it.p.id, start })
    prev = moved
  }
  return out
}

/**
 * Echange deux activites : chacune prend le creneau de l'autre, puis ce
 * qui se chevauche (durees differentes, trajet) est pousse plus tard.
 */
export function swapPlan(list: Item[], a: string, b: string, legs: Legs): { id: string; start: number }[] {
  const A = list.find((x) => x.p.id === a)
  const B = list.find((x) => x.p.id === b)
  if (!A || !B) return []
  const swapped = list
    .map((x) => (x === A ? { ...A, start: B.start, end: B.start + (A.end - A.start) } : x === B ? { ...B, start: A.start, end: A.start + (B.end - B.start) } : x))
    .sort((x, y) => x.start - y.start)
  const pushed = new Map(pushOverlaps(swapped, legs).map((x) => [x.id, x.start]))
  const before = new Map(list.map((x) => [x.p.id, x.start]))
  return swapped.map((x) => ({ id: x.p.id, start: pushed.get(x.p.id) ?? x.start })).filter((x) => x.start !== before.get(x.id))
}
