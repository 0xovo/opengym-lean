// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

/* Firebase mode: the store stays in local/guest mode under a live Firebase
   session by design, so the banner used to tell a signed-in person "Guest mode:
   your data lives only in this browser." for as long as they used the app. These
   two cases pin the fix: with a session the banner is silent; with no session
   the guest line renders exactly as before. (The plain-build banner is covered
   by SyncBanner.test.jsx; this file rebuilds the world with FIREBASE_MODE on and
   a controllable session.) */

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({ fbUser: null, toast: vi.fn() }))

const syncState = () => ({ status: 'local', name: null, id: null, at: 1_700_000_000, n: 0, queued: null })
const storeSnap = { user: null, sync: syncState(), S: {}, config: null, update: null, isGuest: () => true, needsMobileOnboarding: false }

vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
vi.mock('../store/useStore.js', () => ({
  useStore: sel => sel(storeSnap),
  useStoreApi: () => ({ setState: vi.fn(), getState: () => ({ ...storeSnap, isGuest: () => true }) }),
}))
vi.mock('../store/useUI.js', () => ({ useUI: sel => sel({ toast: mocks.toast, openSheet: vi.fn() }) }))
vi.mock('../lib/api.js', () => ({
  pairDevice: vi.fn(async () => ({})), disconnectServer: vi.fn(async () => {}),
  signOutServer: vi.fn(async () => {}), passkeyLogin: vi.fn(async () => ({})),
  webauthnOK: () => true,
  api: vi.fn(async () => ({})), setActiveServer: vi.fn(),
}))
vi.mock('../lib/mobile.js', () => ({ get MOBILE() { return false } }))
vi.mock('./sheets.jsx', () => ({ askAddDeviceData: vi.fn() }))
vi.mock('../views/MobileOnboarding.jsx', () => ({ ConnectSheet: () => null, CfAccessSheet: () => null }))
vi.mock('../lib/firebase-config.js', () => ({
  FIREBASE_MODE: true, firebaseEnabled: true,
  firebaseConfig: { apiKey: 'test', projectId: 'test', appId: 'test' },
}))
vi.mock('../lib/firestore-sync.js', () => ({
  onFbAuthChange: fn => { fn({ user: mocks.fbUser, ready: true }); return () => {} },
}))

import SyncBanner from './SyncBanner.jsx'

let host, root
async function render() {
  await act(async () => { root.render(React.createElement(SyncBanner)) })
  // The session arrives through a dynamic import; let it land.
  await act(async () => {})
  await act(async () => {})
}

beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  window.localStorage.clear()
  mocks.fbUser = null
  mocks.toast.mockClear()
})
afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })

describe('SyncBanner in Firebase mode', () => {
  it('a live session silences the guest line even though the store still says guest', async () => {
    mocks.fbUser = { uid: 'u1', username: 'Alex', email: '', displayName: '', provider: 'passkey', providers: ['password'] }
    await render()
    expect(host.querySelector('.conn-bar')).toBe(null)
    expect(host.textContent).not.toContain('Guest mode')
  })
  it('a live Google session silences it too', async () => {
    mocks.fbUser = { uid: 'u2', username: '', email: 'alex@gmail.com', displayName: 'Alex', provider: 'google.com', providers: ['google.com'] }
    await render()
    expect(host.querySelector('.conn-bar')).toBe(null)
  })
  it('no session: the guest line renders exactly as before', async () => {
    mocks.fbUser = null
    await render()
    const bar = host.querySelector('.conn-bar')
    expect(bar).toBeTruthy()
    expect(bar.textContent).toContain('Guest mode: your data lives only in this browser.')
  })
})
