// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from './Settings.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

/* F3 fixes in Settings: the legacy server sign-in rows are server mode only (they call
   /api/register, /api/login and /api/device-link endpoints a Firebase deployment does not
   ship); the Reset everything dialog keys its wording on the live Firebase session, not on
   the store user (always null in Firebase mode, while the reset still wipes the synced account); the
   Admin dashboard rows are gone (no /admin route exists); and a mobile export whose write
   fails says so, while a dismissed share sheet stays silent. */
const mocks = vi.hoisted(() => {
  const state = { S: null, user: null, sync: null, config: null, FB: false, MOBILE: false, kept: [], fbUser: null }
  state.toast = vi.fn()
  state.confirmSheet = vi.fn()
  state.shareExport = vi.fn(async () => {})
  state.shareExportBlob = vi.fn(async () => {})
  state.list = { passkeys: [], password: false, lastWayIn: false }
  state.api = vi.fn(async path => path === '/api/account/passkeys' ? state.list : {})
  state.snapshot = () => ({
    S: state.S, user: state.user, sync: state.sync, config: state.config, coachLocal: null,
    update: vi.fn(), replaceState: vi.fn(), setUser: vi.fn(), pullState: vi.fn(), pushState: vi.fn(), resetDemo: vi.fn(),
    resetEverything: vi.fn(), importBackup: vi.fn(), importConflict: vi.fn(async () => null), setUnit: vi.fn(),
    syncNow: vi.fn(), unsyncedChanges: () => ({ owed: false, count: 0 }), keptChanges: async () => state.kept,
    disconnectServer: vi.fn(), signOut: vi.fn(), signOutAll: vi.fn(), adoptProfile: vi.fn(),
  })
  return state
})
vi.mock('../store/useStore.js', () => {
  const useStore = selector => selector ? selector(mocks.snapshot()) : mocks.snapshot()
  useStore.getState = mocks.snapshot
  return { useStore, DEF: { reminder: { time: '17:30' } }, hasData: () => false }
})
vi.mock('../store/useUI.js', () => {
  const snap = () => ({ toast: (...a) => mocks.toast(...a), openSheet: vi.fn() })
  const useUI = selector => selector ? selector(snap()) : snap()
  useUI.getState = snap
  return { useUI }
})
vi.mock('react-router-dom', () => ({
  useNavigate: () => () => {}, useParams: () => ({}), useLocation: () => ({ state: null }), Navigate: () => null,
}))
vi.mock('../lib/api.js', () => ({
  api: (...a) => mocks.api(...a), webauthnOK: () => true, passkeyLogin: vi.fn(), passkeyRegister: vi.fn(), IS_ANDROID: false,
  passkeyAssertion: vi.fn(), passwordLogin: vi.fn(), passwordRegister: vi.fn(), passwordResetRedeem: vi.fn(), createPasskey: vi.fn(),
}))
vi.mock('../lib/firebase-config.js', () => ({
  get FIREBASE_MODE() { return mocks.FB },
  get firebaseEnabled() { return mocks.FB },
  INSTANCE_DEFAULT_LANG: null,
  firebaseConfig: {},
}))
vi.mock('../components/FirebaseAccount.jsx', () => ({ default: () => null, FirebaseSignIn: () => null, useFb: () => ({ mod: null, auth: { user: null, ready: true } }), useFbAuth: () => ({ user: null, ready: true, backedUp: null }), sessionLabel: () => null }))
vi.mock('../components/SignInMethods.jsx', () => ({ default: () => null }))
vi.mock('../lib/firestore-sync.js', () => ({ currentFbUser: () => mocks.fbUser }))
vi.mock('../lib/push.js', () => ({ pushSupported: () => false, enablePush: vi.fn(), disablePush: vi.fn(), sendTestPush: vi.fn(), syncPushSubscription: vi.fn() }))
vi.mock('../lib/wakelock.js', () => ({ wakeLockSupported: () => false }))
vi.mock('../lib/mobile.js', () => ({
  get MOBILE() { return mocks.MOBILE },
  isAndroid: () => Promise.resolve(false),
  shareExport: (...a) => mocks.shareExport(...a), shareExportBlob: (...a) => mocks.shareExportBlob(...a), syncReminder: vi.fn(),
  shareDismissed: e => e?.name === 'AbortError' || e?.message === 'Share canceled',
}))
vi.mock('./MobileOnboarding.jsx', () => ({ ConnectSheet: () => null }))
vi.mock('../sheets.jsx', () => ({
  starterPlanSheet: vi.fn(), confirmSheet: (...a) => mocks.confirmSheet(...a), importFromApp: vi.fn(),
  importFromHevy: vi.fn(), equipmentProfileSheet: vi.fn(), plateInventorySheet: vi.fn(), dumbbellInventorySheet: vi.fn(),
  menuSheet: vi.fn(), askAddDeviceData: vi.fn(),
}))

globalThis.__APP_VERSION__ ??= 'test'

const mounted = []
function mount(el) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  act(() => root.render(el))
  return host
}
const settle = () => act(() => new Promise(r => setTimeout(r, 0)))
const titles = el => [...el.querySelectorAll('.lrow-t')].map(t => t.textContent)
const rowByTitle = (el, title) => [...el.querySelectorAll('.lrow')].find(r => r.querySelector('.lrow-t')?.textContent === title)

const LEGACY = ['Create passkey profile', 'Sign in with passkey', 'Use a code from your other device']
const FB_RESET = 'Deletes your plan, workouts, body weight, photos and videos from your synced account and on every device it syncs to. This cannot be undone.'
const SERVER_RESET = 'Deletes your plan, workouts, body weight, photos and videos from your profile on this server and on every signed-in device. This cannot be undone.'
const LOCAL_RESET = 'Deletes your plan, workouts, body weight, photos and videos on this device. This cannot be undone.'

beforeEach(() => {
  mocks.S = { unit: 'kg', restSec: 90, restPauseSec: 15, sound: false, effort: 'none', gifSize: 'full', workouts: [], routines: [], exWeights: {} }
  mocks.user = null
  mocks.sync = { status: 'ok', offline: false, pending: false, auth: false, lastError: null, lastSynced: Date.now(), server: 'https://gym.example.com' }
  mocks.config = null
  mocks.FB = false
  mocks.MOBILE = false
  mocks.fbUser = null
  for (const f of [mocks.toast, mocks.confirmSheet, mocks.shareExport, mocks.shareExportBlob, mocks.api]) f.mockClear()
  mocks.shareExport.mockImplementation(async () => {})
  mocks.shareExportBlob.mockImplementation(async () => {})
})
afterEach(() => { act(() => { mounted.splice(0).forEach(({ root, host }) => { root.unmount(); host.remove() }) }) })

const openResetDialog = async () => {
  const page = mount(<Settings page="data" />)
  await settle()
  act(() => rowByTitle(page, 'Reset everything').click())
  await settle() // the dialog waits on the live-session check
  expect(mocks.confirmSheet).toHaveBeenCalledTimes(1)
  return mocks.confirmSheet.mock.calls[0][0]
}

describe('F3: legacy server sign-in rows in Firebase mode', () => {
  it('Firebase mode: a guest gets none of the legacy server rows', async () => {
    mocks.FB = true
    const page = mount(<Settings page="account" />)
    await settle()
    for (const title of LEGACY) expect(titles(page)).not.toContain(title)
  })

  it('server mode: a guest still gets all three rows', async () => {
    mocks.FB = false
    const page = mount(<Settings page="account" />)
    await settle()
    for (const title of LEGACY) expect(titles(page)).toContain(title)
  })
})

describe('F3: reset wording keys on the live Firebase session', () => {
  it('Firebase session live: says the synced account is deleted on every device, even with no store user', async () => {
    mocks.FB = true
    mocks.fbUser = { uid: 'fb1' }
    mocks.user = null
    expect((await openResetDialog()).message).toBe(FB_RESET)
  })

  it('Firebase session live: the Firebase wording wins even when a store user exists', async () => {
    mocks.FB = true
    mocks.fbUser = { uid: 'fb1' }
    mocks.user = { id: 'u1', name: 'andi' }
    expect((await openResetDialog()).message).toBe(FB_RESET)
  })

  it('Firebase mode with no live session: local wording, not the synced-account one', async () => {
    // Pins live-session keying against mode-keying: a build in Firebase
    // mode with nobody signed in deletes nothing synced, and the dialog
    // must not claim it does. Mode-keying passes the two tests above and
    // fails this one.
    mocks.FB = true
    mocks.fbUser = null
    mocks.user = null
    expect((await openResetDialog()).message).toBe(LOCAL_RESET)
    mocks.confirmSheet.mockClear()
    mocks.user = { id: 'u1', name: 'andi' }
    expect((await openResetDialog()).message).toBe(SERVER_RESET)
  })

  it('server mode: signed in keeps the server wording, a guest keeps the local wording', async () => {
    mocks.user = { id: 'u1', name: 'andi' }
    expect((await openResetDialog()).message).toBe(SERVER_RESET)
    mocks.confirmSheet.mockClear()
    mocks.user = null
    expect((await openResetDialog()).message).toBe(LOCAL_RESET)
  })
})

describe('F3: no Admin dashboard row', () => {
  it('a signed-in admin in a browser gets no Admin dashboard row', async () => {
    mocks.user = { id: 'u1', name: 'andi', admin: true }
    const page = mount(<Settings page="account" />)
    await settle()
    expect(titles(page)).not.toContain('Admin dashboard')
  })

  it('a signed-in admin on a paired phone gets no Admin dashboard row either', async () => {
    mocks.MOBILE = true
    mocks.user = { id: 'u1', name: 'andi', admin: true }
    const page = mount(<Settings page="account" />)
    await settle()
    expect(titles(page)).not.toContain('Admin dashboard')
    expect(titles(page)).toContain('Account ID')
  })
})

describe('F3: mobile export failures', () => {
  const exportJSON = async () => {
    const page = mount(<Settings page="data" />)
    await settle()
    act(() => rowByTitle(page, 'Export backup (JSON)').click())
    await settle()
  }

  it('a real write failure surfaces an error toast', async () => {
    mocks.MOBILE = true
    mocks.shareExport.mockImplementation(async () => { throw new Error('Filesystem write failed') })
    await exportJSON()
    expect(mocks.toast).toHaveBeenCalledWith('Something went wrong')
    expect(mocks.toast).not.toHaveBeenCalledWith('Backup exported')
  })

  it('a dismissed share sheet stays silent', async () => {
    mocks.MOBILE = true
    mocks.shareExport.mockImplementation(async () => { throw new Error('Share canceled') })
    await exportJSON()
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  it('a successful export still says Backup exported', async () => {
    mocks.MOBILE = true
    await exportJSON()
    expect(mocks.toast).toHaveBeenCalledWith('Backup exported')
  })
})
