import { PublicClientApplication, type AccountInfo } from '@azure/msal-browser'
import type { CloudBackupFile } from './googleDriveSync'

const ONEDRIVE_SCOPES = ['Files.ReadWrite.AppFolder']

let msalInstancePromise: Promise<PublicClientApplication> | null = null

export function isOneDriveConfigured(): boolean {
  return Boolean(import.meta.env.VITE_ONEDRIVE_CLIENT_ID?.trim())
}

function getRedirectUri(): string {
  return `${window.location.origin}${window.location.pathname}`
}

async function getMsalInstance(): Promise<PublicClientApplication> {
  if (msalInstancePromise) return msalInstancePromise

  const clientId = import.meta.env.VITE_ONEDRIVE_CLIENT_ID?.trim()
  if (!clientId) {
    throw new Error('VITE_ONEDRIVE_CLIENT_ID is not configured')
  }

  msalInstancePromise = (async () => {
    const instance = new PublicClientApplication({
      auth: {
        clientId,
        authority: 'https://login.microsoftonline.com/common',
        redirectUri: getRedirectUri(),
      },
      cache: {
        cacheLocation: 'localStorage',
      },
    })
    await instance.initialize()
    try {
      const redirectResult = await instance.handleRedirectPromise()
      if (redirectResult?.account) {
        instance.setActiveAccount(redirectResult.account)
      }
    } catch {
      // Clear any stale OAuth hash that triggers no_token_request_cache_error
      if (window.location.hash.includes('code=') || window.location.hash.includes('error=')) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search)
      }
    }
    return instance
  })()

  return msalInstancePromise
}

async function getAccessToken(): Promise<string> {
  const instance = await getMsalInstance()
  let account: AccountInfo | undefined = instance.getActiveAccount() ?? instance.getAllAccounts()[0]

  if (account) {
    try {
      const silent = await instance.acquireTokenSilent({
        scopes: ONEDRIVE_SCOPES,
        account,
      })
      return silent.accessToken
    } catch {
      // Fall back to interactive flow
    }
  }

  try {
    const interactive = await instance.acquireTokenPopup({
      scopes: ONEDRIVE_SCOPES,
    })
    account = interactive.account ?? account
    if (account) {
      instance.setActiveAccount(account)
    }
    return interactive.accessToken
  } catch (err) {
    const code = (err as { errorCode?: string })?.errorCode
    if (code === 'block_nested_popups' || code === 'popup_window_error') {
      throw new Error(
        'Pop-up sign-in was blocked by the browser/webview. Please open the app directly in Chrome or Safari (not inside an embedded pane) and try again.'
      )
    }
    throw err
  }
}

async function ensureAppRoot(token: string): Promise<void> {
  // Calling GET /special/approot provisions the app folder in personal OneDrive if it doesn't exist yet
  await fetch('https://graph.microsoft.com/v1.0/me/drive/special/approot', {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  })
}

export async function uploadToOneDrive(filename: string, jsonContent: string): Promise<CloudBackupFile> {
  const token = await getAccessToken()
  await ensureAppRoot(token)
  const url = `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${encodeURIComponent(filename)}:/content`

  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: jsonContent,
  })

  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`OneDrive upload failed (${res.status})${detail ? `: ${detail}` : ''}`)
  }

  const item = await res.json()
  return {
    id: item.id,
    name: item.name,
    modifiedTime: item.lastModifiedDateTime || new Date().toISOString(),
    size: typeof item.size === 'number' ? item.size : undefined,
  }
}

export async function listOneDriveBackups(): Promise<CloudBackupFile[]> {
  const token = await getAccessToken()
  const url = 'https://graph.microsoft.com/v1.0/me/drive/special/approot/children?$orderby=lastModifiedDateTime desc&$top=20&$select=id,name,lastModifiedDateTime,size,file'

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  })

  if (res.status === 404) {
    return []
  }
  if (!res.ok) {
    throw new Error(`OneDrive list failed (${res.status})`)
  }

  const data = await res.json()
  const items: Array<{ id: string; name: string; lastModifiedDateTime?: string; size?: number; file?: unknown }> = data.value || []
  return items
    .filter(item => item.file && item.name.endsWith('.json'))
    .map(item => ({
      id: item.id,
      name: item.name,
      modifiedTime: item.lastModifiedDateTime || '',
      size: typeof item.size === 'number' ? item.size : undefined,
    }))
}

export async function downloadFromOneDrive(itemId: string): Promise<string> {
  const token = await getAccessToken()
  const res = await fetch(`https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(itemId)}/content`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  })

  if (!res.ok) {
    throw new Error(`OneDrive download failed (${res.status})`)
  }

  return res.text()
}

export async function deleteFromOneDrive(itemId: string): Promise<void> {
  const token = await getAccessToken()
  const res = await fetch(`https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(itemId)}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  })

  if (!res.ok && res.status !== 204) {
    throw new Error(`OneDrive delete failed (${res.status})`)
  }
}
