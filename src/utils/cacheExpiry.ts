export const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000

export function getLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Returns true if cached data is missing a valid timestamp, older than 24 hours,
 * or saved on a different local calendar day.
 */
export function isCacheExpired(timestamp: unknown, lastDate?: unknown): boolean {
  const now = Date.now()
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
    return true
  }
  if (now - timestamp > TWENTY_FOUR_HOURS_MS) {
    return true
  }
  if (typeof lastDate === 'string' && lastDate !== getLocalDateString()) {
    return true
  }
  return false
}
