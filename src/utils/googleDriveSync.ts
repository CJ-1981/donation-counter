export interface CloudBackupFile {
  id: string
  name: string
  modifiedTime: string
  size?: number
}

interface GisTokenResponse {
  access_token?: string
  expires_in?: number
  error?: string
  error_description?: string
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string
            scope: string
            callback: (response: GisTokenResponse) => void
          }) => GisTokenClient
        }
      }
    }
  }
}

const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client'
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file'

let gisScriptPromise: Promise<void> | null = null
let cachedToken: { token: string; expiresAt: number } | null = null

export function isGoogleDriveConfigured(): boolean {
  return Boolean(import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim())
}

function loadGisScript(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve()
  if (gisScriptPromise) return gisScriptPromise

  gisScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GIS_SCRIPT_URL}"]`) as HTMLScriptElement | null
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true })
      existing.addEventListener('error', () => reject(new Error('Failed to load Google Identity Services')), { once: true })
      return
    }
    const script = document.createElement('script')
    script.src = GIS_SCRIPT_URL
    script.async = true
    script.defer = true
    script.onload = () => resolve()
    script.onerror = () => {
      gisScriptPromise = null
      reject(new Error('Failed to load Google Identity Services'))
    }
    document.head.appendChild(script)
  })

  return gisScriptPromise
}

async function getAccessToken(): Promise<string> {
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim()
  if (!clientId) {
    throw new Error('VITE_GOOGLE_CLIENT_ID is not configured')
  }

  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.token
  }

  await loadGisScript()

  const oauth2 = window.google?.accounts?.oauth2
  if (!oauth2) {
    throw new Error('Google OAuth client unavailable')
  }

  return new Promise<string>((resolve, reject) => {
    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: (response) => {
        if (response.error || !response.access_token) {
          reject(new Error(response.error_description || response.error || 'Google sign-in cancelled'))
          return
        }
        const expiresInSec = typeof response.expires_in === 'number' ? response.expires_in : 3600
        cachedToken = {
          token: response.access_token,
          expiresAt: Date.now() + expiresInSec * 1000,
        }
        resolve(response.access_token)
      },
    })
    tokenClient.requestAccessToken({ prompt: cachedToken ? '' : 'consent' })
  })
}

export async function uploadToGoogleDrive(filename: string, jsonContent: string): Promise<CloudBackupFile> {
  const token = await getAccessToken()

  const metadata = {
    name: filename,
    mimeType: 'application/json',
  }
  const boundary = `-------donation-counter-${Date.now()}`
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json',
    '',
    jsonContent,
    `--${boundary}--`,
  ].join('\r\n')

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  )

  if (!res.ok) {
    if (res.status === 401) cachedToken = null
    throw new Error(`Google Drive upload failed (${res.status})`)
  }

  const file = await res.json()
  return {
    id: file.id,
    name: file.name,
    modifiedTime: file.modifiedTime || new Date().toISOString(),
    size: file.size ? Number(file.size) : undefined,
  }
}

export async function listGoogleDriveBackups(): Promise<CloudBackupFile[]> {
  const token = await getAccessToken()
  const query = encodeURIComponent("name contains 'donation-backup-' and mimeType='application/json' and trashed=false")
  const url = `https://www.googleapis.com/drive/v3/files?q=${query}&orderBy=modifiedTime desc&pageSize=20&fields=files(id,name,modifiedTime,size)`

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  })

  if (!res.ok) {
    if (res.status === 401) cachedToken = null
    throw new Error(`Google Drive list failed (${res.status})`)
  }

  const data = await res.json()
  const files: Array<{ id: string; name: string; modifiedTime?: string; size?: string }> = data.files || []
  return files.map(f => ({
    id: f.id,
    name: f.name,
    modifiedTime: f.modifiedTime || '',
    size: f.size ? Number(f.size) : undefined,
  }))
}

export async function downloadFromGoogleDrive(fileId: string): Promise<string> {
  const token = await getAccessToken()
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  })

  if (!res.ok) {
    if (res.status === 401) cachedToken = null
    throw new Error(`Google Drive download failed (${res.status})`)
  }

  return res.text()
}

export async function deleteFromGoogleDrive(fileId: string): Promise<void> {
  const token = await getAccessToken()
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  })

  if (!res.ok && res.status !== 204) {
    if (res.status === 401) cachedToken = null
    throw new Error(`Google Drive delete failed (${res.status})`)
  }
}
