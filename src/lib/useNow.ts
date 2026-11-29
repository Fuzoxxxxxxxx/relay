import { useEffect, useState } from 'react'

/** Horloge qui se rafraîchit toutes les `intervalMs` tant que `active` est vrai (durée d'une session en cours, par exemple). */
export function useNow(intervalMs: number, active = true): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(timer)
  }, [intervalMs, active])
  return now
}
