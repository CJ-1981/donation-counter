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
import { formatCurrencyAmount, calculateDenominationTotal } from '../utils/denominationUtils'
import {
  parseMarkdownImport,
  applyMarkdownImport,
  type MarkdownImportData,
} from '../utils/markdownImport'
import {
  isGoogleDriveConfigured,
  uploadToGoogleDrive,
  listGoogleDriveBackups,
  downloadFromGoogleDrive,
  deleteFromGoogleDrive,
  type CloudBackupFile,
} from '../utils/googleDriveSync'
import {
  isOneDriveConfigured,
  uploadToOneDrive,
  listOneDriveBackups,
  downloadFromOneDrive,
  deleteFromOneDrive,
} from '../utils/oneDriveSync'

type CloudProvider = 'google' | 'onedrive'

export function BackupSyncSection() {
  const { t, i18n } = useTranslation()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [pendingSnapshot, setPendingSnapshot] = useState<
    | { kind: 'json'; snapshot: BackupSnapshotV1; summary: BackupSnapshotSummary }
    | { kind: 'markdown'; data: MarkdownImportData; summary: BackupSnapshotSummary }
    | null
  >(null)
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error'
    text: string
  } | null>(null)
  const [cloudBusy, setCloudBusy] = useState<string | null>(null)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [pasteError, setPasteError] = useState(false)
  const [cloudPicker, setCloudPicker] = useState<{
    provider: CloudProvider
    files: CloudBackupFile[]
  } | null>(null)

  const googleConfigured = isGoogleDriveConfigured()
  const oneDriveConfigured = isOneDriveConfigured()

  const providerLabel = (provider: CloudProvider) =>
    provider === 'google' ? 'Google Drive' : 'OneDrive'

  const handleCloudUpload = async (provider: CloudProvider) => {
    const busyKey = `${provider}-upload`
    setCloudBusy(busyKey)
    try {
      const { filename, content } = buildBackupFile()
      if (provider === 'google') {
        await uploadToGoogleDrive(filename, content)
      } else {
        await uploadToOneDrive(filename, content)
      }
      showStatus('success', t('backup.cloudUploadSuccess', { provider: providerLabel(provider), filename }))
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('backup.cloudFailed')
      showStatus('error', `${providerLabel(provider)}: ${msg}`)
    } finally {
      setCloudBusy(null)
    }
  }

  const handleCloudOpenPicker = async (provider: CloudProvider) => {
    const busyKey = `${provider}-list`
    setCloudBusy(busyKey)
    try {
      const files = provider === 'google'
        ? await listGoogleDriveBackups()
        : await listOneDriveBackups()
      if (files.length === 0) {
        showStatus('error', t('backup.cloudEmpty', { provider: providerLabel(provider) }))
        return
      }
      setCloudPicker({ provider, files })
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('backup.cloudFailed')
      showStatus('error', `${providerLabel(provider)}: ${msg}`)
    } finally {
      setCloudBusy(null)
    }
  }

  const handleCloudDeleteFile = async (provider: CloudProvider, file: CloudBackupFile) => {
    const confirmed = window.confirm(
      t('backup.cloudDeleteConfirm', { provider: providerLabel(provider), filename: file.name })
    )
    if (!confirmed) return

    const busyKey = `${provider}-delete-${file.id}`
    setCloudBusy(busyKey)
    try {
      if (provider === 'google') {
        await deleteFromGoogleDrive(file.id)
      } else {
        await deleteFromOneDrive(file.id)
      }
      setCloudPicker(prev => {
        if (!prev) return null
        const remaining = prev.files.filter(f => f.id !== file.id)
        return remaining.length > 0 ? { ...prev, files: remaining } : null
      })
      showStatus('success', t('backup.cloudDeleteSuccess', { provider: providerLabel(provider), filename: file.name }))
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('backup.cloudFailed')
      showStatus('error', `${providerLabel(provider)}: ${msg}`)
    } finally {
      setCloudBusy(null)
    }
  }

  const handleCloudSelectFile = async (provider: CloudProvider, file: CloudBackupFile) => {
    const busyKey = `${provider}-download`
    setCloudBusy(busyKey)
    try {
      const text = provider === 'google'
        ? await downloadFromGoogleDrive(file.id)
        : await downloadFromOneDrive(file.id)
      const parsed = JSON.parse(text)
      const snapshot = validateBackupSnapshot(parsed)
      if (!snapshot) {
        showStatus('error', t('backup.invalidFile'))
        return
      }
      setCloudPicker(null)
      setPendingSnapshot({
        kind: 'json',
        snapshot,
        summary: summarizeBackupSnapshot(snapshot),
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('backup.invalidFile')
      showStatus('error', `${providerLabel(provider)}: ${msg}`)
    } finally {
      setCloudBusy(null)
    }
  }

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

  // Shared by file import and paste dialog: JSON backup or exported markdown
  const handleImportText = (text: string): boolean => {
    try {
      if (text.trimStart().startsWith('{')) {
        const snapshot = validateBackupSnapshot(JSON.parse(text))
        if (!snapshot) return false
        setPendingSnapshot({
          kind: 'json',
          snapshot,
          summary: summarizeBackupSnapshot(snapshot),
        })
        return true
      }
      // Exported markdown (.md/.txt): cash counter tables + optional roster
      let fallbackCurrency = 'EUR'
      try {
        const config = JSON.parse(localStorage.getItem('cashcounter_config') || 'null')
        if (config?.currency) fallbackCurrency = config.currency
      } catch { /* keep EUR */ }
      const data = parseMarkdownImport(text, fallbackCurrency)
      if (!data) return false
      setPendingSnapshot({
        kind: 'markdown',
        data,
        summary: {
          date: data.date || '',
          exportedAt: data.date || '',
          currency: data.cash?.currency || data.logs?.find(log => log.currency)?.currency || fallbackCurrency,
          cashGrandTotal: data.cash
            ? calculateDenominationTotal(data.cash.namedCounts, data.cash.currency) +
              calculateDenominationTotal(data.cash.anonymous, data.cash.currency)
            : 0,
          logCount: data.logs?.length ?? 0,
        },
      })
      return true
    } catch {
      return false
    }
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const text = await file.text().catch(() => '')
    if (!text || !handleImportText(text)) {
      showStatus('error', t('backup.invalidFile'))
    }
  }

  const openPasteDialog = async () => {
    setPasteError(false)
    setPasteText('')
    setPasteOpen(true)
    // Pre-fill from clipboard where the browser allows it (needs permission)
    try {
      const clip = await navigator.clipboard?.readText()
      if (clip) setPasteText(prev => prev || clip)
    } catch { /* user pastes manually */ }
  }

  const handlePasteImport = () => {
    if (!pasteText.trim()) return
    if (handleImportText(pasteText)) {
      setPasteOpen(false)
      setPasteText('')
      setPasteError(false)
    } else {
      setPasteError(true)
    }
  }

  const handleConfirmImport = () => {
    if (!pendingSnapshot) return
    try {
      if (pendingSnapshot.kind === 'markdown') {
        applyMarkdownImport(pendingSnapshot.data)
      } else {
        applyBackupSnapshot(pendingSnapshot.snapshot)
      }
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

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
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

        <button
          type="button"
          onClick={openPasteDialog}
          className="min-h-[44px] px-3 py-2 rounded-lg text-sm font-semibold bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-800 dark:text-slate-100 transition-colors flex items-center justify-center gap-1.5"
        >
          <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
          </svg>
          <span>{t('backup.pasteImport')}</span>
        </button>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.md,.markdown,.txt,application/json,text/markdown,text/plain"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Direct Cloud Drive Sync (Phase 2) */}
      <div className="pt-2 space-y-2">
        <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
          {t('backup.cloudTitle')}
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {/* Google Drive */}
          <div className="flex items-center gap-1.5 p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200 px-1.5 shrink-0">
              Google Drive
            </span>
            <button
              type="button"
              disabled={!googleConfigured || cloudBusy !== null}
              onClick={() => handleCloudUpload('google')}
              className="flex-1 min-h-[36px] px-2 py-1 rounded text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 dark:disabled:bg-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed text-white transition-colors"
            >
              {cloudBusy === 'google-upload' ? '...' : t('backup.cloudUpload')}
            </button>
            <button
              type="button"
              disabled={!googleConfigured || cloudBusy !== null}
              onClick={() => handleCloudOpenPicker('google')}
              className="flex-1 min-h-[36px] px-2 py-1 rounded text-xs font-semibold bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 disabled:opacity-50 disabled:cursor-not-allowed text-slate-800 dark:text-slate-100 transition-colors"
            >
              {cloudBusy === 'google-list' ? '...' : t('backup.cloudRestore')}
            </button>
          </div>

          {/* OneDrive */}
          <div className="flex items-center gap-1.5 p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200 px-1.5 shrink-0">
              OneDrive
            </span>
            <button
              type="button"
              disabled={!oneDriveConfigured || cloudBusy !== null}
              onClick={() => handleCloudUpload('onedrive')}
              className="flex-1 min-h-[36px] px-2 py-1 rounded text-xs font-semibold bg-sky-600 hover:bg-sky-700 disabled:bg-slate-200 dark:disabled:bg-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed text-white transition-colors"
            >
              {cloudBusy === 'onedrive-upload' ? '...' : t('backup.cloudUpload')}
            </button>
            <button
              type="button"
              disabled={!oneDriveConfigured || cloudBusy !== null}
              onClick={() => handleCloudOpenPicker('onedrive')}
              className="flex-1 min-h-[36px] px-2 py-1 rounded text-xs font-semibold bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 disabled:opacity-50 disabled:cursor-not-allowed text-slate-800 dark:text-slate-100 transition-colors"
            >
              {cloudBusy === 'onedrive-list' ? '...' : t('backup.cloudRestore')}
            </button>
          </div>
        </div>

        {(!googleConfigured || !oneDriveConfigured) && (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {t('backup.cloudSetupHint')}
          </p>
        )}
      </div>

      {cloudPicker && (
        <div
          className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cloud-picker-title"
        >
          <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl max-w-md w-full p-5 space-y-3">
            <h4 id="cloud-picker-title" className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
              {t('backup.cloudPickerTitle', { provider: providerLabel(cloudPicker.provider) })}
            </h4>

            <ul className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-700 border border-slate-200 dark:border-slate-700 rounded-xl">
              {cloudPicker.files.map(file => (
                <li key={file.id} className="flex items-center">
                  <button
                    type="button"
                    disabled={cloudBusy !== null}
                    onClick={() => handleCloudSelectFile(cloudPicker.provider, file)}
                    className="flex-1 min-w-0 text-left px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-700/60 disabled:opacity-50 transition-colors flex flex-col gap-0.5"
                  >
                    <span className="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">
                      {file.name}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {file.modifiedTime
                        ? new Date(file.modifiedTime).toLocaleString(i18n.language === 'ko' ? 'ko-KR' : undefined)
                        : ''}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={cloudBusy !== null}
                    onClick={() => handleCloudDeleteFile(cloudPicker.provider, file)}
                    aria-label={t('tracker.deleteRecord')}
                    title={t('tracker.deleteRecord')}
                    className="shrink-0 mr-2 p-2 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30 disabled:opacity-50 transition-colors min-w-[40px] min-h-[40px] flex items-center justify-center"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                    </svg>
                  </button>
                </li>
              ))}
            </ul>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setCloudPicker(null)}
                className="min-h-[40px] px-4 py-2 rounded-lg text-sm font-semibold bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-800 dark:text-slate-100"
              >
                {t('tracker.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {pasteOpen && (
        <div
          className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="paste-import-title"
        >
          <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl max-w-md w-full p-5 space-y-3">
            <h4 id="paste-import-title" className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
              {t('backup.pasteTitle')}
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t('backup.pasteHint')}
            </p>
            <textarea
              value={pasteText}
              onChange={(e) => { setPasteText(e.target.value); setPasteError(false) }}
              placeholder={t('backup.pastePlaceholder')}
              rows={10}
              autoFocus
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm font-mono focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
            {pasteError && (
              <p role="alert" className="text-xs font-medium px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                {t('backup.invalidFile')}
              </p>
            )}
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setPasteOpen(false)}
                className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-semibold bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-800 dark:text-slate-100"
              >
                {t('tracker.cancel')}
              </button>
              <button
                type="button"
                onClick={handlePasteImport}
                disabled={!pasteText.trim()}
                className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-bold bg-violet-600 hover:bg-violet-700 disabled:bg-slate-200 dark:disabled:bg-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed text-white"
              >
                {t('backup.pasteConfirm')}
              </button>
            </div>
          </div>
        </div>
      )}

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
                <span className="text-slate-500 dark:text-slate-400">
                  {pendingSnapshot.kind === 'markdown' ? t('backup.summaryDate') : t('backup.summaryExportedAt')}
                </span>
                <span className="font-semibold text-right">
                  {pendingSnapshot.kind === 'markdown'
                    ? pendingSnapshot.summary.date || '—'
                    : new Date(pendingSnapshot.summary.exportedAt).toLocaleString(i18n.language === 'ko' ? 'ko-KR' : undefined)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('backup.summaryCurrency')}</span>
                <span className="font-semibold">{pendingSnapshot.summary.currency}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('backup.summaryCashTotal')}</span>
                <span className="font-semibold">
                  {pendingSnapshot.kind === 'markdown' && !pendingSnapshot.data.cash
                    ? t('backup.markdownRosterOnly')
                    : formatCurrencyAmount(pendingSnapshot.summary.cashGrandTotal, pendingSnapshot.summary.currency, i18n.language)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('backup.summaryLogCount')}</span>
                <span className="font-semibold">
                  {pendingSnapshot.kind === 'markdown' && !pendingSnapshot.data.logs
                    ? t('backup.markdownCashOnly')
                    : t('backup.logCountValue', { count: pendingSnapshot.summary.logCount })}
                </span>
              </div>
            </div>

            <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2">
              {pendingSnapshot.kind === 'markdown'
                ? pendingSnapshot.data.cash && pendingSnapshot.data.logs
                  ? t('backup.markdownWarning')
                  : pendingSnapshot.data.cash
                    ? t('backup.markdownCashOnlyWarning')
                    : t('backup.markdownRosterOnlyWarning')
                : t('backup.confirmWarning')}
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
