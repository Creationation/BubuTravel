import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { usePlaces } from '../context/PlacesContext'
import { useTracker } from '../context/TrackerContext'
import { reverseGeocode } from '../lib/geocode'
import { GeoError, currentPosition } from '../lib/geolocation'
import type { Place } from '../lib/types'
import { placeName } from '../lib/discover'
import AppShell from '../components/AppShell'
import MapCanvas from '../components/MapCanvas'
import TripStopsLayer, { useCurrentTripStops } from '../components/TripStopsLayer'
import CountriesLayer from '../components/CountriesLayer'
import EventsLayer, { useMapEvents } from '../components/EventsLayer'
import CountryPanel from '../components/CountryPanel'
import type { CountryProps } from '../lib/worldCountries'
import PlaceSidebar from '../components/PlaceSidebar'
import PlaceForm, { emptyDraft } from '../components/PlaceForm'
import type { Draft, GpsInfo } from '../components/PlaceForm'
import TrackRecorder from '../components/TrackRecorder'
import TrackSidebar from '../components/TrackSidebar'
import MapLegend from '../components/MapLegend'
import PlaceChooser from '../components/PlaceChooser'
import MapFilters, { applyFilter, emptyFilter } from '../components/MapFilters'
import type { MapFilter } from '../components/MapFilters'
import { useT } from '../i18n/I18nContext'
import { errorMessage } from '../lib/errors'

type Panel =
  | { kind: 'none' }
  | { kind: 'place'; id: string }
  | { kind: 'new' }
  | { kind: 'track'; id: string }

export default function MapPage() {
  const { places, tracks, events, loading, pushTrack } = usePlaces()
  const navigate = useNavigate()
  // Evenements sur la carte (🎟️), affichables ou non ; memes filtres que les lieux
  const [showEvents, setShowEvents] = useState(true)
  const { recording } = useTracker()
  const [params, setParams] = useSearchParams()
  const [panel, setPanel] = useState<Panel>({ kind: 'none' })
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [gps, setGps] = useState<GpsInfo | null>(null)
  const [picking, setPicking] = useState(false)
  const [focus, setFocus] = useState<[number, number] | null>(null)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)
  const [filter, setFilter] = useState<MapFilter>(emptyFilter)
  /** Lieux superposes sous le dernier clic, a departager. */
  const [choices, setChoices] = useState<string[] | null>(null)
  const t = useT()
  const tripStops = useCurrentTripStops()
  const [country, setCountry] = useState<CountryProps | null>(null)

  const selected = useMemo(
    () => (panel.kind === 'place' ? (places.find((p) => p.id === panel.id) ?? null) : null),
    [panel, places],
  )
  const selectedTrack = useMemo(
    () => (panel.kind === 'track' ? (tracks.find((t) => t.id === panel.id) ?? null) : null),
    [panel, tracks],
  )

  // Arrivee depuis la bucketlist : le formulaire s'ouvre en mode envie
  // Noms de parametres fixes (pas traduits) : les liens marchent dans les deux langues
  const pushed = useRef(false)
  const fromLink = useRef(false)
  useEffect(() => {
    const onPop = () => {
      if (pushed.current) {
        pushed.current = false
        setPanel({ kind: 'none' })
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const wantWish = params.get('envie') ?? params.get('wish')
  useEffect(() => {
    if (!wantWish) return
    setDraft({ ...emptyDraft, status: 'wishlist' })
    setPanel({ kind: 'new' })
    setPicking(true)
    params.delete('envie')
    params.delete('wish')
    setParams(params, { replace: true })
  }, [wantWish, params, setParams])

  // Ouverture directe d'un lieu depuis la timeline du carnet
  const wanted = params.get('lieu') ?? params.get('place')
  useEffect(() => {
    if (!wanted || places.length === 0) return
    const place = places.find((p) => p.id === wanted)
    if (place) {
      setPanel({ kind: 'place', id: place.id })
      setFocus([place.lat, place.lng])
      // Venu d'une autre page : « Retour » y ramene
      fromLink.current = true
    }
    params.delete('lieu')
    params.delete('place')
    setParams(params, { replace: true })
  }, [wanted, places, params, setParams])

  useEffect(() => {
    if (panel.kind === 'place' && !selected) setPanel({ kind: 'none' })
    if (panel.kind === 'track' && !selectedTrack) setPanel({ kind: 'none' })
  }, [panel, selected, selectedTrack])

  const onMapClick = useCallback(async (lat: number, lng: number) => {
    setPicking(false)
    setDraft((prev) => ({ ...prev, lat, lng }))
    const found = await reverseGeocode(lat, lng)
    if (found) {
      setDraft((prev) => ({
        ...prev,
        lat,
        lng,
        name: prev.name || found.name,
        country: prev.country || found.country,
        city: prev.city || found.city,
      }))
    }
  }, [])

  function openNew() {
    setDraft(emptyDraft)
    setGps(null)
    setPanel({ kind: 'new' })
    setPicking(true)
  }

  /**
   * Releve sur place : position du navigateur, geocodage inverse, puis
   * formulaire pre-rempli avec une demande de confirmation de l'adresse.
   * Le GPS d'un telephone se trompe souvent de plusieurs dizaines de metres
   * en ville, il ne faut jamais enregistrer sans faire valider.
   */
  async function scanHere() {
    setScanning(true)
    setScanError(null)
    try {
      const fix = await currentPosition()
      const found = await reverseGeocode(fix.lat, fix.lng)
      const today = new Date()
      const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(
        today.getDate(),
      ).padStart(2, '0')}`

      setDraft({
        ...emptyDraft,
        lat: fix.lat,
        lng: fix.lng,
        name: found?.name ?? '',
        country: found?.country ?? '',
        city: found?.city ?? '',
        visit_date: iso,
      })
      setGps({
        accuracy: fix.accuracy,
        label: found?.label ?? `${fix.lat.toFixed(5)}, ${fix.lng.toFixed(5)}`,
      })
      setPicking(false)
      setPanel({ kind: 'new' })
      setFocus([fix.lat, fix.lng])
    } catch (err) {
      // Une GeoError transporte une cle de traduction, pas un texte
      setScanError(err instanceof GeoError ? t(err.key) : errorMessage(err))
    } finally {
      setScanning(false)
    }
  }

  function closePanel() {
    setPanel({ kind: 'none' })
    setPicking(false)
    setGps(null)
    pushed.current = false
    fromLink.current = false
  }

  /**
   * « Retour » : revient la ou l'on etait. Fiche ouverte depuis une autre
   * page : on y retourne. Ouverte sur la carte : on la ferme. Le bouton
   * retour du telephone fait pareil.
   */
  function back() {
    if (pushed.current || fromLink.current) history.back()
    else closePanel()
  }

  function selectPlace(place: Place) {
    setPicking(false)
    setGps(null)
    if (!pushed.current && !fromLink.current) {
      history.pushState({ bubuPanel: true }, '')
      pushed.current = true
    }
    setPanel({ kind: 'place', id: place.id })
    setFocus([place.lat, place.lng])
  }

  const filtered = useMemo(() => applyFilter(places, filter), [places, filter])

  const points = useMemo(
    () =>
      filtered.map((p) => ({
        id: p.id,
        lat: p.lat,
        lng: p.lng,
        name: placeName(p),
        country: p.country,
        wish: p.status === 'wishlist',
      })),
    [filtered],
  )
  const mapEventList = useMapEvents(events, places, filter)
  const trackLines = useMemo(
    () => tracks.map((t) => ({ id: t.id, name: t.name, points: t.points })),
    [tracks],
  )

  return (
    <AppShell wide>
      <div className="flex h-[calc(100dvh-8rem-env(safe-area-inset-bottom))] flex-col sm:h-[calc(100vh-4rem)]">
        <div className="relative z-[1050] flex shrink-0 flex-col gap-2 border-b border-line bg-surface-solid px-4 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3 sm:px-8 sm:py-3">
          <div className="min-w-0">
            <p className="eyebrow mb-1.5 hidden sm:flex">{t('map.eyebrow')}</p>
            {loading ? (
              <p className="text-[13px] text-text-soft">{t('map.loadingJournal')}</p>
            ) : (
              <MapFilters
                value={filter}
                onChange={setFilter}
                shown={filtered.length}
                total={places.length}
              />
            )}
          </div>
          <div className="nav-scroll -mx-4 flex items-center gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
            {mapEventList.length > 0 && (
              <button
                onClick={() => setShowEvents((v) => !v)}
                className={`btn btn-xs shrink-0 sm:px-5 sm:py-2.5 sm:text-[13px] ${showEvents ? 'btn-accent' : ''}`}
                aria-pressed={showEvents}
              >
                🎟️ {t('map.events', { n: mapEventList.length })}
              </button>
            )}
            <button onClick={() => void scanHere()} className="btn btn-xs shrink-0 sm:px-5 sm:py-2.5 sm:text-[13px]" disabled={scanning}>
              {scanning ? t('map.locating') : t('map.here')}
            </button>
            <button
              onClick={() => {
                setDraft({ ...emptyDraft, status: 'wishlist' })
                setGps(null)
                setPanel({ kind: 'new' })
                setPicking(true)
              }}
              className="btn btn-xs shrink-0 sm:px-5 sm:py-2.5 sm:text-[13px]"
            >
              {t('map.addWish')}
            </button>
            <button onClick={openNew} className="btn btn-accent btn-xs shrink-0 sm:px-5 sm:py-2.5 sm:text-[13px]">
              {t('journal.addPlace')}
            </button>
          </div>
        </div>

        {scanError && (
          <p className="notice notice-bad mx-5 mt-3 sm:mx-8">{scanError}</p>
        )}

        <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
          <div className={`relative min-h-0 flex-1 ${picking ? 'cursor-crosshair' : ''}`}>
            <MapCanvas
              points={points}
              tracks={tripStops.line ? [...trackLines, tripStops.line] : trackLines}
              autoFit={false}
              liveTrack={recording?.points ?? null}
              onTrackSelect={(id) => {
                setPicking(false)
                setPanel({ kind: 'track', id })
              }}
              activeId={selected?.id ?? null}
              onSelect={(id) => {
                const place = places.find((p) => p.id === id)
                if (place) selectPlace(place)
              }}
              onAmbiguous={setChoices}
              draft={
                panel.kind === 'new' && draft.lat !== null && draft.lng !== null
                  ? { lat: draft.lat, lng: draft.lng }
                  : null
              }
              picking={picking}
              onMapClick={picking ? onMapClick : undefined}
              focus={focus}
            >
              <CountriesLayer
                places={filtered}
                mode={filter.status}
                extraCountries={tripStops.stops.map((s) => s.country ?? '').filter(Boolean)}
                interactive={!picking}
                onCountry={(props) => {
                  setPanel({ kind: 'none' })
                  setCountry(props)
                }}
              />
              <TripStopsLayer stops={tripStops.stops} />
              {showEvents && (
                <EventsLayer
                  items={mapEventList}
                  onOpen={(it) => {
                    if (it.place) selectPlace(it.place)
                    else navigate('/evenements')
                  }}
                />
              )}
            </MapCanvas>

            {country && (
              <CountryPanel
                country={country}
                onClose={() => setCountry(null)}
                onOpenPlace={(place) => {
                  setCountry(null)
                  selectPlace(place)
                }}
              />
            )}

            {/* Legende : la couleur des marqueurs porte une information */}
            <div className="absolute right-4 top-4 z-[1000]">
              <MapLegend value={filter.status} onChange={(status) => setFilter({ ...filter, status })} />
            </div>

            {/* Enregistreur de parcours, toujours accessible */}
            <div className="absolute bottom-6 left-5 z-[1000]">
              <TrackRecorder
                onSaved={(track) => {
                  pushTrack(track)
                  setPanel({ kind: 'track', id: track.id })
                }}
              />
            </div>

            {picking && (
              <div className="pointer-events-none absolute inset-x-0 top-5 z-[1000] flex justify-center px-4">
                <span className="fade-in panel px-4 py-2 text-[13px] text-text-soft shadow-lg">
                  {t('map.clickToPlace')}
                </span>
              </div>
            )}

            {!loading && places.length === 0 && panel.kind === 'none' && (
              <div className="pointer-events-none absolute inset-x-0 bottom-24 z-[1000] flex justify-center px-4 md:bottom-8 md:pl-64">
                <span className="fade-in panel px-5 py-3 text-center text-[13px] text-text-soft shadow-lg">
                  {t('map.emptyHint')}
                </span>
              </div>
            )}
          </div>

          {panel.kind === 'place' && selected && (
            <PlaceSidebar key={selected.id} place={selected} onClose={closePanel} onBack={back} />
          )}

          {panel.kind === 'track' && selectedTrack && (
            <TrackSidebar key={selectedTrack.id} track={selectedTrack} onClose={closePanel} />
          )}

          {choices && (
            <PlaceChooser
              places={choices
                .map((id) => places.find((p) => p.id === id))
                .filter((p): p is NonNullable<typeof p> => Boolean(p))}
              onPick={(place) => {
                setChoices(null)
                selectPlace(place)
              }}
              onClose={() => setChoices(null)}
            />
          )}

          {panel.kind === 'new' && (
            <PlaceForm
              draft={draft}
              onDraftChange={setDraft}
              picking={picking}
              onTogglePicking={() => setPicking((v) => !v)}
              onSaved={(place) => selectPlace(place)}
              onCancel={closePanel}
              gps={gps}
            />
          )}
        </div>
      </div>
    </AppShell>
  )
}
