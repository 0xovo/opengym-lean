// @vitest-environment happy-dom
// F3 sync-layer smalls: (1) a failed push is owed and retried on 'online' (plus one
// backoff), a failed initial load leaves wake triggers armed so attach re-runs, and a
// snapshot error is logged and marked for a wake re-check; (2) sign-out flushes a push
// still inside its debounce window instead of discarding it; (3) the cached passkey
// username is scoped to the uid. Same in-memory fake Firestore as
// firestore-sync.active-backup.test.js: no Firebase SDK, no network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  docs: new Map(), authCb: null, commits: 0, batchSizes: [],
  failCommits: 0, // next N batch commits throw
  failReads: false, // getDoc/getDocs throw (initial load cannot complete)
  getDocCalls: 0,
  snapErrs: [], // the error callbacks handed to onSnapshot, per registration
}))

vi.mock('firebase/app', () => ({ initializeApp: () => ({}) }))
vi.mock('firebase/auth', () => ({
  getAuth: () => ({}),
  setPersistence: async () => {},
  browserLocalPersistence: {},
  onAuthStateChanged: (auth, cb) => { h.authCb = cb; return () => {} },
  getRedirectResult: async () => null,
}))
vi.mock('firebase/firestore', () => {
  const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)))
  const ref = path => ({ path })
  return {
    initializeFirestore: () => ({}),
    getFirestore: () => ({}),
    persistentLocalCache: () => ({}),
    persistentMultipleTabManager: () => ({}),
    doc: (a, ...seg) => ref([a?.path, ...seg].filter(x => x != null && x !== '').join('/')),
    collection: (db, ...seg) => ref(seg.join('/')),
    serverTimestamp: () => 424242,
    getDoc: async r => {
      h.getDocCalls++
      if (h.failReads) throw new Error('read failed')
      return { exists: () => h.docs.has(r.path), data: () => clone(h.docs.get(r.path)) }
    },
    getDocs: async c => {
      if (h.failReads) throw new Error('read failed')
      return {
        forEach(cb) {
          for (const [p, v] of h.docs) {
            if (!p.startsWith(c.path + '/')) continue
            const id = p.slice(c.path.length + 1)
            if (id.includes('/')) continue
            cb({ id, data: () => clone(v) })
          }
        },
      }
    },
    writeBatch: () => {
      const ops = []
      return {
        set: (r, v) => ops.push(['set', r.path, clone(v)]),
        delete: r => ops.push(['del', r.path]),
        commit: async () => {
          if (h.failCommits > 0) { h.failCommits--; throw new Error('commit failed') }
          if (ops.length > 500) throw new Error('batch over 500 operations')
          h.commits++
          h.batchSizes.push(ops.length)
          for (const [op, p, v] of ops) { if (op === 'set') h.docs.set(p, v); else h.docs.delete(p) }
        },
      }
    },
    onSnapshot: (r, cb, err) => { h.snapErrs.push(err); return () => {} },
  }
})
vi.mock('./firebase-config.js', () => ({ firebaseConfig: { apiKey: 'x' }, firebaseEnabled: true }))
vi.mock('./personal-seed.js', () => ({ applyPersonalSeedIfOwner: async () => {} }))
vi.mock('./push.js', () => ({
  deviceId: () => {
    let id = localStorage.getItem('gym_device')
    if (!id) { id = 'dev_brandnew789'; localStorage.setItem('gym_device', id) }
    return id
  },
}))

const clone = v => JSON.parse(JSON.stringify(v))
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms))
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await tick(5) }

const baseS = (over = {}) => ({
  unit: 'kg', week: {}, dayPlan: {}, exWeights: {}, workouts: [], routines: [],
  customEx: [], bodyweight: [], measurements: [], active: null, ...over,
})

function fakeStore(S) {
  const listeners = new Set()
  const state = {
    S, offers: [],
    replaceState(next) { state.S = next; for (const fn of [...listeners]) fn() },
    offerActiveBackup(b) { state.offers.push(b ? clone(b) : null); state.pendingActive = b ? clone(b) : null },
  }
  return {
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    setS(next) { state.S = next; for (const fn of [...listeners]) fn() },
    state,
  }
}

let store, mod
async function signIn(S, uid = 'u1') {
  vi.resetModules()
  h.docs = new Map(h.docs)
  mod = await import('./firestore-sync.js')
  store = fakeStore(S)
  mod.startFirestoreSync(store)
  await flush()
  h.authCb({ uid, email: '', displayName: '', providerData: [] })
  await flush(30)
  return store
}

beforeEach(() => {
  localStorage.clear()
  h.docs = new Map(); h.commits = 0; h.batchSizes = []; h.authCb = null
  h.failCommits = 0; h.failReads = false; h.getDocCalls = 0; h.snapErrs = []
})
afterEach(() => { localStorage.clear(); vi.restoreAllMocks() })

describe('firestore-sync retry triggers (F3)', { timeout: 30000 }, () => {
  it('a failed debounced push is owed and lands when the window comes back online', async () => {
    await signIn(baseS())
    h.failCommits = 1 // the debounced push's commit throws
    store.setS(baseS({ routines: [{ id: 'r-fail', name: 'Retry Day' }] }))
    await tick(1000) // the ~800 ms debounce fires, the push fails, sync would once have died here
    expect(h.docs.has('users/u1/routines/r-fail')).toBe(false)
    window.dispatchEvent(new Event('online'))
    await flush(20)
    expect(h.docs.get('users/u1/routines/r-fail')).toMatchObject({ name: 'Retry Day' })
  }, 30000) // first test in the file carries the cold module import on a loaded machine

  it('an initial-load failure is re-run on online: attach completes and a later edit pushes', async () => {
    h.failReads = true
    await signIn(baseS({ routines: [{ id: 'r-revive', name: 'Back Again' }] }))
    // The load threw before listeners/subscription were installed: nothing uploaded.
    expect(h.docs.has('users/u1')).toBe(false)
    h.failReads = false
    window.dispatchEvent(new Event('online'))
    await flush(40)
    expect(h.docs.get('users/u1/routines/r-revive')).toMatchObject({ name: 'Back Again' })
    // The re-run attach installed the store subscription: a later edit pushes normally.
    store.setS(baseS({ routines: [{ id: 'r-revive', name: 'Back Again' }, { id: 'r-after', name: 'After' }] }))
    await tick(1000)
    expect(h.docs.get('users/u1/routines/r-after')).toMatchObject({ name: 'After' })
  }, 20000)

  it('a snapshot error is logged (not silent) and the next online event re-checks by re-attaching', async () => {
    await signIn(baseS())
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errCb = h.snapErrs.at(-1)
    expect(typeof errCb).toBe('function')
    errCb(new Error('listener died'))
    expect(warn.mock.calls.some(c => String(c[0]).includes('snapshot'))).toBe(true)
    warn.mockRestore()
    h.getDocCalls = 0
    window.dispatchEvent(new Event('online'))
    await flush(40)
    expect(h.getDocCalls).toBeGreaterThan(0) // a fresh attach re-read the account
  }, 20000)
})

describe('firestore-sync sign-out flush (F3)', { timeout: 30000 }, () => {
  it('sign-out within the debounce window still flushes the pending edit', async () => {
    await signIn(baseS())
    store.setS(baseS({ routines: [{ id: 'r-bye', name: 'Last Seconds' }] }))
    // Sign out NOW, well inside the ~800 ms debounce: detach used to clear the timer
    // and silently discard this edit.
    h.authCb(null)
    await flush(20)
    expect(h.docs.get('users/u1/routines/r-bye')).toMatchObject({ name: 'Last Seconds' })
    // The cleared debounce does not fire a second, resurrecting push afterwards.
    const commitsAfterFlush = h.commits
    await tick(1000)
    expect(h.commits).toBe(commitsAfterFlush)
  }, 20000)
})

describe('firestore-sync username cache scoping (F3)', { timeout: 30000 }, () => {
  it('a name cached for uid A is not applied to uid B; uid A still gets its name', async () => {
    // The scoped key the module writes (gym_fb_username:<uid>), plus the legacy
    // device-global key a pre-fix build may have left behind: neither may leak to B.
    localStorage.setItem('gym_fb_username:uA', 'AliceA')
    localStorage.setItem('gym_fb_username', 'AliceA')
    await signIn(baseS(), 'uB')
    expect(mod.currentFbUser()?.uid).toBe('uB')
    expect(mod.currentFbUser()?.username).toBe('')
    h.authCb({ uid: 'uA', email: '', displayName: '', providerData: [] })
    await flush(30)
    expect(mod.currentFbUser()?.uid).toBe('uA')
    expect(mod.currentFbUser()?.username).toBe('AliceA')
  }, 20000)
})
