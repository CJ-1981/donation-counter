import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getCurrencySymbol } from '../config/currencyDenominations'
import { useFontSize } from '../contexts/FontSizeContext'
import { BackupSyncSection } from './BackupSyncSection'
import {
  isKeyCacheEnabled,
  loadRosterInfo,
  setKeyCacheEnabled,
  wipeRosterData,
  type RosterInfo,
} from '../utils/roster'

export interface SettingsPanelProps {
  currency: string
  targetAmount: number
  onTargetAmountChange: (amount: number) => void
}

export function SettingsPanel({ currency, targetAmount, onTargetAmountChange }: SettingsPanelProps) {
  const { t } = useTranslation()
  const { fontSize, setFontSize } = useFontSize()

  return (
    <div className="border-t border-slate-200 dark:border-slate-700 px-4 py-4 bg-slate-50 dark:bg-slate-900/50">
      <div className="max-w-4xl mx-auto">
        <label htmlFor="target-amount" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
          {t('cashCounter.targetAmountLabel')}
        </label>
        <div className="flex gap-2 items-center">
          <span className="text-slate-500 dark:text-slate-400">{getCurrencySymbol(currency)}</span>
          <input
            id="target-amount"
            name="target-amount"
            inputMode="decimal"
            type="number"
            step="0.01"
            min="0"
            className="flex-1 min-h-[44px] px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            placeholder="0"
            key={currency}
            value={targetAmount === 0 ? '' : targetAmount}
            onChange={(e) => {
              const value = e.target.value.trim()
              const numValue = value === '' ? 0 : parseFloat(value)
              onTargetAmountChange(isNaN(numValue) ? 0 : numValue)
            }}
          />
        </div>

        {/* Font Size Selector */}
        <div className="mt-4">
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
            {t('common.fontSize')}
          </label>
          <div className="grid grid-cols-3 gap-2">
            {(['normal', 'large', 'extraLarge'] as const).map((size) => (
              <button
                key={size}
                type="button"
                aria-pressed={fontSize === size}
                onClick={() => setFontSize(size)}
                className={`min-h-[44px] px-3 py-2 rounded-lg text-sm font-medium transition-colors ${fontSize === size
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-300 dark:hover:bg-slate-600'
                  }`}
              >
                {size === 'normal' && t('common.fontSizeNormal')}
                {size === 'large' && t('common.fontSizeLarge')}
                {size === 'extraLarge' && t('common.fontSizeExtraLarge')}
              </button>
            ))}
          </div>
        </div>

        {/* Backup / Cloud Drive Export & Import */}
        <BackupSyncSection />

        {/* Roster (autocomplete) on shared devices */}
        <RosterSettingsSection />

        {/* Data retention notice */}
        <p className="mt-4 text-xs text-slate-600 dark:text-slate-400">
          {t('common.autoClearNote', 'Counts and logs are stored locally in your browser and automatically cleared after 24 hours.')}
        </p>
      </div>
    </div>
  )
}

function RosterSettingsSection() {
  const { t } = useTranslation()
  const [info, setInfo] = useState<RosterInfo | null>(() => loadRosterInfo())
  const [keyCache, setKeyCache] = useState<boolean>(() => isKeyCacheEnabled())
  const [confirmingWipe, setConfirmingWipe] = useState(false)
  const [wiped, setWiped] = useState(false)

  useEffect(() => {
    const refresh = () => {
      setInfo(loadRosterInfo())
      setKeyCache(isKeyCacheEnabled())
    }
    window.addEventListener('roster_info_changed', refresh)
    window.addEventListener('roster_wiped', refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener('roster_info_changed', refresh)
      window.removeEventListener('roster_wiped', refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [])

  const infoText =
    info === null
      ? t('tracker.rosterInfoNone')
      : info.kind === 'legacy'
        ? t('tracker.rosterInfoLegacy', { count: info.memberCount })
        : info.rosterVersion
          ? t('tracker.rosterInfoV2', {
              version: info.rosterVersion,
              people: info.peopleCount,
              families: info.familyCount,
            })
          : t('tracker.rosterInfoV2NoVersion', {
              people: info.peopleCount,
              families: info.familyCount,
            })

  return (
    <div className="mt-4">
      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
        {t('tracker.rosterSettingsTitle')}
      </label>
      <p className="text-sm text-slate-600 dark:text-slate-400">{infoText}</p>

      <div className="mt-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="block text-sm font-medium text-slate-700 dark:text-slate-300">
            {t('tracker.keyCacheLabel')}
          </span>
          <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {t('tracker.keyCacheDesc')}
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={keyCache}
          aria-label={t('tracker.keyCacheLabel')}
          onClick={() => {
            const next = !keyCache
            setKeyCacheEnabled(next)
            setKeyCache(next)
          }}
          className={`shrink-0 min-w-[52px] min-h-[44px] px-1.5 rounded-full transition-colors flex items-center ${
            keyCache ? 'bg-violet-600 justify-end' : 'bg-slate-300 dark:bg-slate-600 justify-start'
          }`}
        >
          <span className="w-6 h-6 rounded-full bg-white shadow" />
        </button>
      </div>

      <div className="mt-3">
        {confirmingWipe ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold text-rose-700 dark:text-rose-300">
              {t('tracker.rosterWipeConfirm')}
            </span>
            <button
              type="button"
              onClick={() => {
                wipeRosterData()
                setConfirmingWipe(false)
                setWiped(true)
                setInfo(null)
              }}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 font-bold text-white text-sm transition"
            >
              {t('tracker.rosterWipe')}
            </button>
            <button
              type="button"
              onClick={() => setConfirmingWipe(false)}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-600 font-bold text-slate-700 dark:text-slate-300 text-sm hover:bg-slate-100 dark:hover:bg-slate-700 transition"
            >
              {t('tracker.cancel')}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setWiped(false)
              setConfirmingWipe(true)
            }}
            className="min-h-[44px] px-4 py-2 rounded-lg border border-rose-300 dark:border-rose-700 bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50 font-bold text-sm transition"
          >
            {t('tracker.rosterWipe')}
          </button>
        )}
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">
          {wiped ? t('tracker.rosterWiped') : t('tracker.rosterWipeDesc')}
        </p>
      </div>
    </div>
  )
}
