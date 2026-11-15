import { createContext, useContext, useMemo } from 'react'
import type { ReactNode } from 'react'
import { countryKey } from '../lib/worldCountries'
import { sameCountryName } from '../lib/countryName'
import { addDaysIso } from '../lib/tripDates'
import type { TripStop } from '../lib/types'

/**
 * Pays regarde dans un voyage a plusieurs pays (ex. Thailande + Vietnam).
 * `country` = null veut dire « les deux » : rien n'est filtre. Sinon tout ce
 * qui appartient a l'autre pays disparait : lieux, etapes, jours de l'agenda,
 * choses a faire, documents, billets, idees, depenses, souvenirs.
 *
 * Ce qui n'a pas de pays (une note generale, le passeport) reste visible
 * partout ; ce qui a une etape ou une date suit le pays de cette etape ou de
 * ce jour.
 */
type Placeish = { country: string | null; city?: string | null; visit_date?: string | null }

export type Scope = {
  country: string | null
  isIn: (c: string | null | undefined) => boolean
  places: <T extends Placeish>(list: T[]) => T[]
  stops: (list: TripStop[]) => TripStop[]
  /** Le jour (AAAA-MM-JJ) fait-il partie du pays regarde ? */
  onDay: (day: string | null | undefined) => boolean
  /** Choses a faire : pays, sinon etape, sinon date ; les generales restent. */
  todos: <T extends { country: string | null; stop_id: string | null; due_at: string | null }>(list: T[]) => T[]
  /** Documents : etape, sinon date ; le passeport et les generaux restent. */
  docs: <T extends { stop_id: string | null; doc_date: string | null }>(list: T[]) => T[]
  /** Jours couverts par les etapes du pays (null = pas de filtre). */
  days: string[] | null
  range: { from: string; to: string } | null
}

const ALL: Scope = {
  country: null,
  isIn: () => true,
  places: (l) => l,
  stops: (l) => l,
  onDay: () => true,
  todos: (l) => l,
  docs: (l) => l,
  days: null,
  range: null,
}

const Ctx = createContext<Scope>(ALL)

export function TripScopeProvider({ country, stops, children }: { country: string | null; stops: TripStop[]; children: ReactNode }) {
  const value = useMemo<Scope>(() => buildScope(country, stops), [country, stops])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** Le filtre d'un pays, utilisable hors du contexte (TripView prepare le hub). */
// eslint-disable-next-line react-refresh/only-export-components
export function buildScope(country: string | null, stops: TripStop[]): Scope {
  {
    if (!country) return ALL
    const mine = stops.filter((s) => sameCountryName(s.country, country))
    const mineIds = new Set(mine.map((s) => s.id))
    const otherIds = new Set(stops.filter((s) => !mineIds.has(s.id)).map((s) => s.id))
    const cities = new Set(mine.map((s) => countryKey(s.name)))
    const days: string[] = []
    for (const s of mine) {
      if (!s.arrive_date) continue
      for (let d = s.arrive_date, n = 0; d <= (s.leave_date ?? s.arrive_date) && n < 400; d = addDaysIso(d, 1), n++) if (!days.includes(d)) days.push(d)
    }
    days.sort()
    const daySet = new Set(days)
    const onDay = (day: string | null | undefined) => (day ? daySet.has(day.slice(0, 10)) : false)
    const isIn = (c: string | null | undefined) => sameCountryName(c, country)
    return {
      country,
      isIn,
      onDay,
      // Un lieu sans pays (cree vite depuis l'agenda) suit sa ville ou son jour
      places: (l) =>
        l.filter((p) =>
          p.country && p.country.trim()
            ? isIn(p.country)
            : (p.city ? cities.has(countryKey(p.city)) : false) || onDay(p.visit_date),
        ),
      stops: (l) => l.filter((s) => isIn(s.country)),
      todos: (l) =>
        l.filter((t) => {
          if (t.country) return isIn(t.country)
          if (t.stop_id && (mineIds.has(t.stop_id) || otherIds.has(t.stop_id))) return mineIds.has(t.stop_id)
          if (t.due_at && days.length && (onDay(t.due_at) || stops.some((s) => s.arrive_date && t.due_at!.slice(0, 10) >= s.arrive_date && t.due_at!.slice(0, 10) <= (s.leave_date ?? s.arrive_date))))
            return onDay(t.due_at)
          return true
        }),
      docs: (l) =>
        l.filter((d) => {
          if (d.stop_id && (mineIds.has(d.stop_id) || otherIds.has(d.stop_id))) return mineIds.has(d.stop_id)
          return true
        }),
      days,
      range: days.length ? { from: days[0], to: days[days.length - 1] } : null,
    }
  }
}

// eslint-disable-next-line react-refresh/only-export-components
export function useScope(): Scope {
  return useContext(Ctx)
}
