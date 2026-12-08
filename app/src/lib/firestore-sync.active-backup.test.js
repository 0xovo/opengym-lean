// @vitest-environment happy-dom
// Mid-workout autosave (F1) at the sync level: the debounced Firestore push backs the
// running workout up in users/{uid}/activeBackup/{deviceId}; a fresh start with an
// empty local copy gets it back — live when it is provably this device's, offered
// (never auto-started) when it is not; finishing or discarding clears the backup.
// The Firestore layer is stubbed in memory, the way firestore-model's pure tests stub
// nothing and store tests stub the server: no Firebase SDK, no network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ docs: new Map(), authCb: null, commits: 0, batchSizes: [] }))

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
    getDoc: async r => ({ exists: () => h.docs.has(r.path), data: () => clone(h.docs.get(r.path)) }),
    getDocs: async c => ({
      forEach(cb) {
        for (const [p, v] of h.docs) {
          if (!p.startsWith(c.path + '/')) continue
          const id = p.slice(c.path.length + 1)
          if (id.includes('/')) continue
          cb({ id, data: () => clone(v) })
        }
      },
    }),
    writeBatch: () => {
      const ops = []
      return {
        set: (r, v) => ops.push(['set', r.path, clone(v)]),
        delete: r => ops.push(['del', r.path]),
        commit: async () => {
          if (ops.length > 500) throw new Error('batch over 500 operations') // Firestore rejects it whole
          h.commits++
          h.batchSizes.push(ops.length)
          for (const [op, p, v] of ops) { if (op === 'set') h.docs.set(p, v); else h.docs.delete(p) }
        },
      }
    },
    onSnapshot: () => () => {},
  }
})
vi.mock('./firebase-config.js', () => ({ firebaseConfig: { apiKey: 'x' }, firebaseEnabled: true }))
vi.mock('./personal-seed.js', () => ({ applyPersonalSeedIfOwner: async () => {} }))
// The device id lib/push.js persists (`gym_device`): a fresh container has none, so one
// is minted — which is exactly why a wiped device cannot prove an old backup is its own.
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

const session = {
  id: 'run1', name: 'Push', start: 1234, cur: 0,
  entries: [{ id: '0025', sets: [{ w: 60, r: 5, done: true }, { w: 60, r: 5, done: false }] }],
}
const baseS = (over = {}) => ({
  unit: 'kg', week: {}, dayPlan: {}, exWeights: {}, workouts: [], routines: [],
  customEx: [], bodyweight: [], measurements: [], active: null, ...over,
})
const backupPath = id => `users/u1/activeBackup/${encodeURIComponent(id)}`

// A minimal store in the shape firestore-sync uses: getState().S / replaceState /
// offerActiveBackup, and subscribe for the debounced push.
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

let store
async function signIn(S) {
  vi.resetModules()
  h.docs = new Map(h.docs) // keep seeds set before the import
  const m = await import('./firestore-sync.js')
  store = fakeStore(S)
  m.startFirestoreSync(store)
  await flush()
  h.authCb({ uid: 'u1', email: '', displayName: '', providerData: [] })
  await flush(30)
  return store
}

beforeEach(() => { localStorage.clear(); h.docs = new Map(); h.commits = 0; h.batchSizes = []; h.authCb = null })
afterEach(() => { localStorage.clear() })

describe('firestore-sync active backup', { timeout: 30000 }, () => {
  it('backs the running workout up through the normal push, outside the merged state', async () => {
    localStorage.setItem('gym_device', 'dev_mine123')
    await signIn(baseS({ active: clone(session), routines: [{ id: 'r1', name: 'Day 1' }] }))
    const doc = h.docs.get(backupPath('dev_mine123'))
    expect(doc).toBeTruthy()
    expect(doc.deviceId).toBe('dev_mine123')
    expect(doc.active).toEqual(session) // the payload IS the session, sets and all
    // …and it is not in the meta doc or any synced list: history stays finished-only.
    expect(h.docs.get('users/u1').active).toBeUndefined()
    expect(h.docs.get('users/u1').workouts).toBeUndefined()
    expect([...h.docs.keys()].filter(p => p.includes('/workouts/'))).toEqual([])
  })

  it('fresh start, empty local copy, own device id intact: the session comes back live', async () => {
    localStorage.setItem('gym_device', 'dev_mine123')
    h.docs.set('users/u1', { unit: 'kg', week: {}, dayPlan: {}, exWeights: {} })
    h.docs.set(backupPath('dev_mine123'), { active: clone(session), deviceId: 'dev_mine123', unit: 'kg', updatedAt: 100 })
    await signIn(baseS())
    expect(store.state.S.active).toEqual(session)
    expect(store.state.offers.filter(Boolean)).toEqual([]) // restored, not offered
  })

  it('fresh start, device id lost with the container: offered, never auto-started', async () => {
    // gym_device absent: sign-in mints a new one, so the backup cannot be proven ours.
    h.docs.set('users/u1', { unit: 'kg', week: {}, dayPlan: {}, exWeights: {} })
    h.docs.set(backupPath('dev_oldphone1'), { active: clone(session), deviceId: 'dev_oldphone1', unit: 'kg', updatedAt: 100 })
    await signIn(baseS())
    expect(store.state.S.active).toBeNull()
    const offer = store.state.offers.filter(Boolean).at(-1)
    expect(offer?.active).toEqual(session)
    expect(offer?.deviceId).toBe('dev_oldphone1')
    // The foreign doc is left exactly as it was: not adopted, not deleted, not copied
    // under this device's id.
    expect(h.docs.get(backupPath('dev_oldphone1'))?.active).toEqual(session)
    expect(h.docs.has(backupPath('dev_brandnew789'))).toBe(false)
  })

  it("another device's backup is offered, not started, even with no local session", async () => {
    localStorage.setItem('gym_device', 'dev_mine123')
    h.docs.set('users/u1', { unit: 'kg', week: {}, dayPlan: {}, exWeights: {} })
    h.docs.set(backupPath('dev_other456'), { active: clone(session), deviceId: 'dev_other456', unit: 'kg', updatedAt: 100 })
    await signIn(baseS())
    expect(store.state.S.active).toBeNull()
    expect(store.state.offers.filter(Boolean).at(-1)?.active).toEqual(session)
  })

  it('a session already running locally wins, and the backup converges on it', async () => {
    localStorage.setItem('gym_device', 'dev_mine123')
    const live = { ...clone(session), id: 'run-live' }
    h.docs.set('users/u1', { unit: 'kg', week: {}, dayPlan: {}, exWeights: {} })
    h.docs.set(backupPath('dev_mine123'), { active: clone(session), deviceId: 'dev_mine123', unit: 'kg', updatedAt: 100 })
    await signIn(baseS({ active: live }))
    expect(store.state.S.active).toEqual(live)
    expect(store.state.offers.filter(Boolean)).toEqual([])
    expect(h.docs.get(backupPath('dev_mine123'))?.active).toEqual(live)
  })

  it('finishing the workout clears the backup in the same debounced push; it does not resurrect', async () => {
    localStorage.setItem('gym_device', 'dev_mine123')
    await signIn(baseS({ active: clone(session) }))
    expect(h.docs.has(backupPath('dev_mine123'))).toBe(true)
    // Finish, the way the finish path leaves the state: session gone, workout in history.
    store.setS(baseS({ workouts: [{ id: 'w-done', d: '2026-11-04', entries: session.entries }] }))
    await tick(1000) // the ~800 ms push debounce
    expect(h.docs.has(backupPath('dev_mine123'))).toBe(false)
    expect([...h.docs.keys()].filter(p => p.includes('/workouts/'))).toEqual(['users/u1/workouts/w-done'])
    // A later unrelated change does not bring the backup back.
    store.setS(baseS({ workouts: [{ id: 'w-done', d: '2026-11-04', entries: session.entries }], restSec: 45 }))
    await tick(1000)
    expect(h.docs.has(backupPath('dev_mine123'))).toBe(false)
  }, 20000)

  it('discarding the workout (active → null, nothing in history) clears the backup too', async () => {
    localStorage.setItem('gym_device', 'dev_mine123')
    await signIn(baseS({ active: clone(session) }))
    expect(h.docs.has(backupPath('dev_mine123'))).toBe(true)
    store.setS(baseS())
    await tick(1000)
    expect(h.docs.has(backupPath('dev_mine123'))).toBe(false)
    expect([...h.docs.keys()].filter(p => p.includes('/workouts/'))).toEqual([])
  }, 20000)

  it('every change to the running workout reaches the backup through the debounced push', async () => {
    localStorage.setItem('gym_device', 'dev_mine123')
    await signIn(baseS({ active: clone(session) }))
    const progressed = clone(session)
    progressed.entries[0].sets[1].done = true
    store.setS(baseS({ active: progressed }))
    await tick(1000)
    expect(h.docs.get(backupPath('dev_mine123'))?.active.entries[0].sets[1].done).toBe(true)
  }, 20000)

  it('a first upload larger than one Firestore batch lands in chunks (hunter A3)', async () => {
    localStorage.setItem('gym_device', 'dev_mine123')
    const many = Array.from({ length: 450 }, (_, i) => ({ id: 'w' + i, d: '2026-10-01', entries: [] }))
    await signIn(baseS({ workouts: many }))
    const written = [...h.docs.keys()].filter(p => p.includes('/workouts/'))
    expect(written).toHaveLength(450)
    expect(h.batchSizes.length).toBeGreaterThan(1)
    expect(Math.max(...h.batchSizes)).toBeLessThanOrEqual(400)
  })
})
