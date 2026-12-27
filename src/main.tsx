import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import './lib/i18n.ts'
import { FontSizeProvider } from './contexts/FontSizeContext.tsx'

const isMsalPopupResponse =
  Boolean(window.opener && window.opener !== window) &&
  (window.location.hash.includes('state=') || window.location.search.includes('state=')) &&
  (window.location.hash.includes('code=') ||
    window.location.hash.includes('error=') ||
    window.location.search.includes('code=') ||
    window.location.search.includes('error='))

if (isMsalPopupResponse) {
  import('@azure/msal-browser/redirect-bridge')
    .then(({ broadcastResponseToMainFrame }) => broadcastResponseToMainFrame())
    .catch(() => {
      window.close()
    })
} else {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <FontSizeProvider>
        <App />
      </FontSizeProvider>
    </React.StrictMode>,
  )
}
