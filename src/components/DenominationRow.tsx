
import { getCurrencyEmoji } from '../config/currencyDenominations'
import { formatCurrencyAmount } from '../utils/denominationUtils'

interface DenominationControlsProps {
  count: number
  onChange: (delta: number) => void
  onInput: (value: number) => void
  color: 'teal' | 'blue'
  denomination: number
  label: string
  currency: string
  tabIndex: number
  fieldIds: string[]
  onFocusField: (id: string) => void
}

function DenominationControls({ count, onChange, onInput, color, denomination, label, currency, tabIndex, fieldIds, onFocusField }: DenominationControlsProps) {
  const colorClasses = {
    teal: {
      minus: 'bg-red-500/90 hover:bg-red-600 disabled:bg-red-300 dark:disabled:bg-red-900/40',
      plus: 'bg-green-500/90 hover:bg-green-600',
      container: 'bg-teal-50 dark:bg-teal-900/20 border-teal-200 dark:border-teal-800/50 focus-within:ring-2 focus-within:ring-teal-500/40',
      subtotal: 'text-teal-600 dark:text-teal-400',
    },
    blue: {
      minus: 'bg-red-500/90 hover:bg-red-600 disabled:bg-red-300 dark:disabled:bg-red-900/40',
      plus: 'bg-green-500/90 hover:bg-green-600',
      container: 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800/50 focus-within:ring-2 focus-within:ring-blue-500/40',
      subtotal: 'text-blue-600 dark:text-blue-400',
    },
  }

  const fieldId = `denomination-${denomination}-${color}`
  const subtotal = count * denomination

  const navigateField = (direction: 'next' | 'prev') => {
    const currentIdx = fieldIds.indexOf(fieldId)
    if (currentIdx === -1) return
    let nextIdx: number
    if (direction === 'next') {
      nextIdx = (currentIdx + 1) % fieldIds.length
    } else {
      nextIdx = (currentIdx - 1 + fieldIds.length) % fieldIds.length
    }
    onFocusField(fieldIds[nextIdx])
  }

  return (
    <div className="flex flex-col items-center gap-0.5 min-w-0">
      <div className={`flex items-center justify-between gap-0.5 p-0.5 rounded-lg border ${colorClasses[color].container} w-full transition-shadow`}>
        <button
          type="button"
          aria-label={`Decrease ${label}`}
          className={`min-w-[34px] min-h-[40px] sm:min-w-[44px] sm:min-h-[44px] shrink-0 rounded-md ${colorClasses[color].minus} text-white font-bold text-base disabled:opacity-30 flex items-center justify-center active:scale-95 transition`}
          onClick={() => {
            onChange(-1)
            // Re-focus the input so Safari mobile keyboard stays open
            onFocusField(fieldId)
          }}
          disabled={count === 0}
        >
          −
        </button>
        <input
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          id={fieldId}
          name={fieldId}
          tabIndex={tabIndex}
          className="text-center font-bold text-sm sm:text-base flex-1 min-w-0 bg-transparent text-slate-900 dark:text-white outline-none py-1 tabular-nums"
          key={count} // Force re-render on external update
          defaultValue={count === 0 ? '' : count}
          placeholder="0"
          onBlur={(e) => {
            const val = e.target.value.replace(/[^0-9]/g, '')
            onInput(Math.max(0, Math.min(999, parseInt(val, 10) || 0)))
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              const val = e.currentTarget.value.replace(/[^0-9]/g, '')
              onInput(Math.max(0, Math.min(999, parseInt(val, 10) || 0)))
              navigateField('next')
            } else if (e.key === 'ArrowDown') {
              e.preventDefault()
              const val = e.currentTarget.value.replace(/[^0-9]/g, '')
              onInput(Math.max(0, Math.min(999, parseInt(val, 10) || 0)))
              navigateField('next')
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              const val = e.currentTarget.value.replace(/[^0-9]/g, '')
              onInput(Math.max(0, Math.min(999, parseInt(val, 10) || 0)))
              navigateField('prev')
            } else if (e.key === 'Tab') {
              const val = e.currentTarget.value.replace(/[^0-9]/g, '')
              onInput(Math.max(0, Math.min(999, parseInt(val, 10) || 0)))
            }
          }}
        />
        <button
          type="button"
          aria-label={`Increase ${label}`}
          className={`min-w-[34px] min-h-[40px] sm:min-w-[44px] sm:min-h-[44px] shrink-0 rounded-md ${colorClasses[color].plus} text-white font-bold text-base flex items-center justify-center active:scale-95 transition`}
          onClick={() => {
            onChange(1)
            // Re-focus the input so Safari mobile keyboard stays open
            onFocusField(fieldId)
          }}
        >
          +
        </button>
      </div>
      {subtotal > 0 && (
        <div className={`text-xs font-semibold text-center tabular-nums leading-tight ${colorClasses[color].subtotal}`}>
          {formatCurrencyAmount(subtotal, currency)}
        </div>
      )}
    </div>
  )
}

export interface DenominationRowProps {
  denomination: { value: number; label: string; type: 'bill' | 'coin' }
  currency: string
  namedCount: number
  anonymousCount: number
  onNamedChange: (delta: number) => void
  onNamedInput: (value: number) => void
  onAnonymousChange: (delta: number) => void
  onAnonymousInput: (value: number) => void
  /** Sequential tabIndex for the named input */
  namedTabIndex: number
  /** Sequential tabIndex for the anonymous input */
  anonymousTabIndex: number
  /** Ordered list of all field IDs for keyboard loop navigation */
  allFieldIds: string[]
  /** Callback to programmatically focus a field by ID */
  onFocusField: (id: string) => void
}

export function DenominationRow({
  denomination,
  currency,
  namedCount,
  anonymousCount,
  onNamedChange,
  onNamedInput,
  onAnonymousChange,
  onAnonymousInput,
  namedTabIndex,
  anonymousTabIndex,
  allFieldIds,
  onFocusField
}: DenominationRowProps) {
  const emoji = getCurrencyEmoji(currency, denomination.type)

  return (
    <div className="grid grid-cols-[1fr_58px_1fr] sm:grid-cols-[1fr_76px_1fr] gap-1.5 sm:gap-2 items-start py-1.5 border-b border-slate-200/70 dark:border-slate-800/80 last:border-b-0">
      <DenominationControls
        count={namedCount}
        onChange={onNamedChange}
        onInput={onNamedInput}
        color="blue"
        denomination={denomination.value}
        label={denomination.label}
        currency={currency}
        tabIndex={namedTabIndex}
        fieldIds={allFieldIds}
        onFocusField={onFocusField}
      />
      <div className="min-h-[42px] sm:min-h-[46px] flex flex-col items-center justify-center text-xs sm:text-sm font-black tabular-nums leading-tight text-center">
        <span aria-hidden="true" className="text-sm leading-none">{emoji}</span>
        <span>{denomination.label}</span>
      </div>
      <DenominationControls
        count={anonymousCount}
        onChange={onAnonymousChange}
        onInput={onAnonymousInput}
        color="teal"
        denomination={denomination.value}
        label={denomination.label}
        currency={currency}
        tabIndex={anonymousTabIndex}
        fieldIds={allFieldIds}
        onFocusField={onFocusField}
      />
    </div>
  )
}
