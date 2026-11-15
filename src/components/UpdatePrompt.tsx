import { useEffect, useRef } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'

/**
 * Mises a jour automatiques, comme une app native : des qu'une nouvelle
 * version est en ligne (un push sur GitHub, Vercel redeploie), l'app la
 * telecharge en silence (au lancement, au retour sur l'app, toutes les
 * 15 minutes)... mais ne recharge JAMAIS pendant qu'on s'en sert.
 *
 * Avant, la page se rechargeait toute seule des que la version etait prete :
 * en pleine saisie, la fenetre d'edition se fermait et ce qui etait tape
 * etait perdu. Maintenant la nouvelle version s'installe :
 *  - quand l'app passe en arriere-plan (ecran eteint, autre app) ;
 *  - ou apres 45 s sans toucher l'ecran, si aucun champ n'est en cours de
 *    saisie et qu'aucune fenetre (fiche, formulaire, dialogue) n'est ouverte.
 */
const IDLE_MS = 45_000

function busy(): boolean {
  const el = document.activeElement
  if (el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable)) return true
  // Fiche, feuille ou dialogue ouvert : on attend qu'il soit ferme
  if (document.querySelector('[role="dialog"], [aria-modal="true"], .sheet-in, form')) return true
  return false
}

export default function UpdatePrompt() {
  const ready = useRef(false)
  const lastTouch = useRef(Date.now())
  const applying = useRef(false)

  const { updateServiceWorker } = useRegisterSW({
    immediate: true,
    onRegisteredSW(_url, registration) {
      if (!registration) return
      const check = () => {
        // Apres un court delai : au retour sur l'app, rien ne doit ralentir l'affichage
        if (navigator.onLine) window.setTimeout(() => void registration.update(), 4000)
      }
      window.setInterval(check, 15 * 60 * 1000)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check()
      })
    },
    onNeedRefresh() {
      // Nouvelle version prete : on l'installera au bon moment (voir plus bas)
      ready.current = true
    },
  })

  useEffect(() => {
    const apply = () => {
      if (!ready.current || applying.current) return
      applying.current = true
      void updateServiceWorker(true)
    }
    const touch = () => {
      lastTouch.current = Date.now()
    }
    const onHide = () => {
      if (document.visibilityState === 'hidden') apply()
    }
    const timer = window.setInterval(() => {
      if (!ready.current || document.visibilityState !== 'visible') return
      if (Date.now() - lastTouch.current >= IDLE_MS && !busy()) apply()
    }, 5000)
    for (const ev of ['pointerdown', 'keydown', 'input', 'wheel', 'touchmove'] as const) window.addEventListener(ev, touch, { passive: true, capture: true })
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', apply)
    return () => {
      window.clearInterval(timer)
      for (const ev of ['pointerdown', 'keydown', 'input', 'wheel', 'touchmove'] as const) window.removeEventListener(ev, touch, { capture: true })
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', apply)
    }
  }, [updateServiceWorker])

  // Le nouveau service worker prend la main : on recharge une fois, seulement
  // si c'est nous qui l'avons demande (jamais au milieu d'une saisie)
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    let reloaded = false
    const onChange = () => {
      if (reloaded || !applying.current) return
      reloaded = true
      window.location.reload()
    }
    navigator.serviceWorker.addEventListener('controllerchange', onChange)
    return () => navigator.serviceWorker.removeEventListener('controllerchange', onChange)
  }, [])

  return null
}
