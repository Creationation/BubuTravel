import { supabase } from './supabase'

/**
 * Pont vers BubuCloud : toutes les photos de BuBuTravel vont dans le stockage Cloudflare R2
 * de BubuCloud (dossier commun "BuBuTravel"), jamais dans Supabase.
 *
 * - envoi : original tel quel (qualite BubuCloud) + miniature webp ~480 px faite sur le telephone
 * - affichage : on montre toujours la MINIATURE (quelques dizaines de Ko) ; l'original n'est
 *   charge que dans la visionneuse. Les liens signes valent 12 h et sont gardes sur l'appareil,
 *   donc une photo deja vue s'affiche tout de suite (cache du navigateur, meme lien).
 * - les demandes de liens sont groupees : une seule requete pour toute une liste.
 *
 * Adresse et cle "publishable" de BubuCloud : publiques par conception (comme dans l'app BubuCloud).
 */
const CLOUD_URL = 'https://qfcfstpbjnytkxticzxi.supabase.co'
const CLOUD_KEY = 'sb_publishable_PMA4DkUGa_DXwJvAZX1Org_ufedrbAb'
const BRIDGE = `${CLOUD_URL}/functions/v1/bubutravel-bridge`

export type CloudPhoto = { file_id: string; key: string; thumb_key: string | null; name: string; width: number | null; height: number | null }

async function token() {
  const { data } = await supabase.auth.getSession()
  const t = data.session?.access_token
  if (!t) throw new Error('Connexion requise')
  return t
}

async function call(body: BodyInit, json: boolean) {
  const r = await fetch(BRIDGE, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, apikey: CLOUD_KEY, ...(json ? { 'Content-Type': 'application/json' } : {}) },
    body,
  })
  const out = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(out.error === 'non autorise' ? 'BubuCloud : compte introuvable (meme e-mail que BuBuTravel requis)' : `BubuCloud : ${out.error || r.status}`)
  return out
}

/** Miniature webp (cote long 480 px), orientation du telephone respectee */
async function thumbnail(file: File): Promise<{ thumb: Blob | null; width: number | null; height: number | null }> {
  try {
    const full = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const width = full.width, height = full.height
    const k = Math.min(1, 480 / Math.max(width, height))
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(width * k)); c.height = Math.max(1, Math.round(height * k))
    c.getContext('2d')!.drawImage(full, 0, 0, c.width, c.height)
    full.close()
    const thumb = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/webp', 0.78))
    return { thumb, width, height }
  } catch {
    return { thumb: null, width: null, height: null }
  }
}

/** Envoie une photo dans BubuCloud (original + miniature) et renvoie sa reference */
export async function uploadToCloud(file: File, takenAt?: string): Promise<CloudPhoto> {
  const { thumb, width, height } = await thumbnail(file)
  const fd = new FormData()
  fd.set('action', 'upload')
  fd.set('file', file, file.name || 'photo.jpg')
  if (thumb) fd.set('thumb', thumb, 'thumb.webp')
  fd.set('name', file.name || `ticket-${Date.now()}.jpg`)
  if (width) fd.set('width', String(width))
  if (height) fd.set('height', String(height))
  fd.set('taken_at', takenAt || new Date(file.lastModified || Date.now()).toISOString())
  const r = await call(fd, false)
  const photo: CloudPhoto = { file_id: r.file_id, key: r.key, thumb_key: r.thumb_key, name: r.name, width: r.width, height: r.height }
  // la miniature qu'on vient de faire s'affiche tout de suite, sans aller-retour
  if (thumb && photo.thumb_key) local.set(photo.thumb_key, URL.createObjectURL(thumb))
  return photo
}

/** Met la photo dans la corbeille BubuCloud (30 jours), jamais d'effacement direct */
export async function removeFromCloud(key: string) {
  await call(JSON.stringify({ action: 'remove', key }), true)
}

/* ---------------- liens signes : cache + requetes groupees ---------------- */
const STORE = 'bubutravel:cloud-urls'
const MARGIN = 30 * 60 * 1000 // un lien qui expire dans moins de 30 min est redemande
const local = new Map<string, string>() // miniatures fraichement envoyees (blob:)
let mem: Record<string, { url: string; exp: number }> = (() => {
  try { return JSON.parse(localStorage.getItem(STORE) || '{}') } catch { return {} }
})()
function persist() {
  const now = Date.now()
  mem = Object.fromEntries(Object.entries(mem).filter(([, v]) => v.exp > now).slice(-600))
  try { localStorage.setItem(STORE, JSON.stringify(mem)) } catch { /* plein */ }
}
function cached(key: string) {
  const l = local.get(key); if (l) return l
  const v = mem[key]
  return v && v.exp - MARGIN > Date.now() ? v.url : null
}

let waiting = new Map<string, Array<(url: string | null) => void>>()
let timer = 0
function flush() {
  timer = 0
  const batch = waiting; waiting = new Map()
  const keys = [...batch.keys()]
  call(JSON.stringify({ action: 'sign', keys }), true)
    .then((r: { urls: Record<string, string> }) => {
      const exp = Date.now() + 12 * 3600 * 1000
      for (const [k, url] of Object.entries(r.urls || {})) mem[k] = { url, exp }
      persist()
      for (const [k, cbs] of batch) cbs.forEach((cb) => cb(r.urls?.[k] ?? null))
    })
    .catch(() => { for (const cbs of batch.values()) cbs.forEach((cb) => cb(null)) })
}

/** Lien affichable d'une cle BubuCloud (miniature ou original) */
export function cloudUrl(key: string): Promise<string | null> {
  const c = cached(key)
  if (c) return Promise.resolve(c)
  return new Promise((res) => {
    const l = waiting.get(key)
    if (l) l.push(res); else waiting.set(key, [res])
    if (!timer) timer = window.setTimeout(flush, 25)
  })
}
export const cloudUrlNow = cached
