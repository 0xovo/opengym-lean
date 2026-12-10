import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import { MOBILE } from './lib/mobile.js'
import { useStore, restartedState } from './store/useStore.js'
import { startMediaSync } from './lib/media-sync.js'
import { firebaseEnabled } from './lib/firebase-config.js'
import { startNativeKeyboard } from './lib/native-keyboard.js'
import { startSwUpdate } from './lib/sw-update.js'
import './index.css'

// App.jsx restores per-route scroll itself; the browser's own attempt races it.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual'

createRoot(document.getElementById('root')).render(
  <StrictMode><App /></StrictMode>
)

// The photos and videos of custom exercises, in every build (the phone and the demo included):
// uploads of what the server lacks, the local clean-up, and the plan's files kept offline.
startMediaSync(useStore)

// Firebase mode only (VITE_FIREBASE=1 + a full VITE_FB_* config): Firestore cross-device
// sync + passkey session restore. A dynamic import so the SDK never loads in other builds.
if (firebaseEnabled) {
  import('./lib/firestore-sync.js').then(m => m.startFirestoreSync(useStore, { freshProfile: () => restartedState(useStore.getState().S) })).catch(() => {})
}

// Android 15 does not resize the page for the soft keyboard; the app says how much it covers and
// this keeps the focused field above it. Idle everywhere else.
startNativeKeyboard()

// Not in the mobile build: the native shell already serves everything from disk.
if (!MOBILE && 'serviceWorker' in navigator && location.protocol === 'https:') {
  // Update delivery (lib/sw-update.js): check for a new build at startup and on
  // every return to the app, and reload once when a new worker takes control —
  // never mid-workout (S.active set), so a session is never yanked away.
  startSwUpdate({ isReloadSafe: () => !useStore.getState().S?.active })
  // The plan's exercise media, kept by the worker for a workout opened without a network (#281).
  // It only fetches ahead while the page runs as the installed app; a tab keeps what it has shown.
  import('./lib/media-prefetch.js').then(m => m.startMediaPrefetch(useStore)).catch(() => {})
}
