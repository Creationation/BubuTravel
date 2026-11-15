import { useState } from 'react'
import { usePlaces } from '../../context/PlacesContext'
import { deleteIdea, groupIdeasByDay, isHidden, setIdeaHidden } from '../../lib/ideas'
import { errorMessage } from '../../lib/errors'
import type { LinkIdea, Place } from '../../lib/types'
import { useI18n } from '../../i18n/I18nContext'
import { countryName } from '../../lib/countryName'
import { placeName } from '../../lib/discover'
import { useTx } from '../../context/TranslationContext'
import PlaceSheet from '../PlaceSheet'
import IdeaCard from './IdeaCard'
import { ExternalIcon, TrashIcon } from './icons'

type Filter = 'all' | 'todo' | 'map' | 'agenda'

/**
 * Les idees regroupees par jour d'envoi, la plus recente en haut.
 * - idee posee sur la carte = ligne compacte avec son etat (carte, agenda + jour, visite) ; toucher = fiche du lieu
 * - idee en attente / en cours / en echec / pas encore placee = carte complete
 * - dossier « Masquees » : les idees rangees, qu'on peut remettre ou supprimer
 */
export default function IdeasByDay({ ideas, defaultTripId }: { ideas: LinkIdea[]; defaultTripId?: string | null }) {
  const { t, locale } = useI18n()
  const { places } = usePlaces()
  const byId = new Map(places.map((p) => [p.id, p]))
  const [showHidden, setShowHidden] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [placeId, setPlaceId] = useState<string | null>(null)

  const hiddenCount = ideas.filter(isHidden).length
  const placeOf = (x: LinkIdea) => (x.place_id ? byId.get(x.place_id) : undefined)
  const isPlaced = (x: LinkIdea) => Boolean(x.place_id) && (x.status === 'archived' || x.status === 'ready')
  const visible = ideas
    .filter((x) => isHidden(x) === showHidden)
    .filter((x) => {
      if (showHidden || filter === 'all') return true
      const p = placeOf(x)
      if (filter === 'todo') return !isPlaced(x)
      if (filter === 'map') return isPlaced(x)
      return Boolean(p?.visit_date)
    })
  const groups = groupIdeasByDay(visible)

  function dayLabel(day: string) {
    const today = new Date()
    const iso = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    if (day === iso(today)) return t('idea.today')
    const y = new Date(today)
    y.setDate(y.getDate() - 1)
    if (day === iso(y)) return t('idea.yesterday')
    const [yy, mm, dd] = day.split('-').map(Number)
    const label = new Date(yy, mm - 1, dd).toLocaleDateString(locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      ...(yy !== today.getFullYear() ? { year: 'numeric' } : {}),
    })
    return label.charAt(0).toUpperCase() + label.slice(1)
  }

  const filters: [Filter, string][] = [
    ['all', t('idea.filterAll')],
    ['todo', t('idea.filterTodo')],
    ['map', t('idea.filterMap')],
    ['agenda', t('idea.filterAgenda')],
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {showHidden ? (
          <button onClick={() => setShowHidden(false)} className="pill pill-active">
            {t('idea.backToIdeas')}
          </button>
        ) : (
          filters.map(([k, label]) => (
            <button key={k} onClick={() => setFilter(k)} className={`pill ${filter === k ? 'pill-active' : ''}`}>
              {label}
            </button>
          ))
        )}
        {!showHidden && hiddenCount > 0 && (
          <button onClick={() => setShowHidden(true)} className="pill ml-auto">
            {t('idea.hiddenFolder', { n: hiddenCount })}
          </button>
        )}
      </div>

      {showHidden && visible.length === 0 && <p className="py-6 text-center text-text-muted">{t('idea.hiddenEmpty')}</p>}

      {groups.map(({ day, ideas: list }, i) => {
        const isOpen = open[day] ?? (showHidden || filter !== 'all' || i < 3)
        const placed = list.filter(isPlaced)
        const others = list.filter((x) => !isPlaced(x))
        return (
          <section key={day}>
            <button
              onClick={() => setOpen((o) => ({ ...o, [day]: !isOpen }))}
              className="flex w-full items-baseline gap-3 border-b border-line pb-2 text-left"
            >
              <h3 className="text-[1.15rem] font-extrabold">{dayLabel(day)}</h3>
              <span className="text-[13px] text-text-muted">{t('idea.count', { n: list.length })}</span>
              <span className="ml-auto text-[12px] font-semibold text-text-muted">
                {isOpen ? t('idea.hideDay') : t('idea.showDay')}
              </span>
            </button>
            {isOpen && (
              <div className="mt-4 space-y-4">
                {others.length > 0 && (
                  <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                    {others.map((idea) => (
                      <div key={idea.id}>
                        <IdeaCard idea={idea} defaultTripId={defaultTripId} />
                        <div className="mt-1.5 flex justify-end">
                          <HideButton idea={idea} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {placed.length > 0 && (
                  <div className="grid gap-2.5 md:grid-cols-2">
                    {placed.map((idea) => (
                      <PlacedIdea
                        key={idea.id}
                        idea={idea}
                        place={placeOf(idea)}
                        onOpen={() => placeOf(idea) && setPlaceId(idea.place_id)}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )
      })}
      {placeId && <PlaceSheet placeId={placeId} onClose={() => setPlaceId(null)} />}
    </div>
  )
}

function HideButton({ idea }: { idea: LinkIdea }) {
  const { t } = useI18n()
  const hidden = isHidden(idea)
  return (
    <button
      onClick={(e) => {
        e.stopPropagation()
        void setIdeaHidden(idea, !hidden)
      }}
      className="btn btn-xs btn-quiet"
    >
      {hidden ? t('idea.unhide') : `🙈 ${t('idea.hide')}`}
    </button>
  )
}

function PlacedIdea({ idea, place, onOpen }: { idea: LinkIdea; place?: Place; onOpen: () => void }) {
  const { t, locale } = useI18n()
  const tx = useTx()
  const [ask, setAsk] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const a = idea.analysis
  const where = place
    ? [place.city, countryName(place.country)].filter(Boolean).join(', ')
    : a
      ? [a.place?.city, countryName(a.place?.country ?? '')].filter(Boolean).join(', ')
      : ''

  let agenda: string | null = null
  if (place?.visit_date) {
    const [y, m, d] = place.visit_date.split('-').map(Number)
    const day = new Date(y, m - 1, d).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' })
    agenda = place.plan_time ? `${day} · ${place.plan_time.slice(0, 5)}` : day
  }

  return (
    <div className="card overflow-hidden">
      <button onClick={onOpen} className="flex w-full items-center gap-3 p-2.5 text-left">
        {idea.thumbnail || place?.image_url ? (
          <img
            src={idea.thumbnail || place?.image_url || ''}
            alt=""
            className="h-[72px] w-[72px] shrink-0 rounded-xl object-cover"
            loading="lazy"
            referrerPolicy="no-referrer"
          />
        ) : (
          <span className="glyph h-[72px] w-[72px] shrink-0 rounded-xl text-2xl">📍</span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-bold">{(place && placeName(place)) || tx(a?.name) || tx(idea.title) || idea.url}</span>
          {where && <span className="block truncate text-[13px] text-text-muted">{where}</span>}
          {idea.note && <span className="block truncate text-[12px] text-text-soft">« {tx(idea.note)} »</span>}
          <span className="mt-1.5 flex flex-wrap gap-1">
            {place ? (
              <>
                <span className="chip chip-ok text-[11px]">{t('idea.onMap')}</span>
                {agenda ? (
                  <span className="chip chip-ok text-[11px]">{t('idea.inAgenda', { day: agenda })}</span>
                ) : (
                  <span className="chip text-[11px]">{t('idea.notInAgenda')}</span>
                )}
                {place.status === 'visited' && <span className="chip chip-ok text-[11px]">{t('idea.visited')}</span>}
              </>
            ) : (
              <span className="chip chip-warn text-[11px]">{t('idea.placeGone')}</span>
            )}
          </span>
        </span>
      </button>
      <div className="flex items-center gap-1 border-t border-line px-2.5 py-1.5">
        <a href={idea.url} target="_blank" rel="noreferrer" className="btn btn-xs btn-quiet">
          <ExternalIcon size={12} /> {t('idea.open')}
        </a>
        <span className="ml-auto" />
        {ask ? (
          <>
            <span className="text-[12px] text-text-muted">{t('idea.deleteAsk')}</span>
            <button onClick={() => setAsk(false)} className="btn btn-xs btn-quiet">
              {t('idea.cancel')}
            </button>
            <button
              onClick={() => deleteIdea(idea.id).catch((err) => setError(errorMessage(err)))}
              className="btn btn-xs border-red-500/60 text-red-500"
            >
              {t('idea.deleteYes')}
            </button>
          </>
        ) : (
          <>
            <HideButton idea={idea} />
            <button onClick={() => setAsk(true)} className="btn btn-xs btn-quiet" aria-label={t('idea.delete')}>
              <TrashIcon size={13} />
            </button>
          </>
        )}
      </div>
      {error && <p className="notice notice-bad m-2.5">{error}</p>}
    </div>
  )
}
