import { useEffect, useState } from 'react'
import { countryName } from '../../lib/countryName'
import { FAMILIES, emojiOf, familyOf, photosOf, placeName } from '../../lib/discover'
import { fmtMinutes, toHHMM } from '../../lib/schedule'
import type { Place } from '../../lib/types'
import { fmtNum } from '../../i18n/current'
import { useI18n } from '../../i18n/I18nContext'
import Lightbox from '../Lightbox'
import PlaceDetailsView, { PlaceHero } from '../PlaceDetailsView'
import Portal from '../Portal'
import { useBackLayer, type Timing } from './swipeLogic'

export type Facts = { icon: string; travel: number | null; approx: boolean; km: number; from: string; tm: Timing; late: boolean; endTime: string }

/**
 * Fiche plein ecran d'une carte : toutes les photos, ce qu'on peut faire,
 * horaires, prix, adresse. ✕ (ou le retour du telephone) ramene exactement
 * sur la meme carte ; on peut aussi decider d'ici.
 */
export default function SwipeInfo({ place, facts, onClose, onPass, onGo }: { place: Place; facts: Facts; onClose: () => void; onPass: () => void; onGo: () => void }) {
  const { t } = useI18n()
  const close = useBackLayer(onClose)
  const [zoom, setZoom] = useState<{ urls: string[]; i: number } | null>(null)
  const [scrolled, setScrolled] = useState(false)
  const photos = photosOf(place)
  const fam = familyOf(place)
  const famLabel = FAMILIES.find((f) => f.id === fam)?.label
  const { tm } = facts

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !zoom && close()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  return (
    <Portal>
      <div className="sheet-in fixed inset-0 z-[2750] flex flex-col bg-bg" role="dialog" aria-modal="true" aria-label={placeName(place)}>
        <div className={`absolute inset-x-0 top-0 z-10 flex items-center gap-2 px-3 pb-2 pt-[calc(0.6rem+env(safe-area-inset-top))] transition-colors ${scrolled ? 'border-b border-line bg-surface-solid' : ''}`}>
          <button
            onClick={() => close()}
            aria-label={t('swipe.backToCards')}
            className="flex h-11 items-center gap-1.5 rounded-full bg-black/55 px-4 text-[15px] font-extrabold text-white backdrop-blur-md active:scale-95"
          >
            ✕ <span className="text-[13px]">{t('swipe.backToCards')}</span>
          </button>
          {scrolled && <p className="min-w-0 flex-1 truncate text-[15px] font-extrabold">{placeName(place)}</p>}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 220)}>
          {photos.length > 0 ? (
            <PlaceHero place={place} images={photos} tall onZoom={(urls, i) => setZoom({ urls, i })} />
          ) : (
            <div className="flex h-44 items-end justify-center bg-surface-2 pb-4 text-[4.5rem]">{emojiOf(fam)}</div>
          )}
          <div className="space-y-4 p-5 pb-8">
            <div>
              <p className="text-[13px] font-semibold text-text-muted">
                {emojiOf(fam)} {famLabel ? t(famLabel) : ''}
                {place.city || place.country ? ` · ${[place.city, countryName(place.country)].filter(Boolean).join(', ')}` : ''}
              </p>
              <h2 className="mt-1 text-[1.7rem] font-extrabold leading-tight">{placeName(place)}</h2>
            </div>

            {/* Ce que ca donne dans la journee */}
            <div className="card-feature space-y-1.5 p-4 text-[14px]">
              <p className="num font-bold">
                {facts.icon} {facts.travel != null ? `${facts.approx ? '~' : ''}${fmtMinutes(facts.travel)}` : '…'} · {fmtNum(facts.km, facts.km < 10 ? 1 : 0)} km
                <span className="font-semibold text-text-muted"> {t('swipe.fromPlace', { name: facts.from })}</span>
              </p>
              <p className="num font-extrabold text-accent">
                🕐 {toHHMM(tm.arrive)} → {toHHMM(tm.leave)} · {fmtMinutes(tm.leave - tm.arrive)}
              </p>
              {tm.wait > 0 && <p className="text-[13px] font-semibold text-text-soft">⏳ {t('swipe.wait', { time: toHHMM(tm.arrive), n: fmtMinutes(tm.wait) })}</p>}
              {tm.closed && <p className="text-[13px] font-bold text-[#c2452d]">🔒 {t('swipe.closed', { time: toHHMM(tm.close ?? 0) })}</p>}
              {tm.short && <p className="text-[13px] font-bold text-[#c98a00]">⏳ {t('swipe.short', { time: toHHMM(tm.close ?? 0) })}</p>}
              {facts.late && <p className="text-[13px] font-bold text-[#c2452d]">⚠️ {t('swipe.late', { time: facts.endTime })}</p>}
            </div>

            <PlaceDetailsView place={place} plan={false} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 border-t border-line bg-surface-solid px-4 pb-[calc(0.8rem+env(safe-area-inset-bottom))] pt-3">
          <button onClick={() => close(onPass)} className="btn h-12 text-[15px] font-extrabold text-[#e2483d]">
            ✕ {t('swipe.pass')}
          </button>
          <button onClick={() => close(onGo)} className="btn btn-accent h-12 text-[15px] font-extrabold">
            ♥ {t('swipe.go')}
          </button>
        </div>
      </div>
      {zoom && <Lightbox urls={zoom.urls} index={zoom.i} onIndexChange={(i) => setZoom({ urls: zoom.urls, i })} onClose={() => setZoom(null)} />}
    </Portal>
  )
}
