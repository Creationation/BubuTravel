import { countryKey } from './worldCountries'
import { currentLang } from '../i18n/current'

/**
 * Les pays sont enregistres en francais (« Thaïlande »). A l'affichage, on
 * les montre dans la langue de l'utilisateur, via le code ISO.
 */
let codes: Map<string, string> | null = null

function codeMap(): Map<string, string> {
  if (codes) return codes
  codes = new Map()
  try {
    const names = [new Intl.DisplayNames(['fr'], { type: 'region' }), new Intl.DisplayNames(['en'], { type: 'region' })]
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    for (const a of A)
      for (const b of A) {
        const code = a + b
        for (const dn of names) {
          try {
            const n = dn.of(code)
            if (n && n !== code && !codes.has(countryKey(n))) codes.set(countryKey(n), code)
          } catch {
            // code inexistant
          }
        }
      }
  } catch {
    // Intl.DisplayNames absent : on garde les noms tels quels
  }
  // Ecritures courantes que Intl ne donne pas (ou codes ISO saisis tels quels)
  for (const [alias, code] of Object.entries(ALIASES)) if (!codes.has(alias)) codes.set(alias, code)
  return codes
}

const ALIASES: Record<string, string> = {
  vietnam: 'VN',
  thailande: 'TH',
  usa: 'US',
  etatsunis: 'US',
  unitedstates: 'US',
  uk: 'GB',
  angleterre: 'GB',
  england: 'GB',
  grandebretagne: 'GB',
  greatbritain: 'GB',
  birmanie: 'MM',
  burma: 'MM',
  hollande: 'NL',
  holland: 'NL',
  coreedusud: 'KR',
  southkorea: 'KR',
  korea: 'KR',
  czechrepublic: 'CZ',
  republiquetcheque: 'CZ',
}

const display = new Map<string, Intl.DisplayNames>()
let codeSet: Set<string> | null = null
const keyCache = new Map<string, string>()

/**
 * Nom du pays dans la langue courante, quelle que soit la facon dont il a ete
 * saisi (« Thailand » s'affiche « Thaïlande » en francais, et inversement).
 */
export function countryName(raw: string | null | undefined): string {
  if (!raw) return ''
  const lang = currentLang()
  const code = countryCode(raw)
  if (!code) return raw
  try {
    if (!display.has(lang)) display.set(lang, new Intl.DisplayNames([lang], { type: 'region' }))
    return display.get(lang)!.of(code) ?? raw
  } catch {
    return raw
  }
}

/** Categories proposees par defaut : affichees dans la langue courante. */
const CATEGORY_EN: Record<string, string> = {
  ville: 'City',
  nature: 'Nature',
  plage: 'Beach',
  musee: 'Museum',
  restaurant: 'Restaurant',
  hebergement: 'Accommodation',
}

const CATEGORY_FR: Record<string, string> = {
  city: 'Ville',
  nature: 'Nature',
  beach: 'Plage',
  museum: 'Musée',
  restaurant: 'Restaurant',
  accommodation: 'Hébergement',
}

/** Categorie par defaut dans la langue courante, qu'elle ait ete creee en francais ou en anglais. */
export function categoryLabel(name: string | null | undefined): string {
  if (!name) return ''
  const key = countryKey(name)
  if (currentLang() === 'fr') return CATEGORY_FR[key] ?? name
  return CATEGORY_EN[key] ?? name
}

/** Code ISO d'un pays quel que soit son ecriture (« Thaïlande », « Thailand »...). */
export function countryCode(raw: string | null | undefined): string {
  if (!raw) return ''
  const s = raw.trim()
  if (/^[A-Z]{2}$/.test(s)) {
    codeSet ??= new Set(codeMap().values())
    if (codeSet.has(s)) return s
  }
  const key = countryKey(s)
  let hit = keyCache.get(key)
  if (hit === undefined) {
    hit = codeMap().get(key) ?? ''
    keyCache.set(key, hit)
  }
  return hit
}

/**
 * Identifiant stable d'un pays pour comparer et regrouper : le code ISO, ou a
 * defaut le nom sans accents ni espaces. Vide si aucun pays.
 */
export function countryId(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return ''
  return countryCode(raw) || `~${countryKey(raw)}`
}

/** Deux ecritures designent-elles le meme pays ? (« Viêt Nam » = « Vietnam ») */
export function sameCountryName(a: string | null | undefined, b: string | null | undefined): boolean {
  const ia = countryId(a)
  return ia !== '' && ia === countryId(b)
}

/** Liste de pays sans doublons d'ecriture, dans l'ordre d'apparition. */
export function uniqueCountries(list: (string | null | undefined)[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const c of list) {
    const id = countryId(c)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(c!.trim())
  }
  return out
}
