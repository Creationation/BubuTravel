import { supabase } from './supabase'

/**
 * « Points a verifier » : une conversation speciale de l'assistant (titre en 🔔)
 * ou il range, une fois par jour, tout ce qui cloche dans le voyage (horaires
 * impossibles, nuits sans logement, papiers, fetes et fermetures...). On lui
 * repond dans la meme conversation pour en parler et corriger avec ses boutons.
 * Aucune nouvelle table : c'est une conversation comme les autres, reperee par
 * son titre ; la vue « deja lu » reste sur le telephone.
 */
export const WATCH_MARK = '🔔'
export const CHECK_MARK = '🔎'
const DAY_MS = 20 * 3600 * 1000

const db = () => supabase as unknown as { from: (t: string) => ReturnType<typeof supabase.from> }

export const isWatchTitle = (title?: string | null) => Boolean(title?.startsWith(WATCH_MARK))
export const isCheckMessage = (content?: string | null) => Boolean(content?.startsWith(CHECK_MARK))
export const watchTitle = (lang: string) => (lang === 'fr' ? `${WATCH_MARK} Points à vérifier` : `${WATCH_MARK} Things to check`)

export type WatchState = {
  convId: string | null
  reply: { content: string; created_at: string } | null
  lastCheck: string | null
  checking: boolean
}

export async function loadWatch(tripId: string, userId: string): Promise<WatchState> {
  const { data: convs } = await db()
    .from('assistant_conversations')
    .select('id,title')
    .eq('trip_id', tripId)
    .eq('user_id', userId)
    .like('title', `${WATCH_MARK}%`)
    .order('created_at')
    .limit(1)
  const convId = ((convs ?? []) as unknown as { id: string }[])[0]?.id ?? null
  if (!convId) return { convId: null, reply: null, lastCheck: null, checking: false }
  const { data } = await db()
    .from('assistant_messages')
    .select('role,content,status,created_at')
    .eq('conversation_id', convId)
    .order('created_at', { ascending: false })
    .limit(20)
  const msgs = (data ?? []) as unknown as { role: string; content: string; status: string; created_at: string }[]
  const reply = msgs.find((m) => m.role === 'assistant') ?? null
  const check = msgs.find((m) => m.role === 'user' && isCheckMessage(m.content)) ?? null
  const lastUser = msgs.find((m) => m.role === 'user') ?? null
  return {
    convId,
    reply: reply && { content: reply.content, created_at: reply.created_at },
    lastCheck: check?.created_at ?? null,
    // Une question (verification ou message de Diego) attend encore sa reponse
    checking: Boolean(lastUser && lastUser.status === 'pending' && (!reply || reply.created_at < lastUser.created_at)),
  }
}

/** Lignes numerotees de la derniere reponse = les points a regarder */
export function watchItems(content?: string | null): string[] {
  return (content ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\d+[.)]\s/.test(l))
    .map((l) => l.replace(/^\d+[.)]\s*/, '').replace(/\*\*/g, ''))
}

const seenKey = (convId: string) => `bubu-watch-seen:${convId}`
export const markWatchSeen = (convId: string) => localStorage.setItem(seenKey(convId), new Date().toISOString())
export const watchUnseen = (s: WatchState) =>
  Boolean(s.convId && s.reply && s.reply.created_at > (localStorage.getItem(seenKey(s.convId)) ?? ''))

/** Verification du jour a faire ? (voyage pas fini, derniere il y a plus de 20 h) */
export const watchDue = (s: WatchState, endDate: string | null | undefined, today: string) =>
  !s.checking && (!endDate || endDate >= today) && (!s.lastCheck || Date.now() - new Date(s.lastCheck).getTime() > DAY_MS)

function checkText(lang: string) {
  if (lang === 'en') {
    return `${CHECK_MARK} Trip check
Go through the whole trip like a careful travel agent, from today to the end: impossible timings (an activity before we land, overlapping journeys, connections too short), nights without a stay, stops without transport, papers and formalities (visas, arrival cards...), public holidays, closures, events or festivals that change the plan, seasonal weather, bookings to make soon.
Answer with a numbered list from most to least urgent, one short line per point starting with the date concerned, then one sentence on what to do. Do not repeat what has already been fixed or what we said was fine in this conversation. If everything is fine, say so in one line. Offer buttons to fix what can be fixed (move, add a to-do...). Cite your sources for events.`
  }
  return `${CHECK_MARK} Vérification du voyage
Passe tout le voyage en revue comme un agent de voyage attentif, d'aujourd'hui jusqu'à la fin : horaires impossibles (activité avant l'atterrissage, trajets qui se chevauchent, correspondances trop courtes), nuits sans hébergement, étapes sans transport, papiers et formalités (visas, cartes d'arrivée...), jours fériés, fermetures, événements ou fêtes qui changent le programme, météo de saison, réservations à faire bientôt.
Réponds par une liste numérotée du plus urgent au moins urgent, une ligne courte par point qui commence par la date concernée, puis une phrase sur ce qu'il faut faire. Ne répète pas ce qui a déjà été réglé ou ce que nous avons dit accepter dans cette conversation. Si tout va bien, dis-le en une ligne. Propose des boutons pour corriger ce qui peut l'être (déplacer, ajouter une chose à faire...). Cite tes sources pour les événements.`
}

/** Lance une verification : cree la conversation 🔔 si besoin, puis la demande au VPS */
export async function runWatch(
  tripId: string,
  lang: string,
  convId: string | null,
  queue: (kind: string, input: Record<string, unknown>, tripId: string | null) => Promise<unknown>,
): Promise<string> {
  let conv = convId
  if (!conv) {
    const { data, error } = await db()
      .from('assistant_conversations')
      .insert({ trip_id: tripId, title: watchTitle(lang) } as never)
      .select('id')
      .single()
    if (error) throw error
    conv = (data as unknown as { id: string }).id
  }
  const { data: msg, error } = await db()
    .from('assistant_messages')
    .insert({ trip_id: tripId, conversation_id: conv, role: 'user', content: checkText(lang), images: [], status: 'pending' } as never)
    .select('id')
    .single()
  if (error) throw error
  void db().from('assistant_conversations').update({ updated_at: new Date().toISOString() } as never).eq('id', conv)
  await queue('chat', { message_id: (msg as unknown as { id: string }).id, lang, image_urls: {} }, tripId)
  return conv
}
