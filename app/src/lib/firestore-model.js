// The Firestore shape of a profile state S (lib/firestore-sync.js does the wiring; this file
// is the pure mapping, so it can be unit-tested without the Firebase SDK).
//
//   users/{uid}                      the "meta" doc: every field of S that is not one of the
//                                    lists below (profile, week, dayPlan, settings, exWeights,
//                                    the sync stamps `deleted`/`edited`, …)
//   users/{uid}/workouts/{id}       one doc per workout, keyed the way sync-merge keys it
//   users/{uid}/routines/{id}        one doc per routine
//   users/{uid}/exercises/{id}      one doc per custom exercise
//   users/{uid}/bodyweight/{date}   one doc per weigh-in (entries are keyed by day, `d`)
//   users/{uid}/measurements/{date}  one doc per measurement check-in (also keyed by `d`)
//
// `active` (the running workout) is never part of the split: upstream sync never syncs it
// either, and a workout in progress on one device must not appear on another. It is backed
// up separately, in a device-scoped side doc that never enters this split or the merge
// (see "Active backup" below): users/{uid}/activeBackup/{deviceId}.
//
// One doc per item keeps every doc far under Firestore's 1 MiB ceiling no matter how long
// the history grows, and lets a device write only the entries it actually changed.
// A duplicate id-less workout (same day+start as another) lives in a suffixed doc
// (`${d}|${start}#2`); joinDocs hands it back with this synthetic id so the merge
// (sync-merge keys workouts by id, else day+start) keeps it distinct from its twin
// instead of deduping the two into one and deleting the suffixed doc on the next
// push. splitState maps the synthetic id back to the suffixed doc key and stores the
// entry without it, so the cloud shape never changes. A lone id-less workout keeps
// the plain key and no id, exactly as before.
const DUP_ID_PREFIX = 'fb-dup:'
// Only the exact synthetic shape counts: the prefix plus a suffixed fallback
// key (`${d}|${start}#2`, any occurrence from #2 up: #10, #100, ...). A real workout id that merely starts with the
// prefix (an imported backup can carry one) is a real id: treating it as
// synthetic stripped it on split and re-keyed its doc. A real id that
// matches the full synthetic shape is indistinguishable from one, but it
// round-trips to itself: split stores it under the suffixed key with the id
// stripped, joinDocs hands the same id back.
const isDupId = id => typeof id === 'string' && /^fb-dup:.+\|.*#(?:[2-9]|[1-9]\d+)$/.test(id)

export const FB_LISTS = [
  { field: 'workouts', coll: 'workouts', key: w => (w?.id != null
      ? (isDupId(w.id) ? w.id.slice(DUP_ID_PREFIX.length) : String(w.id))
      : `${w?.d}|${w?.start}`) },
  { field: 'routines', coll: 'routines', key: r => String(r?.id) },
  { field: 'customEx', coll: 'exercises', key: e => String(e?.id) },
  { field: 'bodyweight', coll: 'bodyweight', key: e => String(e?.d) },
  { field: 'measurements', coll: 'measurements', key: e => String(e?.d) },
]

const LIST_FIELDS = new Set(FB_LISTS.map(l => l.field))

// Firestore document ids: any UTF-8 except '/', never '.'/'..' or '__…__'. Item keys are
// app-generated ids or dates, plus the workout fallback `${d}|${start}`, percent-encoding
// covers every case uniformly and decodes back to the exact key.
export const docIdFor = key => encodeURIComponent(String(key))
export const keyForDocId = id => { try { return decodeURIComponent(id) } catch { return id } }

// Firestore refuses `undefined` anywhere and arrays directly inside arrays. The state comes
// out of JSON storage (localStorage) so it is already JSON-shaped; this round-trip drops
// undefined leaves and detaches the copy from the live store object.
export const sanitize = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))

// FNV-1a, the same hash lib/sync-changes.js fingerprints entries with, here per entry, so
// the sync layer can tell exactly which docs a change touched.
export function entryHash(v) {
  const s = JSON.stringify(v) ?? ''
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(36)
}

/** S → { meta, lists: { [coll]: Map(key → entry) } }. Entries keep their original key. */
export function splitState(S) {
  const meta = {}
  for (const k of Object.keys(S || {})) {
    // `_fbOwner` names whose copy this device holds (firestore-sync.js); it is
    // a device fact written inside the profile so it persists atomically
    // with it, and it must never reach the cloud copy.
    if (LIST_FIELDS.has(k) || k === 'active' || k === '_fbOwner' || k === '_fbFreshBase') continue
    const v = sanitize(S[k])
    if (v !== undefined) meta[k] = v
  }
  // The routine sequence is user-set order (Plan moves entries in S.routines), but
  // one doc per routine cannot carry it: [a, b] and [b, a] split to the same docs.
  // The ordered id list rides in meta; joinDocs restores the sequence from it and
  // keeps the field out of the profile. An older client just carries it through meta.
  if (Array.isArray(S?.routines)) {
    meta._fbRoutineOrder = S.routines.filter(r => r && r.id != null).map(r => String(r.id))
  }
  const lists = {}
  for (const { field, coll, key } of FB_LISTS) {
    const m = new Map()
    const fallbackKeys = new Set()
    for (const x of Array.isArray(S?.[field]) ? S[field] : []) {
      if (!x || typeof x !== 'object') continue
      let k = key(x)
      if (k == null || k === 'undefined' || k === '') continue
      // Two id-less workouts on the same day at the same start share the fallback
      // key `${d}|${start}` above and used to overwrite each other in this map:
      // two workouts in, one Firestore doc out, one of them silently gone from
      // the cloud. The first keeps the plain key it has always had; the later
      // ones take an occurrence suffix (`#2`, `#3`, ...) instead. Only the
      // fallback case is suffixed: id-carrying entries keep the plain
      // overwrite-by-id behaviour, and a lone id-less workout's key (and doc)
      // is exactly what it was before.
      if (m.has(k) && field === 'workouts' && (x.id == null || isDupId(x.id))) {
        let n = 2
        while (m.has(`${k}#${n}`)) n++
        k = `${k}#${n}`
      } else if (field === 'workouts' && x.id != null && !isDupId(x.id) && fallbackKeys.has(k)) {
        // A real id that literally equals a key an id-less workout already
        // took: the id owns its key, so the id-less entry moves to its next
        // free occurrence suffix instead of being overwritten and lost.
        const prev = m.get(k)
        const base = key(prev)
        let n = 2
        while (m.has(`${base}#${n}`)) n++
        m.delete(k)
        m.set(`${base}#${n}`, prev)
        fallbackKeys.delete(k)
        fallbackKeys.add(`${base}#${n}`)
      }
      const value = sanitize(x)
      if (field === 'workouts' && isDupId(x.id)) delete value.id // synthetic: doc key carries it
      m.set(k, value)
      if (field === 'workouts' && (x.id == null || isDupId(x.id))) fallbackKeys.add(k)
    }
    lists[coll] = m
  }
  return { meta, lists }
}

/** The reverse: { meta, lists } (as read back from Firestore) → a state-shaped object. */
export function joinDocs({ meta = {}, lists = {} } = {}) {
  const S = { ...sanitize(meta) }
  delete S._fbUpdatedAt // the meta doc's bookkeeping field, not profile data
  delete S._fbOwner // device-local owner mark; a joined copy is nobody's yet
  delete S._fbFreshBase // device-local placeholder flag, same reason
  const routineOrder = Array.isArray(S._fbRoutineOrder) ? S._fbRoutineOrder : null
  delete S._fbRoutineOrder // sync bookkeeping, restored below, not profile data
  for (const { field, coll } of FB_LISTS) {
    const m = lists[coll]
    S[field] = m ? [...m.entries()].map(([k, v]) => {
      const e = sanitize(v)
      // A suffixed duplicate doc (see DUP_ID_PREFIX) gets its stable synthetic id
      // back, so reconstruction and merging keep it distinct from its twin.
      if (field === 'workouts' && e && e.id == null && /#(?:[2-9]|[1-9]\d+)$/.test(k)) e.id = DUP_ID_PREFIX + k
      return e
    }) : []
  }
  if (routineOrder && S.routines.length > 1) {
    const at = new Map(routineOrder.map((id, i) => [String(id), i]))
    S.routines = S.routines
      .map((r, i) => [r, i])
      .sort((a, b) => (at.get(String(a[0]?.id)) ?? routineOrder.length + a[1])
        - (at.get(String(b[0]?.id)) ?? routineOrder.length + b[1]))
      .map(([r]) => r)
  }
  // The gym check-in fields of an older build ride in the meta doc and in their own list
  // doc. The feature is gone, so they are dropped here — after both halves are assembled,
  // in the one place cloud state becomes a state — and a merge or a write-back can never
  // resurrect them (see dropRemovedFields in store/useStore.js).
  delete S.gymCards
  delete S.lastGymCardId
  delete S.checkIn
  return S
}

// ---- Active backup (mid-workout autosave) ---------------------------------------------------
//
// The split above deliberately keeps `active` out of the merged state, and that stays: a
// backed-up session must never silently become another device's live session, and a
// half-finished session must never land in `workouts` (history). But localStorage was the
// only copy of a running workout, so losing the app container mid-workout lost the session
// even for a signed-in sync user. The backup is a side doc, one per device:
//
//   users/{uid}/activeBackup/{deviceId}   { active, deviceId, unit, updatedAt }
//
// written and read only by lib/firestore-sync.js, through the same debounced push as every
// other change. It is keyed by the device that is running the workout (lib/push.js
// deviceId(), persisted in localStorage as `gym_device`), so each device overwrites and
// clears only its own doc, and a backup's origin is provable exactly while that device id
// survives on the device that made it.

export const ACTIVE_BACKUP_COLL = 'activeBackup'

/** The backup doc for state `S` running on `deviceId`, or null when there is nothing to
 *  back up (no running workout, or no device id to scope it to). */
export function activeBackupDoc(S, deviceId, now = Date.now()) {
  const active = sanitize(S?.active)
  if (!active || typeof active !== 'object' || !deviceId) return null
  return { active, deviceId: String(deviceId), unit: S?.unit === 'lb' ? 'lb' : 'kg', updatedAt: now }
}

/** What identifies a backup's content for change detection: the session, its device and
 *  its unit. `updatedAt` is deliberately out — a fresh stamp alone is not a change worth
 *  a write, and including it would make every push rewrite the doc. */
export function activeBackupHash(doc) {
  if (!doc) return null
  return entryHash({ active: doc.active ?? null, deviceId: doc.deviceId ?? null, unit: doc.unit ?? null })
}

/**
 * Decide what a fresh start may do with the account's backup docs (`backups`, as read from
 * the activeBackup subcollection):
 *   - a workout already running locally wins outright: nothing is restored, nothing is
 *     offered (the local restore path already handled that case);
 *   - a backup this device can prove is its own (its `deviceId` is the one persisted on
 *     this device) comes back as the live session: `restore`;
 *   - any other backup — another device's, or one whose device id was lost with the app
 *     container — is only ever `offer`, the newest one: the caller surfaces it through
 *     the resume affordance and the user chooses to start it. Never auto-started.
 */
export function resolveActiveBackup(backups, { deviceId = null, localActive = null } = {}) {
  const docs = (Array.isArray(backups) ? backups : [])
    .filter(d => d && typeof d === 'object' && d.active && typeof d.active === 'object')
  if (localActive) return { restore: null, offer: null }
  if (deviceId) {
    const own = docs.find(d => d.deviceId === deviceId)
    if (own) return { restore: own, offer: null }
  }
  const newest = docs.slice().sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))[0] || null
  return { restore: null, offer: newest }
}

/** Per-doc hashes of a split state: { meta: hash, lists: { [coll]: Map(key → hash) } }. */
export function splitHashes(split) {
  const lists = {}
  for (const [coll, m] of Object.entries(split.lists || {})) {
    const hm = new Map()
    for (const [k, v] of m) hm.set(k, entryHash(v))
    lists[coll] = hm
  }
  return { meta: entryHash(split.meta || {}), lists }
}
