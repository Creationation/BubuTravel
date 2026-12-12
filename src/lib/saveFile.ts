/**
 * Enregistrer un fichier (photo, PDF, billet) sur le telephone.
 * - Dans l'APK (1.4+) : la WebView Android ignore les telechargements, donc
 *   on passe le fichier a l'app native (window.BubuNative.saveBase64), qui le
 *   range dans Telechargements/BuBuTravel et l'ouvre.
 * - Dans le navigateur / la PWA : lien de telechargement classique.
 * - Dernier recours : ouvrir le fichier (on peut alors l'enregistrer a la main).
 */
type Native = { saveBase64?: (name: string, mime: string, b64: string) => string }

const EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
}

export const hasNativeSave = () => typeof (window as unknown as { BubuNative?: Native }).BubuNative?.saveBase64 === 'function'

function fileName(url: string, wanted: string | undefined, mime: string) {
  let base = wanted?.trim() || ''
  if (!base) {
    try {
      base = decodeURIComponent(new URL(url, window.location.href).pathname.split('/').pop() || '')
    } catch {
      base = ''
    }
  }
  base = base.replace(/[\\/:*?"<>|#]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'bubutravel'
  const ext = EXT[mime.split(';')[0].trim()]
  return ext && !base.toLowerCase().endsWith(`.${ext}`) && !(ext === 'jpg' && /\.jpe?g$/i.test(base)) ? `${base}.${ext}` : base
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

/** 'saved' = range sur le telephone ; 'opened' = ouvert seulement (a enregistrer a la main) */
export async function saveFile(url: string, name?: string): Promise<'saved' | 'opened' | 'update'> {
  // Ancien APK (1.3) : la WebView jette les telechargements, on ouvre le fichier
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
  if (cap?.isNativePlatform?.() && !hasNativeSave()) {
    window.open(url, '_blank')
    return 'update'
  }
  let blob: Blob
  try {
    const res = await fetch(url)
    if (!res.ok) throw new Error(String(res.status))
    blob = await res.blob()
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer')
    return 'opened'
  }
  const mime = blob.type || 'application/octet-stream'
  const fname = fileName(url, name, mime)
  const native = (window as unknown as { BubuNative?: Native }).BubuNative
  if (native?.saveBase64) {
    const out = native.saveBase64(fname, mime, await toBase64(blob))
    if (out === 'ok') return 'saved'
    throw new Error(out || 'save failed')
  }
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = fname
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(href), 4000)
  return 'saved'
}
