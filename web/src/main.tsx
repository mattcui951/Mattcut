import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/wght.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import './styles.css'
import App from './App'
import './studio.css'
createRoot(document.getElementById('root')!).render(<App />)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker
    .register('/mattcut/offline.js', { scope: '/mattcut/', updateViaCache: 'none' })
    .catch(() => {})
}
