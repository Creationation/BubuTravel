import { haversineKm } from './stats'
import type { TrackPoint } from './types'

export type RoutePoint = { lat: number; lng: number; name: string }
export type Mode = 'car' | 'foot' | 'bike'
export type Computed = { points: TrackPoint[]; km: number; minutes: number; approx: boolean }

const PROFILE: Record<Mode, string> = { car: 'routed-car', foot: 'routed-foot', bike: 'routed-bike' }
export const SPEED_KMH: Record<Mode, number> = { car: 38, foot: 4.8, bike: 15 }

/** Itineraire routier (OpenStreetMap). Si le service ne repond pas : ligne droite. */
export async function computeRoute(a: RoutePoint, b: RoutePoint, mode: Mode, signal?: AbortSignal): Promise<Computed> {
  try {
    const url = `https://routing.openstreetmap.de/${PROFILE[mode]}/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson`
    const res = await fetch(url, { signal })
    if (!res.ok) throw new Error(String(res.status))
    const data = (await res.json()) as { routes?: { distance: number; duration: number; geometry: { coordinates: [number, number][] } }[] }
    const r = data.routes?.[0]
    if (!r) throw new Error('no route')
    return {
      points: r.geometry.coordinates.map(([lng, lat], i) => ({ t: i, lat, lng })),
      km: r.distance / 1000,
      minutes: Math.round(r.duration / 60),
      approx: false,
    }
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
    return straightLine(a, b, mode)
  }
}

/** Estimation immediate, sans reseau : distance a vol d'oiseau x 1,3. */
export function straightLine(a: { lat: number; lng: number }, b: { lat: number; lng: number }, mode: Mode): Computed {
  const km = haversineKm(a, b)
  return {
    points: [{ t: 0, lat: a.lat, lng: a.lng }, { t: 1, lat: b.lat, lng: b.lng }],
    km,
    minutes: Math.max(1, Math.round(((km * 1.3) / SPEED_KMH[mode]) * 60)),
    approx: true,
  }
}

/**
 * Temps de trajet a prevoir dans une journee : le calcul routier ne connait
 * ni les bouchons ni l'attente d'un Grab, on ajoute donc une marge (voiture :
 * +30 % et 5 min d'attente ; a pied et a velo : arrondi a la minute).
 */
export function plannedMinutes(c: Computed, mode: Mode): number {
  if (mode === 'car') return Math.round(c.minutes * 1.3) + 5
  return Math.max(1, Math.round(c.minutes))
}

/**
 * Le serveur public d'itineraires refuse les rafales (erreur 429) : deux
 * calculs a la fois au plus, espaces de 250 ms.
 */
let running = 0
const waiting: (() => void)[] = []
async function slot<T>(job: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((r) => waiting.push(r))
  running += 1
  try {
    return await job()
  } finally {
    window.setTimeout(() => {
      running -= 1
      waiting.shift()?.()
    }, 250)
  }
}

/**
 * Calcul routier mis en cache le temps de la session (meme depart, meme
 * arrivee, meme mode). Une estimation de secours (serveur injoignable) est
 * oubliee au bout d'une minute pour retenter le vrai trajet.
 */
const cache = new Map<string, Promise<Computed>>()
export function routeCached(a: RoutePoint, b: RoutePoint, mode: Mode): Promise<Computed> {
  const key = `${a.lat.toFixed(4)},${a.lng.toFixed(4)}>${b.lat.toFixed(4)},${b.lng.toFixed(4)}:${mode}`
  let p = cache.get(key)
  if (!p) {
    p = slot(() => computeRoute(a, b, mode))
      .catch(() => straightLine(a, b, mode))
      .then((r) => {
        if (r.approx) window.setTimeout(() => cache.delete(key), 60_000)
        return r
      })
    cache.set(key, p)
  }
  return p
}
