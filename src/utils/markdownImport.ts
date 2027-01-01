import { CURRENCY_DENOMINATIONS } from '../config/currencyDenominations'
import { getLocalDateString } from './cacheExpiry'
import type { BackupLogEntry } from './backupSnapshot'

export interface MarkdownCashData {
  currency: string
  anonymous: Record<number, number>
  namedCounts: Record<number, number>
  targetAmount: number
}

export interface MarkdownImportData {
  date: string | null
  // Each side is independent: a missing side stays untouched on import,
  // so 계수-only and 명단-only markdown can be imported separately.
  cash: MarkdownCashData | null
  logs: BackupLogEntry[] | null
}

// Display labels (ko/en) of the default donation types -> stored i18n keys
const TYPE_LABEL_TO_KEY: Record<string, string> = {
  '주일헌금': 'tracker.sunday',
  Sunday: 'tracker.sunday',
  '십일조': 'tracker.tithe',
  Tithe: 'tracker.tithe',
  '감사헌금': 'tracker.thanksgiving',
  Thanksgiving: 'tracker.thanksgiving',
  '선교/구제': 'tracker.missions',
  'Missions/Relief': 'tracker.missions',
  '특별헌금': 'tracker.special',
  'Special Offering': 'tracker.special',
  '주일학교': 'tracker.sundaySchool',
  'Sunday School': 'tracker.sundaySchool',
}

const ANONYMOUS_NAMES = new Set(['무명', 'Anonymous', '__anonymous__'])

const SYMBOL_TO_CURRENCY: Record<string, string> = {
  '€': 'EUR',
  $: 'USD',
  '£': 'GBP',
  '¥': 'JPY',
  '₩': 'KRW',
  '₹': 'INR',
}

function parseLocaleNumber(raw: string): number | null {
  const cleaned = raw.replace(/[^\d.,-]/g, '')
  if (!cleaned) return null
  const lastDot = cleaned.lastIndexOf('.')
  const lastComma = cleaned.lastIndexOf(',')
  let normalized = cleaned
  if (lastDot >= 0 && lastComma >= 0) {
    // Last separator is the decimal separator
    normalized = lastDot > lastComma
      ? cleaned.replace(/,/g, '')
      : cleaned.replace(/\./g, '').replace(',', '.')
  } else if (lastComma >= 0) {
    const decimals = cleaned.length - lastComma - 1
    normalized = decimals === 3 && cleaned.indexOf(',') === lastComma
      ? cleaned.replace(',', '')
      : cleaned.replace(',', '.')
  }
  const value = Number(normalized)
  return Number.isFinite(value) ? value : null
}

function parseCount(raw: string): number | null {
  const cell = raw.trim()
  if (cell === '' || cell === '—' || cell === '-' || cell === '–') return 0
  const value = Number(cell.replace(/[,\s]/g, ''))
  return Number.isInteger(value) && value >= 0 ? value : null
}

function detectCurrency(text: string): string | null {
  const codeMatch = text.match(/\b(EUR|USD|GBP|JPY|KRW|CNY|INR)\b/)
  if (codeMatch) return codeMatch[1]
  for (const [symbol, code] of Object.entries(SYMBOL_TO_CURRENCY)) {
    if (text.includes(symbol)) return code
  }
  return null
}

function newLogId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `md-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export function parseMarkdownImport(
  text: string,
  fallbackCurrency: string
): MarkdownImportData | null {
  const lines = text.split(/\r?\n/)

  const isCashExport = /현금\s*(계수|계산기)|Cash Counter/i.test(text)
  const hasRosterHeader = lines.some(line => {
    const cells = line.split('\t').map(c => c.trim())
    return (cells[0] === '성명' || cells[0] === 'Name') && cells.length >= 3
  })
  if (!isCashExport && !hasRosterHeader) return null

  const dateMatch = text.match(/(\d{4}-\d{2}-\d{2})/)
  const date = dateMatch ? dateMatch[1] : null

  // Denomination tables: | label | named | anonymous |
  const anonymous: Record<number, number> = {}
  const namedCounts: Record<number, number> = {}
  let tableRows = 0
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('|')) continue
    const cells = trimmed.split('|').slice(1, -1).map(c => c.trim())
    if (cells.length !== 3) continue
    if (cells.every(c => /^:?-{2,}:?$/.test(c))) continue
    const denomination = parseLocaleNumber(cells[0])
    if (denomination === null || denomination <= 0) continue
    const named = parseCount(cells[1])
    const anon = parseCount(cells[2])
    if (named === null || anon === null) continue
    if (named > 0) namedCounts[denomination] = (namedCounts[denomination] || 0) + named
    if (anon > 0) anonymous[denomination] = (anonymous[denomination] || 0) + anon
    tableRows += 1
  }

  // Roster section (combined export): TSV rows after the header
  let logs: BackupLogEntry[] | null = null
  const headerIndex = lines.findIndex(line => {
    const cells = line.split('\t').map(c => c.trim())
    return (cells[0] === '성명' || cells[0] === 'Name') && cells.length >= 3
  })
  if (headerIndex >= 0) {
    const headerCells = lines[headerIndex].split('\t').map(c => c.trim())
    const hasCurrencyColumn = headerCells.length >= 4
    logs = []
    for (let i = headerIndex + 1; i < lines.length; i++) {
      const line = lines[i]
      if (!line.trim()) continue
      if (line.trim().startsWith('#') || line.trim().startsWith('---')) break
      const cells = line.split('\t').map(c => c.trim())
      if (cells.length < 3) continue
      const rawName = cells[0].replace(/^'(?=[=+\-@])/, '')
      const currencyCell = hasCurrencyColumn ? cells[1] : ''
      const amount = parseLocaleNumber(hasCurrencyColumn ? cells[2] : cells[1])
      const typeLabel = (hasCurrencyColumn ? cells[3] : cells[2])?.replace(/^'(?=[=+\-@])/, '') || ''
      if (!rawName || amount === null || amount < 0) continue
      logs.push({
        id: newLogId(),
        name: ANONYMOUS_NAMES.has(rawName) ? '__anonymous__' : rawName,
        amount,
        type: TYPE_LABEL_TO_KEY[typeLabel] || typeLabel || 'tracker.sunday',
        currency: /^[A-Z]{3}$/.test(currencyCell) ? currencyCell : undefined,
      })
    }
  }

  const hasTotals = /기명 합계|무명 합계|계산 합계|Named Total|Anonymous Total|Total Counted/.test(text)
  // Cash side present only when the export actually contains it
  // (tables, totals, or the cash-counter title); a roster-only paste has none.
  const hasCashSection = tableRows > 0 || hasTotals || isCashExport
  if (!hasCashSection && !logs) return null

  // Target amount (거래 총액 / Transactions Total); absent in export means it was 0
  let targetAmount = 0
  const targetLine = lines.find(line => /거래 총액|Transactions Total/.test(line))
  if (targetLine) {
    const amountPart = targetLine.split(':').slice(1).join(':')
    targetAmount = parseLocaleNumber(amountPart) ?? 0
  }

  const rosterCurrency = logs?.find(log => log.currency)?.currency
  const currency = detectCurrency(text) || rosterCurrency || fallbackCurrency

  // Drop denomination rows that do not belong to the detected currency
  const validValues = CURRENCY_DENOMINATIONS[currency]?.denominations.map(d => d.value)
  if (validValues) {
    for (const map of [anonymous, namedCounts]) {
      for (const key of Object.keys(map)) {
        if (!validValues.some(v => Math.abs(v - Number(key)) < 1e-9)) delete map[Number(key)]
      }
    }
  }

  return {
    date,
    cash: hasCashSection ? { currency, anonymous, namedCounts, targetAmount } : null,
    logs,
  }
}

export function applyMarkdownImport(data: MarkdownImportData): void {
  const nowTs = Date.now()
  const today = getLocalDateString()

  if (data.cash) {
    localStorage.setItem('cashcounter_config', JSON.stringify({
      currency: data.cash.currency,
      targetAmount: data.cash.targetAmount,
    }))
    localStorage.setItem('cashcounter_standalone', JSON.stringify({
      version: 3,
      anonymous: data.cash.anonymous,
      namedCounts: data.cash.namedCounts,
      currency: data.cash.currency,
      lastDate: today,
      timestamp: nowTs,
    }))
  }

  let mergedTypes: string[] | undefined
  let mergedHistory: string[] | undefined
  if (data.logs) {
    localStorage.setItem('church_donation_logs', JSON.stringify(data.logs))
    localStorage.setItem('church_donation_logs_timestamp', String(nowTs))
    localStorage.setItem('church_donation_logs_date', today)

    // Keep existing custom types/history, add any new ones from the roster
    try {
      const storedTypes = JSON.parse(localStorage.getItem('church_donation_types') || 'null')
      const types: string[] = Array.isArray(storedTypes) ? [...storedTypes] : []
      for (const log of data.logs) {
        if (!types.includes(log.type)) types.push(log.type)
      }
      if (types.length > 0) {
        mergedTypes = types
        localStorage.setItem('church_donation_types', JSON.stringify(types))
      }
    } catch { /* keep existing types */ }

    try {
      const storedHistory = JSON.parse(localStorage.getItem('church_name_history') || 'null')
      const history: string[] = Array.isArray(storedHistory) ? [...storedHistory] : []
      for (const log of data.logs) {
        const baseName = log.name.replace(/\s*\((신규성도|New Member)\)\s*$/, '').trim()
        if (baseName && baseName !== '__anonymous__' && !history.includes(baseName)) {
          history.push(baseName)
        }
      }
      mergedHistory = history
      localStorage.setItem('church_name_history', JSON.stringify(history))
    } catch { /* keep existing history */ }
  }

  if (data.cash) {
    window.dispatchEvent(new Event('cashcounter_config_changed'))
    window.dispatchEvent(new Event('cashcounter_data_changed'))
  }
  window.dispatchEvent(new CustomEvent('backup_imported', {
    detail: {
      cashCounter: data.cash
        ? {
            config: { currency: data.cash.currency, targetAmount: data.cash.targetAmount },
            data: {
              anonymous: data.cash.anonymous,
              namedCounts: data.cash.namedCounts,
              currency: data.cash.currency,
            },
          }
        : undefined,
      donationTracker: data.logs
        ? { logs: data.logs, donationTypes: mergedTypes ?? null, nameHistory: mergedHistory ?? [] }
        : undefined,
    },
  }))
}
