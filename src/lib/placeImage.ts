/**
 * Photo d'illustration d'un lieu, cherchee sur Wikipedia (photos sous
 * licence libre, API ouverte aux navigateurs avec origin=*). On essaie le
 * francais puis l'anglais, avec le nom du lieu et sa ville.
 *
 * Renvoie l'URL d'une vignette, ou '' si rien n'a ete trouve : la chaine
 * vide est enregistree pour ne pas refaire la recherche a chaque ouverture.
 */

type WikiPage = { index?: number; title: string; thumbnail?: { source: string } }

/** Mots qui ne disent pas de quel lieu il s'agit. */
const STOP = new Set(['the', 'and', 'des', 'les', 'une', 'aux', 'sur', 'avec', 'pour', 'chez', 'from', 'wat', 'rue', 'bar', 'spa', 'cafe', 'park', 'parc', 'road', 'street', 'market', 'marche', 'temple', 'beach', 'plage', 'museum', 'musee', 'house', 'maison', 'hotel', 'restaurant', 'island', 'city', 'ville', 'night'])
const words = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w))

/**
 * La page trouvee parle-t-elle bien de ce lieu ? Au moins un mot du nom doit
 * etre dans son titre : sinon on risque la photo d'un autre endroit (un parc
 * pour un salon de massage), et mieux vaut pas de photo qu'une fausse.
 */
export function titleMatches(name: string, title: string): boolean {
  const t = new Set(words(title))
  return words(name).some((w) => t.has(w))
}

async function searchWiki(lang: 'fr' | 'en', query: string, name: string): Promise<string> {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrsearch: query,
    gsrlimit: '4',
    gsrnamespace: '0',
    prop: 'pageimages',
    piprop: 'thumbnail',
    pithumbsize: '480',
  })
  const res = await fetch(`https://${lang}.wikipedia.org/w/api.php?${params}`)
  if (!res.ok) return ''
  const data = (await res.json()) as { query?: { pages?: Record<string, WikiPage> } }
  const pages = Object.values(data.query?.pages ?? {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99))
  // On ignore les cartes et drapeaux, qui n'illustrent pas un lieu a visiter
  const hit = pages.find(
    (p) => p.thumbnail?.source && titleMatches(name, p.title) && !/(map|carte|flag|drapeau|locator|location|\.svg)/i.test(p.thumbnail.source),
  )
  return hit?.thumbnail?.source ?? ''
}

/** Nom nettoye : « Wat Pho (Bouddha couché) » -> « Wat Pho » */
function cleanName(name: string): string {
  return name.replace(/\(.*?\)/g, '').replace(/\s+[–-]\s+.*/, '').trim()
}

export async function findPlaceImage(name: string, city: string | null, country: string): Promise<string> {
  const base = cleanName(name)
  const attempts: ['fr' | 'en', string][] = [
    ['fr', `${base} ${city ?? ''}`.trim()],
    ['en', `${base} ${city ?? ''}`.trim()],
    ['en', base],
    ['fr', `${base} ${country}`.trim()],
  ]
  for (const [lang, q] of attempts) {
    try {
      const url = await searchWiki(lang, q, base)
      if (url) return url
    } catch {
      // Reseau indisponible : on reessaiera plus tard (null reste null)
      throw new Error('offline')
    }
  }
  return ''
}
