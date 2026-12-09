import { useMemo } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import SwipeDay from '../components/hub/SwipeDay'
import { usePlaces } from '../context/PlacesContext'
import { pickCurrentTrip } from '../lib/currentTrip'
import { isStay } from '../lib/schedule'
import { addDaysIso, todayIso } from '../lib/tripDates'
import { useTripHub } from '../lib/useTripHub'
import { useI18n } from '../i18n/I18nContext'

/**
 * Page a part « Swipe ta journee » (/swipe), ouverte depuis le menu, l'acces
 * rapide du voyage ou l'onglet Jour. Voyage et jour dans l'adresse
 * (?voyage=…&jour=…) : le bouton retour et le rechargement gardent la place.
 */
export default function SwipePage() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const { trips, places, loading } = usePlaces()
  const [params, setParams] = useSearchParams()
  const trip = trips.find((x) => x.id === params.get('voyage')) ?? pickCurrentTrip(trips)
  const hub = useTripHub(trip?.id)

  const days = useMemo(() => {
    if (!trip) return []
    const start = trip.start_date ?? hub.stops[0]?.arrive_date
    const end = trip.end_date ?? hub.stops[hub.stops.length - 1]?.leave_date ?? start
    if (!start || !end) return []
    const out: string[] = []
    for (let d = start; d <= end && out.length < 120; d = addDaysIso(d, 1)) out.push(d)
    return out
  }, [trip, hub.stops])

  const today = todayIso()
  const asked = params.get('jour')
  const day =
    asked && (days.includes(asked) || !days.length)
      ? asked
      : days.includes(today)
        ? today
        : (days.find((d) => places.some((p) => p.trip_id === trip?.id && p.visit_date === d && !isStay(p))) ?? days[0] ?? today)

  const back = () => {
    const idx = (history.state as { idx?: number } | null)?.idx ?? 0
    if (idx > 0) navigate(-1)
    else navigate(trip ? `/voyages/${trip.id}?onglet=day&jour=${day}` : '/')
  }

  if (!trip) {
    return (
      <div className="flex h-full min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <span className="text-[3rem]">🔥</span>
        <p className="max-w-[22rem] text-[14px] text-text-muted">{loading ? t('common.loading') : t('swipe.noTrip')}</p>
        {!loading && (
          <Link to="/voyages" className="btn btn-accent">
            {t('nav.trips')}
          </Link>
        )}
      </div>
    )
  }

  return (
    <SwipeDay
      key={trip.id}
      trip={trip}
      hub={hub}
      day={day}
      days={days}
      onDay={(d) => setParams({ voyage: trip.id, jour: d }, { replace: true })}
      onBack={back}
      onSeeDay={() => navigate(`/voyages/${trip.id}?onglet=day&jour=${day}`)}
    />
  )
}
