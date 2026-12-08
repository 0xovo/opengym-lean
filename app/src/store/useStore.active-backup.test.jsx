// @vitest-environment happy-dom
// Mid-workout autosave (F1), store side: a cloud backup of a running workout that this
// device cannot prove is its own is held as `pendingActive` — outside S, so it never
// enters sync, a merge, the saved copy, or history — until the user resumes it through
// the store, the way Home's resume row does. Resuming makes it this device's live
// session; nothing ever overwrites a session already running.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api.js', () => ({ api: async () => { throw new Error('offline') }, setRemoteAuth: () => {} }))
vi.mock('./useUI.js', () => ({ useUI: { getState: () => ({ toast: () => {}, stopRest: () => {}, abandonWork: () => {} }) } }))

const clone = v => JSON.parse(JSON.stringify(v))
const session = {
  id: 'run-foreign', name: 'Push', start: 1234, cur: 0,
  entries: [{ id: '0025', sets: [{ w: 60, r: 5, done: true }] }],
}
const offer = { active: clone(session), deviceId: 'dev_other456', unit: 'kg', updatedAt: 100 }

let useStore, DEF
// A fresh import of the store per test (the tab tests' pattern); the generous hook
// timeout is for cold module transforms on a loaded machine, not for the work itself.
beforeEach(async () => {
  localStorage.clear()
  vi.resetModules()
  const m = await import('./useStore.js')
  useStore = m.useStore; DEF = m.DEF
  useStore.setState({ user: null, ready: true, pendingActive: null, S: { ...clone(DEF), workouts: [], routines: [] } })
}, 60000)
afterEach(() => { localStorage.clear() })

describe('pendingActive: the offered cloud backup of a running workout', () => {
  it('an offer is held outside S: the saved copy and history never see it', () => {
    useStore.getState().offerActiveBackup(clone(offer))
    expect(useStore.getState().pendingActive?.active).toEqual(session)
    expect(useStore.getState().S.active).toBeNull()
    expect(useStore.getState().S.workouts).toEqual([])
    const saved = JSON.parse(localStorage.getItem('gym_state_v1') || '{}')
    expect(JSON.stringify(saved)).not.toContain('run-foreign')
  })

  it('resuming makes it the live session and clears the offer', () => {
    useStore.getState().offerActiveBackup(clone(offer))
    expect(useStore.getState().resumePendingActive()).toBe(true)
    expect(useStore.getState().S.active).toEqual(session)
    expect(useStore.getState().pendingActive).toBeNull()
    // It is a live session now, not a finished one: history is still empty.
    expect(useStore.getState().S.workouts).toEqual([])
  })

  it('an offer never displaces a session already running, and resume refuses too', () => {
    const live = { ...clone(session), id: 'run-live' }
    useStore.setState(s => ({ S: { ...s.S, active: live } }))
    useStore.getState().offerActiveBackup(clone(offer))
    expect(useStore.getState().pendingActive).toBeNull()
    expect(useStore.getState().S.active).toEqual(live)
    useStore.setState({ pendingActive: clone(offer) })
    expect(useStore.getState().resumePendingActive()).toBe(false)
    expect(useStore.getState().S.active).toEqual(live)
    expect(useStore.getState().pendingActive).toBeNull()
  })

  it('dismissing clears the offer and starts nothing', () => {
    useStore.getState().offerActiveBackup(clone(offer))
    useStore.getState().dismissPendingActive()
    expect(useStore.getState().pendingActive).toBeNull()
    expect(useStore.getState().S.active).toBeNull()
  })

  it('clearing with null (sign-out, backup gone) drops the offer', () => {
    useStore.getState().offerActiveBackup(clone(offer))
    useStore.getState().offerActiveBackup(null)
    expect(useStore.getState().pendingActive).toBeNull()
    expect(useStore.getState().S.active).toBeNull()
  })

  it('a stale offer for the same device does not replace a newer one', () => {
    useStore.getState().offerActiveBackup(clone(offer))
    useStore.getState().offerActiveBackup({ ...clone(offer), updatedAt: 50, active: { ...clone(session), name: 'Old' } })
    expect(useStore.getState().pendingActive.active.name).toBe('Push')
    useStore.getState().offerActiveBackup({ ...clone(offer), updatedAt: 200, active: { ...clone(session), name: 'Newer' } })
    expect(useStore.getState().pendingActive.active.name).toBe('Newer')
  })
})
