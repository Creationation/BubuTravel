import { supabase } from './supabase'

/**
 * Coffre personnel : copie de secours des papiers, cartes, numeros et
 * billets, en cas de perte ou de vol. Prive par defaut, partageable avec les
 * compagnons de voyage, protege par un code a 5 chiffres.
 */

export type VaultKind = 'identity' | 'card' | 'contact' | 'insurance' | 'ticket' | 'flight' | 'other'

export type VaultItem = {
  id: string
  user_id: string
  kind: VaultKind
  title: string
  holder: string | null
  number: string | null
  expires: string | null
  phone: string | null
  email: string | null
  url: string | null
  notes: string | null
  files: string[]
  shared: boolean
  position: number
  created_at: string
}

/**
 * Carte bancaire : `number` contient le numero, ou « numero|CVC ».
 * Le CVC voyage dans la meme colonne (pas de migration a appliquer).
 * Les anciennes fiches (4 derniers chiffres seuls) restent lisibles telles quelles.
 */
export function splitCard(n: string | null | undefined): { pan: string; cvc: string } {
  const [pan = '', cvc = ''] = (n ?? '').split('|')
  return { pan: pan.replace(/\D/g, ''), cvc: cvc.replace(/\D/g, '') }
}
export function joinCard(pan: string, cvc: string): string | null {
  const p = pan.replace(/\D/g, '').slice(0, 19)
  const c = cvc.replace(/\D/g, '').slice(0, 4)
  return p ? (c ? `${p}|${c}` : p) : null
}
/** 1234123412341234 -> 1234 1234 1234 1234 */
export const groupCard = (pan: string) => pan.replace(/(\d{4})(?=\d)/g, '$1 ')
/** 2031-11-30 -> 11/31 */
export const cardExpiry = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(2, 4)}`

export type VaultInput =Omit<VaultItem, 'id' | 'user_id' | 'created_at' | 'files' | 'position'>

const BUCKET = 'vault'
const db = () => supabase as unknown as { from: (t: string) => ReturnType<typeof supabase.from> }

/* Copie locale des donnees du coffre : tout reste lisible sans reseau. */
let owner = ''
/** Vrai quand Supabase a une session valide (donc des reponses fiables). */
let live = false
const LAST_ACCOUNT = 'bubutravel:dernier-compte'
/**
 * Les copies locales sont rangees par compte : deux comptes, deux coffres.
 * Sans session (hors ligne, jeton expire), on relit le dernier compte ouvert
 * sur cet appareil.
 */
/**
 * Sans reseau, Supabase peut rester bloque de longues secondes (jeton expire
 * qu'il essaie de renouveler) : chaque appel du coffre a donc un delai maximum,
 * apres quoi on lit la copie gardee sur l'appareil.
 */
function withTimeout<T>(p: PromiseLike<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('delai depasse')), ms)
    Promise.resolve(p).then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}
/** Compte du telephone, lu directement dans le stockage (aucun reseau). */
function localOwner(): string {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? ''
      if (!/^sb-.+-auth-token$/.test(k)) continue
      const id = (JSON.parse(localStorage.getItem(k) ?? 'null') as { user?: { id?: string } } | null)?.user?.id
      if (id) return id
    }
    return localStorage.getItem(LAST_ACCOUNT) ?? ''
  } catch {
    return ''
  }
}
async function resolveOwner() {
  if (!navigator.onLine) {
    live = false
    owner = localOwner()
    return
  }
  const { data } = await withTimeout(supabase.auth.getSession(), 5000).catch(() => ({ data: { session: null } }))
  live = Boolean(data.session)
  owner = data.session?.user.id ?? localOwner()
}
/** Copie locale du coffre, lue tout de suite (affichage immediat, meme sans reseau). */
export function peekVault(): VaultItem[] {
  if (!owner) owner = localOwner()
  return loadLocal<VaultItem[]>('rows') ?? []
}
/** Copie de secours lisible sans compte ni reseau (page « coffre de secours »). */
export function hasOfflineVault(): boolean {
  try {
    const id = localStorage.getItem(LAST_ACCOUNT)
    return Boolean(id && localStorage.getItem(`bubutravel:coffre:${id}:rows`) && localStorage.getItem('bubutravel:vault-pin'))
  } catch {
    return false
  }
}
export async function loadOfflineVault(): Promise<VaultItem[]> {
  await resolveOwner()
  return loadLocal<VaultItem[]>('rows') ?? []
}
function saveLocal(key: string, value: unknown) {
  // Sans session, une liste vide renvoyee par le serveur ne veut rien dire :
  // on ne touche jamais a la copie de secours dans ce cas.
  if (!live || !owner) return
  try {
    localStorage.setItem(`bubutravel:coffre:${owner}:${key}`, JSON.stringify(value))
  } catch {
    // stockage plein ou bloque : on garde au moins l'affichage en ligne
  }
}
export function loadLocal<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(`bubutravel:coffre:${owner}:${key}`)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}
export { saveLocal as saveVaultLocal }

export async function fetchVault(): Promise<VaultItem[]> {
  await resolveOwner()
  try {
    if (!live || !navigator.onLine) throw new Error('hors ligne')
    const { data, error } = await withTimeout(db().from('vault_items').select('*').order('position').order('created_at') as unknown as PromiseLike<{ data: unknown; error: unknown }>, 10000)
    if (error) throw error
    const rows = (data ?? []) as unknown as VaultItem[]
    saveLocal('rows', rows)
    return rows
  } catch (err) {
    const cached = loadLocal<VaultItem[]>('rows')
    if (cached) return cached
    throw err
  }
}

async function uploadFiles(userId: string, files: File[]): Promise<string[]> {
  const paths: string[] = []
  for (const file of files) {
    // Le coffre garde le fichier original : billets, QR codes et documents
    // restent lisibles en plein zoom et telechargeables sans perte de qualite.
    const ext = (file.name.split('.').pop() || (file.type.split('/')[1] ?? 'bin')).toLowerCase()
    const path = `${userId}/${crypto.randomUUID()}.${ext}`
    const { error } = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type || undefined })
    if (error) throw error
    paths.push(path)
  }
  return paths
}

export async function saveVaultItem(
  userId: string,
  input: VaultInput,
  newFiles: File[],
  existing?: VaultItem,
  removed: string[] = [],
): Promise<VaultItem> {
  const added = await uploadFiles(userId, newFiles)
  const files = [...(existing?.files ?? []).filter((f) => !removed.includes(f)), ...added]
  const row = { ...input, files }
  const q = existing
    ? db().from('vault_items').update(row as never).eq('id', existing.id)
    : db().from('vault_items').insert(row as never)
  const { data, error } = await q.select().single()
  if (error) throw error
  if (removed.length) await supabase.storage.from(BUCKET).remove(removed)
  return data as unknown as VaultItem
}

export async function deleteVaultItem(item: VaultItem): Promise<void> {
  const { error } = await db().from('vault_items').delete().eq('id', item.id)
  if (error) throw error
  if (item.files.length) await supabase.storage.from(BUCKET).remove(item.files)
}

export async function signVaultFiles(paths: string[]): Promise<Record<string, string>> {
  if (!paths.length) return {}
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(paths, 60 * 15)
  if (error) throw error
  const out: Record<string, string> = {}
  for (const d of data ?? []) if (d.path && d.signedUrl) out[d.path] = d.signedUrl
  return out
}

/* ---------------------------------------------------------------- hors ligne */

const CACHE = 'bubutravel-coffre'
const key = (path: string) => `/hors-ligne/coffre/${path}`

/**
 * Garde une copie de tous les fichiers du coffre sur cet appareil. Appelee
 * toute seule a chaque ouverture du coffre en ligne : seuls les fichiers
 * manquants sont telecharges. Renvoie le nombre de fichiers disponibles.
 */
export async function cacheVaultOffline(items: VaultItem[]): Promise<number> {
  if (!('caches' in window)) return 0
  const paths = [...new Set(items.flatMap((i) => i.files))]
  const cache = await caches.open(CACHE)
  const missing: string[] = []
  for (const p of paths) if (!(await cache.match(key(p)))) missing.push(p)
  if (missing.length && navigator.onLine && live) {
    const urls = await withTimeout(signVaultFiles(missing), 10000).catch(() => ({}) as Record<string, string>)
    for (const p of missing) {
      if (!urls[p]) continue
      try {
        const res = await fetch(urls[p])
        if (res.ok) {
          await cache.put(key(p), new Response(await res.blob(), { headers: { 'Content-Type': res.headers.get('content-type') ?? '' } }))
        }
      } catch {
        // reseau coupe en route : on reessaiera a la prochaine ouverture
      }
    }
  }
  let n = 0
  for (const p of paths) if (await cache.match(key(p))) n++
  return n
}

/** Copie locale d'un fichier quelconque (reservations du voyage). */
export async function cacheUrl(id: string, url: () => Promise<string | null>): Promise<boolean> {
  if (!('caches' in window)) return false
  const cache = await caches.open(CACHE)
  if (await cache.match(key(`doc/${id}`))) return true
  if (!navigator.onLine) return false
  try {
    const u = await withTimeout(url(), 8000)
    if (!u) return false
    const res = await fetch(u)
    if (!res.ok) return false
    await cache.put(key(`doc/${id}`), new Response(await res.blob(), { headers: { 'Content-Type': res.headers.get('content-type') ?? '' } }))
    return true
  } catch {
    return false
  }
}

export async function cachedUrl(id: string): Promise<string | null> {
  if (!('caches' in window)) return null
  const hit = await (await caches.open(CACHE)).match(key(`doc/${id}`))
  return hit ? URL.createObjectURL(await hit.blob()) : null
}

/** URL affichable : copie locale si elle existe (hors reseau), sinon lien signe. */
export async function vaultFileUrls(paths: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  if ('caches' in window) {
    try {
      const cache = await caches.open(CACHE)
      for (const p of paths) {
        const hit = await cache.match(key(p))
        if (hit) out[p] = URL.createObjectURL(await hit.blob())
      }
    } catch {
      // pas de cache : liens signes
    }
  }
  const missing = paths.filter((p) => !out[p])
  if (missing.length && navigator.onLine) Object.assign(out, await withTimeout(signVaultFiles(missing), 8000).catch(() => ({})))
  return out
}

/* --------------------------------------------------------------------- code */

/**
 * Code a 5 chiffres. On garde seulement une empreinte PBKDF2 salee (en base,
 * pour tous les appareils, et en local pour deverrouiller hors ligne).
 */
const LOCAL = 'bubutravel:vault-pin'

async function digest(pin: string, salt: string): Promise<string> {
  const enc = new TextEncoder()
  const keyMat = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: 150_000, hash: 'SHA-256' },
    keyMat,
    256,
  )
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

type PinRecord = { salt: string; hash: string }

export async function loadPin(): Promise<PinRecord | null> {
  try {
    if (!navigator.onLine) throw new Error('hors ligne')
    const { data } = await withTimeout(db().from('vault_pins').select('salt, hash').maybeSingle() as unknown as PromiseLike<{ data: unknown }>, 5000)
    if (data) {
      localStorage.setItem(LOCAL, JSON.stringify(data))
      return data as unknown as PinRecord
    }
  } catch {
    // hors ligne : copie locale
  }
  try {
    const raw = localStorage.getItem(LOCAL)
    return raw ? (JSON.parse(raw) as PinRecord) : null
  } catch {
    return null
  }
}

export async function setPin(pin: string): Promise<void> {
  const salt = crypto.randomUUID()
  const hash = await digest(pin, salt)
  const { error } = await db()
    .from('vault_pins')
    .upsert({ salt, hash, updated_at: new Date().toISOString() } as never, { onConflict: 'user_id' })
  if (error) throw error
  localStorage.setItem(LOCAL, JSON.stringify({ salt, hash }))
}

export async function checkPin(pin: string, record: PinRecord): Promise<boolean> {
  return (await digest(pin, record.salt)) === record.hash
}
