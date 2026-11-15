import { memo, useMemo } from 'react'
import { Marker, Tooltip } from 'react-leaflet'
import L from 'leaflet'
import type { Place, TravelEvent } from '../lib/types'
import type { MapFilter } from './MapFilters'
import { formatEventDate, nextOccurrence } from '../lib/events'
import { countryName, sameCountryName } from '../lib/countryName'
import { placeName } from '../lib/discover'
import { useTx } from '../context/TranslationContext'
import { useI18n } from '../i18n/I18nContext'

/**
 * Les evenements (concert, marche, festival...) poses sur la carte, avec leur
 * propre marqueur 🎟️, a cote des lieux. Ils suivent les memes filtres que les
 * lieux : pays, voyage, recherche, et « a voir » (a venir) / « visites »
 * (passes). Un evenement sans position (ni lieu, ni coordonnees) n'apparait pas.
 */

/** Icone fixe (jamais modifiee apres creation, voir mapIcon.ts). */
const eventIcon = L.divIcon({
  className: 'bubu-event-pin',
  html: `<span style="display:flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:999px;background:var(--surface-solid, #fff);border:2px solid var(--accent, #ff7f57);box-shadow:0 2px 6px rgba(0,0,0,.25);font-size:16px;line-height:1">🎟️</span>`,
  iconSize: [30, 30],
  iconAnchor: [15, 15],
  tooltipAnchor: [0, -16],
})

export type MapEvent = { event: TravelEvent; lat: number; lng: number; country: string; place: Place | null; when: Date | null }

/** Position et pays de chaque evenement : ceux de son lieu, sinon les siens. */
export function mapEvents(events: TravelEvent[], places: Place[], filter: MapFilter, now = new Date()): MapEvent[] {
  const byId = new Map(places.map((p) => [p.id, p]))
  const q = filter.query.trim().toLowerCase()
  const out: MapEvent[] = []
  for (const e of events) {
    const place = e.place_id ? byId.get(e.place_id) ?? null : null
    const lat = place?.lat ?? e.lat
    const lng = place?.lng ?? e.lng
    if (lat == null || lng == null) continue
    const country = place?.country ?? ''
    const when = nextOccurrence(e, now)
    // « Visites » = evenements passes ; « A voir » = a venir ; « Tous » = a venir
    if (filter.status === 'visited' ? when !== null : when === null) continue
    if (filter.country && !sameCountryName(country, filter.country)) continue
    if (filter.tripId && (e.trip_id ?? place?.trip_id) !== filter.tripId) continue
    if (filter.categoryId && e.category_id !== filter.categoryId) continue
    if (q && !`${e.title} ${e.kind ?? ''} ${e.venue ?? ''} ${place ? placeName(place) : ''} ${countryName(country)}`.toLowerCase().includes(q)) continue
    out.push({ event: e, lat, lng, country, place, when })
  }
  return out
}

function EventsLayerInner({ items, onOpen }: { items: MapEvent[]; onOpen: (item: MapEvent) => void }) {
  const tx = useTx()
  const { locale } = useI18n()
  return (
    <>
      {items.map((it) => (
        <Marker key={`ev-${it.event.id}`} position={[it.lat, it.lng]} icon={eventIcon} zIndexOffset={400} eventHandlers={{ click: () => onOpen(it) }}>
          <Tooltip direction="top" opacity={1}>
            <span>
              <strong>{tx(it.event.title)}</strong>
              <br />
              <span style={{ opacity: 0.75 }}>
                {formatEventDate(it.event, locale, it.when)}
                {it.place ? ` · ${placeName(it.place)}` : it.event.venue ? ` · ${it.event.venue}` : ''}
                {it.country ? `, ${countryName(it.country)}` : ''}
              </span>
            </span>
          </Tooltip>
        </Marker>
      ))}
    </>
  )
}

const EventsLayer = memo(EventsLayerInner)
export default EventsLayer

// Petit utilitaire pour MapPage : memoiser sans recalculer a chaque rendu
// eslint-disable-next-line react-refresh/only-export-components
export function useMapEvents(events: TravelEvent[], places: Place[], filter: MapFilter): MapEvent[] {
  return useMemo(() => mapEvents(events, places, filter), [events, places, filter])
}
