import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  buildBackupFilename,
  exportBackupSnapshot,
  validateBackupSnapshot,
  summarizeBackupSnapshot,
  applyBackupSnapshot,
  type BackupSnapshotV1,
  type BackupSnapshotSummary,
} from '../utils/backupSnapshot'
import { formatCurrencyAmount } from '../utils/denominationUtils'

export function BackupSyncSection() {
  const { t, i18n } = useTranslation()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [pendingSnapshot, setPendingSnapshot] = useState<{
    snapshot: BackupSnapshotV1
    summary: BackupSnapshotSummary
  } | null>(null)
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error'
    text: string
  } | null>(null)

  const showStatus = (type: 'success' | 'error', text: string) => {
    setStatusMessage({ type, text })
    window.setTimeout(() => {
      setStatusMessage(prev => (prev?.text === text ? null : prev))
    }, 4500)
  }

  const buildBackupFile = () => {
    const snapshot = exportBackupSnapshot()
    const filename = buildBackupFilename()
    const content = JSON.stringify(snapshot, null, 2)
    return { filename, content }
  }

  const handleDownload = () => {
    try {
      const { filename, content } = buildBackupFile()
      const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
      showStatus('success', t('backup.exportSuccess', { filename }))
    } catch {
      showStatus('error', t('backup.exportFailed'))
    }
  }

  const handleShare = async () => {
    try {
      const { filename, content } = buildBackupFile()
      const file = new File([content], filename, { type: 'application/json' })
      if (typeof navigator !== 'undefined' && navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: filename,
        })
        showStatus('success', t('backup.shareSuccess', { filename }))
      } else {
        showStatus('error', t('backup.shareUnsupported'))
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      showStatus('error', t('backup.exportFailed'))
    }
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    try {
      const text = await file.text()
      const parsed = JSON.parse(text)
      const snapshot = validateBackupSnapshot(parsed)
      if (!snapshot) {
        showStatus('error', t('backup.invalidFile'))
        return
      }
      setPendingSnapshot({
        snapshot,
        summary: summarizeBackupSnapshot(snapshot),
      })
    } catch {
      showStatus('error', t('backup.invalidFile'))
    }
  }

  const handleConfirmImport = () => {
    if (!pendingSnapshot) return
    try {
      applyBackupSnapshot(pendingSnapshot.snapshot)
      setPendingSnapshot(null)
      showStatus('success', t('backup.importSuccess'))
    } catch {
      setPendingSnapshot(null)
      showStatus('error', t('backup.invalidFile'))
    }
  }

  const canShareFiles = (() => {
    if (typeof navigator === 'undefined' || !navigator.share || !navigator.canShare) return false
    try {
      const probe = new File(['{}'], 'backup.json', { type: 'application/json' })
      return navigator.canShare({ files: [probe] })
    } catch {
      return false
    }
  })()

  return (
    <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-700 space-y-2.5">
      <div>
        <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
          {t('backup.title')}
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          {t('backup.subtitle')}
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <button
          type="button"
          onClick={handleDownload}
          className="min-h-[44px] px-3 py-2 rounded-lg text-sm font-semibold bg-violet-600 hover:bg-violet-700 text-white transition-colors flex items-center justify-center gap-1.5"
        >
          <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
          <span>{t('backup.download')}</span>
        </button>

        <button
          type="button"
          onClick={handleShare}
          disabled={!canShareFiles}
          title={!canShareFiles ? t('backup.shareUnsupported') : undefined}
          className="min-h-[44px] px-3 py-2 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 dark:disabled:bg-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed text-white transition-colors flex items-center justify-center gap-1.5"
        >
          <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
          </svg>
          <span>{t('backup.share')}</span>
        </button>

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="min-h-[44px] px-3 py-2 rounded-lg text-sm font-semibold bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-800 dark:text-slate-100 transition-colors flex items-center justify-center gap-1.5"
        >
          <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
          </svg>
          <span>{t('backup.import')}</span>
        </button>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={handleFileChange}
      />

      {statusMessage && (
        <p
          role="status"
          className={`text-xs font-medium px-3 py-2 rounded-lg ${
            statusMessage.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
              : 'bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
          }`}
        >
          {statusMessage.text}
        </p>
      )}

      {pendingSnapshot && (
        <div
          className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="backup-import-confirm-title"
        >
          <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl max-w-md w-full p-5 space-y-4">
            <h4 id="backup-import-confirm-title" className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
              {t('backup.confirmTitle')}
            </h4>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 p-3 space-y-1.5 text-sm text-slate-700 dark:text-slate-200">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('backup.summaryExportedAt')}</span>
                <span className="font-semibold text-right">
                  {new Date(pendingSnapshot.summary.exportedAt).toLocaleString(i18n.language === 'ko' ? 'ko-KR' : undefined)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('backup.summaryCurrency')}</span>
                <span className="font-semibold">{pendingSnapshot.summary.currency}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('backup.summaryCashTotal')}</span>
                <span className="font-semibold">
                  {formatCurrencyAmount(pendingSnapshot.summary.cashGrandTotal, pendingSnapshot.summary.currency, i18n.language)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('backup.summaryLogCount')}</span>
                <span className="font-semibold">
                  {t('backup.logCountValue', { count: pendingSnapshot.summary.logCount })}
                </span>
              </div>
            </div>

            <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2">
              {t('backup.confirmWarning')}
            </p>

            <div className="flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setPendingSnapshot(null)}
                className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-semibold bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-800 dark:text-slate-100"
              >
                {t('tracker.cancel')}
              </button>
              <button
                type="button"
                onClick={handleConfirmImport}
                className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-bold bg-rose-600 hover:bg-rose-700 text-white"
              >
                {t('backup.confirmReplace')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
