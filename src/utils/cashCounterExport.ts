import { getDenominations } from '../config/currencyDenominations'
import {
  filterDenominationsByType,
  calculateDenominationTotal,
  calculateDenominationBreakdown,
  getDenominationsWithData,
  formatCurrencyAmount,
} from './denominationUtils'
import { getLocalDateString, isCacheExpired } from './cacheExpiry'

export interface CashCounterExportConfig {
  currency: string
  targetAmount: number
}

export interface CashCounterExportData {
  anonymous: Record<number, number>
  namedCounts: Record<number, number>
  config: CashCounterExportConfig
  hasValues: boolean
}

export function loadCashCounterExportData(): CashCounterExportData | null {
  try {
    const configRaw = localStorage.getItem('cashcounter_config')
    const configParsed = configRaw ? JSON.parse(configRaw) : null
    const config: CashCounterExportConfig = {
      currency: configParsed?.currency || 'EUR',
      targetAmount: typeof configParsed?.targetAmount === 'number' ? configParsed.targetAmount : 0,
    }

    const stored = localStorage.getItem('cashcounter_standalone')
    if (!stored) {
      return { anonymous: {}, namedCounts: {}, config, hasValues: false }
    }

    const data = JSON.parse(stored)
    if (isCacheExpired(data.timestamp, data.lastDate)) {
      return { anonymous: {}, namedCounts: {}, config, hasValues: false }
    }

    const currency = data.currency || config.currency
    const anonymous: Record<number, number> = data.anonymous || {}
    const namedCounts: Record<number, number> = data.namedCounts || {}
    const namedTotal = calculateDenominationTotal(namedCounts, currency)
    const anonymousTotal = calculateDenominationTotal(anonymous, currency)

    return {
      anonymous,
      namedCounts,
      config: { ...config, currency },
      hasValues: namedTotal > 0 || anonymousTotal > 0,
    }
  } catch {
    return null
  }
}

export function buildCashCounterMarkdown(params: {
  anonymous: Record<number, number>
  namedCounts: Record<number, number>
  config: CashCounterExportConfig
  t: (key: string, options?: Record<string, unknown>) => string
  language: string
}): string {
  const { anonymous, namedCounts, config, t, language } = params
  const currency = config.currency
  const today = getLocalDateString()

  const lines: string[] = []
  lines.push(`## 🧮 ${t('cashCounter.title')} — ${today}`)
  lines.push('')

  const namedTotalLocal = calculateDenominationTotal(namedCounts, currency)
  const namedBreakdownLocal = calculateDenominationBreakdown(namedCounts, currency)
  const namedHasData = namedTotalLocal > 0

  const anonymousTotalLocal = calculateDenominationTotal(anonymous, currency)
  const anonymousBreakdownLocal = calculateDenominationBreakdown(anonymous, currency)
  const anonymousHasData = anonymousTotalLocal > 0

  if (namedHasData || anonymousHasData) {
    const denominations = getDenominations(currency)
    const billsWithData = getDenominationsWithData(
      filterDenominationsByType(denominations, 'bill'),
      anonymous,
      namedCounts
    )
    if (billsWithData.length > 0) {
      lines.push(`### 💵 ${t('cashCounter.bills')}`)
      lines.push(`| ${t('cashCounter.denomination')} | ${t('cashCounter.named')} | ${t('cashCounter.anonymous')} |`)
      lines.push('|---|---|---|')
      for (const d of billsWithData) {
        const nc = namedCounts[d.value] || 0
        const ac = anonymous[d.value] || 0
        lines.push(`| ${d.label} | ${nc > 0 ? nc : '—'} | ${ac > 0 ? ac : '—'} |`)
      }
      lines.push('')
    }

    const coinsWithData = getDenominationsWithData(
      filterDenominationsByType(denominations, 'coin'),
      anonymous,
      namedCounts
    )
    if (coinsWithData.length > 0) {
      lines.push(`### ⚪ ${t('cashCounter.coins')}`)
      lines.push(`| ${t('cashCounter.denomination')} | ${t('cashCounter.named')} | ${t('cashCounter.anonymous')} |`)
      lines.push('|---|---|---|')
      for (const d of coinsWithData) {
        const nc = namedCounts[d.value] || 0
        const ac = anonymous[d.value] || 0
        lines.push(`| ${d.label} | ${nc > 0 ? nc : '—'} | ${ac > 0 ? ac : '—'} |`)
      }
      lines.push('')
    }
  }

  lines.push('---')
  lines.push(`### ${t('cashCounter.excelExport')}`)

  const allDenominations = getDenominations(currency)
  const tsvHeader = [t('cashCounter.denomination'), ...allDenominations.map(d => d.label)].join('\t')
  const tsvCounts = [t('cashCounter.counts'), ...allDenominations.map(d => {
    const nc = namedCounts[d.value] || 0
    const ac = anonymous[d.value] || 0
    return nc + ac
  })].join('\t')

  lines.push(tsvHeader)
  lines.push(tsvCounts)
  lines.push('')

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
    const tolerance = 0.01
    if (absDiff <= tolerance) {
      lines.push(`✅ **${t('cashCounter.match')}** — ${formatCurrencyAmount(absDiff, currency, language)}`)
    } else if (diff > 0) {
      lines.push(`⬆️ **${t('cashCounter.excess')}** — ${formatCurrencyAmount(absDiff, currency, language)}`)
    } else {
      lines.push(`⬇️ **${t('cashCounter.shortage')}** — ${formatCurrencyAmount(absDiff, currency, language)}`)
    }
  }

  return lines.join('\n')
}
