import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import AppShell from '../components/AppShell'
import PinGate, { lockVault } from '../components/vault/PinGate'
import { useAuth } from '../context/AuthContext'
import { usePlaces } from '../context/PlacesContext'
import { pickCurrentTrip } from '../lib/currentTrip'
import { errorMessage } from '../lib/errors'
import { fetchDocuments, fetchStops, openDocumentUrl, updateStop } from '../lib/tripApi'
import { addDaysIso, shortDate, todayIso } from '../lib/tripDates'
import type { StopHost, TripDocument } from '../lib/types'
import { HostCards } from '../components/hub/HostContacts'
import {
  cacheUrl,
  cachedUrl,
  cacheVaultOffline,
  loadLocal,
  loadOfflineVault,
  saveVaultLocal,
  deleteVaultItem,
  fetchVault,
  peekVault,
  saveVaultItem,
  vaultFileUrls,
  splitCard,
  joinCard,
  groupCard,
  cardExpiry,
} from '../lib/vault'
import type { VaultInput, VaultItem, VaultKind } from '../lib/vault'
import { useI18n } from '../i18n/I18nContext'
import type { Key } from '../i18n/fr'
import { PlusIcon } from '../components/hub/icons'
import Lightbox from '../components/Lightbox'
import SaveButton from '../components/SaveButton'
import Portal from '../components/Portal'
import VaultSharing from '../components/vault/VaultSharing'
import type { Companion } from '../lib/companions'
import EditButton from '../components/EditButton'
import { useAiJobs } from '../context/AiJobsContext'
import { flagOf } from '../lib/countries'
import { countryId, countryName, sameCountryName, uniqueCountries } from '../lib/countryName'
import { useTx, useTxForm } from '../context/TranslationContext'
import { ticketDays } from '../lib/tickets'

/**
 * Numeros importants ranges par pays : le titre automatique se termine par
 * « · Pays » (urgences, ambassade). Les pays du voyage choisi passent d'abord,
 * puis le pays de residence ; les contacts ajoutes a la main restent a part.
 * Les contacts automatiques d'un pays qui n'est ni dans ce voyage ni le pays
 * de residence ne sont pas montres : ils appartiennent a un autre voyage.
 */
function groupContacts(list: VaultItem[], tripCountries: string[]) {
  const groups = new Map<string, { key: string; country: string | null; residence: boolean; items: VaultItem[] }>()
  const auto = /^(🚨|🏛️)/u
  for (const item of list) {
    const m = auto.test(item.title) ? item.title.match(/·\s*([^·]+)$/u) : null
    const country = m ? m[1].trim() : null
    const residence = item.holder === 'Pays de résidence'
    if (country && !residence && tripCountries.length > 0 && !tripCountries.some((c) => sameCountryName(c, country))) continue
    const key = country ? `${countryId(country)}${residence ? ':res' : ''}` : '_other'
    const g = groups.get(key) ?? { key, country, residence, items: [] }
    g.items.push(item)
    groups.set(key, g)
  }
  const rank = (g: { country: string | null; residence: boolean }) => {
    if (!g.country) return 1000
    if (g.residence) return 500
    const i = tripCountries.findIndex((c) => sameCountryName(c, g.country))
    return i < 0 ? 400 : i
  }
  return [...groups.values()].sort((a, b) => rank(a) - rank(b))
}

const KINDS: VaultKind[] = ['flight', 'identity', 'ticket', 'card', 'insurance', 'contact', 'other']
type Tab = VaultKind | 'hosts' | 'docs'
const TAB_KEY = 'bubutravel:coffre-onglet'

/** Visionneuse : seulement les images (les PDF s'ouvrent dans un onglet), au bon rang. */
function imageViewer(item: VaultItem, urls: Record<string, string>, index: number) {
  const imgs = item.files.filter((f) => !/\.pdf$/i.test(f) && urls[f])
  return { urls: imgs.map((f) => urls[f]), index: Math.max(0, imgs.indexOf(item.files[index])) }
}

/** Vols : du plus proche au plus lointain (date lue dans les notes), les vols sans date a la fin. */
function flightDate(item: VaultItem) {
  return ticketDays(item.notes, null)?.from ?? '9999'
}

/**
 * Coffre personnel, derriere un code a 5 chiffres : la copie de secours de
 * tout ce qu'on ne veut pas perdre en voyage.
 */
export default function VaultPage() {
  const { t } = useI18n()
  // ?changer=1 : on vient des reglages pour changer le code
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [changing, setChanging] = useState(params.get('changer') === '1')
  return (
    <AppShell>
      <div className="mx-auto w-full max-w-3xl px-5 pb-28 sm:px-8">
        <h1 className="sr-only">{t('vault.title')}</h1>
        <PinGate
          key={changing ? 'change' : 'gate'}
          change={changing}
          onChanged={() => {
            setChanging(false)
            navigate('/coffre', { replace: true })
          }}
        >
          <Vault onChangePin={() => setChanging(true)} addKind={(params.get('ajouter') as VaultKind | null) ?? undefined} />
        </PinGate>
      </div>
    </AppShell>
  )
}

function Vault({ onChangePin, addKind }: { onChangePin: () => void; addKind?: VaultKind }) {
  const { t, locale, lang } = useI18n()
  const tx = useTx()
  const { user } = useAuth()
  const { trips } = usePlaces()
  const [items, setItems] = useState<VaultItem[]>([])
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState<VaultItem | VaultKind | null>(null)
  const [viewer, setViewer] = useState<{ urls: string[]; index: number } | null>(null)
  const [tripDocs, setTripDocs] = useState<TripDocument[]>([])
  const [people, setPeople] = useState<Companion[]>([])
  const [sosMsg, setSosMsg] = useState<string | null>(null)
  const [selTrip, setSelTrip] = useState<string | null>(null)
  const [tripCountries, setTripCountries] = useState<string[]>([])
  const activeTrip = trips.find((x) => x.id === selTrip) ?? pickCurrentTrip(trips)
  const { queue: queueAi } = useAiJobs()
  const [offline, setOffline] = useState<{ ready: number; total: number } | null>(null)
  const [hosts, setHosts] = useState<{ stopId: string; stop: string; dates: string; hosts: StopHost[] }[]>([])
  const [error, setError] = useState<string | null>(null)
  const [, forceLock] = useState(0)
  const [tab, setTabState] = useState<Tab>(() => (localStorage.getItem(TAB_KEY) as Tab | null) ?? 'flight')
  const setTab = (next: Tab) => {
    setTabState(next)
    try {
      localStorage.setItem(TAB_KEY, next)
    } catch {
      // stockage bloque : l'onglet n'est simplement pas retenu
    }
  }

  // ?ajouter=flight : on arrive de « Mes billets » pour ajouter une carte d'embarquement
  const addDone = useRef(false)
  useEffect(() => {
    if (!addKind || addDone.current || !KINDS.includes(addKind)) return
    addDone.current = true
    setTab(addKind)
    setEditing(addKind)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addKind])

  const reload = useCallback(async () => {
    // Copie du telephone d'abord : le coffre s'affiche tout de suite, reseau ou pas
    const local = peekVault()
    if (local.length) {
      setItems(local)
      void vaultFileUrls(local.flatMap((i) => i.files)).then(setUrls)
    }
    try {
      const list = await fetchVault()
      setItems(list)
      setUrls(await vaultFileUrls(list.flatMap((i) => i.files)))
      // Copie hors ligne automatique : seuls les fichiers manquants descendent
      const total = new Set(list.flatMap((i) => i.files)).size
      setOffline({ ready: await cacheVaultOffline(list).catch(() => 0), total })
    } catch (err) {
      if (!local.length) setError(errorMessage(err))
    }
  }, [])

  useEffect(() => {
    void reload()
    const trip = activeTrip
    // Hors ligne : on relit la derniere copie gardee sur l'appareil
    setTripDocs(loadLocal<TripDocument[]>('docs') ?? [])
    setHosts(loadLocal<typeof hosts>('hosts') ?? [])
    if (!trip || !navigator.onLine) return
    void fetchDocuments(trip.id)
      .then((d) => {
        const docs = d.filter((x) => ['flight', 'stay', 'transport', 'insurance'].includes(x.kind))
        setTripDocs(docs)
        saveVaultLocal('docs', docs)
        for (const doc of docs) if (doc.path) void cacheUrl(doc.id, () => openDocumentUrl(doc))
      })
      .catch(() => undefined)
    void fetchStops(trip.id)
      .then((stops) => {
        setTripCountries(uniqueCountries(stops.map((x) => x.country)))
        // Un meme logement coupe en deux periodes (aller-retour ailleurs) : une seule carte, les deux periodes
        const list: { stopId: string; stop: string; dates: string; hosts: StopHost[] }[] = []
        for (const st of stops.filter((x) => (x.hosts ?? []).length > 0)) {
          const dates = [st.arrive_date, st.leave_date].filter(Boolean).map((d) => shortDate(d!, locale)).join(' → ')
          const same = list.find((x) => x.stop === st.name && JSON.stringify(x.hosts) === JSON.stringify(st.hosts))
          if (same) same.dates = `${same.dates}  ·  ${dates}`
          else list.push({ stopId: st.id, stop: st.name, dates, hosts: st.hosts })
        }
        setHosts(list)
        saveVaultLocal('hosts', list)
      })
      .catch(() => undefined)
  }, [reload, trips, locale, activeTrip?.id])

  // Une reservation deja rangee dans le coffre (billet, assurance) n'est pas montree une 2e fois :
  // on la reconnait a son numero (n° du coffre retrouve dans la reference ou les notes du document)
  const vaultKeys = items
    .filter((i) => i.kind !== 'contact' && i.kind !== 'identity' && i.kind !== 'card')
    .flatMap((i) => (i.number ?? '').split(/[^A-Za-z0-9]+/))
    .filter((k) => k.length >= 5)
    .map((k) => k.toLowerCase())
  const tripDocsShown = tripDocs.filter((d) => {
    const text = [d.reference, d.notes, d.title].filter(Boolean).join(' ').toLowerCase()
    return !vaultKeys.some((k) => text.includes(k))
  })

  const tabs: Tab[] = [...KINDS, ...(hosts.length > 0 ? (['hosts'] as Tab[]) : []), ...(tripDocsShown.length > 0 ? (['docs'] as Tab[]) : [])]
  const current: Tab = tabs.includes(tab) ? tab : 'flight'
  const count = (k: Tab) =>
    k === 'hosts' ? hosts.length : k === 'docs' ? tripDocsShown.length : items.filter((i) => i.kind === k).length

  return (
    <div className="pt-8">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="display text-[2.4rem]">{t('vault.title')}</h1>
          <p className="mt-2 max-w-md text-[15px] leading-snug text-text-muted">{t('vault.lede')}</p>
        </div>
        <button
          onClick={() => {
            lockVault()
            forceLock((n) => n + 1)
            window.location.reload()
          }}
          className="btn btn-xs shrink-0"
        >
          🔒 {t('vault.lock')}
        </button>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <span
          className={`chip ${offline && offline.ready >= offline.total ? 'chip-accent' : ''}`}
          title={t('vault.offlineHint')}
        >
          {!offline
            ? `⏳ ${t('vault.offlineSync')}`
            : offline.ready >= offline.total
              ? `✅ ${t('vault.offlineReady')}`
              : `⏳ ${t('vault.offlinePartial', { n: offline.ready, total: offline.total })}`}
        </span>
        <button onClick={onChangePin} className="btn btn-quiet btn-xs">
          {t('vault.pin.change')}
        </button>
      </div>
      {error && <p className="notice notice-bad mt-4">{error}</p>}

      {trips.length > 1 && (
        <div className="nav-scroll -mx-5 mt-5 flex gap-2 overflow-x-auto px-5 sm:mx-0 sm:px-0">
          {trips.map((tr) => (
            <button key={tr.id} onClick={() => setSelTrip(tr.id)} className={`pill shrink-0 ${activeTrip?.id === tr.id ? 'pill-active' : ''}`}>
              ✈️ {tx(tr.title)}
            </button>
          ))}
        </div>
      )}

      {/* Onglets : une rubrique a la fois, plus de longue liste en vrac */}
      <div className="nav-scroll sticky top-0 z-10 -mx-5 mt-6 flex gap-2 overflow-x-auto bg-bg/85 px-5 py-2 backdrop-blur sm:mx-0 sm:px-0">
        {tabs.map((k) => (
          <button key={k} onClick={() => setTab(k)} className={`pill shrink-0 ${tab === k ? 'pill-active' : ''}`}>
            {k === 'hosts' ? t('vault.tab.hosts') : k === 'docs' ? t('vault.tab.docs') : t(`vault.kind.${k}` as Key)}
            <span className="num ml-1.5 opacity-60">{count(k)}</span>
          </button>
        ))}
      </div>

      <div className="mt-5 space-y-8">
        {KINDS.filter((kind) => kind === current).map((kind) => {
          const list = items.filter((i) => i.kind === kind)
          if (kind === 'flight') list.sort((a, b) => flightDate(a).localeCompare(flightDate(b)))
          return (
            <section key={kind}>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-[1.25rem] font-extrabold">{t(`vault.kind.${kind}` as Key)}</h2>
                <button onClick={() => setEditing(kind)} className="btn btn-xs">
                  <PlusIcon size={13} />
                  {t('vault.add')}
                </button>
              </div>
              {kind === 'contact' && (
                <div className="mb-4">
                  <button
                    onClick={async () => {
          const trip = activeTrip
          if (!trip) return
          setSosMsg('…')
          const stops = await fetchStops(trip.id).catch(() => [])
          const list = uniqueCountries(stops.map((s) => s.country))
          for (const country of list) await queueAi('emergency', { country, lang }, trip.id).catch(() => undefined)
          setSosMsg(t('sos.started', { n: list.length }))
        }}
        className="btn btn-xs"
                  >
        🚨 {t('sos.refresh')}
                  </button>
                  {sosMsg && <p className="mt-2 text-[12.5px] text-text-muted">{sosMsg}</p>}
                </div>
              )}
              {list.length === 0 ? (
                <button
                  onClick={() => setEditing(kind)}
                  className="w-full rounded-[22px] border border-dashed border-line-strong px-4 py-5 text-[14px] text-text-muted"
                >
                  {t('vault.empty')} +
                </button>
              ) : kind === 'contact' ? (
                <div className="space-y-6">
                  {groupContacts(list, tripCountries).map((g) => (
                    <div key={g.key}>
                      <p className="mb-2 flex items-center gap-2 text-[14px] font-extrabold">
                        <span className="text-xl">{g.country ? flagOf(g.country) : '📇'}</span>
                        {g.country ? countryName(g.country) : t('vault.contactsOther')}
                        {g.residence && <span className="chip">{t('vault.residence')}</span>}
                      </p>
                      <ul className="space-y-3">
                        {g.items.map((item) => (
                          <VaultCard
                            key={item.id}
                            item={item}
                            urls={urls}
                            mine={item.user_id === user?.id}
                            ownerName={people.find((p) => p.user_id === item.user_id)?.display_name ?? ''}
                            onEdit={() => setEditing(item)}
                            onView={(index) => setViewer(imageViewer(item, urls, index))}
                          />
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : (
                <ul className="space-y-3">
                  {list.map((item) => (
                    <VaultCard
                      key={item.id}
                      item={item}
                      urls={urls}
                      mine={item.user_id === user?.id}
                      ownerName={people.find((p) => p.user_id === item.user_id)?.display_name ?? ''}
                      onEdit={() => setEditing(item)}
                      onView={(index) => setViewer(imageViewer(item, urls, index))}
                    />
                  ))}
                </ul>
              )}
            </section>
          )
        })}

        {current === 'hosts' && (
          <section>
            <h2 className="text-[1.25rem] font-extrabold">🔑 {t('host.vaultTitle')}</h2>
            <p className="mb-3 text-[13px] text-text-muted">{t('host.vaultHint')}</p>
            <div className="space-y-4">
              {hosts.map((h) => (
                <div key={h.stopId}>
                  <p className="mb-1.5 text-[13px] font-bold text-text-soft">
                    {h.stop} <span className="num font-medium text-text-muted">{h.dates}</span>
                  </p>
                  <HostCards
                    hosts={h.hosts}
                    compact
                    onSave={async (next) => {
                      await updateStop(h.stopId, { hosts: next })
                      const list = hosts.map((x) => (x.stopId === h.stopId ? { ...x, hosts: next } : x))
                      setHosts(list)
                      saveVaultLocal('hosts', list)
                    }}
                  />
                </div>
              ))}
            </div>
          </section>
        )}

        {current === 'docs' && (
          <section>
            <h2 className="text-[1.25rem] font-extrabold">{t('vault.trip')}</h2>
            <p className="mb-3 text-[13px] text-text-muted">{t('vault.tripHint')}</p>
            <ul className="overflow-hidden rounded-[22px] border border-line bg-surface">
              {tripDocsShown.map((d) => (
                <li key={d.id} className="flex items-center border-b border-line pr-3 last:border-b-0">
                  <button
                    onClick={async () => {
                      const w = window.open('', '_blank')
                      const url = (await cachedUrl(d.id)) ?? (await openDocumentUrl(d).catch(() => null))
                      if (url && w) w.location.href = url
                      else w?.close()
                    }}
                    className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3.5 text-left"
                  >
                    <span className="text-xl">{d.kind === 'flight' ? '✈️' : d.kind === 'stay' ? '🏨' : d.kind === 'insurance' ? '🛟' : '🚆'}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-semibold">{tx(d.title)}</span>
                      {d.reference && <span className="num block font-mono text-[12px] text-text-muted">{d.reference}</span>}
                    </span>
                  </button>
                  <SaveButton compact files={async () => [{ url: (await cachedUrl(d.id)) ?? (await openDocumentUrl(d).catch(() => null)), name: tx(d.title) ?? d.title }]} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <details className="mt-10 rounded-[22px] border border-line bg-surface px-4 py-3">
        <summary className="cursor-pointer text-[14px] font-bold">{t('vault.shareTitle')}</summary>
        <VaultSharing onChange={setPeople} />
      </details>

      {editing && user && (
        <VaultForm
          kind={typeof editing === 'string' ? editing : editing.kind}
          item={typeof editing === 'string' ? undefined : editing}
          userId={user.id}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null)
            await reload()
          }}
        />
      )}
      {viewer && <Viewer urls={viewer.urls} index={viewer.index} onClose={() => setViewer(null)} />}
    </div>
  )
}

/**
 * Coffre de secours : s'ouvre avec le code seul, sans compte ni reseau, depuis
 * la copie gardee sur l'appareil. Lecture seule. C'est la page qu'on ouvre au
 * guichet quand l'app ne peut plus se connecter.
 */
export function OfflineVaultPage() {
  const { t } = useI18n()
  const tx = useTx()
  const navigate = useNavigate()
  const [items, setItems] = useState<VaultItem[]>([])
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [docs, setDocs] = useState<TripDocument[]>([])
  const [hosts, setHosts] = useState<{ stopId: string; stop: string; dates: string; hosts: StopHost[] }[]>([])
  const [viewer, setViewer] = useState<{ urls: string[]; index: number } | null>(null)
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem(TAB_KEY) as Tab | null) ?? 'flight')

  useEffect(() => {
    void loadOfflineVault().then(async (list) => {
      setItems(list)
      setDocs(loadLocal<TripDocument[]>('docs') ?? [])
      setHosts(loadLocal<typeof hosts>('hosts') ?? [])
      setUrls(await vaultFileUrls(list.flatMap((i) => i.files)))
    })
  }, [])

  const kinds = KINDS.filter((k) => items.some((i) => i.kind === k))
  const tabs: Tab[] = [...kinds, ...(hosts.length ? (['hosts'] as Tab[]) : []), ...(docs.length ? (['docs'] as Tab[]) : [])]
  const current: Tab = tabs.includes(tab) ? tab : (tabs[0] ?? 'flight')
  const list = items.filter((i) => i.kind === current)
  if (current === 'flight') list.sort((a, b) => flightDate(a).localeCompare(flightDate(b)))

  return (
    <div className="mx-auto w-full max-w-3xl px-5 pb-20 sm:px-8">
      <PinGate>
        <div className="pt-8">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h1 className="display text-[2.2rem]">🔐 {t('vault.rescue.title')}</h1>
              <p className="mt-2 max-w-md text-[14px] leading-snug text-text-muted">{t('vault.rescue.lede')}</p>
            </div>
            <button onClick={() => navigate('/')} className="btn btn-xs shrink-0">
              {t('vault.rescue.back')}
            </button>
          </div>

          {items.length === 0 ? (
            <p className="notice mt-6">{t('vault.rescue.empty')}</p>
          ) : (
            <>
              <div className="nav-scroll sticky top-0 z-10 -mx-5 mt-6 flex gap-2 overflow-x-auto bg-bg/85 px-5 py-2 backdrop-blur sm:mx-0 sm:px-0">
                {tabs.map((k) => (
                  <button
                    key={k}
                    onClick={() => {
                      setTab(k)
                      try {
                        localStorage.setItem(TAB_KEY, k)
                      } catch {
                        // onglet non retenu
                      }
                    }}
                    className={`pill shrink-0 ${current === k ? 'pill-active' : ''}`}
                  >
                    {k === 'hosts' ? t('vault.tab.hosts') : k === 'docs' ? t('vault.tab.docs') : t(`vault.kind.${k}` as Key)}
                  </button>
                ))}
              </div>

              <div className="mt-5">
                {current === 'hosts' ? (
                  <div className="space-y-4">
                    {hosts.map((h) => (
                      <div key={h.stopId} className="rounded-[22px] border border-line bg-surface p-4">
                        <p className="mb-2 text-[14px] font-bold">
                          {h.stop} <span className="num font-medium text-text-muted">{h.dates}</span>
                        </p>
                        {h.hosts.map((x, i) => (
                          <p key={i} className="py-1 text-[14px]">
                            <span className="font-semibold">{x.name}</span>
                            {x.phone && (
                              <a href={`tel:${x.phone.replace(/\s/g, '')}`} className="ml-2 text-accent">
                                📞 {x.phone}
                              </a>
                            )}
                            {x.note && <span className="block text-[13px] text-text-muted">{x.note}</span>}
                          </p>
                        ))}
                      </div>
                    ))}
                  </div>
                ) : current === 'docs' ? (
                  <ul className="overflow-hidden rounded-[22px] border border-line bg-surface">
                    {docs.map((d) => (
                      <li key={d.id} className="flex items-center border-b border-line pr-3 last:border-b-0">
                        <button
                          onClick={async () => {
                            const url = await cachedUrl(d.id)
                            if (url) window.open(url, '_blank')
                          }}
                          className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3.5 text-left"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[15px] font-semibold">{tx(d.title)}</span>
                            {d.reference && <span className="num block font-mono text-[12px] text-text-muted">{d.reference}</span>}
                            {d.notes && <span className="block whitespace-pre-line text-[13px] text-text-muted">{tx(d.notes)}</span>}
                          </span>
                        </button>
                        <SaveButton compact files={async () => [{ url: await cachedUrl(d.id), name: tx(d.title) ?? d.title }]} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <ul className="space-y-3">
                    {list.map((item) => (
                      <VaultCard
                        key={item.id}
                        item={item}
                        urls={urls}
                        mine
                        ownerName=""
                        readOnly
                        onEdit={() => undefined}
                        onView={(index) => setViewer(imageViewer(item, urls, index))}
                      />
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      </PinGate>
      {viewer && <Viewer urls={viewer.urls} index={viewer.index} onClose={() => setViewer(null)} />}
    </div>
  )
}

function VaultCard({
  item,
  urls,
  mine,
  ownerName,
  onEdit,
  onView,
  readOnly = false,
}: {
  item: VaultItem
  urls: Record<string, string>
  mine: boolean
  ownerName: string
  onEdit: () => void
  onView: (index: number) => void
  readOnly?: boolean
}) {
  const { t, locale } = useI18n()
  const tx = useTx()
  const [show, setShow] = useState(false)
  const [copied, setCopied] = useState(false)
  const today = todayIso()
  const expired = item.expires && item.expires < today
  const soon = !expired && item.expires && item.expires < addDaysIso(today, 200)
  const isCard = item.kind === 'card'
  const isFlight = item.kind === 'flight'
  // Reference de vol ou de billet : pas un secret, on l'affiche en clair
  const plain = isFlight || item.kind === 'ticket'
  const masked = !isCard && item.number ? (show || plain ? item.number : `•••• ${item.number.slice(-4)}`) : null

  return (
    <li className="rounded-[22px] border border-line bg-surface p-4 shadow-[var(--shadow-sm)]">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className={isFlight ? 'text-[18px] font-extrabold leading-tight' : 'truncate text-[16px] font-bold'}>{tx(item.title)}</p>
          <p className="text-[13px] text-text-muted">
            {[tx(item.holder), !mine && t('vault.sharedBy', { name: ownerName || '…' })].filter(Boolean).join(' · ')}
            {item.shared && mine && ' · 👫'}
          </p>
        </div>
        {expired && <span className="chip chip-bad">{t('vault.expired')}</span>}
        {soon && <span className="chip chip-warn">{t('vault.expiresSoon')}</span>}
        {/* Coffre commun : on modifie aussi ce que l'autre a partage */}
        {!readOnly && <EditButton onClick={onEdit} label={t('vault.edit')} />}
      </div>

      {masked && (
        <div className="mt-3 flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2">
          {plain && <span className="shrink-0 text-[12px] text-text-muted">{t('vault.ref')}</span>}
          <span className="num min-w-0 flex-1 truncate font-mono text-[15px] tracking-wider">{masked}</span>
          {!plain && item.number && item.number.length > 4 && (
            <button onClick={() => setShow((v) => !v)} className="text-[12px] font-semibold text-text-muted">
              {show ? t('vault.hide') : t('vault.show')}
            </button>
          )}
          <button
            onClick={async () => {
              await navigator.clipboard?.writeText(item.number ?? '')
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1500)
            }}
            className="text-[12px] font-semibold text-accent"
          >
            {copied ? t('vault.copied') : t('vault.copy')}
          </button>
        </div>
      )}

      {isCard && <CardDetails item={item} />}

      {item.expires && !isCard && (
        <p className="mt-2 text-[13px] text-text-muted">
          {t('vault.f.expires')} <span className="num font-semibold text-text-soft">{shortDate(item.expires, locale)}</span>
        </p>
      )}

      {(item.phone || item.email || item.url) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {item.phone && (
            <a href={`tel:${item.phone.replace(/\s/g, '')}`} className="btn btn-xs btn-accent">
              📞 {t('vault.call')} <span className="num font-normal opacity-90">{item.phone}</span>
            </a>
          )}
          {item.email && (
            <a href={`mailto:${item.email}`} className="btn btn-xs">
              ✉️ {t('vault.mail')}
            </a>
          )}
          {item.url && (
            <a href={item.url} target="_blank" rel="noreferrer" className="btn btn-xs">
              🔗
            </a>
          )}
        </div>
      )}

      {item.files.length > 0 && (
        <div className="nav-scroll mt-3 flex gap-2 overflow-x-auto">
          {item.files.map((f, i) =>
            urls[f] ? (
              /\.pdf$/i.test(f) ? (
                <a key={f} href={urls[f]} target="_blank" rel="noreferrer" className="flex h-20 w-20 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-2 text-2xl">
                  📄
                </a>
              ) : (
                <button key={f} onClick={() => onView(i)} className="h-20 w-28 shrink-0 overflow-hidden rounded-xl border border-line bg-white">
                  <img src={urls[f]} alt="" className="h-full w-full object-cover" />
                </button>
              )
            ) : null,
          )}
        </div>
      )}
      {item.files.some((f) => urls[f]) && (
        <div className="mt-2">
          <SaveButton
            files={item.files
              .filter((f) => urls[f])
              .map((f, i, all) => ({ url: urls[f], name: `${tx(item.title) ?? item.title}${all.length > 1 ? ` ${i + 1}` : ''}` }))}
          />
        </div>
      )}

      {item.notes && <Notes text={tx(item.notes) ?? ''} open={isFlight} />}
    </li>
  )
}

/**
 * Notes rangees : « ━ Titre » = intertitre, « Libelle : valeur » = ligne de tableau,
 * le reste en paragraphe. Repliees au-dela de 3 lignes (sauf les vols, tout ouverts).
 */
function Notes({ text, open }: { text: string; open: boolean }) {
  const { t } = useI18n()
  const lines = text.split('\n')
  const long = !open && (lines.length > 3 || text.length > 200)
  const [expanded, setExpanded] = useState(false)
  const shown = long && !expanded ? lines.slice(0, 2) : lines
  return (
    <div className="mt-3 text-[14px] text-text-soft">
      {shown.map((line, i) => {
        const l = line.trim()
        if (!l) return <div key={i} className="h-2" />
        if (l.startsWith('━')) {
          return (
            <p key={i} className="mt-3 mb-1 text-[12px] font-extrabold uppercase tracking-wide text-accent">
              {l.replace(/^━+\s*/, '')}
            </p>
          )
        }
        const m = l.match(/^([^:]{2,30}?)\s:\s(.+)$/)
        if (m) {
          return (
            <div key={i} className="flex gap-3 border-b border-line/60 py-1.5 last:border-b-0">
              <span className="w-28 shrink-0 text-[12.5px] text-text-muted">{m[1]}</span>
              <span className="min-w-0 flex-1 font-semibold text-text">{m[2]}</span>
            </div>
          )
        }
        return (
          <p key={i} className={`py-0.5 ${l.startsWith('⚠️') ? 'font-bold text-amber-600' : ''}`}>
            {l}
          </p>
        )
      })}
      {long && (
        <button onClick={() => setExpanded((v) => !v)} className="mt-1 text-[12.5px] font-semibold text-accent">
          {expanded ? `${t('vault.less')} ▴` : `${t('vault.more')} ▾`}
        </button>
      )}
    </div>
  )
}

/**
 * Carte bancaire : numero, expiration et CVC, caches par defaut,
 * chacun copiable d'un geste (pour payer en ligne si la carte est perdue).
 */
function CardDetails({ item }: { item: VaultItem }) {
  const { t } = useI18n()
  const [show, setShow] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const { pan, cvc } = splitCard(item.number)
  const exp = item.expires ? cardExpiry(item.expires) : ''
  if (!pan && !exp) return null
  const full = pan.length > 4
  const copy = async (key: string, value: string) => {
    try {
      await navigator.clipboard?.writeText(value)
    } catch {
      return
    }
    setCopied(key)
    window.setTimeout(() => setCopied((k) => (k === key ? null : k)), 1500)
  }
  const rows: { key: string; label: string; value: string; shown: string; secret: boolean }[] = []
  if (pan)
    rows.push({ key: 'pan', label: t('vault.card.number'), value: pan, shown: full && show ? groupCard(pan) : `•••• ${pan.slice(-4)}`, secret: full })
  if (exp) rows.push({ key: 'exp', label: t('vault.card.expires'), value: exp, shown: exp, secret: false })
  if (cvc) rows.push({ key: 'cvc', label: t('vault.card.cvc'), value: cvc, shown: show ? cvc : '•••', secret: true })
  const canCopy = (r: (typeof rows)[number]) => r.key !== 'pan' || full

  return (
    <div className="mt-3 overflow-hidden rounded-xl bg-surface-2">
      {rows.map((r, i) => (
        <div key={r.key} className={`flex items-center gap-2 px-3 py-2 ${i ? 'border-t border-line' : ''}`}>
          <span className="w-16 shrink-0 text-[12px] text-text-muted">{r.label}</span>
          <span className="num min-w-0 flex-1 truncate font-mono text-[15px] tracking-wider">{r.shown}</span>
          {canCopy(r) && (
            <button onClick={() => copy(r.key, r.value)} className="shrink-0 text-[12px] font-semibold text-accent">
              {copied === r.key ? t('vault.copied') : t('vault.copy')}
            </button>
          )}
        </div>
      ))}
      {rows.some((r) => r.secret) && (
        <button onClick={() => setShow((v) => !v)} className="w-full border-t border-line px-3 py-2 text-[12px] font-semibold text-text-muted">
          {show ? `🙈 ${t('vault.hide')}` : `👁️ ${t('vault.show')}`}
        </button>
      )}
    </div>
  )
}

/** Photo ou QR en plein ecran, sur fond blanc, pour le scan a l'aeroport. */
function Viewer({ urls, index, onClose }: { urls: string[]; index: number; onClose: () => void }) {
  const { t } = useI18n()
  const [i, setI] = useState(index)
  return <Lightbox urls={urls} index={i} onIndexChange={setI} onClose={onClose} caption={`💡 ${t('vault.qrHint')}`} light />
}

function VaultForm({
  kind: initialKind,
  item,
  userId,
  onClose,
  onSaved,
}: {
  kind: VaultKind
  item?: VaultItem
  userId: string
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useI18n()
  const { show, keep } = useTxForm()
  const [kind, setKind] = useState<VaultKind>(initialKind)
  const [form, setForm] = useState<VaultInput>({
    kind: initialKind,
    title: show(item?.title) ?? '',
    holder: item?.holder ?? '',
    number: item?.number ?? '',
    expires: item?.expires ?? null,
    phone: item?.phone ?? '',
    email: item?.email ?? '',
    url: item?.url ?? '',
    notes: show(item?.notes) ?? '',
    shared: item?.shared ?? true,
  })
  const [card, setCard] = useState(() => splitCard(item?.kind === 'card' ? item.number : ''))
  const [files, setFiles] = useState<File[]>([])
  const [removed, setRemoved] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmDel, setConfirmDel] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const set = <K extends keyof VaultInput>(k: K, v: VaultInput[K]) => setForm((f) => ({ ...f, [k]: v }))

  async function save() {
    if (!form.title.trim()) return
    setBusy(true)
    setError(null)
    try {
      const clean: VaultInput = {
        ...form,
        kind,
        title: keep(item?.title, form.title.trim()),
        holder: form.holder?.trim() || null,
        number: kind === 'card' ? joinCard(card.pan, card.cvc) : form.number?.replace(/\s+/g, ' ').trim() || null,
        phone: form.phone?.trim() || null,
        email: form.email?.trim() || null,
        url: form.url?.trim() || null,
        notes: keep(item?.notes, form.notes?.trim()) || null,
      }
      await saveVaultItem(userId, clean, files, item, removed)
      onSaved()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  const showNumber = kind !== 'contact'
  const showExpiry = kind === 'identity' || kind === 'card' || kind === 'insurance' || kind === 'other'
  const showContact = kind === 'contact' || kind === 'card' || kind === 'insurance' || kind === 'ticket'

  return (
    <Portal><div className="fixed inset-0 z-[1300] flex items-end justify-center bg-black/40 backdrop-blur-sm sm:items-center" onClick={onClose}>
      <div
        className="panel-enter max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-[30px] bg-bg p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] shadow-[var(--shadow-lg)] sm:rounded-[30px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-line-strong sm:hidden" />
        <div className="flex items-center justify-between">
          <h2 className="text-[1.4rem] font-extrabold">{item ? t('vault.edit') : t('vault.new')}</h2>
          <button onClick={onClose} className="btn btn-quiet btn-xs">{t('common.close')}</button>
        </div>

        <div className="nav-scroll -mx-1 mt-4 flex gap-1.5 overflow-x-auto px-1 pb-1">
          {KINDS.map((k) => (
            <button key={k} onClick={() => setKind(k)} className={`pill shrink-0 ${kind === k ? 'pill-active' : ''}`}>
              {t(`vault.kind.${k}` as Key)}
            </button>
          ))}
        </div>

        <div className="mt-4 space-y-3">
          <Field label={t('vault.f.title')} value={form.title} onChange={(v) => set('title', v)} placeholder={t(`vault.f.ph.${kind}` as Key)} autoFocus />
          <Field label={t('vault.f.holder')} value={form.holder ?? ''} onChange={(v) => set('holder', v)} />
          {showNumber && kind !== 'card' && (
            <Field label={t('vault.f.number')} value={form.number ?? ''} onChange={(v) => set('number', v)} mono />
          )}
          {kind === 'card' && (
            <>
              <Field
                label={t('vault.card.number')}
                value={groupCard(card.pan)}
                onChange={(v) => setCard((c) => ({ ...c, pan: v.replace(/\D/g, '').slice(0, 19) }))}
                inputMode="numeric"
                mono
              />
              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="label">{t('vault.card.expires')}</label>
                  <input
                    type="month"
                    className="field num"
                    value={form.expires?.slice(0, 7) ?? ''}
                    onChange={(e) => {
                      const m = e.target.value // AAAA-MM -> dernier jour du mois
                      if (!m) return set('expires', null)
                      const [y, mo] = m.split('-').map(Number)
                      set('expires', `${m}-${String(new Date(y, mo, 0).getDate()).padStart(2, '0')}`)
                    }}
                  />
                </div>
                <div className="w-24">
                  <Field
                    label={t('vault.card.cvc')}
                    value={card.cvc}
                    onChange={(v) => setCard((c) => ({ ...c, cvc: v.replace(/\D/g, '').slice(0, 4) }))}
                    inputMode="numeric"
                    mono
                  />
                </div>
              </div>
              <p className="text-[12px] leading-snug text-text-muted">🔒 {t('vault.f.cardHint')}</p>
            </>
          )}
          {showExpiry && kind !== 'card' && (
            <div>
              <label className="label">{t('vault.f.expires')}</label>
              <input type="date" className="field num" value={form.expires ?? ''} onChange={(e) => set('expires', e.target.value || null)} />
            </div>
          )}
          {showContact && (
            <>
              <Field label={t('vault.f.phone')} value={form.phone ?? ''} onChange={(v) => set('phone', v)} inputMode="tel" />
              <Field label={t('vault.f.email')} value={form.email ?? ''} onChange={(v) => set('email', v)} inputMode="email" />
            </>
          )}
          <div>
            <label className="label">{t('vault.f.notes')}</label>
            <textarea className="field min-h-20 resize-y" value={form.notes ?? ''} onChange={(e) => set('notes', e.target.value)} />
          </div>

          <div>
            <label className="label">{t('vault.f.files')}</label>
            <div className="flex flex-wrap gap-2">
              {(item?.files ?? []).filter((f) => !removed.includes(f)).map((f) => (
                <button key={f} onClick={() => setRemoved((r) => [...r, f])} className="chip">
                  📎 {f.split('/').pop()?.slice(0, 8)} ✕
                </button>
              ))}
              {files.map((f, i) => (
                <button key={i} onClick={() => setFiles((list) => list.filter((_, k) => k !== i))} className="chip chip-accent">
                  📎 {f.name.slice(0, 16)} ✕
                </button>
              ))}
              <button onClick={() => input.current?.click()} className="btn btn-xs">
                📷 +
              </button>
            </div>
            <input
              ref={input}
              type="file"
              accept="image/*,application/pdf"
              multiple
              className="hidden"
              onChange={(e) => setFiles((list) => [...list, ...Array.from(e.target.files ?? [])])}
            />
          </div>

          <label className="flex items-center gap-2.5 rounded-2xl border border-line bg-surface px-3.5 py-3 text-[14px]">
            <input type="checkbox" checked={form.shared} onChange={(e) => set('shared', e.target.checked)} />
            👫 {t('vault.f.shared')}
          </label>
        </div>

        {error && <p className="notice notice-bad mt-4">{error}</p>}

        <div className="mt-5 flex gap-2">
          <button onClick={() => void save()} disabled={busy || !form.title.trim()} className="btn btn-accent flex-1">
            {busy ? t('common.saving') : t('common.save')}
          </button>
          {item && (
            <button
              onClick={async () => {
                if (!confirmDel) return setConfirmDel(true)
                await deleteVaultItem(item)
                onSaved()
              }}
              className={`btn ${confirmDel ? 'border-red-500/60 text-red-500' : 'btn-quiet'}`}
            >
              {confirmDel ? t('vault.deleteConfirm') : t('vault.delete')}
            </button>
          )}
        </div>
      </div>
    </div></Portal>
  )
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  inputMode,
  mono,
  autoFocus,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  placeholder?: string
  inputMode?: 'numeric' | 'tel' | 'email'
  mono?: boolean
  autoFocus?: boolean
}) {
  return (
    <div>
      <label className="label">{label}</label>
      <input
        className={`field ${mono ? 'num font-mono tracking-wider' : ''}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        inputMode={inputMode}
        autoFocus={autoFocus}
        autoComplete="off"
      />
    </div>
  )
}
