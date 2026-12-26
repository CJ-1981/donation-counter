/**
 * @MX:NOTE: Standalone Cash Counter Page (public route, no auth required)
 *
 * Features:
 * - Accessible without authentication at /cashcounter route
 * - Language selector included
 * - Cash counter as main content (not modal)
 * - LocalStorage persistence
 * - Configurable currency
 */
// @MX:TODO: No test file exists - CashCounterPage.test.tsx or CashCounterPage.spec.tsx needed
// @MX:PRIORITY: High - Public route component requires test coverage

import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { useTranslation } from 'react-i18next'


// ==================== TYPES & INTERFACES ====================

interface StoredCashData {
  version: number
  anonymous: Record<number, number>
  namedCounts: Record<number, number>
  lastDate: string
  currency: string
  timestamp?: number
}

interface CashCounterState {
  anonymous: Record<number, number>
  namedCounts: Record<number, number>
}

interface Config {
  currency: string
  targetAmount: number
}

interface CurrencyChangeState {
  showCurrencyConfirm: boolean
  pendingCurrency: string | null
}

// ==================== IMPORTS ====================

import {
  getDenominations,
} from '../config/currencyDenominations'
import {
  createEmptyDenominationState,
  calculateDenominationTotal,
  calculateDenominationBreakdown,
  filterDenominationsByType,
  getDenominationsWithData,
  formatCurrencyAmount,
} from '../utils/denominationUtils'
import { getLocalDateString, isCacheExpired } from '../utils/cacheExpiry'



import { LanguageSelector } from '../components/LanguageSelector'
import { CurrencySelector } from '../components/CurrencySelector'
import { DenominationRow } from '../components/DenominationRow'
import { SettingsPanel } from '../components/SettingsPanel'

// ==================== UTILITY FUNCTIONS ====================

const createEmptyState = (currency: string): CashCounterState => ({
  anonymous: createEmptyDenominationState(currency),
  namedCounts: createEmptyDenominationState(currency),
})


// ==================== MAIN PAGE COMPONENT ====================

export default function CashCounterPage() {
  const { t, i18n } = useTranslation()

  // State with lazy initialization from localStorage
  const [config, setConfig] = useState<Config>(() => {
    const storedConfig = localStorage.getItem('cashcounter_config')
    if (storedConfig) {
      try {
        const parsed = JSON.parse(storedConfig)
        if (parsed && typeof parsed.currency === 'string') {
          return parsed
        }
      } catch (err) {
        console.error('Error loading config:', err)
      }
    }
    return { currency: 'EUR', targetAmount: 0 }
  })

  const [state, setState] = useState<CashCounterState>(() => {
    const storageKey = 'cashcounter_standalone'
    const initialCurrency = config.currency

    try {
      const stored = localStorage.getItem(storageKey)
      if (stored) {
        const data: StoredCashData = JSON.parse(stored)

        // Remove stale data from previous day, older than 24 hours, or missing valid timestamp
        if (isCacheExpired(data.timestamp, data.lastDate)) {
          localStorage.removeItem(storageKey)
          // Reset targetAmount while preserving user's chosen currency
          try {
            const cfgRaw = localStorage.getItem('cashcounter_config')
            if (cfgRaw) {
              const cfg = JSON.parse(cfgRaw)
              if (cfg && cfg.targetAmount) {
                cfg.targetAmount = 0
                localStorage.setItem('cashcounter_config', JSON.stringify(cfg))
              }
            }
          } catch {
            // ignore
          }
          return createEmptyState(initialCurrency)
        }

        // Handle version migration
        if (data.version === 3) {
          if (typeof data.anonymous === 'object' && data.anonymous !== null &&
            typeof data.namedCounts === 'object' && data.namedCounts !== null) {
            return {
              anonymous: data.anonymous,
              namedCounts: data.namedCounts,
            }
          }
          // Invalid V3 payload
          console.error('Invalid V3 payload structure, resetting to empty state')
          return createEmptyState(data.currency || initialCurrency)
        } else if (data.version === 2) {
          // Migrate V2 to V3
          console.log('Migrating V2 to V3 format')
          const v3Data: StoredCashData = {
            version: 3,
            anonymous: data.anonymous,
            namedCounts: data.namedCounts,
            lastDate: data.lastDate,
            currency: 'EUR',
            timestamp: Date.now(),
          }
          localStorage.setItem(storageKey, JSON.stringify(v3Data))
          return {
            anonymous: data.anonymous,
            namedCounts: data.namedCounts,
          }
        }
      }
    } catch (err) {
      console.error('Error loading cash counter data:', err)
    }

    return createEmptyState(initialCurrency)
  })

  const [currencyChange, setCurrencyChange] = useState<CurrencyChangeState>({
    showCurrencyConfirm: false,
    pendingCurrency: null
  })
  const [copySuccess, setCopySuccess] = useState(false)
  const [copyError, setCopyError] = useState(false)
  const [showClearConfirm, setShowClearConfirm] = useState(false)
  const [clearedSnapshot, setClearedSnapshot] = useState<{ state: CashCounterState; targetAmount: number } | null>(null)
  const undoTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [showConfig, setShowConfig] = useState(false)
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('theme')
      if (saved === 'dark') return true
      if (saved === 'light') return false
      return window.matchMedia('(prefers-color-scheme: dark)').matches
    } catch {
      return false
    }
  })

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark)
  }, [isDark])

  const handleToggleTheme = useCallback(() => {
    setIsDark(prev => {
      const next = !prev
      try {
        localStorage.setItem('theme', next ? 'dark' : 'light')
      } catch {
        // ignore storage errors
      }
      return next
    })
  }, [])
  const settingsPanelRef = useRef<HTMLDivElement>(null)
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // Close settings when clicking outside
  useEffect(() => {
    if (!showConfig) return
    const handleClickOutside = (e: MouseEvent) => {
      if (settingsPanelRef.current && !settingsPanelRef.current.contains(e.target as Node)) {
        setShowConfig(false)
      }
    }
    // Use mousedown for immediate response (before focus changes)
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showConfig])

  const handleGearClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    setShowConfig(prev => !prev)
  }, [])

  // Refs for localStorage save optimization
  const isInitialRender = useRef(true)
  const previousStateRef = useRef<CashCounterState>(state)
  const configRef = useRef<Config>(config)

  // Keep configRef in sync with config for use in cleanup closures
  useEffect(() => {
    configRef.current = config
  }, [config])

  // Re-check 24h / new-day expiry when app resumes from background or periodically
  useEffect(() => {
    const clearIfExpired = () => {
      try {
        const stored = localStorage.getItem('cashcounter_standalone')
        if (!stored) return
        const data: StoredCashData = JSON.parse(stored)
        if (!isCacheExpired(data.timestamp, data.lastDate)) return

        if (saveTimeoutRef.current) {
          clearTimeout(saveTimeoutRef.current)
          saveTimeoutRef.current = undefined
        }
        localStorage.removeItem('cashcounter_standalone')
        const empty = createEmptyState(configRef.current.currency)
        previousStateRef.current = empty
        setState(empty)
        if (configRef.current.targetAmount !== 0) {
          const updated = { ...configRef.current, targetAmount: 0 }
          localStorage.setItem('cashcounter_config', JSON.stringify(updated))
          window.dispatchEvent(new Event('cashcounter_config_changed'))
          setConfig(updated)
        }
      } catch {
        // ignore
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') clearIfExpired()
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('focus', clearIfExpired)
    const interval = window.setInterval(clearIfExpired, 60 * 1000)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('focus', clearIfExpired)
      window.clearInterval(interval)
    }
  }, [])

  // @MX:ANCHOR: Config state management with localStorage persistence
  // @MX:REASON: Called from 8+ locations - critical config management across component lifecycle
  const saveConfig = useCallback((newConfig: Config | ((prev: Config) => Config)) => {
    setConfig(prevConfig => {
      const updatedConfig = typeof newConfig === 'function' ? newConfig(prevConfig) : newConfig
      localStorage.setItem('cashcounter_config', JSON.stringify(updatedConfig))
      window.dispatchEvent(new Event('cashcounter_config_changed'))
      return updatedConfig
    })
  }, [])

  // Handle currency change - reset denomination state when currency changes
  useEffect(() => {
    const currentConfigCurrency = config.currency
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState(prev => {
      // Only reset if currency actually changed
      const denominations = getDenominations(currentConfigCurrency)
      const currentDenominationValues = Object.keys(prev.anonymous).map(Number)

      // Check if denomination SETS match - catches all currency changes including subset changes
      const newDenominationValues = denominations.map(d => d.value)
      const needsReset = JSON.stringify([...newDenominationValues].sort()) !== JSON.stringify([...currentDenominationValues].sort())

      if (needsReset) {
        return createEmptyState(currentConfigCurrency)
      }
      return prev
    })
  }, [config.currency])

  // Save state changes to localStorage (debounced)
  const saveToLocalStorage = useCallback((currentState: CashCounterState, currentCurrency: string) => {
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current)
    }

    // @MX:NOTE: 500ms debounce timeout prevents excessive localStorage writes
    saveTimeoutRef.current = setTimeout(() => {
      const storageKey = 'cashcounter_standalone'
      try {
        const data: StoredCashData = {
          version: 3,
          anonymous: currentState.anonymous,
          namedCounts: currentState.namedCounts,
          lastDate: getLocalDateString(),
          currency: currentCurrency,
          timestamp: Date.now(),
        }
        localStorage.setItem(storageKey, JSON.stringify(data))
      } catch (err) {
        console.error('Error saving cash counter data:', err)
      }
    }, 500)
  }, [])

  // Only save when state actually changes (prevent excessive saves)
  useEffect(() => {
    // Skip initial render to prevent unnecessary save on mount
    if (isInitialRender.current) {
      isInitialRender.current = false
      previousStateRef.current = state
      return
    }

    // Check if state actually changed
    const hasStateChanged = JSON.stringify(state) !== JSON.stringify(previousStateRef.current)
    if (hasStateChanged) {
      saveToLocalStorage(state, config.currency)
      previousStateRef.current = state
    }
  }, [state, config.currency, saveToLocalStorage])

  // Cleanup on unmount - ensure pending saves are completed
  useEffect(() => {
    return () => {
      // @MX:NOTE: Flush pending save on component unmount to prevent data loss
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current)
        // Save the most recent state immediately
        const storageKey = 'cashcounter_standalone'
        try {
          const data: StoredCashData = {
            version: 3,
            anonymous: previousStateRef.current.anonymous,
            namedCounts: previousStateRef.current.namedCounts,
            lastDate: getLocalDateString(),
            currency: configRef.current.currency,
            timestamp: Date.now(),
          }
          localStorage.setItem(storageKey, JSON.stringify(data))
        } catch (err) {
          console.error('Error flushing cash counter data on unmount:', err)
        }
        saveTimeoutRef.current = undefined
      }
    }
  }, [config.currency])

  // Handlers
  const handleAnonymousCountChange = useCallback((denomination: number, delta: number) => {
    setState(prev => ({
      ...prev,
      anonymous: {
        ...prev.anonymous,
        [denomination]: Math.max(0, (prev.anonymous[denomination] || 0) + delta),
      },
    }))
  }, [])

  const handleAnonymousDirectInput = useCallback((denomination: number, value: number) => {
    setState(prev => ({
      ...prev,
      anonymous: {
        ...prev.anonymous,
        [denomination]: Math.max(0, value),
      },
    }))
  }, [])

  const handleNamedCountChange = useCallback((denomination: number, delta: number) => {
    setState(prev => ({
      ...prev,
      namedCounts: {
        ...prev.namedCounts,
        [denomination]: Math.max(0, (prev.namedCounts[denomination] || 0) + delta),
      },
    }))
  }, [])

  const handleNamedDirectInput = useCallback((denomination: number, value: number) => {
    setState(prev => ({
      ...prev,
      namedCounts: {
        ...prev.namedCounts,
        [denomination]: Math.max(0, value),
      },
    }))
  }, [])

  const handleClearAll = useCallback(() => {
    setShowClearConfirm(true)
  }, [])

  const handleClearAllConfirm = useCallback(() => {
    setClearedSnapshot({ state, targetAmount: config.targetAmount })
    setState(createEmptyState(config.currency))
    localStorage.removeItem('cashcounter_standalone')
    saveConfig({ ...config, targetAmount: 0 })
    setShowClearConfirm(false)
    if (undoTimeoutRef.current) clearTimeout(undoTimeoutRef.current)
    undoTimeoutRef.current = setTimeout(() => {
      setClearedSnapshot(null)
      undoTimeoutRef.current = undefined
    }, 7000)
  }, [state, config, saveConfig])

  const handleUndoClear = useCallback(() => {
    if (!clearedSnapshot) return
    if (undoTimeoutRef.current) {
      clearTimeout(undoTimeoutRef.current)
      undoTimeoutRef.current = undefined
    }
    setState(clearedSnapshot.state)
    saveConfig({ ...config, targetAmount: clearedSnapshot.targetAmount })
    setClearedSnapshot(null)
  }, [clearedSnapshot, config, saveConfig])

  useEffect(() => {
    return () => {
      if (undoTimeoutRef.current) clearTimeout(undoTimeoutRef.current)
    }
  }, [])

  const handleClearAllCancel = useCallback(() => {
    setShowClearConfirm(false)
  }, [])

  const isStateEmpty = useCallback((stateToCheck: CashCounterState): boolean => {
    const totalAnonymous = Object.values(stateToCheck.anonymous).reduce((sum, count) => sum + count, 0)
    const totalNamed = Object.values(stateToCheck.namedCounts).reduce((sum, count) => sum + count, 0)
    return totalAnonymous === 0 && totalNamed === 0
  }, [])

  // @MX:ANCHOR: Public API for currency changes with confirmation dialog
  // @MX:REASON: Called from CurrencySelector - user-facing critical functionality
  const handleCurrencyChangeRequest = useCallback((newCurrency: string) => {
    if (isStateEmpty(state)) {
      // State is empty, proceed with currency change
      saveConfig({ ...config, currency: newCurrency })
    } else {
      // State has data, show confirmation dialog
      setCurrencyChange({
        showCurrencyConfirm: true,
        pendingCurrency: newCurrency
      })
    }
  }, [state, config, saveConfig, isStateEmpty])

  const handleCurrencyChangeConfirm = useCallback(() => {
    if (currencyChange.pendingCurrency) {
      saveConfig({ ...config, currency: currencyChange.pendingCurrency })
      setCurrencyChange({
        showCurrencyConfirm: false,
        pendingCurrency: null
      })
    }
  }, [config, currencyChange.pendingCurrency, saveConfig])

  const handleCurrencyChangeCancel = useCallback(() => {
    setCurrencyChange({
      showCurrencyConfirm: false,
      pendingCurrency: null
    })
  }, [])

  // Dismiss confirmation modals with Escape key
  useEffect(() => {
    if (!currencyChange.showCurrencyConfirm && !showClearConfirm) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (currencyChange.showCurrencyConfirm) {
          handleCurrencyChangeCancel()
        } else if (showClearConfirm) {
          handleClearAllCancel()
        }
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [currencyChange.showCurrencyConfirm, showClearConfirm, handleCurrencyChangeCancel, handleClearAllCancel])

  // Clear copy feedback timeout on unmount
  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current)
      }
    }
  }, [])

  // @MX:ANCHOR: Public API for exporting cash counter data as markdown
  // @MX:REASON: User-facing functionality for sharing counts via clipboard
  const handleShare = useCallback(() => {
    const currency = config.currency
    const today = getLocalDateString()

    const lines: string[] = []
    lines.push(`## 🧮 ${t('cashCounter.title')} — ${today}`)
    lines.push('')

    const namedTotalLocal = calculateDenominationTotal(state.namedCounts, config.currency)
    const namedBreakdownLocal = calculateDenominationBreakdown(state.namedCounts, config.currency)
    const namedHasData = namedTotalLocal > 0

    const anonymousTotalLocal = calculateDenominationTotal(state.anonymous, config.currency)
    const anonymousBreakdownLocal = calculateDenominationBreakdown(state.anonymous, config.currency)
    const anonymousHasData = anonymousTotalLocal > 0

    if (namedHasData || anonymousHasData) {
      const denominations = getDenominations(config.currency)
      const billsWithData = getDenominationsWithData(
        filterDenominationsByType(denominations, 'bill'),
        state.anonymous,
        state.namedCounts
      )
      if (billsWithData.length > 0) {
        lines.push(`### 💵 ${t('cashCounter.bills')}`)
        lines.push(`| ${t('cashCounter.denomination')} | ${t('cashCounter.named')} | ${t('cashCounter.anonymous')} |`)
        lines.push('|---|---|---|')
        for (const d of billsWithData) {
          const nc = state.namedCounts[d.value] || 0
          const ac = state.anonymous[d.value] || 0
          lines.push(`| ${d.label} | ${nc > 0 ? nc : '—'} | ${ac > 0 ? ac : '—'} |`)
        }
        lines.push('')
      }

      const coinsWithData = getDenominationsWithData(
        filterDenominationsByType(denominations, 'coin'),
        state.anonymous,
        state.namedCounts
      )
      if (coinsWithData.length > 0) {
        lines.push(`### ⚪ ${t('cashCounter.coins')}`)
        lines.push(`| ${t('cashCounter.denomination')} | ${t('cashCounter.named')} | ${t('cashCounter.anonymous')} |`)
        lines.push('|---|---|---|')
        for (const d of coinsWithData) {
          const nc = state.namedCounts[d.value] || 0
          const ac = state.anonymous[d.value] || 0
          lines.push(`| ${d.label} | ${nc > 0 ? nc : '—'} | ${ac > 0 ? ac : '—'} |`)
        }
        lines.push('')
      }
    }

    lines.push('---')
    lines.push(`### ${t('cashCounter.excelExport')}`)
    
    // Generate TSV for all denominations
    const allDenominations = getDenominations(config.currency)
    const tsvHeader = [t('cashCounter.denomination'), ...allDenominations.map(d => d.label)].join('\t')
    const tsvCounts = [t('cashCounter.counts'), ...allDenominations.map(d => {
      const nc = state.namedCounts[d.value] || 0
      const ac = state.anonymous[d.value] || 0
      return nc + ac
    })].join('\t')

    lines.push(tsvHeader)
    lines.push(tsvCounts)
    lines.push('')

    const { language } = i18n

    lines.push('---')
    lines.push(`**${t('cashCounter.namedTotal')}:** ${formatCurrencyAmount(namedTotalLocal, currency, language)} (${t('cashCounter.bills')}: ${formatCurrencyAmount(namedBreakdownLocal.bills, currency, language)}, ${t('cashCounter.coins')}: ${formatCurrencyAmount(namedBreakdownLocal.coins, currency, language)})`)
    lines.push('')
    lines.push(`**${t('cashCounter.anonymousTotal')}:** ${formatCurrencyAmount(anonymousTotalLocal, currency, language)} (${t('cashCounter.bills')}: ${formatCurrencyAmount(anonymousBreakdownLocal.bills, currency, language)}, ${t('cashCounter.coins')}: ${formatCurrencyAmount(anonymousBreakdownLocal.coins, currency, language)})`)
    lines.push('')

    const grandTotalLocal = namedTotalLocal + anonymousTotalLocal
    const grandBreakdownLocal = {
      bills: namedBreakdownLocal.bills + anonymousBreakdownLocal.bills,
      coins: namedBreakdownLocal.coins + anonymousBreakdownLocal.coins,
    }

    lines.push(`**${t('cashCounter.grandTotal')}:** ${formatCurrencyAmount(grandTotalLocal, currency, language)} (${t('cashCounter.bills')}: ${formatCurrencyAmount(grandBreakdownLocal.bills, currency, language)}, ${t('cashCounter.coins')}: ${formatCurrencyAmount(grandBreakdownLocal.coins, currency, language)})`)
    lines.push('')

    if (config.targetAmount > 0) {
      lines.push(`**${t('cashCounter.transactionsTotal')}:** ${formatCurrencyAmount(config.targetAmount, currency, language)}`)
      lines.push('')

      const diff = grandTotalLocal - config.targetAmount
      const absDiff = Math.abs(diff)
      // @MX:NOTE: 0.01 tolerance accounts for floating point precision in currency calculations
      const tolerance = 0.01
      if (absDiff <= tolerance) {
        lines.push(`✅ **${t('cashCounter.match')}** — ${formatCurrencyAmount(absDiff, currency, language)}`)
      } else if (diff > 0) {
        lines.push(`⬆️ **${t('cashCounter.excess')}** — ${formatCurrencyAmount(absDiff, currency, language)}`)
      } else {
        lines.push(`⬇️ **${t('cashCounter.shortage')}** — ${formatCurrencyAmount(absDiff, currency, language)}`)
      }
    }

    const markdown = lines.join('\n')

    const scheduleCopyReset = (isError: boolean) => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current)
      }
      copyTimeoutRef.current = setTimeout(() => {
        if (isError) {
          setCopyError(false)
        } else {
          setCopySuccess(false)
        }
        copyTimeoutRef.current = undefined
      }, isError ? 6000 : 4000)
    }

    const copyWithFallback = () => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(markdown).then(() => {
          setCopyError(false)
          setCopySuccess(true)
          scheduleCopyReset(false)
        }).catch(err => {
          console.error('Copy failed:', err)
          setCopySuccess(false)
          setCopyError(true)
          scheduleCopyReset(true)
        })
      } else {
        try {
          const textArea = document.createElement('textarea')
          textArea.value = markdown
          textArea.style.position = 'fixed'
          document.body.appendChild(textArea)
          textArea.focus()
          textArea.select()
          const successful = document.execCommand('copy')
          document.body.removeChild(textArea)
          if (successful) {
            setCopyError(false)
            setCopySuccess(true)
            scheduleCopyReset(false)
          } else {
            throw new Error('execCommand copy failed')
          }
        } catch (err) {
          console.error('Fallback copy failed:', err)
          setCopySuccess(false)
          setCopyError(true)
          scheduleCopyReset(true)
        }
      }
    }
    copyWithFallback()
  }, [state, config, t, i18n.language])

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent)
  const altPrefix = isMac ? '⌥' : 'Alt+'

  // Keyboard shortcut for Share/Export (Alt/Opt + X) when Cash Counter tab is active
  useEffect(() => {
    const handleExportShortcut = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (e.code !== 'KeyX') return
      const panel = document.getElementById('panel-cash-counter')
      if (!panel || panel.classList.contains('hidden')) return
      if (document.querySelector('[role="dialog"]')) return
      e.preventDefault()
      handleShare()
    }
    window.addEventListener('keydown', handleExportShortcut)
    return () => window.removeEventListener('keydown', handleExportShortcut)
  }, [handleShare])

  // Calculations
  const { anonymousTotal, namedTotal, grandTotal, grandBreakdown } = useMemo(() => {
    const aTotal = calculateDenominationTotal(state.anonymous, config.currency)
    const aBreakdown = calculateDenominationBreakdown(state.anonymous, config.currency)
    const nTotal = calculateDenominationTotal(state.namedCounts, config.currency)
    const nBreakdown = calculateDenominationBreakdown(state.namedCounts, config.currency)
    const gTotal = aTotal + nTotal
    const gBreakdown = {
      bills: aBreakdown.bills + nBreakdown.bills,
      coins: aBreakdown.coins + nBreakdown.coins,
    }
    return {
      anonymousTotal: aTotal,
      namedTotal: nTotal,
      grandTotal: gTotal,
      grandBreakdown: gBreakdown,
    }
  }, [state.anonymous, state.namedCounts, config.currency])

  const getMatchStatus = (): 'match' | 'excess' | 'shortage' | 'none' => {
    if (config.targetAmount === 0) return 'none'
    const difference = Math.abs(grandTotal - config.targetAmount)
    // @MX:NOTE: 0.01 tolerance accounts for floating point precision in currency calculations
    const tolerance = 0.01
    if (difference <= tolerance) return 'match'
    if (grandTotal > config.targetAmount) return 'excess'
    return 'shortage'
  }

  const denominations = getDenominations(config.currency)
  const bills = filterDenominationsByType(denominations, 'bill')
  const coins = filterDenominationsByType(denominations, 'coin')
  const currency = config.currency
  const matchStatus = getMatchStatus()

  // Build ordered list: column-first — all Named (blue) top-to-bottom, then all Anonymous (teal) top-to-bottom
  const allFieldIds = useMemo(() => {
    const allDenoms = [...bills, ...coins]
    const named = allDenoms.map(d => `denomination-${d.value}-blue`)
    const anonymous = allDenoms.map(d => `denomination-${d.value}-teal`)
    return [...named, ...anonymous]
  }, [bills, coins])
  const totalDenomCount = bills.length + coins.length

  const onFocusField = useCallback((fieldId: string) => {
    document.getElementById(fieldId)?.focus()
  }, [])

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
      {/* Header */}
      <header ref={settingsPanelRef} className="bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 z-50 no-scale">
        <div className="max-w-4xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-4">

            <CurrencySelector
              currency={currency}
              onCurrencyChange={handleCurrencyChangeRequest}
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleToggleTheme}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              aria-label={isDark ? t('common.switchToLight', 'Switch to light mode') : t('common.switchToDark', 'Switch to dark mode')}
              title={isDark ? t('common.switchToLight', 'Switch to light mode') : t('common.switchToDark', 'Switch to dark mode')}
            >
              {isDark ? (
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
                </svg>
              ) : (
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
                </svg>
              )}
            </button>
            <button
              type="button"
              onClick={handleGearClick}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              aria-label={t('common.settings')}
              aria-expanded={showConfig}
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
            </button>
            <LanguageSelector />
          </div>
        </div>

        {/* Settings Panel */}
        {showConfig && (
          <SettingsPanel 
            currency={currency} 
            targetAmount={config.targetAmount} 
            onTargetAmountChange={(amount) => saveConfig(prev => ({ ...prev, targetAmount: amount }))} 
          />
        )}
      </header>

      {/* Main Content */}
      <main className="max-w-4xl mx-auto px-3 sm:px-4 py-3 sm:py-5 scalable-content">
        <form onSubmit={e => e.preventDefault()}>
        {/* Sticky Column Headers */}
        <div className="sticky top-0 z-30 -mx-3 sm:-mx-4 px-3 sm:px-4 py-2 mb-2 bg-slate-50/90 dark:bg-slate-950/90 backdrop-blur-md border-b border-slate-200/70 dark:border-slate-800/70">
          <div className="grid grid-cols-[1fr_58px_1fr] sm:grid-cols-[1fr_76px_1fr] gap-1.5 sm:gap-2 items-center">
            <div className="px-2 py-1 bg-blue-50 dark:bg-blue-900/30 rounded-md border border-blue-200 dark:border-blue-800/50 text-center">
              <div className="text-xs font-semibold text-blue-700 dark:text-blue-300 tabular-nums truncate">
                {t('cashCounter.named')} · {formatCurrencyAmount(namedTotal, currency)}
              </div>
            </div>
            <div aria-hidden="true" />
            <div className="px-2 py-1 bg-teal-50 dark:bg-teal-900/30 rounded-md border border-teal-200 dark:border-teal-800/50 text-center">
              <div className="text-xs font-semibold text-teal-700 dark:text-teal-300 tabular-nums truncate">
                {t('cashCounter.anonymous')} · {formatCurrencyAmount(anonymousTotal, currency)}
              </div>
            </div>
          </div>
        </div>

        {/* Bills Section */}
        <div className="mb-3">
          {bills.map((denom, idx) => (
            <DenominationRow 
              key={denom.value} 
              denomination={denom} 
              currency={config.currency}
              namedCount={state.namedCounts[denom.value] || 0}
              anonymousCount={state.anonymous[denom.value] || 0}
              onNamedChange={(delta) => handleNamedCountChange(denom.value, delta)}
              onNamedInput={(value) => handleNamedDirectInput(denom.value, value)}
              onAnonymousChange={(delta) => handleAnonymousCountChange(denom.value, delta)}
              onAnonymousInput={(value) => handleAnonymousDirectInput(denom.value, value)}
              namedTabIndex={idx + 1}
              anonymousTabIndex={totalDenomCount + idx + 1}
              allFieldIds={allFieldIds}
              onFocusField={onFocusField}
            />
          ))}
        </div>

        {/* Coins Section */}
        <div className="mb-4 pt-2 border-t-2 border-slate-200 dark:border-slate-800">
          {coins.map((denom, idx) => (
            <DenominationRow 
              key={denom.value} 
              denomination={denom} 
              currency={config.currency}
              namedCount={state.namedCounts[denom.value] || 0}
              anonymousCount={state.anonymous[denom.value] || 0}
              onNamedChange={(delta) => handleNamedCountChange(denom.value, delta)}
              onNamedInput={(value) => handleNamedDirectInput(denom.value, value)}
              onAnonymousChange={(delta) => handleAnonymousCountChange(denom.value, delta)}
              onAnonymousInput={(value) => handleAnonymousDirectInput(denom.value, value)}
              namedTabIndex={bills.length + idx + 1}
              anonymousTabIndex={totalDenomCount + bills.length + idx + 1}
              allFieldIds={allFieldIds}
              onFocusField={onFocusField}
            />
          ))}
        </div>
        </form>

        {/* Section Totals */}
        <div className="grid grid-cols-2 gap-3 mb-6">
          <div className="p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800/50 text-center">
            <div className="text-xs font-medium text-blue-700 dark:text-blue-400 mb-1">
              {t('cashCounter.namedTotal')}
            </div>
            <div className="text-xl font-bold text-blue-900 dark:text-blue-100 text-center tabular-nums">
              {formatCurrencyAmount(namedTotal, currency)}
            </div>
          </div>
          <div className="p-3 bg-teal-50 dark:bg-teal-900/20 rounded-lg border border-teal-200 dark:border-teal-800/50 text-center">
            <div className="text-xs font-medium text-teal-700 dark:text-teal-400 mb-1">
              {t('cashCounter.anonymousTotal')}
            </div>
            <div className="text-xl font-bold text-teal-900 dark:text-teal-100 text-center tabular-nums">
              {formatCurrencyAmount(anonymousTotal, currency)}
            </div>
          </div>
        </div>

        {/* Grand Total & Match Status */}
        <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-200 dark:border-slate-700 p-6 reduced-scale">
          {/* Grand Total Breakdown */}
          <div className="grid grid-cols-2 gap-3 mb-6">
            <div className="bg-yellow-50 dark:bg-yellow-900/20 px-4 py-3 rounded-lg border border-yellow-200 dark:border-yellow-800/50 text-center">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                💵 {t('cashCounter.bills')}
              </div>
              <div className="text-lg font-bold dark:text-white tabular-nums">
                {formatCurrencyAmount(grandBreakdown.bills, currency)}
              </div>
            </div>
            <div className="bg-gray-100 dark:bg-slate-700 px-4 py-3 rounded-lg border border-gray-200 dark:border-slate-600 text-center">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                ⚪ {t('cashCounter.coins')}
              </div>
              <div className="text-lg font-bold dark:text-white tabular-nums">
                {formatCurrencyAmount(grandBreakdown.coins, currency)}
              </div>
            </div>
          </div>

          <div className="text-right mb-6">
            <div className="text-xl font-bold text-slate-900 dark:text-slate-100 mb-1">
              {t('cashCounter.grandTotal')}:
            </div>
            <div
              className={`text-4xl font-black dark:text-white tabular-nums ${matchStatus === 'match'
                  ? 'text-green-600 dark:text-green-400'
                  : matchStatus === 'excess'
                    ? 'text-blue-600 dark:text-blue-400'
                    : matchStatus === 'shortage'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-slate-900 dark:text-slate-100'
                }`}
            >
              {formatCurrencyAmount(grandTotal, currency)}
            </div>
          </div>

          {/* Target Amount */}
          {config.targetAmount > 0 && (
            <div
              className={`text-right p-4 rounded-lg ${matchStatus === 'match'
                  ? 'bg-green-100 dark:bg-green-900/20 text-green-800 dark:text-green-400'
                  : matchStatus === 'excess'
                    ? 'bg-blue-100 dark:bg-blue-900/20 text-blue-800 dark:text-blue-400'
                    : 'bg-red-100 dark:bg-red-900/20 text-red-800 dark:text-red-400'
                }`}
            >
              <div className="text-lg font-bold mb-2 tabular-nums">
                Target: {formatCurrencyAmount(config.targetAmount, currency)}
              </div>
              <div className="border-t border-black/20 dark:border-white/20 my-2"></div>
              <div className="font-semibold mb-1">
                {matchStatus === 'match'
                  ? '✓ ' + t('cashCounter.match')
                  : matchStatus === 'excess'
                    ? '↑ ' + t('cashCounter.excess')
                    : '↓ ' + t('cashCounter.shortage')}
              </div>
              <div className="font-bold text-xl tabular-nums">
                {formatCurrencyAmount(Math.abs(grandTotal - config.targetAmount), currency)}
              </div>
            </div>
          )}

        </div>

        {/* Action Buttons (outside reduced-scale card so they follow full Font Size setting) */}
        <div className="grid grid-cols-2 gap-3 mt-4">
          <button
            type="button"
            onClick={handleClearAll}
            className="w-full min-h-[48px] px-4 py-3 rounded-xl border border-rose-300 dark:border-rose-700 bg-rose-50 dark:bg-rose-900/30 hover:bg-rose-100 dark:hover:bg-rose-900/50 active:scale-[0.98] text-rose-700 dark:text-rose-300 font-bold text-base sm:text-lg transition-all flex items-center justify-center gap-2 touch-target"
          >
            <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
            <span className="text-center leading-tight">{t('cashCounter.clearAll')}</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleShare}
              className={`w-full min-h-[48px] px-4 py-3 rounded-xl font-bold text-base sm:text-lg transition-all active:scale-[0.98] flex items-center justify-center gap-2 shadow-md touch-target ${copyError
                  ? 'bg-rose-600 hover:bg-rose-700 text-white'
                  : copySuccess
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    : 'bg-violet-600 hover:bg-violet-700 text-white shadow-violet-600/15'
                }`}
            >
              <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                {copySuccess ? (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 13l4 4L19 7" />
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
                )}
              </svg>
              <span className="text-center leading-tight">
                {copyError
                  ? (t('cashCounter.copyError') || 'Failed to copy')
                  : copySuccess
                    ? t('cashCounter.copied')
                    : t('cashCounter.share')}
              </span>
              <kbd
                className="hidden sm:inline-flex items-center justify-center px-1.5 py-0.5 text-[10px] font-mono font-semibold text-white/95 bg-white/20 border border-white/25 rounded leading-none"
                title="Option/Alt + X"
              >
                {`${altPrefix}X`}
              </kbd>
            </button>
            {copyError && (
              <button
                type="button"
                onClick={() => {
                  if (copyTimeoutRef.current) {
                    clearTimeout(copyTimeoutRef.current)
                    copyTimeoutRef.current = undefined
                  }
                  setCopyError(false)
                }}
                aria-label={t('common.close')}
                className="shrink-0 min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center border border-rose-300 dark:border-rose-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors"
              >
                ×
              </button>
            )}
          </div>
        </div>
        <div role="status" aria-live="polite" className="sr-only">
          {copyError
            ? (t('cashCounter.copyError') || 'Failed to copy')
            : copySuccess
              ? t('cashCounter.copied')
              : ''}
        </div>
      </main>

      {/* Currency Change Confirmation Modal */}
      {currencyChange.showCurrencyConfirm && (
        <>
          <div
            className="fixed inset-0 bg-black/50 z-[298]"
            onClick={handleCurrencyChangeCancel}
            aria-hidden="true"
          />
          <div className="fixed inset-0 z-[299] flex items-center justify-center p-4">
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="currency-change-modal-title"
              className="bg-white dark:bg-slate-800 rounded-xl shadow-2xl max-w-md w-full p-6 border border-slate-200 dark:border-slate-700"
            >
              <h2
                id="currency-change-modal-title"
                className="text-xl font-bold text-slate-900 dark:text-slate-100 mb-4 flex items-center gap-2"
              >
                <svg className="w-6 h-6 text-amber-600 dark:text-amber-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
                <span>{t('cashCounter.confirmCurrencyChange')}</span>
              </h2>
              <p className="text-slate-700 dark:text-slate-300 mb-6">
                {t('cashCounter.currencyChangeWarning')}
              </p>
              <div className="flex gap-3 justify-end">
                <button
                  type="button"
                  onClick={handleCurrencyChangeCancel}
                  className="min-h-[44px] px-4 py-2 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors font-medium"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={handleCurrencyChangeConfirm}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-red-600 dark:bg-red-700 hover:bg-red-700 dark:hover:bg-red-600 text-white transition-colors font-medium"
                >
                  {t('cashCounter.changeCurrencyAndReset')}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Clear All Confirmation Modal */}
      {showClearConfirm && (
        <>
          <div
            className="fixed inset-0 bg-black/50 z-[298]"
            onClick={handleClearAllCancel}
            aria-hidden="true"
          />
          <div className="fixed inset-0 z-[299] flex items-center justify-center p-4">
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="clear-all-modal-title"
              className="bg-white dark:bg-slate-800 rounded-xl shadow-2xl max-w-md w-full p-6 border border-slate-200 dark:border-slate-700"
            >
              <h2
                id="clear-all-modal-title"
                className="text-xl font-bold text-slate-900 dark:text-slate-100 mb-4 flex items-center gap-2"
              >
                <svg className="w-6 h-6 text-amber-600 dark:text-amber-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
                <span>{t('cashCounter.clearAll')}</span>
              </h2>
              <p className="text-slate-700 dark:text-slate-300 mb-6">
                {t('cashCounter.confirmClearAll')}
              </p>
              <div className="flex gap-3 justify-end">
                <button
                  type="button"
                  onClick={handleClearAllCancel}
                  className="min-h-[44px] px-4 py-2 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors font-medium"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={handleClearAllConfirm}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-red-600 dark:bg-red-700 hover:bg-red-700 dark:hover:bg-red-600 text-white transition-colors font-medium"
                >
                  {t('cashCounter.clearAll')}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
      {/* Undo Clear Toast */}
      {clearedSnapshot && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-[calc(5rem+env(safe-area-inset-top))] inset-x-4 mx-auto max-w-md z-[300] bg-orange-600 text-white pl-4 pr-1 py-1.5 rounded-xl shadow-lg text-sm font-medium flex items-center gap-2"
        >
          <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M3 10h10a5 5 0 015 5v2M3 10l4-4M3 10l4 4" />
          </svg>
          <span className="flex-1 min-w-0 break-words">
            {t('cashCounter.allCleared', 'Counts cleared')}
          </span>
          <button
            type="button"
            onClick={handleUndoClear}
            className="min-h-[44px] px-3 inline-flex items-center justify-center rounded-lg font-bold underline underline-offset-2 hover:bg-orange-700/80 transition shrink-0"
          >
            {t('tracker.undo', 'Undo')}
          </button>
          <button
            type="button"
            onClick={() => {
              if (undoTimeoutRef.current) {
                clearTimeout(undoTimeoutRef.current)
                undoTimeoutRef.current = undefined
              }
              setClearedSnapshot(null)
            }}
            aria-label={t('common.close', 'Dismiss')}
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg hover:bg-orange-700/80 transition shrink-0"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
    </div>
  )
}
