import { describe, it, expect } from 'vitest'
import {
  splitState, joinDocs, activeBackupDoc, activeBackupHash, resolveActiveBackup, ACTIVE_BACKUP_COLL,
} from './firestore-model.js'
import { mergeStates } from './sync-merge.js'

// Mid-workout autosave (F1): the running workout is backed up in a device-scoped side
// doc (users/{uid}/activeBackup/{deviceId}) so losing the app container no longer loses
// the session — without ever entering the merged state other devices sync.

const session = {
  id: 'run1', name: 'Push', start: 1234, cur: 0,
  entries: [{ id: '0025', sets: [{ w: 60, r: 5, done: true }, { w: 60, r: 5, done: false }] }],
}
const S = {
  unit: 'kg', week: {}, dayPlan: {}, exWeights: {},
  workouts: [{ id: 'w1', d: '2026-10-26', entries: [] }],
  routines: [{ id: 'r1', name: 'Day 1' }], customEx: [], bodyweight: [], measurements: [],
  active: session,
}

describe('activeBackupDoc', () => {
  it('holds the running session, its device and its unit', () => {
    const doc = activeBackupDoc(S, 'dev_mine123', 5000)
    expect(ACTIVE_BACKUP_COLL).toBe('activeBackup')
    expect(doc.deviceId).toBe('dev_mine123')
    expect(doc.unit).toBe('kg')
    expect(doc.updatedAt).toBe(5000)
    expect(doc.active).toEqual(session)
    expect(doc.active.entries[0].sets).toHaveLength(2)
  })

  it('is a detached copy, not the live session object', () => {
    const doc = activeBackupDoc(S, 'dev_mine123')
    doc.active.entries[0].sets[0].w = 999
    expect(session.entries[0].sets[0].w).toBe(60)
  })

  it('is null with no workout running, or no device id to scope it to', () => {
    expect(activeBackupDoc({ ...S, active: null }, 'dev_mine123')).toBeNull()
    expect(activeBackupDoc(S, null)).toBeNull()
    expect(activeBackupDoc(S, '')).toBeNull()
    expect(activeBackupDoc(null, 'dev_mine123')).toBeNull()
  })

  it('hash ignores the stamp alone but moves with the session', () => {
    const a = activeBackupDoc(S, 'dev_mine123', 1000)
    const b = activeBackupDoc(S, 'dev_mine123', 2000)
    expect(activeBackupHash(a)).toBe(activeBackupHash(b))
    const S2 = { ...S, active: { ...session, entries: [{ id: '0025', sets: [{ w: 62.5, r: 5, done: true }] }] } }
    expect(activeBackupHash(activeBackupDoc(S2, 'dev_mine123', 1000))).not.toBe(activeBackupHash(a))
    expect(activeBackupHash(null)).toBeNull()
  })
})

describe('resolveActiveBackup', () => {
  const mine = { active: session, deviceId: 'dev_mine123', unit: 'kg', updatedAt: 100 }
  const foreign = { active: { ...session, id: 'run2' }, deviceId: 'dev_other456', unit: 'kg', updatedAt: 200 }

  it('restores a backup provably from this device, and offers nothing', () => {
    const d = resolveActiveBackup([foreign, mine], { deviceId: 'dev_mine123', localActive: null })
    expect(d.restore).toBe(mine)
    expect(d.offer).toBeNull()
  })

  it('offers a foreign backup instead of auto-starting it', () => {
    const d = resolveActiveBackup([foreign], { deviceId: 'dev_mine123', localActive: null })
    expect(d.restore).toBeNull()
    expect(d.offer).toBe(foreign)
  })

  it('offers, never restores, when the device id is gone (a fresh container mints a new one)', () => {
    const d = resolveActiveBackup([mine], { deviceId: 'dev_brandnew789', localActive: null })
    expect(d.restore).toBeNull()
    expect(d.offer).toBe(mine)
    const d2 = resolveActiveBackup([mine], { deviceId: null, localActive: null })
    expect(d2.restore).toBeNull()
    expect(d2.offer).toBe(mine)
  })

  it('offers the newest foreign backup when several devices left one', () => {
    const older = { active: { ...session, id: 'run0' }, deviceId: 'dev_old000', unit: 'kg', updatedAt: 50 }
    const d = resolveActiveBackup([older, foreign], { deviceId: 'dev_mine123', localActive: null })
    expect(d.offer).toBe(foreign)
  })

  it('a workout already running locally wins outright: no restore, no offer', () => {
    const d = resolveActiveBackup([mine, foreign], { deviceId: 'dev_mine123', localActive: session })
    expect(d).toEqual({ restore: null, offer: null })
  })

  it('nothing backed up, or only malformed docs: nothing to restore or offer', () => {
    expect(resolveActiveBackup([], { deviceId: 'dev_mine123' })).toEqual({ restore: null, offer: null })
    expect(resolveActiveBackup([null, { deviceId: 'dev_mine123' }, { active: 'nope', deviceId: 'dev_mine123' }], { deviceId: 'dev_mine123' }))
      .toEqual({ restore: null, offer: null })
  })
})

describe('the merged state is unchanged by the backup', () => {
  it('splitState still keeps active out of meta and every list', () => {
    const { meta, lists } = splitState(S)
    expect(meta.active).toBeUndefined()
    expect(JSON.stringify(meta)).not.toContain('run1')
    for (const m of Object.values(lists)) for (const v of m.values()) expect(v.id).not.toBe('run1')
  })

  it('joinDocs never brings a session back, even if a backup-shaped list is handed to it', () => {
    const split = splitState(S)
    const back = joinDocs({ meta: split.meta, lists: { ...split.lists, activeBackup: new Map([['dev_mine123', activeBackupDoc(S, 'dev_mine123')]]) } })
    expect(back.active).toBeUndefined()
    expect(back.workouts.map(w => w.id)).toEqual(['w1'])
  })

  it('a merge never lands a half-finished session in history', () => {
    const cloud = joinDocs(splitState(S)) // what another device pulls: no active anywhere
    const local = { ...S, active: null }
    const merged = mergeStates(cloud, local)
    expect(merged.workouts.map(w => w.id)).toEqual(['w1'])
    expect(merged.workouts.some(w => w.id === 'run1')).toBe(false)
  })
})
