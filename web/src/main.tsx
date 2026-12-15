import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/wght.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import './styles.css'
import { lazy, Suspense } from 'react'
import App from './App'
import './studio.css'
const BrowserCheck = lazy(() => import('./BrowserCheck'))
createRoot(document.getElementById('root')!).render(
  new URLSearchParams(location.search).get('check') === '1' ? (
    <Suspense fallback="Loading browser check…">
      <BrowserCheck />
    </Suspense>
  ) : (
    <App />
  ),
)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker
    .register('/mattcut/offline.js', { scope: '/mattcut/', updateViaCache: 'none' })
    .catch(() => {})
}
