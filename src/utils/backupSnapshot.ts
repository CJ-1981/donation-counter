import { calculateDenominationTotal } from './denominationUtils'
import { getLocalDateString } from './cacheExpiry'

export interface BackupLogEntry {
  id: string
  name: string
  amount: number
  type: string
  currency?: string
  // Roster link from the tracker (design §6.1); present only when set.
  personId?: string
  familyId?: string
  isNewPerson?: boolean
}

// Keep only known fields, with roster IDs only when well-formed, so IDs
// survive backup/restore without letting malformed values through.
function normalizeBackupLogEntry(item: Record<string, unknown>): BackupLogEntry {
  return {
    id: item.id as string,
    name: item.name as string,
    amount: item.amount as number,
    type: item.type as string,
    ...(typeof item.currency === 'string' && item.currency ? { currency: item.currency } : {}),
    ...(typeof item.personId === 'string' && item.personId ? { personId: item.personId } : {}),
    ...(typeof item.familyId === 'string' && item.familyId ? { familyId: item.familyId } : {}),
    ...(item.isNewPerson === true ? { isNewPerson: true } : {}),
  }
}

export interface BackupCashData {
  version: 3
  anonymous: Record<number, number>
  namedCounts: Record<number, number>
  currency: string
  lastDate: string
  timestamp: number
}

export interface BackupSnapshotV1 {
  version: 1
  exportedAt: string
  date: string
  cashCounter: {
    config: {
      currency: string
      targetAmount: number
    }
    data: BackupCashData | null
  }
  donationTracker: {
    logs: BackupLogEntry[]
    donationTypes: string[] | null
    nameHistory: string[]
  }
}

export interface BackupSnapshotSummary {
  date: string
  exportedAt: string
  currency: string
  cashGrandTotal: number
  logCount: number
}

export function buildBackupFilename(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const datePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `donation-backup-${datePart}-${timePart}.json`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidCountMap(value: unknown): value is Record<string, number> {
  if (!isPlainObject(value)) return false
  return Object.entries(value).every(([k, v]) => {
    const numKey = Number(k)
    return !Number.isNaN(numKey) && typeof v === 'number' && Number.isFinite(v) && v >= 0
  })
}

export function exportBackupSnapshot(): BackupSnapshotV1 {
  const now = new Date()
  const today = getLocalDateString()

  let config = { currency: 'EUR', targetAmount: 0 }
  try {
    const configRaw = localStorage.getItem('cashcounter_config')
    if (configRaw) {
      const parsed = JSON.parse(configRaw)
      if (isPlainObject(parsed)) {
        config = {
          currency: typeof parsed.currency === 'string' && parsed.currency ? parsed.currency : 'EUR',
          targetAmount: typeof parsed.targetAmount === 'number' && Number.isFinite(parsed.targetAmount) && parsed.targetAmount >= 0
            ? parsed.targetAmount
            : 0,
        }
      }
    }
  } catch {
    // ignore invalid local config
  }

  let cashData: BackupCashData | null = null
  try {
    const cashRaw = localStorage.getItem('cashcounter_standalone')
    if (cashRaw) {
      const parsed = JSON.parse(cashRaw)
      if (isPlainObject(parsed) && isValidCountMap(parsed.anonymous) && isValidCountMap(parsed.namedCounts)) {
        cashData = {
          version: 3,
          anonymous: parsed.anonymous as Record<number, number>,
          namedCounts: parsed.namedCounts as Record<number, number>,
          currency: typeof parsed.currency === 'string' && parsed.currency ? parsed.currency : config.currency,
          lastDate: typeof parsed.lastDate === 'string' ? parsed.lastDate : today,
          timestamp: typeof parsed.timestamp === 'number' ? parsed.timestamp : now.getTime(),
        }
      }
    }
  } catch {
    // ignore invalid local cash data
  }

  let logs: BackupLogEntry[] = []
  try {
    const logsRaw = localStorage.getItem('church_donation_logs')
    if (logsRaw) {
      const parsed = JSON.parse(logsRaw)
      if (Array.isArray(parsed)) {
        logs = parsed
          .filter((item): item is Record<string, unknown> => (
            isPlainObject(item) &&
            typeof item.id === 'string' &&
            typeof item.name === 'string' &&
            typeof item.amount === 'number' &&
            Number.isFinite(item.amount) &&
            typeof item.type === 'string'
          ))
          .map(normalizeBackupLogEntry)
      }
    }
  } catch {
    // ignore invalid local logs
  }

  let donationTypes: string[] | null = null
  try {
    const typesRaw = localStorage.getItem('church_donation_types')
    if (typesRaw) {
      const parsed = JSON.parse(typesRaw)
      if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) {
        donationTypes = parsed
      }
    }
  } catch {
    // ignore invalid donation types
  }

  let nameHistory: string[] = []
  try {
    const historyRaw = localStorage.getItem('church_name_history')
    if (historyRaw) {
      const parsed = JSON.parse(historyRaw)
      if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) {
        nameHistory = parsed
      }
    }
  } catch {
    // ignore invalid name history
  }

  return {
    version: 1,
    exportedAt: now.toISOString(),
    date: today,
    cashCounter: {
      config,
      data: cashData,
    },
    donationTracker: {
      logs,
      donationTypes,
      nameHistory,
    },
  }
}

export function validateBackupSnapshot(raw: unknown): BackupSnapshotV1 | null {
  if (!isPlainObject(raw)) return null
  if (raw.version !== 1) return null
  if (typeof raw.exportedAt !== 'string' || typeof raw.date !== 'string') return null
  if (!isPlainObject(raw.cashCounter) || !isPlainObject(raw.donationTracker)) return null

  const { config, data } = raw.cashCounter
  if (!isPlainObject(config)) return null
  if (typeof config.currency !== 'string' || !config.currency.trim()) return null
  if (typeof config.targetAmount !== 'number' || !Number.isFinite(config.targetAmount) || config.targetAmount < 0) return null

  let validData: BackupCashData | null = null
  if (data !== null && data !== undefined) {
    if (!isPlainObject(data)) return null
    if (!isValidCountMap(data.anonymous) || !isValidCountMap(data.namedCounts)) return null
    validData = {
      version: 3,
      anonymous: data.anonymous as Record<number, number>,
      namedCounts: data.namedCounts as Record<number, number>,
      currency: typeof data.currency === 'string' && data.currency.trim() ? data.currency : config.currency,
      lastDate: typeof data.lastDate === 'string' ? data.lastDate : raw.date,
      timestamp: typeof data.timestamp === 'number' && Number.isFinite(data.timestamp) ? data.timestamp : Date.now(),
    }
  }

  const { logs, donationTypes, nameHistory } = raw.donationTracker
  if (!Array.isArray(logs)) return null
  for (const entry of logs) {
    if (!isPlainObject(entry)) return null
    if (typeof entry.id !== 'string' || typeof entry.name !== 'string' || typeof entry.type !== 'string') return null
    if (typeof entry.amount !== 'number' || !Number.isFinite(entry.amount) || entry.amount < 0) return null
    if (entry.currency !== undefined && typeof entry.currency !== 'string') return null
    if (entry.personId !== undefined && typeof entry.personId !== 'string') return null
    if (entry.familyId !== undefined && typeof entry.familyId !== 'string') return null
    if (entry.isNewPerson !== undefined && typeof entry.isNewPerson !== 'boolean') return null
  }

  if (donationTypes !== null && donationTypes !== undefined) {
    if (!Array.isArray(donationTypes) || !donationTypes.every(item => typeof item === 'string')) return null
  }
  if (!Array.isArray(nameHistory) || !nameHistory.every(item => typeof item === 'string')) return null

  return {
    version: 1,
    exportedAt: raw.exportedAt,
    date: raw.date,
    cashCounter: {
      config: {
        currency: config.currency,
        targetAmount: config.targetAmount,
      },
      data: validData,
    },
    donationTracker: {
      logs: (logs as Record<string, unknown>[]).map(normalizeBackupLogEntry),
      donationTypes: donationTypes ?? null,
      nameHistory,
    },
  }
}

export function summarizeBackupSnapshot(snapshot: BackupSnapshotV1): BackupSnapshotSummary {
  const currency = snapshot.cashCounter.data?.currency || snapshot.cashCounter.config.currency || 'EUR'
  const cashGrandTotal = snapshot.cashCounter.data
    ? calculateDenominationTotal(snapshot.cashCounter.data.namedCounts, currency) +
      calculateDenominationTotal(snapshot.cashCounter.data.anonymous, currency)
    : 0

  return {
    date: snapshot.date,
    exportedAt: snapshot.exportedAt,
    currency,
    cashGrandTotal,
    logCount: snapshot.donationTracker.logs.length,
  }
}

export function applyBackupSnapshot(snapshot: BackupSnapshotV1): void {
  const nowTs = Date.now()
  const today = getLocalDateString()

  localStorage.setItem('cashcounter_config', JSON.stringify(snapshot.cashCounter.config))

  if (snapshot.cashCounter.data) {
    const refreshedCashData: BackupCashData = {
      ...snapshot.cashCounter.data,
      version: 3,
      lastDate: today,
      timestamp: nowTs,
    }
    localStorage.setItem('cashcounter_standalone', JSON.stringify(refreshedCashData))
  } else {
    localStorage.removeItem('cashcounter_standalone')
  }

  if (snapshot.donationTracker.logs.length > 0) {
    localStorage.setItem('church_donation_logs', JSON.stringify(snapshot.donationTracker.logs))
    localStorage.setItem('church_donation_logs_timestamp', String(nowTs))
    localStorage.setItem('church_donation_logs_date', today)
  } else {
    localStorage.removeItem('church_donation_logs')
    localStorage.removeItem('church_donation_logs_timestamp')
    localStorage.removeItem('church_donation_logs_date')
  }

  if (snapshot.donationTracker.donationTypes) {
    localStorage.setItem('church_donation_types', JSON.stringify(snapshot.donationTracker.donationTypes))
  } else {
    localStorage.removeItem('church_donation_types')
  }

  if (snapshot.donationTracker.nameHistory.length > 0) {
    localStorage.setItem('church_name_history', JSON.stringify(snapshot.donationTracker.nameHistory))
  } else {
    localStorage.removeItem('church_name_history')
  }

  window.dispatchEvent(new Event('cashcounter_config_changed'))
  window.dispatchEvent(new Event('cashcounter_data_changed'))
  window.dispatchEvent(new CustomEvent('backup_imported', { detail: snapshot }))
}
