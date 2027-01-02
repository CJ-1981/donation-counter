import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { CURRENCY_DENOMINATIONS, getSupportedCurrencies } from '../config/currencyDenominations'
import { getLocalDateString, isCacheExpired } from '../utils/cacheExpiry'
import { buildCashCounterMarkdown, loadCashCounterExportData } from '../utils/cashCounterExport'
import {
  buildExactMatchIndex,
  buildRosterEntries,
  getChosung,
  isKeyCacheEnabled,
  loadTempPeople,
  MEMBER_KEY_KEY,
  nameKey,
  newTempPersonId,
  parseRosterPayload,
  saveRosterInfo,
  saveTempPeople,
  searchRosterEntries,
  type ParsedRoster,
  type RosterEntry,
  type RosterIds,
  type TempPerson,
} from '../utils/roster'

interface LogEntry {
  id: string
  name: string
  amount: number
  type: string
  currency?: string
  // Roster link, present only when the donor was picked from the roster,
  // exact-matched an alias, or created as a temp person in the new-name
  // dialog. Markdown/CSV exports intentionally omit these.
  personId?: string
  familyId?: string
  isNewPerson?: boolean
}

const DEFAULT_TYPES_KEYS = ['tracker.sunday', 'tracker.tithe', 'tracker.thanksgiving', 'tracker.missions', 'tracker.special', 'tracker.sundaySchool']
const MAX_UNDO = 20

// New-donor marker appended to log names. Editing an entry loads the name
// with the marker still attached, so strip it (repeatedly, to heal entries
// where it was appended twice) before re-adding it exactly once on submit.
const NEW_MEMBER_SUFFIXES = [' (신규성도)', ' (New Member)']

function stripNewMemberSuffix(name: string): { baseName: string; hadSuffix: boolean } {
  let baseName = name.trim()
  let hadSuffix = false
  let matched = true
  while (matched) {
    matched = false
    for (const suffix of NEW_MEMBER_SUFFIXES) {
      if (baseName.endsWith(suffix)) {
        baseName = baseName.slice(0, -suffix.length).trim()
        hadSuffix = true
        matched = true
      }
    }
  }
  return { baseName, hadSuffix }
}

export default function DonationTrackerPage() {
  const { t, i18n } = useTranslation()

  const formatAmount = (val: number) => val.toLocaleString(i18n.language === 'ko' ? 'ko-KR' : 'de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  // Setup state. `members` is the legacy name list (plus names added this
  // session); `roster` is the parsed payload, legacy array or v2
  // people/families. Temp people come from the new-name dialog and are
  // persisted separately from the encrypted roster.
  const [members, setMembers] = useState<string[]>([])
  const [roster, setRoster] = useState<ParsedRoster | null>(null)
  const [tempPeople, setTempPeople] = useState<TempPerson[]>(() => loadTempPeople())
  // IDs pinned by picking a roster entry; cleared when the name is edited.
  const [pinnedSelection, setPinnedSelection] = useState<{ displayName: string; ids: RosterIds } | null>(null)
  // New-name dialog choices, asked once per name per session (by nameKey).
  const newNameChoicesRef = useRef(new Map<string, { ids: RosterIds; recordOnly: boolean }>())
  // Names recorded this session without a roster entry, so the 신규성도
  // suffix and dialog only happen on first occurrence (previously they
  // were appended to `members`, which had the same effect).
  const sessionRecordedNamesRef = useRef(new Set<string>())
  
  const [donationTypes, setDonationTypes] = useState<string[]>(() => {
    try {
      const stored = localStorage.getItem('church_donation_types')
      if (stored) {
        const parsed = JSON.parse(stored)
        if (Array.isArray(parsed) && parsed.length > 0) return parsed
      }
    } catch { /* ignore */ }
    return DEFAULT_TYPES_KEYS
  })

  // Sync state immediately when a JSON backup is imported
  useEffect(() => {
    const handleBackupImported = (e: Event) => {
      const snapshot = (e as CustomEvent<{
        donationTracker?: {
          logs?: LogEntry[]
          donationTypes?: string[] | null
          nameHistory?: string[]
        }
      }>).detail
      if (!snapshot?.donationTracker) return

      setLogs(snapshot.donationTracker.logs ?? [])
      setDonationTypes(
        snapshot.donationTracker.donationTypes && snapshot.donationTracker.donationTypes.length > 0
          ? snapshot.donationTracker.donationTypes
          : DEFAULT_TYPES_KEYS
      )
      setNameHistory(snapshot.donationTracker.nameHistory ?? [])
      setPinnedSelection(null)
      setUndoStack([])
      undoStackRef.current = []
      setEditingId(null)
    }
    window.addEventListener('backup_imported', handleBackupImported)
    return () => window.removeEventListener('backup_imported', handleBackupImported)
  }, [])
  
  const getDisplayType = (typeKey: string) => {
    // If it's one of the default keys, translate it. Otherwise, it's a custom type, return as is.
    return DEFAULT_TYPES_KEYS.includes(typeKey) ? t(typeKey) : typeKey
  }
  
  const [selectedType, setSelectedType] = useState<string>(donationTypes[0] || DEFAULT_TYPES_KEYS[0])

  useEffect(() => {
    setSelectedType(prev => {
      if (donationTypes.includes(prev)) return prev
      return donationTypes[0] || prev
    })
  }, [donationTypes])



  const [currencyConfig, setCurrencyConfig] = useState(() => {
    try {
      const stored = localStorage.getItem('cashcounter_config')
      if (stored) {
        const parsed = JSON.parse(stored)
        if (parsed.currency && CURRENCY_DENOMINATIONS[parsed.currency]) {
          return CURRENCY_DENOMINATIONS[parsed.currency]
        }
      }
    } catch { /* ignore */ }
    return CURRENCY_DENOMINATIONS['EUR']
  })

  useEffect(() => {
    const handleConfigChange = () => {
      try {
        const stored = localStorage.getItem('cashcounter_config')
        if (stored) {
          const parsed = JSON.parse(stored)
          if (parsed.currency && CURRENCY_DENOMINATIONS[parsed.currency]) {
            setCurrencyConfig(CURRENCY_DENOMINATIONS[parsed.currency])
          }
        }
      } catch { /* ignore */ }
    }
    window.addEventListener('cashcounter_config_changed', handleConfigChange)
    return () => window.removeEventListener('cashcounter_config_changed', handleConfigChange)
  }, [])


  
  const [logs, setLogs] = useState<LogEntry[]>(() => {
    try {
      const storedTime = localStorage.getItem('church_donation_logs_timestamp')
      const storedDate = localStorage.getItem('church_donation_logs_date')
      const parsedTime = storedTime ? parseInt(storedTime, 10) : NaN
      if (isCacheExpired(parsedTime, storedDate ?? undefined)) {
        localStorage.removeItem('church_donation_logs')
        localStorage.removeItem('church_donation_logs_timestamp')
        localStorage.removeItem('church_donation_logs_date')
        return []
      }
      const stored = localStorage.getItem('church_donation_logs')
      if (stored) {
        const parsed = JSON.parse(stored)
        if (Array.isArray(parsed)) return parsed
      }
    } catch { /* ignore */ }
    return []
  })

  const isInitialLogsRender = useRef(true)
  useEffect(() => {
    if (isInitialLogsRender.current) {
      isInitialLogsRender.current = false
      // Only persist on mount if we actually have logs and no timestamp yet
      if (logs.length > 0) {
        localStorage.setItem('church_donation_logs', JSON.stringify(logs))
        if (!localStorage.getItem('church_donation_logs_timestamp')) {
          localStorage.setItem('church_donation_logs_timestamp', Date.now().toString())
        }
        if (!localStorage.getItem('church_donation_logs_date')) {
          localStorage.setItem('church_donation_logs_date', getLocalDateString())
        }
      }
      return
    }
    if (logs.length === 0) {
      localStorage.removeItem('church_donation_logs')
      localStorage.removeItem('church_donation_logs_timestamp')
      localStorage.removeItem('church_donation_logs_date')
    } else {
      localStorage.setItem('church_donation_logs', JSON.stringify(logs))
      localStorage.setItem('church_donation_logs_timestamp', Date.now().toString())
      localStorage.setItem('church_donation_logs_date', getLocalDateString())
    }
  }, [logs])

  // Re-check 24h / new-day expiry when app resumes from background or periodically
  // Note: church_member_key (autocomplete credential) is intentionally never cleared here.
  useEffect(() => {
    const clearIfExpired = () => {
      try {
        const storedLogs = localStorage.getItem('church_donation_logs')
        if (!storedLogs) return
        const storedTime = localStorage.getItem('church_donation_logs_timestamp')
        const storedDate = localStorage.getItem('church_donation_logs_date')
        const parsedTime = storedTime ? parseInt(storedTime, 10) : NaN
        if (!isCacheExpired(parsedTime, storedDate ?? undefined)) return

        localStorage.removeItem('church_donation_logs')
        localStorage.removeItem('church_donation_logs_timestamp')
        localStorage.removeItem('church_donation_logs_date')
        setLogs([])
        setUndoStack([])
        setEditingId(null)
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

  const [nameInput, setNameInput] = useState('')
  const [amountInput, setAmountInput] = useState('')
  const [customType, setCustomType] = useState('')
  const [showCustomType, setShowCustomType] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const supportedCurrencies = useMemo(() => getSupportedCurrencies(), [])
  const mainCurrencyCode = currencyConfig.code || 'EUR'
  const [selectedCurrency, setSelectedCurrency] = useState<string>(mainCurrencyCode)

  useEffect(() => {
    if (!editingId) {
      setSelectedCurrency(mainCurrencyCode)
    }
  }, [mainCurrencyCode, editingId])

  const finalType = customType.trim() || selectedType
  const currentDisplayType = getDisplayType(finalType)

  useEffect(() => {
    const anonSuffix = `-${t('tracker.anonymousRaw')}`
    setNameInput(prev => {
      if (prev.endsWith(anonSuffix) || prev === '__anonymous__') {
        return `${currentDisplayType}${anonSuffix}`
      }
      return prev
    })
  }, [currentDisplayType, t, nameInput])
  const [nameHistory, setNameHistory] = useState<string[]>(() => {
    try {
      const stored = localStorage.getItem('church_name_history')
      if (stored) {
        const parsed = JSON.parse(stored)
        if (Array.isArray(parsed) && parsed.every((item: unknown) => typeof item === 'string')) {
          return parsed
        }
      }
    } catch { /* ignore */ }
    return []
  })

  // Search auto-complete
  const [isUnlocked, setIsUnlocked] = useState(false)
  const [showKeyModal, setShowKeyModal] = useState(false)
  const [keyInput, setKeyInput] = useState('')

  const PLACEHOLDER = '__ENCRYPTED_MEMBERS_PLACEHOLDER__'

  const decryptMembersPayload = async (encrypted: string, passphrase: string): Promise<ParsedRoster | null> => {
    const parts = encrypted.split(':')
    if (parts.length !== 5 || parts[0] !== 'v1') return null
    const iterations = Number(parts[1])
    if (!Number.isInteger(iterations) || iterations < 10000) return null

    const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), c => c.charCodeAt(0))
    const salt = fromBase64(parts[2])
    const iv = fromBase64(parts[3])
    const data = fromBase64(parts[4])

    const enc = new TextEncoder()
    const keyMaterial = await window.crypto.subtle.importKey(
      'raw',
      enc.encode(passphrase),
      'PBKDF2',
      false,
      ['deriveKey']
    )
    const key = await window.crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    )
    const decrypted = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      data
    )
    const parsed = JSON.parse(new TextDecoder().decode(decrypted))
    // Legacy string array or v2 people/families object (design §3.3).
    return parseRosterPayload(parsed)
  }

  const applyUnlockedRoster = useCallback((parsed: ParsedRoster) => {
    setRoster(parsed)
    if (parsed.kind === 'legacy') {
      // Temp people stay searchable in legacy mode by joining the name
      // list; their tmp IDs link via the exact-match index.
      const tempNames = loadTempPeople().map(temp => temp.name)
      setMembers([...parsed.members, ...tempNames.filter(name => !parsed.members.includes(name))])
    }
    setIsUnlocked(true)
    saveRosterInfo(parsed)
  }, [])

  // Auto-unlock from cached key (PWA / returning user)
  useEffect(() => {
    if (!isKeyCacheEnabled()) {
      localStorage.removeItem(MEMBER_KEY_KEY)
      return
    }
    const cachedKey = localStorage.getItem(MEMBER_KEY_KEY)
    // SECURITY NOTE: Cached key from previous session. Kept in localStorage for local device convenience.
    if (!cachedKey) return
    // @ts-expect-error window extension
    const encrypted = window.ENCRYPTED_MEMBERS
    if (!encrypted || encrypted === PLACEHOLDER) return

    let cancelled = false
    decryptMembersPayload(encrypted, cachedKey)
      .then(parsed => {
        if (cancelled) return
        if (parsed) {
          applyUnlockedRoster(parsed)
        } else {
          localStorage.removeItem(MEMBER_KEY_KEY)
        }
      })
      .catch(() => {
        if (!cancelled) {
          localStorage.removeItem(MEMBER_KEY_KEY)
        }
      })

    return () => { cancelled = true }
  }, [applyUnlockedRoster])
  const [showDropdown, setShowDropdown] = useState(false)
  const [focusedSearchIndex, setFocusedSearchIndex] = useState(-1)
  const searchDropdownRef = useRef<HTMLDivElement>(null)
  const keyInputRef = useRef<HTMLInputElement>(null)
  const skipDropdownOpenRef = useRef(false)

  // 명단 파기 from settings: lock autocomplete and drop local roster
  // state. Donation logs are not touched.
  useEffect(() => {
    const handleRosterWiped = () => {
      setRoster(null)
      setMembers([])
      setTempPeople([])
      setNameHistory([])
      setPinnedSelection(null)
      setIsUnlocked(false)
      setShowDropdown(false)
      setNewNameDialog(null)
      newNameChoicesRef.current.clear()
      sessionRecordedNamesRef.current.clear()
    }
    window.addEventListener('roster_wiped', handleRosterWiped)
    return () => window.removeEventListener('roster_wiped', handleRosterWiped)
  }, [])

  
  useEffect(() => {
    if (showKeyModal && keyInputRef.current) {
      // Small timeout ensures the modal is fully mounted and painted before focusing
      setTimeout(() => {
        keyInputRef.current?.focus()
      }, 50)
    }
  }, [showKeyModal])
  
  // Custom Modal State
  const [modalState, setModalState] = useState<{
    isOpen: boolean
    title: string
    description: React.ReactNode
    isConfirm: boolean
    onConfirm: (() => void) | null
    confirmText?: string
  }>({
    isOpen: false,
    title: '',
    description: '',
    isConfirm: false,
    onConfirm: null,
    confirmText: t('common.ok')
  })

  // New-name dialog (design §5): unknown name at submission time.
  const [newNameDialog, setNewNameDialog] = useState<{
    pending: {
      baseName: string
      hadNewMemberSuffix: boolean
      isAnonymousEntry: boolean
      amountVal: number
      submitType: string
      currency: string
      editingId: string | null
    }
    step: 'choose' | 'family'
  } | null>(null)
  const [familyQuery, setFamilyQuery] = useState('')
  const [selectedFamilyKey, setSelectedFamilyKey] = useState<string | null>(null)

  // Undo Stack State (in-memory only)
  const logsRef = useRef<LogEntry[]>(logs)
  useEffect(() => {
    logsRef.current = logs
  }, [logs])

  const [undoStack, setUndoStack] = useState<LogEntry[][]>([])
  const undoStackRef = useRef<LogEntry[][]>([])

  const pushUndo = useCallback((snapshot: LogEntry[]) => {
    const next = [...undoStackRef.current, snapshot].slice(-MAX_UNDO)
    undoStackRef.current = next
    setUndoStack(next)
  }, [])

  // Toast State
  const [toast, setToast] = useState<{ message: string; variant?: 'success' | 'undo'; onUndo?: () => void; anchor?: 'name' } | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
    setToast(null)
  }, [])

  const showToast = useCallback((message: string, options?: { variant?: 'success' | 'undo'; onUndo?: () => void; duration?: number; anchor?: 'name' }) => {
    setToast({ message, variant: options?.variant ?? 'success', onUndo: options?.onUndo, anchor: options?.anchor })
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null
      setToast(null)
    }, options?.duration ?? 4000)
  }, [])

  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current
    if (stack.length === 0) return
    const last = stack[stack.length - 1]
    const next = stack.slice(0, -1)
    const current = logsRef.current

    const lastIds = new Set(last.map(l => l.id))
    const currentIds = new Set(current.map(l => l.id))
    const addedEntries = current.filter(l => !lastIds.has(l.id))
    const removedEntries = last.filter(l => !currentIds.has(l.id))

    const formatEntrySummary = (entry: LogEntry) => {
      const displayName = entry.name === '__anonymous__' ? t('tracker.anonymousRaw') : entry.name
      const displayType = DEFAULT_TYPES_KEYS.includes(entry.type) ? t(entry.type) : entry.type
      const displayAmount = entry.amount.toLocaleString(i18n.language === 'ko' ? 'ko-KR' : 'de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      return `${displayName} • ${displayType} • ${displayAmount}`
    }

    const undonePrefix = t('tracker.undonePrefix', 'Undone')
    let undoMessage: string
    if (addedEntries.length === 1 && removedEntries.length === 0) {
      undoMessage = `${undonePrefix}: ${formatEntrySummary(addedEntries[0])}`
    } else if (removedEntries.length === 1 && addedEntries.length === 0) {
      undoMessage = `${undonePrefix}: ${formatEntrySummary(removedEntries[0])}`
    } else if (removedEntries.length > 1) {
      undoMessage = `${undonePrefix}: ${t('tracker.restoredCount', { count: removedEntries.length, defaultValue: 'Restored {{count}} records' })}`
    } else {
      undoMessage = `${undonePrefix}: ${t('tracker.restoredCount', { count: last.length, defaultValue: 'Restored {{count}} records' })}`
    }

    undoStackRef.current = next
    setUndoStack(next)
    logsRef.current = last
    setLogs(last)
    showToast(undoMessage, { variant: 'undo', duration: 4000, anchor: 'name' })
  }, [showToast, t, i18n.language])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current)
      }
    }
  }, [])

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent)
  const altPrefix = isMac ? '⌥' : 'Alt+'
  const DONATION_TYPE_SHORTCUT_KEYS = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY'] as const
  const DONATION_TYPE_SHORTCUT_LABELS = ['Q', 'W', 'E', 'R', 'T', 'Y'] as const

  // Keyboard shortcuts for donation types (Alt/Opt + Q/W/E/R/T/Y) and custom type input (Alt/Opt + U)
  useEffect(() => {
    const handleTypeShortcut = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      const panel = document.getElementById('panel-donation-tracker')
      if (!panel || panel.classList.contains('hidden')) return
      if (showKeyModal || modalState.isOpen || document.querySelector('[role="dialog"]')) return

      const typeIdx = (DONATION_TYPE_SHORTCUT_KEYS as readonly string[]).indexOf(e.code)
      if (typeIdx !== -1 && typeIdx < donationTypes.length) {
        e.preventDefault()
        setSelectedType(donationTypes[typeIdx])
        setCustomType('')
        setShowCustomType(false)
        return
      }

      if (e.code === 'KeyU') {
        e.preventDefault()
        setShowCustomType(true)
        requestAnimationFrame(() => {
          document.getElementById('customTypeInput')?.focus()
        })
        return
      }

      if (e.code === 'KeyN') {
        e.preventDefault()
        document.getElementById('memberNameInput')?.focus()
        return
      }

      if (e.code === 'KeyP') {
        e.preventDefault()
        document.getElementById('donationAmount')?.focus()
      }
    }

    window.addEventListener('keydown', handleTypeShortcut)
    return () => window.removeEventListener('keydown', handleTypeShortcut)
  }, [donationTypes, showKeyModal, modalState.isOpen])

  // Keyboard Undo shortcut (Cmd+Z / Ctrl+Z without Shift)
  useEffect(() => {
    const handleUndoShortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        if (showKeyModal || modalState.isOpen || newNameDialog) return
        const activeEl = document.activeElement
        if (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement) {
          // Preserve native text undo while the user has typed something in the field
          if (activeEl.value.length > 0) return
        } else if (activeEl instanceof HTMLSelectElement) {
          return
        }
        if (undoStackRef.current.length === 0) return
        e.preventDefault()
        handleUndo()
      }
    }
    window.addEventListener('keydown', handleUndoShortcut)
    return () => window.removeEventListener('keydown', handleUndoShortcut)
  }, [showKeyModal, modalState.isOpen, newNameDialog, handleUndo])

  // Dismiss open modals on Escape (top-most modal first)
  useEffect(() => {
    if (!showKeyModal && !modalState.isOpen && !newNameDialog) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (newNameDialog) {
          setNewNameDialog(null)
          document.getElementById('memberNameInput')?.focus()
        } else if (modalState.isOpen) {
          setModalState(prev => ({ ...prev, isOpen: false }))
        } else if (showKeyModal) {
          setShowKeyModal(false)
        }
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [showKeyModal, modalState.isOpen, newNameDialog])



  useEffect(() => {
    // Handle click outside dropdown
    const handleClickOutside = (e: MouseEvent) => {
      if (searchDropdownRef.current && !searchDropdownRef.current.contains(e.target as Node)) {
        setShowDropdown(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const handleUnlock = async () => {
    try {
      // @ts-expect-error window extension
      // Read the global variable injected by build.cjs into index.html
      const encrypted = window.ENCRYPTED_MEMBERS
      if (!encrypted || encrypted === PLACEHOLDER) return
      const parsed = await decryptMembersPayload(encrypted, keyInput)
      if (parsed) {
        applyUnlockedRoster(parsed)
        setShowKeyModal(false)
        // SECURITY NOTE: Key is cached in localStorage for local device PWA
        // convenience (auto-unlock on relaunch), unless the shared-device
        // key-cache toggle in settings is off.
        if (isKeyCacheEnabled()) {
          localStorage.setItem(MEMBER_KEY_KEY, keyInput)
        } else {
          localStorage.removeItem(MEMBER_KEY_KEY)
        }
        setKeyInput('')
        return
      }
    } catch {
      // Invalid key
    }
    // Handle invalid key error
    setModalState({
      isOpen: true,
      title: t('tracker.warning'),
      description: t('tracker.invalidKey'),
      isConfirm: false,
      onConfirm: null,
      confirmText: t('common.ok')
    })
  }

  const query = nameInput.trim()

  // v2 search entries (people + families + temp people) and the
  // exact-alias-match index used to auto-link typed names.
  const rosterEntries = useMemo(
    () => (roster?.kind === 'v2' ? buildRosterEntries(roster, tempPeople) : []),
    [roster, tempPeople]
  )
  const exactMatchIndex = useMemo(
    () => (roster ? buildExactMatchIndex(roster, tempPeople) : null),
    [roster, tempPeople]
  )

  interface SearchResult {
    key: string
    name: string
    matches: React.ReactNode
    context: string | null
    type: 'history' | 'member'
    entry: RosterEntry | null
  }

  const highlightMatch = (text: string, matchIdx: number, matchLen: number): React.ReactNode => {
    if (matchIdx < 0 || matchLen <= 0) return <>{text}</>
    return (
      <>
        {text.substring(0, matchIdx)}
        <mark className="bg-violet-200 dark:bg-violet-800 text-violet-900 dark:text-violet-100 rounded px-0.5">
          {text.substring(matchIdx, matchIdx + matchLen)}
        </mark>
        {text.substring(matchIdx + matchLen)}
      </>
    )
  }

  const renderHitMatches = (hit: { entry: RosterEntry; matchedAlias: string | null; matchIndex: number; matchLength: number }): React.ReactNode =>
    hit.matchedAlias ? (
      <>
        {hit.entry.displayName}
        <span className="text-slate-400 dark:text-slate-500"> ← </span>
        {highlightMatch(hit.matchedAlias, hit.matchIndex, hit.matchLength)}
      </>
    ) : (
      highlightMatch(hit.entry.displayName, hit.matchIndex, hit.matchLength)
    )

  const searchResults = useMemo((): SearchResult[] => {
    if (query === '' || query === '__anonymous__' || query === t('tracker.anonymousRaw')) {
      return nameHistory.map(m => ({ key: `history:${m}`, name: m, matches: <>{m}</>, context: null, type: 'history' as const, entry: null }))
    }
    if (!isUnlocked) return []

    if (roster?.kind === 'v2') {
      return searchRosterEntries(rosterEntries, query).map(hit => {
        const { entry } = hit
        const context =
          entry.kind === 'family'
            ? t('tracker.familyEntryContext')
            : entry.familyLabel
              ? t('tracker.familyContext', { label: entry.familyLabel })
              : null
        const matches = renderHitMatches(hit)
        return { key: entry.key, name: entry.displayName, matches, context, type: 'member' as const, entry }
      })
    }

    // Legacy roster: original name-only search, unchanged.
    const queryLower = query.toLowerCase()
    const queryChosung = getChosung(queryLower)

    return members
      .map((member): SearchResult | null => {
        const memberLower = member.toLowerCase()
        const memberChosung = getChosung(memberLower)

        let matchIdx = -1
        let matchLen = 0

        if (memberLower.includes(queryLower)) {
          matchIdx = memberLower.indexOf(queryLower)
          matchLen = queryLower.length
        } else if (memberChosung.includes(queryChosung)) {
          matchIdx = memberChosung.indexOf(queryChosung)
          matchLen = queryChosung.length
        }

        if (matchIdx !== -1) {
          return {
            key: `member:${member}`,
            name: member,
            matches: highlightMatch(member, matchIdx, matchLen),
            context: null,
            type: 'member',
            entry: null,
          }
        }
        return null
      })
      .filter((x): x is SearchResult => x !== null)
      .slice(0, 50)
    // highlightMatch/renderHitMatches are pure render helpers recreated each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, isUnlocked, roster, rosterEntries, members, nameHistory, t])

  // Picking a roster entry fills the recorded spelling (default alias)
  // and pins its IDs; history picks carry no pin (exact match at submit
  // may still link them).
  const selectSearchResult = (result: SearchResult) => {
    skipDropdownOpenRef.current = true
    setNameInput(result.name)
    setPinnedSelection(
      result.entry ? { displayName: result.entry.displayName, ids: result.entry.ids } : null
    )
    setShowDropdown(false)
    document.getElementById('donationAmount')?.focus()
  }

  // @MX:NOTE: Synchronize derived UI state (dropdown visibility) based on query and results.
  // We intentionally omit `setShowDropdown` and `setFocusedSearchIndex` from dependencies 
  // because this effect is strictly for responding to input changes, not reacting to its own state updates.
  useEffect(() => {
    // Skip reopening dropdown after Enter/Tab selection or dropdown item click
    if (skipDropdownOpenRef.current) {
      skipDropdownOpenRef.current = false
      return
    }
    if (query === '') {
      // Empty name: show recent-name history while the field is focused, so it
      // pops up when the field is auto-focused after an entry is submitted.
      const nameFocused = document.activeElement?.id === 'memberNameInput'
      setShowDropdown(nameFocused && nameHistory.length > 0)
      if (nameFocused) setFocusedSearchIndex(-1)
    } else if (query === '__anonymous__' || query === t('tracker.anonymousRaw')) {
      setShowDropdown(false)
    } else if (searchResults.length > 0 && isUnlocked) {
      setShowDropdown(true)
      setFocusedSearchIndex(-1)
    }
  }, [query, isUnlocked, searchResults, nameHistory, t])

  useEffect(() => {
    if (showDropdown && focusedSearchIndex >= 0) {
      const el = document.getElementById(`option-${focusedSearchIndex}`)
      if (el) {
        el.scrollIntoView({ block: 'nearest' })
      }
    }
  }, [showDropdown, focusedSearchIndex])

  const handleSearchKeydown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      if (!showDropdown) {
        if (nameHistory.length > 0) {
          setShowDropdown(true)
          setFocusedSearchIndex(0)
          e.preventDefault()
        }
        return
      }
      e.preventDefault()
      setFocusedSearchIndex(prev => (prev < searchResults.length - 1 ? prev + 1 : prev))
    } else if (e.key === 'ArrowUp') {
      if (!showDropdown) {
        if (nameHistory.length > 0) {
          setShowDropdown(true)
          setFocusedSearchIndex(nameHistory.length - 1)
          e.preventDefault()
        }
        return
      }
      e.preventDefault()
      setFocusedSearchIndex(prev => (prev > 0 ? prev - 1 : 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      skipDropdownOpenRef.current = true
      // Only take a candidate the user explicitly highlighted (arrow keys /
      // mouse). Otherwise Enter keeps the typed name, so a new donor can be
      // entered even while similar candidates are shown.
      if (showDropdown && searchResults.length > 0 && focusedSearchIndex >= 0) {
        selectSearchResult(searchResults[focusedSearchIndex])
        return
      } else if (!nameInput.trim()) {
        setNameInput('__anonymous__')
        setPinnedSelection(null)
      } else {
        setNameInput(nameInput.trim())
      }
      setShowDropdown(false)
      document.getElementById('donationAmount')?.focus()
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && showDropdown && searchResults.length > 0) {
      const digitMatch = /^Digit([0-9])$/.exec(e.code)
      if (digitMatch) {
        const digit = Number(digitMatch[1])
        const targetIndex = digit === 0 ? 9 : digit - 1
        if (targetIndex < searchResults.length) {
          e.preventDefault()
          selectSearchResult(searchResults[targetIndex])
        }
      }
    } else if (e.key === 'Tab') {
      if (!nameInput.trim()) {
        e.preventDefault()
        skipDropdownOpenRef.current = true
        setNameInput('__anonymous__')
        setPinnedSelection(null)
        setShowDropdown(false)
        document.getElementById('donationAmount')?.focus()
      }
    } else if (e.key === 'Escape') {
      setShowDropdown(false)
    }
  }

  // A validated entry waiting on the new-name dialog. Amount/type are
  // captured here so cancelling or choosing never loses them.
  interface PendingEntry {
    baseName: string
    hadNewMemberSuffix: boolean
    isAnonymousEntry: boolean
    amountVal: number
    submitType: string
    currency: string
    editingId: string | null
  }

  const commitEntry = (pending: PendingEntry, ids: RosterIds, applyNewMemberSuffix: boolean) => {
    const { baseName, isAnonymousEntry, amountVal, submitType } = pending
    const logName = applyNewMemberSuffix
      ? `${baseName}${t('tracker.newMemberSuffix', ' (New Member)')}`
      : baseName
    const idFields = {
      ...(ids.personId ? { personId: ids.personId } : {}),
      ...(ids.familyId ? { familyId: ids.familyId } : {}),
      ...(ids.isNewPerson ? { isNewPerson: true } : {}),
    }

    const snapshot = logs
    pushUndo(snapshot)

    if (pending.editingId) {
      const updatedLog: LogEntry = {
        id: pending.editingId,
        name: logName,
        amount: amountVal,
        type: submitType,
        currency: pending.currency,
        ...idFields,
      }
      setLogs(prev => prev.map(l => l.id === pending.editingId ? updatedLog : l))
      setEditingId(null)
    } else {
      const newLog: LogEntry = {
        id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2, 15),
        name: logName,
        amount: amountVal,
        type: submitType,
        currency: pending.currency,
        ...idFields,
      }
      setLogs(prev => [...prev, newLog])
    }

    if (!isAnonymousEntry) {
      sessionRecordedNamesRef.current.add(nameKey(baseName))
      const updatedHistory = [baseName, ...nameHistory.filter(n => n !== baseName)].slice(0, 10)
      setNameHistory(updatedHistory)
      localStorage.setItem('church_name_history', JSON.stringify(updatedHistory))

      if (roster?.kind !== 'v2' && !members.includes(baseName)) {
        setMembers([...members, baseName])
      }
    }

    setNameInput('')
    setAmountInput('')
    setPinnedSelection(null)
    setSelectedCurrency(mainCurrencyCode)
    setShowDropdown(false)

    const displayName = logName === '__anonymous__' ? t('tracker.anonymousRaw') : logName
    const displayType = getDisplayType(submitType)
    const displayAmount = pending.currency !== mainCurrencyCode
      ? `${formatAmount(amountVal)} ${pending.currency}`
      : formatAmount(amountVal)
    showToast(
      pending.editingId ? `${t('tracker.updatedPrefix', 'Updated')}: ${displayName} • ${displayType} • ${displayAmount}` : `${displayName} • ${displayType} • ${displayAmount}`,
      { onUndo: handleUndo, duration: 7000, anchor: 'name' }
    )

    // Focus name input for continuous rapid entry
    document.getElementById('memberNameInput')?.focus()
  }

  const handleFormSubmit = (e?: React.FormEvent, customTypeOverride?: string) => {
    if (e) e.preventDefault()
    const name = nameInput.trim()
    const amountVal = parseFloat(amountInput)
    const finalSubmitType = customTypeOverride || finalType

    if (!name) {
      showModal(t('tracker.notification'), t('tracker.enterName'))
      return
    }
    if (isNaN(amountVal) || amountVal <= 0) {
      showModal(t('tracker.notification'), t('tracker.enterAmount'))
      return
    }
    if (!finalType) {
      showModal(t('tracker.notification'), t('tracker.enterType'))
      return
    }

    const anonSuffix = `-${t('tracker.anonymousRaw')}`;
    const isAnonymousEntry = name === '__anonymous__' || name.endsWith(anonSuffix);

    // The name may already carry the new-donor marker (editing an existing
    // entry). Strip it first so it is never appended twice, but remember it
    // so the marker is preserved on the edited entry.
    const { baseName, hadSuffix: hadNewMemberSuffix } = isAnonymousEntry
      ? { baseName: name, hadSuffix: false }
      : stripNewMemberSuffix(name)
    if (!baseName) {
      showModal(t('tracker.notification'), t('tracker.enterName'))
      return
    }

    const pending: PendingEntry = {
      baseName,
      hadNewMemberSuffix,
      isAnonymousEntry,
      amountVal,
      submitType: finalSubmitType,
      currency: selectedCurrency,
      editingId,
    }

    if (isAnonymousEntry) {
      commitEntry(pending, {}, false)
      return
    }

    // Locked (no roster to check against): previous behaviour exactly —
    // suffix for names not seen this session, no IDs, no dialog.
    if (!isUnlocked || !roster) {
      commitEntry(pending, {}, hadNewMemberSuffix || !members.includes(baseName))
      return
    }

    const key = nameKey(baseName)
    const firstThisSession = !sessionRecordedNamesRef.current.has(key)
    // A temp person linked to an existing family never gets the suffix.
    const suffixFor = (ids: RosterIds, firstOccurrence: boolean) =>
      !(ids.isNewPerson && ids.familyId) && (hadNewMemberSuffix || firstOccurrence)

    // Picked from the roster dropdown (or loaded from an entry being
    // edited) and not edited since: IDs are pinned.
    if (pinnedSelection && nameKey(pinnedSelection.displayName) === key) {
      commitEntry(pending, pinnedSelection.ids, suffixFor(pinnedSelection.ids, false))
      return
    }

    // Typed spelling exactly matches a representative name or alias.
    // Aliases are globally unique, so this is a confirmed match.
    const exact = exactMatchIndex?.get(key)
    if (exact) {
      commitEntry(pending, exact, suffixFor(exact, false))
      return
    }

    // Same unknown name already decided this session: reuse the choice.
    const priorChoice = newNameChoicesRef.current.get(key)
    if (priorChoice) {
      commitEntry(pending, priorChoice.ids, suffixFor(priorChoice.ids, firstThisSession))
      return
    }

    // Plain "무명" typed by hand: record-only without asking.
    if (baseName === t('tracker.anonymousRaw')) {
      commitEntry(pending, {}, suffixFor({}, firstThisSession))
      return
    }

    // Unknown name: ask once per name per session (design §5). The
    // entered amount/type stay in `pending` until a choice is made.
    setFamilyQuery('')
    setSelectedFamilyKey(null)
    setNewNameDialog({ pending, step: 'choose' })
  }

  const resolveNewName = (choice: { ids: RosterIds; recordOnly: boolean }, temp?: TempPerson) => {
    if (!newNameDialog) return
    const { pending } = newNameDialog
    const key = nameKey(pending.baseName)
    newNameChoicesRef.current.set(key, choice)
    if (temp) {
      const nextTempPeople = [...tempPeople.filter(item => item.personId !== temp.personId), temp]
      setTempPeople(nextTempPeople)
      saveTempPeople(nextTempPeople)
      if (roster?.kind === 'legacy' && !members.includes(temp.name)) {
        setMembers([...members, temp.name])
      }
    }
    setNewNameDialog(null)
    const firstThisSession = !sessionRecordedNamesRef.current.has(key)
    const applySuffix =
      !(choice.ids.isNewPerson && choice.ids.familyId) &&
      (pending.hadNewMemberSuffix || firstThisSession)
    commitEntry(pending, choice.ids, applySuffix)
  }

  const cancelNewNameDialog = () => {
    // Cancelling cancels the submission; name/amount/type inputs stay.
    setNewNameDialog(null)
    document.getElementById('memberNameInput')?.focus()
  }

  const startEditRow = (log: LogEntry) => {
    setEditingId(log.id)
    setNameInput(log.name)
    setPinnedSelection(
      log.personId || log.familyId
        ? {
            displayName: stripNewMemberSuffix(log.name).baseName,
            ids: {
              ...(log.personId ? { personId: log.personId } : {}),
              ...(log.familyId ? { familyId: log.familyId } : {}),
              ...(log.isNewPerson ? { isNewPerson: true } : {}),
            },
          }
        : null
    )
    setAmountInput(String(log.amount))
    setSelectedCurrency(log.currency || mainCurrencyCode)
    if (donationTypes.includes(log.type)) {
      setSelectedType(log.type)
      setCustomType('')
      setShowCustomType(false)
    } else {
      setSelectedType(donationTypes[0] || DEFAULT_TYPES_KEYS[0])
      setCustomType(log.type)
      setShowCustomType(true)
    }
    setShowDropdown(false)
    const nameEl = document.getElementById('memberNameInput')
    const scrollPanel = document.getElementById('panel-donation-tracker')
    if (nameEl) {
      // Focus synchronously so iOS Safari opens the keyboard on the first tap
      nameEl.focus({ preventScroll: true })
    }
    const scrollToForm = () => {
      if (scrollPanel) {
        scrollPanel.scrollTo({ top: 0, behavior: 'smooth' })
      } else {
        nameEl?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    }
    scrollToForm()
    // Re-scroll after iOS virtual keyboard animation finishes resizing the viewport
    window.setTimeout(scrollToForm, 320)
  }

  const cancelEdit = () => {
    setEditingId(null)
    setPinnedSelection(null)
    setNameInput('')
    setAmountInput('')
    setCustomType('')
    setShowCustomType(false)
    setSelectedCurrency(mainCurrencyCode)
    setShowDropdown(false)
  }

  const showModal = (title: string, description: React.ReactNode, isConfirm = false, onConfirm: (() => void) | null = null, confirmText = t('common.ok')) => {
    setModalState({
      isOpen: true,
      title,
      description,
      isConfirm,
      onConfirm,
      confirmText
    })
  }

  const closeModal = () => setModalState(prev => ({ ...prev, isOpen: false }))

  const deleteRow = (id: string) => {
    const record = logs.find(l => l.id === id)
    if (!record) return
    const displayName = record.name === '__anonymous__' ? t('tracker.anonymousRaw') : record.name
    showModal(
      t('tracker.deleteRecord'),
      t('tracker.confirmDeleteRecord', { name: displayName, amount: formatAmount(record.amount), type: getDisplayType(record.type) }),
      true,
      () => {
        const snapshot = logs
        pushUndo(snapshot)
        setLogs(prev => prev.filter(l => l.id !== id))
        closeModal()
        showToast(t('tracker.recordDeleted', 'Record deleted'), { onUndo: handleUndo, duration: 7000 })
      },
      t('common.delete')
    )
  }

  const clearAllEntries = () => {
    showModal(
      t('tracker.deleteAll'),
      t('tracker.confirmDeleteAll'),
      true,
      () => {
        const snapshot = logs
        pushUndo(snapshot)
        setLogs([])
        closeModal()
        showToast(t('tracker.allRecordsDeleted', 'All records cleared'), { onUndo: handleUndo, duration: 7000 })
      },
      t('common.delete')
    )
  }

  const escapeSpreadsheetCell = (val: string) => {
    if (/^[=+\-@]/.test(val)) {
      return `'${val}`
    }
    return val
  }

  const exportToCSV = () => {
    if (logs.length === 0) return
    const csvRows = [[t('tracker.name'), t('tracker.currency', 'Currency'), t('tracker.amount'), t('tracker.type')]]
    logs.forEach(log => {
      const displayName = log.name === '__anonymous__' ? t('tracker.anonymousRaw') : log.name
      csvRows.push([
        escapeSpreadsheetCell(displayName), 
        log.currency || mainCurrencyCode,
        log.amount.toFixed(2), 
        escapeSpreadsheetCell(getDisplayType(log.type))
      ])
    })
    const csvContent = csvRows.map(row => 
      row.map(cell => {
        const str = String(cell).replace(/"/g, '""')
        return /[",\n]/.test(str) ? `"${str}"` : str
      }).join(",")
    ).join("\n")

    const blob = new Blob(["\ufeff" + csvContent], { type: 'text/csv;charset=utf-8;' })
    const link = document.createElement("a")
    const url = URL.createObjectURL(blob)
    link.setAttribute("href", url)
    
    const d = new Date()
    const filename = `${t('tracker.exportFilenamePrefix')}${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.csv`
    link.setAttribute("download", filename)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  const writeTextToClipboard = (text: string, onSuccess: () => void) => {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onSuccess).catch(err => {
        console.error('Copy failed:', err)
        showModal(t('tracker.copyFailed'), t('tracker.copyFailedDesc'))
      })
    } else {
      try {
        const textArea = document.createElement('textarea')
        textArea.value = text
        textArea.style.position = 'fixed'
        document.body.appendChild(textArea)
        textArea.focus()
        textArea.select()
        const successful = document.execCommand('copy')
        document.body.removeChild(textArea)
        if (successful) {
          onSuccess()
        } else {
          throw new Error('execCommand copy failed')
        }
      } catch (err) {
        console.error('Fallback copy failed:', err)
        showModal(t('tracker.copyFailed'), t('tracker.copyFailedDesc'))
      }
    }
  }

  const buildTrackerTSV = () => {
    const headers = [t('tracker.name'), t('tracker.currency', 'Currency'), t('tracker.amount'), t('tracker.type')].join("\t")
    const rows = logs.map(log => {
      const displayName = log.name === '__anonymous__' ? t('tracker.anonymousRaw') : log.name
      return [
        escapeSpreadsheetCell(displayName), 
        log.currency || mainCurrencyCode,
        log.amount.toFixed(2), 
        escapeSpreadsheetCell(getDisplayType(log.type))
      ].join("\t")
    })
    return [headers, ...rows].join("\n")
  }

  const copyToClipboard = () => {
    if (logs.length === 0) return
    const tsvContent = buildTrackerTSV()

    writeTextToClipboard(tsvContent, () => {
      showModal(t('tracker.copySuccess'), t('tracker.copySuccessDesc'))
    })
  }

  const [cashCounterHasValues, setCashCounterHasValues] = useState<boolean>(() => {
    return Boolean(loadCashCounterExportData()?.hasValues)
  })

  useEffect(() => {
    const refreshCashCounterState = () => {
      setCashCounterHasValues(Boolean(loadCashCounterExportData()?.hasValues))
    }
    window.addEventListener('cashcounter_data_changed', refreshCashCounterState)
    window.addEventListener('cashcounter_config_changed', refreshCashCounterState)
    window.addEventListener('storage', refreshCashCounterState)
    return () => {
      window.removeEventListener('cashcounter_data_changed', refreshCashCounterState)
      window.removeEventListener('cashcounter_config_changed', refreshCashCounterState)
      window.removeEventListener('storage', refreshCashCounterState)
    }
  }, [])

  const copyBothToClipboard = () => {
    const cashData = loadCashCounterExportData()
    if (!cashData || !cashData.hasValues) return

    const cashMarkdown = buildCashCounterMarkdown({
      anonymous: cashData.anonymous,
      namedCounts: cashData.namedCounts,
      config: cashData.config,
      t,
      language: i18n.language,
    })

    const sections = [cashMarkdown]
    if (logs.length > 0) {
      sections.push(`## 📋 ${t('tracker.todayRecords')}\n\n${buildTrackerTSV()}`)
    }
    const combined = sections.join('\n\n---\n\n')

    writeTextToClipboard(combined, () => {
      showModal(t('tracker.copyBothSuccess'), t('tracker.copyBothSuccessDesc'))
    })
  }

  const copyBothToClipboardRef = useRef(copyBothToClipboard)
  copyBothToClipboardRef.current = copyBothToClipboard

  // Keyboard shortcut for Copy Both (Alt/Opt + A) when Donation Tracker tab is active
  useEffect(() => {
    const handleCopyBothShortcut = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (e.code !== 'KeyA') return
      const panel = document.getElementById('panel-donation-tracker')
      if (!panel || panel.classList.contains('hidden')) return
      if (showKeyModal || modalState.isOpen || document.querySelector('[role="dialog"]')) return
      if (!loadCashCounterExportData()?.hasValues) return
      e.preventDefault()
      copyBothToClipboardRef.current()
    }
    window.addEventListener('keydown', handleCopyBothShortcut)
    return () => window.removeEventListener('keydown', handleCopyBothShortcut)
  }, [showKeyModal, modalState.isOpen])

  const copyToClipboardRef = useRef(copyToClipboard)
  copyToClipboardRef.current = copyToClipboard

  // Keyboard shortcut for Copy to Clipboard (Alt/Opt + X) when Donation Tracker tab is active
  useEffect(() => {
    const handleCopyShortcut = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (e.code !== 'KeyX') return
      const panel = document.getElementById('panel-donation-tracker')
      if (!panel || panel.classList.contains('hidden')) return
      if (showKeyModal || modalState.isOpen || document.querySelector('[role="dialog"]')) return
      e.preventDefault()
      copyToClipboardRef.current()
    }
    window.addEventListener('keydown', handleCopyShortcut)
    return () => window.removeEventListener('keydown', handleCopyShortcut)
  }, [showKeyModal, modalState.isOpen])

  const familySearchHits = useMemo(() => {
    if (!newNameDialog || newNameDialog.step !== 'family') return []
    const familyEntries = rosterEntries.filter(entry => entry.kind === 'family')
    const q = familyQuery.trim()
    if (!q) {
      return familyEntries
        .slice(0, 50)
        .map(entry => ({ entry, matchedAlias: null as string | null, matchIndex: -1, matchLength: 0 }))
    }
    return searchRosterEntries(familyEntries, q)
  }, [newNameDialog, familyQuery, rosterEntries])

  const newMemberNames = Array.from(new Set(
    logs
      .map(log => {
        const { baseName, hadSuffix } = stripNewMemberSuffix(log.name)
        return hadSuffix && baseName ? baseName : null
      })
      .filter((n): n is string => Boolean(n))
  ))

  const copyNewMembersToClipboard = () => {
    if (newMemberNames.length === 0) return
    const formatted = newMemberNames
      .map(name => `"${name.replace(/,\s+/g, ',')}"`)
      .join(',')

    writeTextToClipboard(formatted, () => {
      showModal(t('tracker.copyNewMembersSuccess'), t('tracker.copyNewMembersSuccessDesc'))
    })
  }

  // Compute breakdown (exclude entries whose currency differs from main Cash Counter currency)
  const { typeSums, totalAmount, otherCurrencyCount } = useMemo(() => {
    const sums: Record<string, number> = {}
    let total = 0
    let otherCount = 0
    donationTypes.forEach(dtype => { sums[dtype] = 0 })
    logs.forEach(log => {
      const entryCurrency = log.currency || mainCurrencyCode
      if (entryCurrency !== mainCurrencyCode) {
        otherCount += 1
        return
      }
      total += log.amount
      if (sums[log.type] === undefined) sums[log.type] = 0
      sums[log.type] += log.amount
    })
    return { typeSums: sums, totalAmount: total, otherCurrencyCount: otherCount }
  }, [logs, donationTypes, mainCurrencyCode])

  // Entry and undo toasts anchor over the name field (where focus lands
  // after submit); delete/clear toasts stay fixed at the top.
  const toastBanner = toast ? (
        <div
          role="status"
          aria-live="polite"
          className={`${toast.anchor === 'name' ? 'absolute bottom-full inset-x-0 mb-2' : 'fixed top-[calc(5rem+env(safe-area-inset-top))] inset-x-4 mx-auto max-w-md'} z-[300] text-white pl-4 pr-1 py-1.5 rounded-xl shadow-lg text-sm font-medium animate-fade-in-out flex items-center gap-2 ${
            toast.variant === 'undo' ? 'bg-orange-600' : 'bg-emerald-600'
          }`}
        >
          {toast.variant === 'undo' ? (
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M3 10h10a5 5 0 015 5v2M3 10l4-4M3 10l4 4"/>
            </svg>
          ) : (
            <svg className="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd"/></svg>
          )}
          <span className="flex-1 min-w-0 break-words">{toast.message}</span>
          {toast.onUndo && (
            <button
              type="button"
              onClick={toast.onUndo}
              className={`min-h-[44px] px-3 inline-flex items-center justify-center rounded-lg font-bold underline underline-offset-2 transition shrink-0 ${
                toast.variant === 'undo' ? 'hover:bg-orange-700/80' : 'hover:bg-emerald-700/80'
              }`}
            >
              {t('tracker.undo', 'Undo')}
            </button>
          )}
          <button
            type="button"
            onClick={dismissToast}
            aria-label={t('common.close', 'Dismiss')}
            className={`min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg transition shrink-0 ${
              toast.variant === 'undo' ? 'hover:bg-orange-700/80' : 'hover:bg-emerald-700/80'
            }`}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </div>
  ) : null

  return (
    <>
    <main className="flex-grow max-w-6xl w-full mx-auto p-3 sm:p-4 md:p-6 grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 scalable-content">
      {/* MOBILE COMPACT SUMMARY STRIP */}
      <div className="lg:hidden flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-600 text-white shadow-sm">
        <div className="min-w-0">
          <div className="text-xs opacity-90 leading-none">{t('tracker.totalAmount')} ({mainCurrencyCode})</div>
          <div className="text-xl font-black tabular-nums leading-tight mt-0.5 truncate">{formatAmount(totalAmount)}</div>
        </div>
        <div className="flex items-center gap-2 shrink-0 text-xs font-bold">
          {otherCurrencyCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-amber-500">
              {t('tracker.excludedCurrencyCount', { count: otherCurrencyCount, defaultValue: '{{count}} other currency excluded' })}
            </span>
          )}
          <span className="px-2.5 py-1 rounded-lg bg-white/15 tabular-nums">
            {logs.length} {t('tracker.countUnit')}
          </span>
        </div>
      </div>

      {/* LEFT COLUMN: ADD FORM */}
      <section className="lg:col-span-7 flex flex-col">
        <div className="bg-white dark:bg-slate-800 p-4 md:p-6 rounded-2xl shadow-md border border-slate-200 dark:border-slate-700 flex-1">
          <form onSubmit={handleFormSubmit} className="space-y-3 md:space-y-4">
            {/* DONATION TYPES */}
            <div className="space-y-2">
              <label className="block text-base sm:text-lg font-bold text-slate-700 dark:text-slate-300">
                <span>{t('tracker.selectDonationType')}</span>
              </label>
              
              <div className="grid grid-cols-3 gap-1.5 sm:gap-2.5">
                {donationTypes.map((type, idx) => {
                  const isActive = !showCustomType && selectedType === type
                  return (
                    <button
                      key={type}
                      type="button"
                      id={`typeBtn-${idx}`}
                      tabIndex={1 + idx}
                      onClick={() => {
                        setSelectedType(type)
                        setCustomType('')
                        setShowCustomType(false)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === ' ' || e.key === 'Spacebar') {
                          e.preventDefault()
                          setSelectedType(type)
                          setCustomType('')
                          setShowCustomType(false)
                        } else if (e.key === 'Enter') {
                          e.preventDefault()
                          setSelectedType(type)
                          setCustomType('')
                          setShowCustomType(false)
                          // Type is chosen first now: advance to the name field,
                          // unless name + amount are already filled (e.g. changing
                          // the type while editing), in which case Enter saves.
                          if (nameInput.trim() && parseFloat(amountInput) > 0) {
                            handleFormSubmit(undefined, type)
                          }
                          document.getElementById('memberNameInput')?.focus()
                        } else if (e.key === 'ArrowDown') {
                          e.preventDefault()
                          const next = document.getElementById(`typeBtn-${idx + 1}`)
                          if (next) next.focus()
                          else {
                            const custom = document.getElementById('customTypeInput')
                            if (custom) custom.focus()
                            else document.getElementById('memberNameInput')?.focus()
                          }
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault()
                          const prev = document.getElementById(`typeBtn-${idx - 1}`)
                          if (prev) prev.focus()
                          else document.getElementById('donationAmount')?.focus()
                        }
                      }}
                      aria-pressed={isActive}
                      className={`min-h-[44px] py-2 px-1.5 sm:p-3 font-bold text-xs sm:text-sm md:text-base rounded-xl border-2 transition-all flex flex-col justify-center items-center gap-0.5 focus:outline-none focus:ring-4 focus:ring-violet-500/40 focus:border-violet-600 ${
                        isActive 
                        ? 'border-violet-600 bg-violet-50 dark:bg-violet-900/40 text-violet-900 dark:text-violet-100 ring-2 ring-violet-600/10' 
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700/60 bg-white dark:bg-slate-800'
                      }`}
                    >
                      <span className="min-w-0 text-center leading-tight">{getDisplayType(type)}</span>
                      {idx < DONATION_TYPE_SHORTCUT_LABELS.length && (
                        <kbd
                          className={`hidden sm:inline-flex items-center justify-center px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded border leading-none ${
                            isActive
                              ? 'text-violet-700 dark:text-violet-200 bg-violet-100 dark:bg-violet-800/60 border-violet-300 dark:border-violet-600'
                              : 'text-slate-400 dark:text-slate-500 bg-slate-50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-700'
                          }`}
                          title={`Option/Alt + ${DONATION_TYPE_SHORTCUT_LABELS[idx]}`}
                        >
                          {`${altPrefix}${DONATION_TYPE_SHORTCUT_LABELS[idx]}`}
                        </kbd>
                      )}
                    </button>
                  )
                })}
              </div>

              {showCustomType ? (
                <div className="pt-0.5">
                  <label htmlFor="customTypeInput" className="sr-only">
                    {t('tracker.customInput')}
                  </label>
                  <div className="flex items-center gap-1 pr-1.5 border-2 border-violet-500/70 dark:border-violet-500 rounded-xl bg-slate-50 dark:bg-slate-900/50 focus-within:bg-white dark:focus-within:bg-slate-900 focus-within:ring-4 focus-within:ring-violet-500/20 focus-within:border-violet-600 transition-all">
                    <input
                      type="text"
                      id="customTypeInput"
                      autoFocus
                      tabIndex={1 + donationTypes.length}
                      value={customType}
                      onChange={e => {
                        const val = e.target.value
                        setCustomType(val)
                        setSelectedType(val.trim() || donationTypes[0] || DEFAULT_TYPES_KEYS[0])
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          const parsedAmount = parseFloat(amountInput)
                          if (nameInput.trim() && !isNaN(parsedAmount) && parsedAmount > 0) {
                            handleFormSubmit(undefined)
                          }
                          document.getElementById('memberNameInput')?.focus()
                        } else if (e.key === 'ArrowDown') {
                          e.preventDefault()
                          document.getElementById('memberNameInput')?.focus()
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault()
                          document.getElementById(`typeBtn-${donationTypes.length - 1}`)?.focus()
                        }
                      }}
                      placeholder={t('tracker.customInputPlaceholder')}
                      className="flex-1 min-w-0 text-base p-2.5 sm:p-3 pr-2 bg-transparent outline-none font-semibold placeholder:text-slate-400 dark:placeholder:text-slate-500 dark:text-slate-100"
                    />
                    <button
                      type="button"
                      aria-label={`Clear ${t('tracker.customInputPlaceholder')}`}
                      onClick={() => {
                        setCustomType('')
                        setShowCustomType(false)
                        setSelectedType(prev => prev || donationTypes[0] || DEFAULT_TYPES_KEYS[0])
                      }}
                      className="shrink-0 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg"
                    >
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6M6 6l12 12"/></svg>
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  tabIndex={1 + donationTypes.length}
                  onClick={() => setShowCustomType(true)}
                  className="w-full min-h-[40px] py-2 px-3 rounded-xl border border-dashed border-slate-300 dark:border-slate-600 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-violet-600 dark:hover:text-violet-300 hover:border-violet-400 transition-colors flex items-center justify-center gap-2"
                >
                  <span>+ {t('tracker.customInputPlaceholder')}</span>
                  <kbd
                    className="hidden sm:inline-flex items-center justify-center px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded leading-none"
                    title="Option/Alt + U"
                  >
                    {`${altPrefix}U`}
                  </kbd>
                </button>
              )}
            </div>

            {/* NAME INPUT */}
            <div className="relative" ref={searchDropdownRef}>
              {toast?.anchor === 'name' && toastBanner}
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <label htmlFor="memberNameInput" className="flex items-center gap-1.5 text-lg font-bold text-slate-700 dark:text-slate-300">
                  <span>{t('tracker.name')}</span>
                  <kbd
                    className="hidden sm:inline-flex items-center justify-center px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded leading-none"
                    title="Option/Alt + N"
                  >
                    {`${altPrefix}N`}
                  </kbd>
                </label>
                {isUnlocked ? (
                  <span
                    role="status"
                    className="min-h-[44px] px-3 py-1.5 rounded-lg border inline-flex items-center gap-1.5 text-xs font-bold bg-emerald-100 dark:bg-emerald-900/30 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-300"
                  >
                    <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M8 11V7a4 4 0 118 0m-4 8v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
                    </svg>
                    <span>{t('tracker.autoCompleteOn')}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowKeyModal(true)}
                    aria-label={t('tracker.enableAutoComplete', 'Enable Autocomplete')}
                    className="min-h-[44px] px-3 py-1.5 rounded-lg border inline-flex items-center gap-1.5 text-xs font-bold transition-all active:scale-[0.97] touch-target bg-violet-100 dark:bg-violet-900/40 border-violet-300 dark:border-violet-700 text-violet-800 dark:text-violet-200 hover:bg-violet-200 dark:hover:bg-violet-900/60"
                  >
                    <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
                    </svg>
                    <span>{t('tracker.enableAutoComplete', 'Enable Autocomplete')}</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1 pr-1.5 border-2 border-slate-300 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-900 focus-within:ring-4 focus-within:ring-violet-500/20 focus-within:border-violet-600 transition-all">
                <input 
                  type="text" 
                  id="memberNameInput"
                  role="combobox"
                  aria-expanded={showDropdown}
                  aria-controls="name-dropdown"
                  aria-autocomplete="list"
                  aria-activedescendant={showDropdown && focusedSearchIndex >= 0 && focusedSearchIndex < searchResults.length ? `option-${focusedSearchIndex}` : undefined}
                  tabIndex={10}
                  value={nameInput === '__anonymous__' ? t('tracker.anonymousRaw') : nameInput}
                  onChange={(e) => {
                    const val = e.target.value
                    if (pinnedSelection && val !== pinnedSelection.displayName) {
                      setPinnedSelection(null)
                    }
                    setNameInput(val === t('tracker.anonymousRaw') ? '__anonymous__' : val)
                    setShowDropdown(true)
                  }}
                  onKeyDown={handleSearchKeydown}
                  onFocus={() => {
                    if (!nameInput.trim() && nameHistory.length > 0) {
                      setShowDropdown(true)
                      setFocusedSearchIndex(-1)
                    }
                  }}
                  onBlur={() => setShowDropdown(false)}
                  placeholder={t('tracker.name')} 
                  className="flex-1 min-w-0 text-lg md:text-xl p-4 pr-2 bg-transparent outline-none placeholder:text-slate-400 dark:placeholder:text-slate-500 font-medium dark:text-slate-100"
                />
                <button type="button" aria-label={`Clear ${t('tracker.name')}`} onClick={() => { setNameInput(''); setPinnedSelection(null); setShowDropdown(false) }} className="shrink-0 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg">
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6M6 6l12 12"/></svg>
                </button>
                <button type="button" onClick={() => { setNameInput('__anonymous__'); setPinnedSelection(null); setShowDropdown(false); document.getElementById('donationAmount')?.focus() }} className="shrink-0 min-h-[44px] px-3 py-1.5 rounded-lg border border-violet-300 dark:border-violet-700 bg-violet-100 dark:bg-violet-900/40 hover:bg-violet-200 dark:hover:bg-violet-900/60 active:scale-[0.97] text-violet-800 dark:text-violet-200 text-xs font-bold transition-all inline-flex items-center gap-1.5 whitespace-nowrap touch-target">
                  <span>{t('tracker.anonymous')}</span>
                </button>
              </div>
              
              {/* Dropdown */}
              {showDropdown && searchResults.length > 0 && (
                <ul id="name-dropdown" role="listbox" className="absolute left-0 right-0 mt-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl max-h-64 overflow-y-auto z-50 divide-y divide-slate-100">
                  {searchResults.map((result, idx) => (
                    <li
                      key={result.key}
                      id={`option-${idx}`}
                      role="option"
                      aria-selected={focusedSearchIndex === idx}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        selectSearchResult(result)
                      }}
                      onMouseEnter={() => setFocusedSearchIndex(idx)}
                      className={`px-4 py-3 cursor-pointer transition-colors flex items-center justify-between gap-2 text-base md:text-lg text-slate-800 dark:text-slate-200 ${
                        focusedSearchIndex === idx ? 'bg-violet-50 dark:bg-violet-900/40 font-bold' : 'hover:bg-slate-50 dark:hover:bg-slate-700 font-medium'
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate">{result.matches}</span>
                        {result.context && (
                          <span className="block truncate text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400">
                            {result.context}
                          </span>
                        )}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {result.type === 'history' && (
                          <span className="text-xs text-slate-400 dark:text-slate-500 bg-slate-100 dark:bg-slate-700/50 px-2 py-1 rounded-full">
                            {t('tracker.recent')}
                          </span>
                        )}
                        {idx < 10 && (
                          <kbd
                            className="hidden sm:inline-flex items-center justify-center min-w-[1.75rem] px-1.5 py-0.5 text-xs font-mono font-semibold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded"
                            title={`Option/Alt + ${idx === 9 ? 0 : idx + 1}`}
                          >
                            {`${altPrefix}${idx === 9 ? 0 : idx + 1}`}
                          </kbd>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* AMOUNT INPUT */}
            <div>
              <label htmlFor="donationAmount" className="flex items-center gap-1.5 text-lg font-bold text-slate-700 dark:text-slate-300 mb-1">
                <span>{t('tracker.amount')}</span>
                <kbd
                  className="hidden sm:inline-flex items-center justify-center px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded leading-none"
                  title="Option/Alt + P"
                >
                  {`${altPrefix}P`}
                </kbd>
              </label>
              <div className="flex items-center gap-1 pr-1.5 border-2 border-slate-300 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-900 focus-within:ring-4 focus-within:ring-violet-500/20 focus-within:border-violet-600 transition-all">
                <input 
                  type="number" 
                  id="donationAmount"
                  tabIndex={11}
                  inputMode="decimal" 
                  step="any" 
                  min="0.01" 
                  required 
                  placeholder="0.00" 
                  value={amountInput}
                  onChange={e => setAmountInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      handleFormSubmit(undefined)
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      document.getElementById('typeBtn-0')?.focus()
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      document.getElementById('memberNameInput')?.focus()
                    }
                  }}
                  className="flex-1 min-w-0 text-2xl font-bold p-4 pr-2 bg-transparent outline-none placeholder:text-slate-300 dark:text-slate-100 tabular-nums"
                />
                <button type="button" aria-label={`Clear ${t('tracker.amount')}`} onClick={() => setAmountInput('')} className="shrink-0 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg">
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6M6 6l12 12"/></svg>
                </button>
                <select
                  aria-label={t('tracker.currency', 'Currency')}
                  value={selectedCurrency}
                  onChange={e => setSelectedCurrency(e.target.value)}
                  className={`shrink-0 min-h-[44px] px-2.5 py-1.5 rounded-lg border text-xs font-bold outline-none cursor-pointer transition-colors ${
                    selectedCurrency !== mainCurrencyCode
                      ? 'bg-amber-100 dark:bg-amber-900/40 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200'
                      : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {supportedCurrencies.map(c => (
                    <option key={c.code} value={c.code}>
                      {c.flag} {c.code}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex gap-2 mt-4">
              {editingId && (
                <button
                  type="button"
                  onClick={cancelEdit}
                  className="px-5 py-4 min-h-[44px] rounded-xl border-2 border-rose-300 dark:border-rose-700 bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50 active:scale-[0.98] font-bold text-base transition-all shrink-0"
                >
                  {t('tracker.cancel')}
                </button>
              )}
              <button type="submit" className="flex-1 bg-violet-600 hover:bg-violet-700 active:scale-[0.98] text-white font-extrabold text-xl py-4 rounded-xl shadow-lg shadow-violet-600/15 transition-all flex items-center justify-center gap-3 focus:outline-none focus:ring-4 focus:ring-violet-500/40">
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  {editingId ? (
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 13l4 4L19 7"/>
                  ) : (
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 6v6m0 0v6m0-6h6m-6 0H6"/>
                  )}
                </svg>
                <span>{editingId ? t('tracker.saveChanges', 'Save Changes') : t('tracker.submit')}</span>
                <kbd
                  className="hidden sm:inline-flex items-center justify-center px-1.5 py-0.5 text-xs font-mono font-semibold text-white/95 bg-white/20 border border-white/25 rounded leading-none"
                  title="Enter"
                >
                  ↵ Enter
                </kbd>
              </button>
            </div>
          </form>
        </div>
      </section>

      {/* RIGHT COLUMN */}
      <section className="lg:col-span-5 flex flex-col gap-4 lg:gap-6">
        <div className="hidden lg:block bg-emerald-600 text-white p-6 rounded-2xl shadow-lg relative overflow-hidden">
          <div className="absolute -right-10 -bottom-10 w-40 h-40 bg-emerald-500/35 rounded-full blur-xl pointer-events-none"></div>
          <div className="absolute -left-10 -top-10 w-32 h-32 bg-emerald-400/25 rounded-full blur-lg pointer-events-none"></div>

          <span className="text-emerald-100 font-extrabold tracking-wider text-xs uppercase block">{t('tracker.totalAmount')}</span>
          <div className="text-3xl sm:text-4xl font-black mt-1 flex flex-wrap items-baseline gap-2 min-w-0 tabular-nums break-words">
            <span className="min-w-0 break-words">{formatAmount(totalAmount)}</span>
          </div>
          
          <div className="flex justify-between items-center mt-6 pt-5 border-t border-emerald-500/50 text-sm">
            <div>
              <span className="text-emerald-100 font-medium">{t('tracker.totalCount')}</span>
              <p className="text-xl font-bold">{logs.length} {t('tracker.countUnit')}</p>
            </div>
            {otherCurrencyCount > 0 && (
              <span className="text-xs font-bold bg-amber-500/90 text-white px-2.5 py-1 rounded-full shrink-0">
                {t('tracker.excludedCurrencyCount', { count: otherCurrencyCount, defaultValue: '{{count}} other currency excluded' })}
              </span>
            )}
          </div>
        </div>

        {/* Breakdowns */}
        <div className="bg-white dark:bg-slate-800 p-6 rounded-2xl shadow-md border border-slate-200 dark:border-slate-700 flex-1 flex flex-col">
          <h3 className="text-lg font-black text-slate-800 dark:text-slate-200 border-b border-slate-100 dark:border-slate-700 pb-2.5 mb-3">
            <span>{t('tracker.subtotals')}</span>
          </h3>
          <div className="space-y-1">
            {Object.keys(typeSums).map(type => {
              const subTotal = typeSums[type] || 0
              if (!donationTypes.includes(type) && subTotal === 0) return null
              const percentage = totalAmount > 0 ? ((subTotal / totalAmount) * 100).toFixed(1) : '0.0'
              return (
                <div key={type} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm font-semibold py-2 hover:bg-slate-50 dark:hover:bg-slate-900/50 rounded px-1 transition duration-150">
                  <span className="min-w-0 text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <span className={`w-2 h-2 rounded-full ${donationTypes.includes(type) ? 'bg-violet-600' : 'bg-amber-500'} shrink-0`}></span>
                    <span className="min-w-0 break-words">{getDisplayType(type)}</span>
                  </span>
                  <span className="text-slate-900 dark:text-slate-100 font-black text-base sm:text-lg ml-auto flex items-baseline gap-2 shrink-0 whitespace-nowrap tabular-nums">
                    <span>{formatAmount(subTotal)}</span>
                    <span className="text-xs text-slate-400 font-normal min-w-[3.25rem] text-right">{percentage}%</span>
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      </section>

      {/* FULL-WIDTH LOGS TABLE */}
      <section className="lg:col-span-12">
        {/* LOGS TABLE */}
        <div className="bg-white dark:bg-slate-800 p-4 sm:p-6 rounded-2xl shadow-md border border-slate-200 dark:border-slate-700 flex flex-col md:min-h-[400px]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-700 pb-3 mb-4">
            <h3 className="text-lg font-black text-slate-800 dark:text-slate-200 whitespace-nowrap break-keep">
              {t('tracker.todayRecords')}
            </h3>
            <div className="flex items-center gap-2 ml-auto shrink-0">
              <button
                type="button"
                onClick={handleUndo}
                disabled={undoStack.length === 0}
                aria-label={t('tracker.undo', 'Undo')}
                className="text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed font-bold px-3 min-h-[44px] rounded-lg text-sm transition inline-flex items-center gap-1 whitespace-nowrap break-keep shrink-0"
              >
                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M3 10h10a5 5 0 015 5v2M3 10l4-4M3 10l4 4"/></svg>
                <span>{t('tracker.undo', 'Undo')}</span>
              </button>
              {logs.length > 0 && (
                <button
                  type="button"
                  onClick={clearAllEntries}
                  className="text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30 font-bold px-3 min-h-[44px] rounded-lg text-sm transition whitespace-nowrap break-keep shrink-0"
                >
                  {t('tracker.deleteAllShort')}
                </button>
              )}
            </div>
          </div>

          {/* COMPACT MOBILE RECORDS LIST (no horizontal scrolling) */}
          <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-700/80">
            {logs.length === 0 ? (
              <div className="py-10 text-center text-slate-600 dark:text-slate-400 font-medium text-sm">
                {t('tracker.noRecords')}
              </div>
            ) : (
              [...logs].reverse().map(log => {
                const entryCurrency = log.currency || mainCurrencyCode
                const isOtherCurrency = entryCurrency !== mainCurrencyCode
                return (
                  <div
                    key={log.id}
                    className={`flex items-center justify-between gap-2 py-2.5 ${
                      editingId === log.id ? 'bg-violet-50/70 dark:bg-violet-900/20 -mx-2 px-2 rounded-lg' : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-slate-900 dark:text-slate-100 text-sm truncate">
                        {log.name === '__anonymous__' ? t('tracker.anonymousRaw') : log.name}
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                        <span className="truncate">{getDisplayType(log.type)}</span>
                        {isOtherCurrency && (
                          <span className="px-1.5 py-0.5 rounded-full font-bold bg-amber-100 dark:bg-amber-900/40 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200 shrink-0">
                            {entryCurrency}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <div className={`text-right font-bold text-sm tabular-nums pr-1 ${isOtherCurrency ? 'text-amber-700 dark:text-amber-300' : 'text-slate-900 dark:text-slate-100'}`}>
                        <div>{formatAmount(log.amount)}</div>
                        <div className="text-xs font-normal text-slate-500 dark:text-slate-400">{entryCurrency}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => startEditRow(log)}
                        className="text-violet-600 dark:text-violet-400 hover:bg-violet-50 dark:hover:bg-violet-900/30 min-w-[40px] min-h-[44px] inline-flex items-center justify-center rounded-lg"
                        title={t('tracker.editRecord', 'Edit record')}
                        aria-label={t('tracker.editRecord', 'Edit record')}
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteRow(log.id)}
                        className="text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30 min-w-[40px] min-h-[44px] inline-flex items-center justify-center rounded-lg"
                        title={t('tracker.deleteRecord')}
                        aria-label={t('tracker.deleteRecord')}
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                      </button>
                    </div>
                  </div>
                )
              })
            )}
          </div>

          <div className="hidden md:block flex-grow overflow-x-auto w-full">
            <table className="w-full text-left border-collapse table-auto">
              <thead>
                <tr className="text-slate-600 dark:text-slate-400 font-bold text-sm border-b border-slate-100 dark:border-slate-700">
                  <th className="pb-2 px-2 w-1/3">{t('tracker.name')}</th>
                  <th className="pb-2 px-2">{t('tracker.currency', 'Currency')}</th>
                  <th className="pb-2 px-2 w-1/4">{t('tracker.type')}</th>
                  <th className="pb-2 px-2 text-right">{t('tracker.amount')}</th>
                  <th className="pb-2 text-center w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm sm:text-base font-semibold">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-slate-600 dark:text-slate-400 font-medium">
                      {t('tracker.noRecords')}
                    </td>
                  </tr>
                ) : (
                  [...logs].reverse().map(log => {
                    const entryCurrency = log.currency || mainCurrencyCode
                    const isOtherCurrency = entryCurrency !== mainCurrencyCode
                    return (
                    <tr
                      key={log.id}
                      className={`hover:bg-slate-50 dark:hover:bg-slate-900/50 transition border-b border-slate-100 dark:border-slate-700 group ${
                        editingId === log.id ? 'bg-violet-50/70 dark:bg-violet-900/20' : ''
                      }`}
                    >
                      <td className="py-3 px-2 font-medium text-slate-900 dark:text-slate-100 text-sm sm:text-lg">
                        <div className="truncate max-w-[120px] sm:max-w-none">{log.name === '__anonymous__' ? t('tracker.anonymousRaw') : log.name}</div>
                      </td>
                      <td className="py-3 px-2 font-semibold text-xs sm:text-sm">
                        {isOtherCurrency ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-amber-100 dark:bg-amber-900/40 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200">
                            {entryCurrency}
                          </span>
                        ) : (
                          <span className="text-slate-500 dark:text-slate-400">{entryCurrency}</span>
                        )}
                      </td>
                      <td className="py-3 px-2 text-slate-600 dark:text-slate-400 font-semibold text-sm">
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs sm:text-sm font-bold border border-slate-200 dark:border-slate-700 inline-block max-w-[110px] sm:max-w-none truncate" title={getDisplayType(log.type)}>
                          {getDisplayType(log.type)}
                        </span>
                      </td>
                      <td className={`py-3 px-2 text-right font-black text-sm sm:text-lg tabular-nums ${isOtherCurrency ? 'text-amber-700 dark:text-amber-300' : 'text-slate-900 dark:text-slate-100'}`}>
                        <span className="font-medium">
                          {formatAmount(log.amount)}
                        </span>
                      </td>
                      <td className="py-3 px-1 text-center whitespace-nowrap">
                        <button type="button" onClick={() => startEditRow(log)} className="text-violet-600 dark:text-violet-400 hover:bg-violet-50 dark:hover:bg-violet-900/30 min-w-[44px] min-h-[44px] p-1.5 rounded-lg transition touch-target inline-flex items-center justify-center opacity-80 hover:opacity-100" title={t('tracker.editRecord', 'Edit record')} aria-label={t('tracker.editRecord', 'Edit record')}>
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
                        </button>
                        <button type="button" onClick={() => deleteRow(log.id)} className="text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30 min-w-[44px] min-h-[44px] p-1.5 rounded-lg transition touch-target inline-flex items-center justify-center opacity-80 hover:opacity-100" title={t('tracker.deleteRecord')} aria-label={t('tracker.deleteRecord')}>
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                        </button>
                      </td>
                    </tr>
                  )})
                )}
              </tbody>
            </table>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 dark:border-slate-700 flex flex-col gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={copyToClipboard}
                disabled={logs.length === 0}
                className="w-full bg-violet-50 dark:bg-violet-900/30 border border-violet-300 dark:border-violet-700 hover:bg-violet-100 dark:hover:bg-violet-900/50 disabled:bg-slate-100 dark:disabled:bg-slate-800/60 disabled:border-slate-200 dark:disabled:border-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed text-violet-800 dark:text-violet-200 font-bold text-base py-3 px-4 rounded-xl transition-all flex items-center justify-center gap-2.5 touch-target active:scale-[0.98]"
              >
                <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3"/></svg>
                <span className="text-center leading-tight">{t('tracker.copyClipboard')}<br/>
                  <span className="text-xs font-normal opacity-80">{t('tracker.forExcelPaste')}</span>
                </span>
                <kbd
                  className="hidden sm:inline-flex items-center justify-center px-1.5 py-0.5 text-[10px] font-mono font-semibold text-violet-700 dark:text-violet-200 bg-violet-100 dark:bg-violet-800/60 border border-violet-300 dark:border-violet-600 rounded leading-none"
                  title="Option/Alt + X"
                >
                  {`${altPrefix}X`}
                </kbd>
              </button>
              <button
                type="button"
                onClick={exportToCSV}
                disabled={logs.length === 0}
                className="w-full bg-emerald-50 dark:bg-emerald-900/30 border border-emerald-300 dark:border-emerald-700 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 disabled:bg-slate-100 dark:disabled:bg-slate-800/60 disabled:border-slate-200 dark:disabled:border-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed text-emerald-800 dark:text-emerald-200 font-bold text-base py-3 px-4 rounded-xl transition-all flex items-center justify-center gap-2 touch-target active:scale-[0.98]"
              >
                <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
                <span>{t('tracker.downloadExcel')}</span>
              </button>
            </div>
            {cashCounterHasValues && (
              <button
                type="button"
                onClick={copyBothToClipboard}
                className="w-full bg-indigo-50 dark:bg-indigo-900/30 border border-indigo-300 dark:border-indigo-700 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-indigo-800 dark:text-indigo-200 font-bold text-base py-3 px-4 rounded-xl transition-all flex items-center justify-center gap-2.5 touch-target active:scale-[0.98]"
              >
                <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
                <span className="text-center leading-tight">{t('tracker.copyBoth')}<br/>
                  <span className="text-xs font-normal opacity-80">{t('tracker.copyBothDesc')}</span>
                </span>
                <kbd
                  className="hidden sm:inline-flex items-center justify-center px-1.5 py-0.5 text-[10px] font-mono font-semibold text-indigo-700 dark:text-indigo-200 bg-indigo-100 dark:bg-indigo-800/60 border border-indigo-300 dark:border-indigo-600 rounded leading-none"
                  title="Option/Alt + A"
                >
                  {`${altPrefix}A`}
                </kbd>
              </button>
            )}
            {newMemberNames.length > 0 && (
              <button
                type="button"
                onClick={copyNewMembersToClipboard}
                className="w-full bg-slate-100 dark:bg-slate-700/60 border border-slate-300 dark:border-slate-600 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-bold text-base py-3 px-4 rounded-xl transition-all flex items-center justify-center gap-2.5 touch-target active:scale-[0.98]"
              >
                <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z"/></svg>
                <span className="text-center leading-tight">{t('tracker.copyNewMembers', { count: newMemberNames.length })}<br/>
                  <span className="text-xs font-normal opacity-80">{t('tracker.forAddMembers')}</span>
                </span>
              </button>
            )}
            <p className="text-xs text-center text-slate-600 dark:text-slate-400 pt-1 break-keep">
              {t('common.autoClearNote', 'Counts and logs are stored locally in your browser and automatically cleared after 24 hours.')}
            </p>
          </div>
        </div>
      </section>
    </main>

      {/* TOAST AND MODALS */}
      {toast?.anchor !== 'name' && toastBanner}

      {/* Key Modal */}
      {showKeyModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="key-modal-title" className="bg-white dark:bg-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4 border border-slate-200 dark:border-slate-700">
            <div className="text-center space-y-2">
              <div className="w-16 h-16 mx-auto bg-violet-100 dark:bg-violet-900/40 rounded-full flex items-center justify-center">
                <svg className="w-8 h-8 text-violet-600 dark:text-violet-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
                </svg>
              </div>
              <h3 id="key-modal-title" className="text-xl font-extrabold text-slate-800 dark:text-slate-100">{t('tracker.accessKeyRequired')}</h3>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                <span>{t('tracker.enterKeyToUnlock')}</span><br/>
                <span>{t('tracker.canUseWithoutKey')}</span>
              </p>
            </div>
            <input 
              ref={keyInputRef}
              autoFocus
              type="password" 
              value={keyInput}
              onChange={e => setKeyInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleUnlock()}
              className="w-full p-3 border-2 border-slate-300 dark:border-slate-600 rounded-xl focus:ring-4 focus:ring-violet-500/20 focus:border-violet-600 outline-none bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowKeyModal(false)} className="px-5 py-3 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-600 font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">{t('tracker.cancel')}</button>
              <button onClick={handleUnlock} className="px-5 py-3 min-h-[44px] rounded-xl bg-violet-600 hover:bg-violet-700 font-bold text-white">{t('tracker.unlock')}</button>
            </div>
          </div>
        </div>
      )}
      {/* New-name dialog: unknown name at submission (design §5) */}
      {newNameDialog && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="new-name-dialog-title" className="bg-white dark:bg-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4 border border-slate-200 dark:border-slate-700">
            <div className="space-y-1">
              <h3 id="new-name-dialog-title" className="text-xl font-extrabold text-slate-800 dark:text-slate-100 break-words">
                {t('tracker.newNameNotInRoster', { name: newNameDialog.pending.baseName })}
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {t('tracker.newNameHint')}
              </p>
            </div>

            {newNameDialog.step === 'choose' ? (
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  autoFocus
                  onClick={() => resolveNewName({ ids: {}, recordOnly: true })}
                  className="w-full min-h-[52px] px-4 py-3 rounded-xl bg-violet-600 hover:bg-violet-700 active:scale-[0.98] font-bold text-white text-base transition-all"
                >
                  {t('tracker.newNameRecordOnly')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const personId = newTempPersonId()
                    resolveNewName(
                      { ids: { personId, isNewPerson: true }, recordOnly: false },
                      {
                        personId,
                        name: newNameDialog.pending.baseName,
                        familyId: null,
                        familyLabel: null,
                        createdAt: new Date().toISOString(),
                      }
                    )
                  }}
                  className="w-full min-h-[52px] px-4 py-3 rounded-xl border-2 border-violet-300 dark:border-violet-700 bg-violet-50 dark:bg-violet-900/30 hover:bg-violet-100 dark:hover:bg-violet-900/50 active:scale-[0.98] font-bold text-violet-800 dark:text-violet-200 text-base transition-all"
                >
                  {t('tracker.newNameNewPerson')}
                </button>
                {roster?.kind === 'v2' && (
                  <button
                    type="button"
                    onClick={() => setNewNameDialog(prev => (prev ? { ...prev, step: 'family' } : prev))}
                    className="w-full min-h-[52px] px-4 py-3 rounded-xl border-2 border-violet-300 dark:border-violet-700 bg-violet-50 dark:bg-violet-900/30 hover:bg-violet-100 dark:hover:bg-violet-900/50 active:scale-[0.98] font-bold text-violet-800 dark:text-violet-200 text-base transition-all"
                  >
                    {t('tracker.newNameFamilyMember')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={cancelNewNameDialog}
                  className="w-full min-h-[44px] px-4 py-2 rounded-xl font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
                >
                  {t('tracker.cancel')}
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <input
                  type="text"
                  autoFocus
                  value={familyQuery}
                  onChange={e => { setFamilyQuery(e.target.value); setSelectedFamilyKey(null) }}
                  placeholder={t('tracker.familySearchPlaceholder')}
                  aria-label={t('tracker.familySearchPlaceholder')}
                  className="w-full p-3 border-2 border-slate-300 dark:border-slate-600 rounded-xl focus:ring-4 focus:ring-violet-500/20 focus:border-violet-600 outline-none bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
                <ul className="max-h-64 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-700">
                  {familySearchHits.length === 0 ? (
                    <li className="px-4 py-6 text-center text-sm text-slate-500 dark:text-slate-400">
                      {t('tracker.familySearchEmpty')}
                    </li>
                  ) : (
                    familySearchHits.map(hit => {
                      const selected = selectedFamilyKey === hit.entry.key
                      return (
                      <li key={hit.entry.key}>
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setSelectedFamilyKey(hit.entry.key)}
                          className={`w-full min-h-[52px] px-4 py-2.5 text-left transition-colors ${selected ? 'bg-violet-600 text-white' : 'hover:bg-violet-50 dark:hover:bg-violet-900/40 active:bg-violet-100 dark:active:bg-violet-900/60'}`}
                        >
                          <span className={`flex items-center gap-2 truncate text-base font-semibold ${selected ? 'text-white' : 'text-slate-800 dark:text-slate-200'}`}>
                            <span className="truncate">{renderHitMatches(hit)}</span>
                            {selected && <span aria-hidden="true" className="shrink-0 text-lg leading-none">✓</span>}
                          </span>
                          {hit.entry.memberNames && hit.entry.memberNames.length > 0 && (
                            <span className={`block truncate text-xs sm:text-sm ${selected ? 'text-violet-100' : 'text-slate-500 dark:text-slate-400'}`}>
                              {hit.entry.memberNames.join(', ')}
                            </span>
                          )}
                        </button>
                      </li>
                      )
                    })
                  )}
                </ul>
                <button
                  type="button"
                  disabled={!selectedFamilyKey}
                  onClick={() => {
                    const hit = familySearchHits.find(h => h.entry.key === selectedFamilyKey)
                    if (!hit) return
                    const personId = newTempPersonId()
                    const familyId = hit.entry.ids.familyId
                    resolveNewName(
                      { ids: { personId, ...(familyId ? { familyId } : {}), isNewPerson: true }, recordOnly: false },
                      {
                        personId,
                        name: newNameDialog.pending.baseName,
                        familyId: familyId ?? null,
                        familyLabel: hit.entry.representativeName,
                        createdAt: new Date().toISOString(),
                      }
                    )
                  }}
                  className="w-full min-h-[52px] px-4 py-3 rounded-xl bg-violet-600 hover:bg-violet-700 active:scale-[0.98] font-bold text-white text-base transition-all disabled:opacity-40 disabled:active:scale-100"
                >
                  {selectedFamilyKey ? t('tracker.familySelectedConfirm') : t('tracker.familySelectHint')}
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setNewNameDialog(prev => (prev ? { ...prev, step: 'choose' } : prev))}
                    className="flex-1 min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-600 font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
                  >
                    {t('common.back')}
                  </button>
                  <button
                    type="button"
                    onClick={cancelNewNameDialog}
                    className="flex-1 min-h-[44px] px-4 py-2 rounded-xl font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
                  >
                    {t('tracker.cancel')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {/* Custom Modal */}
      {modalState.isOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="custom-modal-title" className="bg-white dark:bg-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100 dark:border-slate-700 space-y-5">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-full flex items-center justify-center flex-shrink-0 bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400">
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
              </div>
              <div className="space-y-1">
                <h3 id="custom-modal-title" className="text-xl font-extrabold text-slate-950 dark:text-slate-100">{modalState.title}</h3>
                <p className="text-slate-600 dark:text-slate-400 text-sm font-medium leading-relaxed">{modalState.description}</p>
              </div>
            </div>
            <div className="flex gap-2.5 justify-end pt-2">
              <button onClick={() => setModalState(prev => ({...prev, isOpen: false}))} className="px-5 py-3 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-600 font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition touch-target">
                {modalState.isConfirm ? t('tracker.cancel') : t('tracker.ok')}
              </button>
              {modalState.isConfirm && (
                <button onClick={modalState.onConfirm!} className="px-5 py-3 min-h-[44px] rounded-xl bg-rose-600 hover:bg-rose-700 font-bold text-white shadow-md transition touch-target">
                  {modalState.confirmText}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
