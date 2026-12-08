// @vitest-environment happy-dom

/* A6: in Firebase mode the store user stays null under a live session, so the
   server import check could never run — and a backup import's replace deleted
   cloud workouts the backup lacked, unnamed, through the sync layer's push.
   The guard reads the session and the cloud copy from the sync layer instead:
   the check names what a replace would delete, "Merge them in" unions instead
   of replacing, and a cloud copy not yet in view refuses the import outright. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fb = vi.hoisted(() => ({ user: null, cloud: null }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(async () => ({})), setRemoteAuth: vi.fn() }))
vi.mock('./useUI.js', () => ({ useUI: { getState: () => ({ toast: vi.fn() }) } }))
vi.mock('../lib/firebase-config.js', () => ({
  FIREBASE_MODE: true, firebaseEnabled: true, INSTANCE_DEFAULT_LANG: 'ar',
  firebaseConfig: { apiKey: 'x', projectId: 'x', appId: 'x' },
}))
vi.mock('../lib/firestore-sync.js', () => ({
  currentFbUser: () => fb.user,
  fbCloudState: () => fb.cloud,
}))

import { DEF, useStore } from './useStore.js'

const clone = v => JSON.parse(JSON.stringify(v))
const ids = xs => (xs || []).map(x => x.id)
const workout = (id, d = '2026-09-20') => ({ id, d, start: 1, end: 2, entries: [] })
const BACKUP = { ...clone(DEF), _ts: 50, workouts: [workout('w1'), workout('w2')] }
const CLOUD = { ...clone(DEF), _ts: 300, workouts: [workout('w1'), workout('w2'), workout('elsewhere', '2026-09-26')] }

beforeEach(() => {
  localStorage.clear()
  fb.user = { uid: 'u1', username: 'Alex', email: '', displayName: '', provider: '', providers: [] }
  fb.cloud = { uid: 'u1', state: clone(CLOUD) }
  useStore.setState({ S: { ...clone(DEF), _ts: 200, workouts: [workout('w1')] }, user: null, ready: true })
})
afterEach(() => { localStorage.clear(); useStore.setState({ S: clone(DEF), user: null, ready: false }) })

describe('backup import in Firebase mode (A6)', () => {
  it('names the cloud workouts the backup lacks, from the sync layer\'s copy', async () => {
    const c = await useStore.getState().importConflict(BACKUP)
    expect(c).toMatchObject({ workouts: 1, fb: true })
    expect(c.state.workouts).toHaveLength(3)
  })

  it('"Merge them in" keeps the cloud workout the backup lacks — the push that follows has nothing to delete', async () => {
    const c = await useStore.getState().importConflict(BACKUP)
    useStore.getState().importBackup(BACKUP, { mergeWith: c })
    // The store's state is what the sync layer pushes: with 'elsewhere' still in
    // it, the diff against the cloud deletes nothing.
    expect(ids(useStore.getState().S.workouts).sort()).toEqual(['elsewhere', 'w1', 'w2'])
  })

  it('counts this device\'s workouts the cloud has not received, and the merge keeps them too', async () => {
    useStore.setState(s => ({ S: { ...s.S, workouts: [workout('w1'), workout('unsent', '2026-09-27')] } }))
    const c = await useStore.getState().importConflict(BACKUP)
    expect(c).toMatchObject({ workouts: 2, local: true, fb: true })
    useStore.getState().importBackup(BACKUP, { mergeWith: c })
    expect(ids(useStore.getState().S.workouts).sort()).toEqual(['elsewhere', 'unsent', 'w1', 'w2'])
  })

  it('nothing to say when the backup already holds everything the cloud does', async () => {
    fb.cloud = { uid: 'u1', state: clone(BACKUP) }
    expect(await useStore.getState().importConflict(BACKUP)).toBeNull()
  })

  it('refuses (blocked) while the cloud copy is not in view yet, instead of guessing it empty', async () => {
    fb.cloud = null
    expect(await useStore.getState().importConflict(BACKUP)).toEqual({ blocked: true })
  })

  it('signed out, there is no cloud to protect: the check stays silent as it always has', async () => {
    fb.user = null
    expect(await useStore.getState().importConflict(BACKUP)).toBeNull()
  })
})
