import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { CustomRule } from '../utils/redactor'

interface ProContextValue {
  isPro: boolean
  hasUsedFreeFileTrial: boolean
  customRules: CustomRule[]
  activatePro: (token: string) => void
  deactivatePro: () => void
  canStartFileRedaction: () => boolean
  consumeFileRedaction: () => boolean
  setCustomRules: (rules: CustomRule[]) => void
}

const ProContext = createContext<ProContextValue | null>(null)
const PRO_KEY = 'secret-redactor-pro'
const LICENSE_KEY = 'licenseKey'
const FREE_FILE_TRIAL_KEY = 'hasUsedFreeFileTrial'
const RULES_KEY = 'secret-redactor-custom-rules'

function readFreeFileTrialUsed() {
  if (localStorage.getItem(FREE_FILE_TRIAL_KEY) === null) {
    localStorage.setItem(FREE_FILE_TRIAL_KEY, 'false')
  }
  return localStorage.getItem(FREE_FILE_TRIAL_KEY) === 'true'
}

export function ProProvider({ children }: { children: ReactNode }) {
  const [isPro, setIsPro] = useState(() =>
    localStorage.getItem(PRO_KEY) !== null ||
    localStorage.getItem('pro_unlocked') === 'true'
  )
  const [hasUsedFreeFileTrial, setHasUsedFreeFileTrial] = useState(readFreeFileTrialUsed)
  const [customRules, setRules] = useState<CustomRule[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(RULES_KEY) || '[]') as CustomRule[]
    } catch {
      return []
    }
  })

  useEffect(() => {
    setIsPro(
      localStorage.getItem(PRO_KEY) !== null ||
      localStorage.getItem('pro_unlocked') === 'true'
    )
    if (localStorage.getItem(FREE_FILE_TRIAL_KEY) === null) {
      localStorage.setItem(FREE_FILE_TRIAL_KEY, 'false')
    }
    setHasUsedFreeFileTrial(localStorage.getItem(FREE_FILE_TRIAL_KEY) === 'true')
    localStorage.removeItem('secret-redactor-file-count')
  }, [])

  const activatePro = (token: string) => {
    localStorage.setItem(PRO_KEY, token)
    localStorage.setItem(LICENSE_KEY, token)
    localStorage.setItem('pro_unlocked', 'true')
    localStorage.setItem('pro_reference', token)
    setIsPro(true)
  }

  const deactivatePro = () => {
    localStorage.removeItem(PRO_KEY)
    localStorage.removeItem(LICENSE_KEY)
    localStorage.removeItem('pro_unlocked')
    localStorage.removeItem('pro_reference')
    setIsPro(false)
  }

  const canStartFileRedaction = () => {
    if (isPro || localStorage.getItem(PRO_KEY) !== null) return true
    return localStorage.getItem(FREE_FILE_TRIAL_KEY) !== 'true'
  }

  const consumeFileRedaction = () => {
    if (isPro || localStorage.getItem(PRO_KEY) !== null) return true
    if (localStorage.getItem(FREE_FILE_TRIAL_KEY) === 'true') return false
    localStorage.setItem(FREE_FILE_TRIAL_KEY, 'true')
    setHasUsedFreeFileTrial(true)
    return true
  }

  const setCustomRules = (rules: CustomRule[]) => {
    localStorage.setItem(RULES_KEY, JSON.stringify(rules))
    setRules(rules)
  }

  const value = useMemo(() => ({
    isPro,
    hasUsedFreeFileTrial,
    customRules,
    activatePro,
    deactivatePro,
    canStartFileRedaction,
    consumeFileRedaction,
    setCustomRules,
  }), [isPro, hasUsedFreeFileTrial, customRules])

  return <ProContext.Provider value={value}>{children}</ProContext.Provider>
}

export function usePro() {
  const context = useContext(ProContext)
  if (!context) throw new Error('usePro must be used inside ProProvider')
  return context
}
