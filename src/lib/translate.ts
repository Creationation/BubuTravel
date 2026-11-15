import type { Lang } from './types'

/**
 * Outils de la traduction du contenu (ce que les voyageurs ecrivent et ce que
 * l'IA a genere) : l'interface passe par i18n, le contenu passe par ici.
 */

/** Empreinte courte et stable d'un texte (cyrb53), assez pour un cache. */
export function textHash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + text.length.toString(36)
}

const FR_WORDS = new Set([
  'le', 'la', 'les', 'des', 'du', 'un', 'une', 'et', 'est', 'pour', 'avec', 'dans', 'sur', 'au', 'aux', 'ce', 'cette',
  'qui', 'que', 'pas', 'plus', 'tres', 'très', 'nous', 'vous', 'on', 'il', 'elle', 'sont', 'mais', 'ou', 'où', 'faire',
  'jour', 'jours', 'nuit', 'avant', 'apres', 'après', 'chez', 'sans', 'aussi', 'votre', 'notre', 'reserver', 'réserver',
  'arrivee', 'arrivée', 'depart', 'départ', 'heure', 'heures', 'prix', 'gratuit', 'marche', 'marché', 'plage', 'visite',
])
const EN_WORDS = new Set([
  'the', 'and', 'with', 'for', 'of', 'is', 'to', 'you', 'in', 'on', 'at', 'your', 'are', 'this', 'that', 'it', 'be',
  'from', 'by', 'or', 'an', 'we', 'our', 'not', 'but', 'have', 'has', 'can', 'will', 'day', 'days', 'night', 'before',
  'after', 'book', 'booking', 'free', 'market', 'beach', 'visit', 'check', 'hours', 'price', 'open', 'closed', 'best',
])

/**
 * Langue probable d'un texte : 'fr', 'en' ou null si on ne peut pas dire
 * (nom propre, chiffres, mot isole). Volontairement prudent.
 */
export function guessLang(text: string): Lang | null {
  const words = text.toLowerCase().match(/[a-zàâäçéèêëîïôöùûüœ']+/g) ?? []
  let fr = 0
  let en = 0
  for (const w of words) {
    const bare = w.replace(/^(l|d|qu|n|s|j|c)'/, '')
    if (FR_WORDS.has(w) || FR_WORDS.has(bare) || w !== bare) fr++
    if (EN_WORDS.has(w)) en++
  }
  if (/[àâçéèêëîïôûùœ]/i.test(text)) fr += 2
  if (/\b(I'm|don't|it's|you're|can't|won't)\b/i.test(text)) en += 2
  if (fr === en) return null
  return fr > en ? 'fr' : 'en'
}

/** Ce qui ne se traduit jamais : vide, chiffres, liens, emails, telephones, codes. */
export function isTranslatable(text: string | null | undefined): text is string {
  if (!text) return false
  const s = text.trim()
  if (s.length < 3) return false
  if (!/[a-zA-Zà-ÿ]{3}/.test(s)) return false
  if (/^(https?:\/\/|www\.)\S+$/i.test(s)) return false
  if (/^\S+@\S+\.\S+$/.test(s)) return false
  if (/^[+\d\s().-]+$/.test(s)) return false
  return true
}

/** Faut-il demander une traduction vers `lang` ? */
export function needsTranslation(text: string, lang: Lang): boolean {
  if (!isTranslatable(text)) return false
  const guess = guessLang(text)
  // Deja dans la bonne langue : rien a faire
  if (guess === lang) return false
  // Indetermine et court (un nom, un mot) : on demande quand meme, l'IA le
  // rend tel quel si c'est un nom propre, et la reponse reste en cache.
  return true
}
