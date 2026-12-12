import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { CustomRule } from '../utils/redactor'

interface ProContextValue {
  isPro: boolean
  fileCountToday: number
  customRules: CustomRule[]
  activatePro: (token: string) => void
  deactivatePro: () => void
  consumeFileRedaction: () => boolean
  setCustomRules: (rules: CustomRule[]) => void
}

const ProContext = createContext<ProContextValue | null>(null)
const PRO_KEY = 'secret-redactor-pro'
const COUNT_KEY = 'secret-redactor-file-count'
const RULES_KEY = 'secret-redactor-custom-rules'

function todayKey() {
  return new Date().toISOString().slice(0, 10)
}

export function ProProvider({ children }: { children: ReactNode }) {
  const [isPro, setIsPro] = useState(() => localStorage.getItem(PRO_KEY) !== null)
  const [fileCountToday, setFileCountToday] = useState(() => {
    const stored = JSON.parse(localStorage.getItem(COUNT_KEY) || '{}') as Record<string, number>
    return stored[todayKey()] || 0
  })
  const [customRules, setRules] = useState<CustomRule[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(RULES_KEY) || '[]') as CustomRule[]
    } catch {
      return []
    }
  })

  useEffect(() => {
    setIsPro(localStorage.getItem(PRO_KEY) !== null)
  }, [])

  const activatePro = (token: string) => {
    localStorage.setItem(PRO_KEY, token)
    setIsPro(true)
  }

  const deactivatePro = () => {
    localStorage.removeItem(PRO_KEY)
    setIsPro(false)
  }

  const consumeFileRedaction = () => {
    if (isPro) return true
    if (fileCountToday >= 2) return false
    const stored = JSON.parse(localStorage.getItem(COUNT_KEY) || '{}') as Record<string, number>
    const next = (stored[todayKey()] || 0) + 1
    stored[todayKey()] = next
    localStorage.setItem(COUNT_KEY, JSON.stringify(stored))
    setFileCountToday(next)
    return true
  }

  const setCustomRules = (rules: CustomRule[]) => {
    localStorage.setItem(RULES_KEY, JSON.stringify(rules))
    setRules(rules)
  }

  const value = useMemo(() => ({
    isPro,
    fileCountToday,
    customRules,
    activatePro,
    deactivatePro,
    consumeFileRedaction,
    setCustomRules,
  }), [isPro, fileCountToday, customRules])

  return <ProContext.Provider value={value}>{children}</ProContext.Provider>
}

export function usePro() {
  const context = useContext(ProContext)
  if (!context) throw new Error('usePro must be used inside ProProvider')
  return context
}
