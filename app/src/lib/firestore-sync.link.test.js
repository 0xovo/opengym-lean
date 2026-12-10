// @vitest-environment happy-dom
// Google LINKING (Settings → Sign-in methods): the return leg. The bug this
// file pins: in the iOS home-screen app the redirect round trip loses the
// completion — getRedirectResult comes back null, no error — and the app
// once answered that with silence and a card stuck on Not linked. Here the
// Firebase Auth module is faked with a configurable redirect result, so each
// return shape (landed credential, dropped result, redirect error) and each
// link transport decision (standalone popup, mobile redirect) is exercised
// against the real firestore-sync.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  authObj: { currentUser: null },
  authCb: null,
  redirectResult: null, // a UserCredential shape, null, or { throw: err }
  linkWithPopup: vi.fn(async () => {}),
  linkWithRedirect: vi.fn(async () => {}),
}))

vi.mock('firebase/app', () => ({ initializeApp: () => ({}) }))
vi.mock('firebase/auth', () => ({
  getAuth: () => h.authObj,
  setPersistence: async () => {},
  browserLocalPersistence: {},
  onAuthStateChanged: (auth, cb) => { h.authCb = cb; return () => {} },
  getRedirectResult: async () => {
    if (h.redirectResult && h.redirectResult.throw) throw h.redirectResult.throw
    return h.redirectResult
  },
  GoogleAuthProvider: class {},
  linkWithPopup: (...a) => h.linkWithPopup(...a),
  linkWithRedirect: (...a) => h.linkWithRedirect(...a),
}))
vi.mock('firebase/firestore', () => ({
  initializeFirestore: () => ({}),
  getFirestore: () => ({}),
  persistentLocalCache: () => ({}),
  persistentMultipleTabManager: () => ({}),
  doc: (db, ...seg) => ({ path: seg.join('/') }),
  collection: (db, ...seg) => ({ path: seg.join('/') }),
  serverTimestamp: () => 1,
  getDoc: async () => ({ exists: () => false, data: () => undefined }),
  getDocs: async () => ({ forEach: () => {} }),
  writeBatch: () => ({ set() {}, delete() {}, commit: async () => {} }),
  onSnapshot: () => () => {},
}))
vi.mock('./firebase-config.js', () => ({ firebaseConfig: { apiKey: 'x' }, firebaseEnabled: true }))
vi.mock('./personal-seed.js', () => ({ applyPersonalSeedIfOwner: async () => {} }))
vi.mock('./push.js', () => ({ deviceId: () => 'dev_linktest' }))

const tick = (ms = 20) => new Promise(r => setTimeout(r, ms))
const flush = async (n = 14) => { for (let i = 0; i < n; i++) await tick(5) }

const baseS = (over = {}) => ({
  unit: 'kg', week: {}, dayPlan: {}, exWeights: {}, workouts: [], routines: [],
  customEx: [], bodyweight: [], measurements: [], active: null, ...over,
})

function fakeStore(S) {
  const listeners = new Set()
  const state = {
    S,
    replaceState(next) { state.S = next; for (const fn of [...listeners]) fn() },
    offerActiveBackup() {},
  }
  return {
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
}

const REAL_UA = window.navigator.userAgent
const stubMatchMedia = standalone => {
  window.matchMedia = q => ({
    matches: standalone && /standalone/.test(q), media: q,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })
}
const stubUA = ua => Object.defineProperty(window.navigator, 'userAgent', { value: ua, configurable: true })

let mod
const load = async () => { vi.resetModules(); mod = await import('./firestore-sync.js'); return mod }

async function boot() {
  await load()
  mod.startFirestoreSync(fakeStore(baseS()))
  await flush()
}

const passkeyUser = extra => ({
  uid: 'u1', email: '', displayName: '', providerData: [], reload: async () => {}, ...extra,
})

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  h.authObj.currentUser = null
  h.authCb = null
  h.redirectResult = null
  h.linkWithPopup.mockReset().mockImplementation(async () => {})
  h.linkWithRedirect.mockReset().mockImplementation(async () => {})
  stubMatchMedia(false)
  stubUA(REAL_UA)
})
afterEach(() => { localStorage.clear(); sessionStorage.clear(); vi.restoreAllMocks() })

describe('fbLinkGoogle transport', () => {
  it('in a standalone display the link goes through the popup, and stale marks are buried', async () => {
    stubMatchMedia(true)
    localStorage.setItem('gym_fb_link_pending', '1')
    sessionStorage.setItem('gym_fb_link_redirect', '1')
    await load()
    h.authObj.currentUser = passkeyUser()
    const out = await mod.fbLinkGoogle()
    expect(out).toEqual({ redirect: false, popup: true })
    expect(h.linkWithPopup).toHaveBeenCalledTimes(1)
    expect(h.linkWithRedirect).not.toHaveBeenCalled()
    expect(localStorage.getItem('gym_fb_link_pending')).toBeNull()
    expect(sessionStorage.getItem('gym_fb_link_redirect')).toBeNull()
  })

  it('a redirect attempt that throws before navigating clears the marks it just set', async () => {
    stubUA('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15')
    const err = Object.assign(new Error('Firebase: Error (auth/requires-recent-login).'), { code: 'auth/requires-recent-login' })
    h.linkWithRedirect.mockImplementation(async () => { throw err })
    await load()
    h.authObj.currentUser = passkeyUser()
    await expect(mod.fbLinkGoogle()).rejects.toMatchObject({ code: 'auth/requires-recent-login' })
    expect(localStorage.getItem('gym_fb_link_pending')).toBeNull()
    expect(sessionStorage.getItem('gym_fb_link_redirect')).toBeNull()
  })
})

describe('the redirect return', { timeout: 30000 }, () => {
  it('a landed credential plus a reload prove the link despite a stale first snapshot', async () => {
    localStorage.setItem('gym_fb_link_pending', '1')
    h.redirectResult = { operationType: 'link', user: { providerData: [{ providerId: 'google.com' }] } }
    await boot()
    const user = passkeyUser({ reload: async () => { user.providerData = [{ providerId: 'google.com' }] } })
    h.authObj.currentUser = user
    h.authCb(user)
    await flush(30)
    await expect(mod.fbLinkOutcome()).resolves.toEqual({ ok: true })
    expect(localStorage.getItem('gym_fb_link_pending')).toBeNull()
  })

  it('the reload alone can prove the link (no credential evidence at all)', async () => {
    localStorage.setItem('gym_fb_link_pending', '1')
    h.redirectResult = { operationType: '', user: { providerData: [] } }
    await boot()
    const user = passkeyUser({ reload: async () => { user.providerData = [{ providerId: 'google.com' }] } })
    h.authObj.currentUser = user
    h.authCb(user)
    await flush(30)
    await expect(mod.fbLinkOutcome()).resolves.toEqual({ ok: true })
  })

  it('a mark left by a different account says nothing to this one, and is cleaned up', async () => {
    localStorage.setItem('gym_fb_link_pending', JSON.stringify({ uid: 'someone-else', at: 1 }))
    h.redirectResult = null
    await boot()
    const user = passkeyUser()
    h.authObj.currentUser = user
    h.authCb(user)
    await flush(30)
    await expect(mod.fbLinkOutcome()).resolves.toBeNull()
    expect(localStorage.getItem('gym_fb_link_pending')).toBeNull()
  })

  it('a newer attempt starting mid-reconciliation keeps its own mark', async () => {
    localStorage.setItem('gym_fb_link_pending', JSON.stringify({ uid: 'u1', at: 1 }))
    h.redirectResult = null
    await boot()
    const user = passkeyUser({
      reload: async () => { localStorage.setItem('gym_fb_link_pending', JSON.stringify({ uid: 'u1', at: 2 })) },
    })
    h.authObj.currentUser = user
    h.authCb(user)
    await flush(30)
    await expect(mod.fbLinkOutcome()).resolves.toMatchObject({ error: true, code: 'auth/link-not-completed' })
    expect(JSON.parse(localStorage.getItem('gym_fb_link_pending'))).toEqual({ uid: 'u1', at: 2 })
  })

  it('a dropped redirect result is the did-not-finish outcome, and the marks clear', async () => {
    localStorage.setItem('gym_fb_link_pending', '1')
    h.redirectResult = null
    await boot()
    const user = passkeyUser()
    h.authObj.currentUser = user
    h.authCb(user)
    await flush(30)
    await expect(mod.fbLinkOutcome()).resolves.toEqual({
      error: true, code: 'auth/link-not-completed', message: 'The Google link did not finish. Try again.',
    })
    expect(localStorage.getItem('gym_fb_link_pending')).toBeNull()
  })

  it('a redirect error keeps its own code (credential already in use stays its own case)', async () => {
    localStorage.setItem('gym_fb_link_pending', '1')
    const err = Object.assign(new Error('Firebase: Error (auth/credential-already-in-use).'), { code: 'auth/credential-already-in-use' })
    h.redirectResult = { throw: err }
    await boot()
    const user = passkeyUser()
    h.authObj.currentUser = user
    h.authCb(user)
    await flush(30)
    await expect(mod.fbLinkOutcome()).resolves.toEqual({
      error: true, code: 'auth/credential-already-in-use', message: err.message,
    })
    expect(localStorage.getItem('gym_fb_link_pending')).toBeNull()
  })
})

describe('fbSignInOutcome', { timeout: 30000 }, () => {
  const redirectError = () => Object.assign(
    new Error('Firebase: Error (auth/credential-already-in-use).'),
    { code: 'auth/credential-already-in-use' },
  )

  it('a foreign link mark does not suppress a genuine sign-in error, asked before reconciliation', async () => {
    localStorage.setItem('gym_fb_link_pending', JSON.stringify({ uid: 'someone-else', at: Date.now() }))
    h.redirectResult = { throw: redirectError() }
    await boot()
    const pending = mod.fbSignInOutcome() // asked while the mark still stands
    h.authCb(null) // signed out: the mark is not this return's claim
    await flush(30)
    await expect(pending).resolves.toMatchObject({ error: true, code: 'auth/credential-already-in-use' })
    await expect(mod.fbSignInOutcome()).resolves.toBeNull() // handed out once
    await expect(mod.fbLinkOutcome()).resolves.toBeNull()
  })

  it('stale ownerless marks with nobody signed in do not suppress a sign-in error', async () => {
    localStorage.setItem('gym_fb_link_pending', '1')
    sessionStorage.setItem('gym_fb_link_redirect', '1')
    h.redirectResult = { throw: redirectError() }
    await boot()
    h.authCb(null)
    await flush(30)
    await expect(mod.fbSignInOutcome()).resolves.toMatchObject({ error: true, code: 'auth/credential-already-in-use' })
    await expect(mod.fbLinkOutcome()).resolves.toBeNull()
  })

  it('a real link return error is the link card outcome only, never the login screen one', async () => {
    localStorage.setItem('gym_fb_link_pending', JSON.stringify({ uid: 'u1', at: Date.now() }))
    h.redirectResult = { throw: redirectError() }
    await boot()
    const user = passkeyUser()
    h.authObj.currentUser = user
    h.authCb(user)
    await flush(30) // reconciliation has claimed the return and cleared the mark
    expect(localStorage.getItem('gym_fb_link_pending')).toBeNull()
    await expect(mod.fbSignInOutcome()).resolves.toBeNull()
    await expect(mod.fbLinkOutcome()).resolves.toMatchObject({ error: true, code: 'auth/credential-already-in-use' })
  })

  it('no link mark: a failed sign-in redirect surfaces once', async () => {
    h.redirectResult = { throw: redirectError() }
    await boot()
    h.authCb(null)
    await flush(30)
    await expect(mod.fbSignInOutcome()).resolves.toMatchObject({ error: true, code: 'auth/credential-already-in-use' })
    await expect(mod.fbSignInOutcome()).resolves.toBeNull()
  })
})
