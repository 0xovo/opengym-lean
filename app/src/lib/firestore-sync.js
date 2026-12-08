// Firestore sync + passkey sign-in (Phase 2). Loaded ONLY dynamically, and only when
// lib/firebase-config.js says Firebase mode is on with a full config, the Firebase SDK
// never enters a demo/local build's runtime path.
//
// How sync works
// --------------
// The store stays the single source of truth on the device (localStorage is the offline
// cache, exactly as in local mode). This module is a transport under it:
//
//   sign-in → read users/{uid} (meta doc + the five subcollections, see firestore-model.js)
//           → if the account is empty, upload this device's current state as the initial
//             cloud state (that's how the seeded profile becomes the cloud profile)
//           → otherwise mergeStates(cloud, local), upstream's own merge, tombstones and
//             per-field stamps included, hydrate the store with the result, and push the
//             merged copy back so the cloud converges on it
//   live    → onSnapshot on the meta doc + each subcollection: a change from another
//             device is merged in the same way and hydrated, unless it is just the echo of
//             this device's own push (tracked by per-doc hashes)
//   local   → store subscription: a change is debounced (~800 ms) and only the docs whose
//             hash moved are written; docs the cloud has that the local state no longer
//             has are deleted. `active` (a workout in progress) is never synced.
//
// Passkeys
// --------
// Firebase Auth has no passkey sign-in, so the ceremony runs on this project's own
// /api/passkey/* Vercel functions (@simplewebauthn/server + firebase-admin): they verify
// the WebAuthn response and mint a Firebase custom token; this module then signs in with
// it via signInWithCustomToken. Session persistence is Firebase Auth's own (local).
// Google sign-in (fbGoogleLogin) needs none of this machinery: it is a native Firebase
// Auth provider, and its sessions enter through the same onAuthStateChanged door.
import { firebaseConfig } from './firebase-config.js'
import { splitState, joinDocs, splitHashes, docIdFor, keyForDocId, entryHash } from './firestore-model.js'
import { mergeStates } from './sync-merge.js'
import { linkRedirectOutcome, LINK_NOT_COMPLETED_CODE, LINK_NOT_COMPLETED_TEXT } from './signin-methods.js'

const USERNAME_KEY = 'gym_fb_username'
const PUSH_DEBOUNCE_MS = 800

// ---- tiny auth-state pub/sub for the UI (components/FirebaseAccount.jsx, views/Login.jsx)
let fbUser = null // { uid, username, email, displayName, provider, providers } | null:
// username is the passkey account name saved on this device; email/displayName/provider
// come from the Firebase user itself, which is what a Google session carries. providers
// is every provider id on the account (Settings → Sign-in methods reads it).
let fbReady = false
const authListeners = new Set()
export function onFbAuthChange(fn) {
  authListeners.add(fn)
  fn({ user: fbUser, ready: fbReady })
  return () => authListeners.delete(fn)
}
function setFbUser(u) {
  fbUser = u
  fbReady = true
  for (const fn of [...authListeners]) fn({ user: fbUser, ready: fbReady })
}
export const currentFbUser = () => fbUser

function describeUser(user) {
  if (!user) return null
  return {
    uid: user.uid,
    username: localStorage.getItem(USERNAME_KEY) || '',
    email: user.email || '',
    displayName: user.displayName || '',
    provider: (user.providerData && user.providerData[0] && user.providerData[0].providerId) || '',
    providers: (user.providerData || []).map(p => p.providerId),
  }
}

/** Re-publish the current Firebase user (after a link/unlink changed its providers:
 *  the auth-state listener is not guaranteed to refire for those). */
function refreshFbUser() {
  if (auth) setFbUser(describeUser(auth.currentUser))
}

// ---- Firebase handles (filled by ensureFirebase)
let app, auth, db
let fs // the firestore module namespace (kept so every call site stays terse)
let started = false

async function ensureFirebase() {
  if (app) return
  const [{ initializeApp }, authMod, fsMod] = await Promise.all([
    import('firebase/app'), import('firebase/auth'), import('firebase/firestore'),
  ])
  fs = fsMod
  authModCache = authMod
  app = initializeApp(firebaseConfig)
  auth = authMod.getAuth(app)
  try { await authMod.setPersistence(auth, authMod.browserLocalPersistence) } catch { /* default is already local */ }
  try {
    db = fsMod.initializeFirestore(app, {
      localCache: fsMod.persistentLocalCache({ tabManager: fsMod.persistentMultipleTabManager() }),
    })
  } catch { db = fsMod.getFirestore(app) }
}

// ---- passkey ceremony (talks to /api/passkey/* on this project's own domain)
async function postJSON(path, body, idToken) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) },
    body: JSON.stringify(body || {}),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`)
  return data
}

async function signInWithToken(token) {
  await ensureFirebase()
  const { signInWithCustomToken } = await import('firebase/auth')
  const cred = await signInWithCustomToken(auth, token)
  return cred.user
}

/** Create the account and its first passkey. Bootstrap rule: allowed only while the
 *  username has no credentials yet (see SETUP-SYNC.md, single-user trust model). */
export async function fbRegister(username) {
  await ensureFirebase()
  const name = (username || '').trim()
  if (!name) throw new Error('Enter a username')
  const { startRegistration } = await import('@simplewebauthn/browser')
  const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : null
  const { options, challengeId } = await postJSON('/api/passkey/register-options', { username: name }, idToken)
  const response = await startRegistration({ optionsJSON: options })
  const out = await postJSON('/api/passkey/register-verify', { username: name, challengeId, response }, idToken)
  localStorage.setItem(USERNAME_KEY, out.username || name)
  await signInWithToken(out.token)
  return out
}

/** Sign in with an existing passkey. Username optional: without it the passkey itself
 *  (discoverable credential) says which account it belongs to. */
export async function fbLogin(username) {
  await ensureFirebase()
  const name = (username || '').trim()
  const { startAuthentication } = await import('@simplewebauthn/browser')
  const { options, challengeId } = await postJSON('/api/passkey/login-options', { username: name || undefined })
  const response = await startAuthentication({ optionsJSON: options })
  const out = await postJSON('/api/passkey/login-verify', { challengeId, response })
  if (out.username) localStorage.setItem(USERNAME_KEY, out.username)
  await signInWithToken(out.token)
  return out
}

/** Redirect or popup for a Google flow: an installed PWA (and mobile Safari generally)
 *  cannot be trusted with a popup — it opens in a separate browser context and the
 *  result is lost — so standalone displays and mobile user agents go through the
 *  redirect, whose result startFirestoreSync collects via getRedirectResult, and
 *  desktop browsers get the popup. */
function standaloneDisplay() {
  return (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(display-mode: standalone)').matches)
    || (typeof navigator !== 'undefined' && navigator.standalone === true)
}
function redirectPreferred() {
  const mobile = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')
  return standaloneDisplay() || mobile
}

/** Sign in with Google — native Firebase Auth, no project server function involved.
 *  The session it creates is an ordinary Firebase session, so the sync engine's
 *  onAuthStateChanged path treats it exactly like a passkey custom-token session and
 *  the account's data lives under users/{uid} like everyone else's. A redirect return
 *  value means the page is about to navigate away. */
export async function fbGoogleLogin() {
  await ensureFirebase()
  const authMod = authModCache || (await import('firebase/auth'))
  const provider = new authMod.GoogleAuthProvider()
  if (redirectPreferred()) {
    await authMod.signInWithRedirect(auth, provider)
    return { redirect: true }
  }
  await authMod.signInWithPopup(auth, provider)
  return { redirect: false }
}

// ---- account linking (Settings → Sign-in methods)
const LINK_REDIRECT_KEY = 'gym_fb_link_redirect'
// The same "a link attempt is in flight" mark, kept in localStorage: sessionStorage
// does not reliably survive the trip to Google and back in an installed PWA — the
// app may be killed while it is away, and the returning page then has no trace that
// a link was ever attempted. localStorage (the rest-notify persistence style) does
// survive, and startFirestoreSync reconciles from it on the next start.
const LINK_PENDING_KEY = 'gym_fb_link_pending'
// The durable mark carries the attempt's owner and start ({ uid, at } as JSON;
// builds before this wrote a bare '1', still honoured as an ownerless mark).
// A mark is only ever read for the account that left it, and only cleared
// while it still holds the exact value its reader captured: a newer attempt
// starting mid-reconciliation writes a fresh value, and that value is the
// newer attempt's to clear, never the older reader's.
const readLinkPendingRaw = () => { try { return localStorage.getItem(LINK_PENDING_KEY) } catch { return null } }
const parseLinkPending = raw => {
  if (!raw) return null
  if (raw === '1') return { uid: null, at: 0 }
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? { uid: v.uid || null, at: v.at || 0 } : null } catch { return null }
}
const readLinkPending = () => parseLinkPending(readLinkPendingRaw())
const setLinkPending = uid => { try { localStorage.setItem(LINK_PENDING_KEY, JSON.stringify({ uid: uid || null, at: Date.now() })) } catch { /* the sessionStorage mark below still covers the same-tab return */ } }
const clearLinkPending = () => { try { localStorage.removeItem(LINK_PENDING_KEY) } catch { /* nothing to clear */ } }
const sessionLinkFlagged = () => { try { return sessionStorage.getItem(LINK_REDIRECT_KEY) === '1' } catch { return false } }
const clearSessionLinkFlag = () => { try { sessionStorage.removeItem(LINK_REDIRECT_KEY) } catch { /* nothing to clear */ } }

let redirectOutcomePromise = null // set by startFirestoreSync from getRedirectResult
// The reconciled link outcome: undefined until startFirestoreSync has decided what
// a pending link attempt came to, then { ok: true } | { error: true, code, message }
// | null. fbLinkOutcome hands it out once.
let linkOutcome = undefined
let linkOutcomePromise = null
// Resolved by the first onAuthStateChanged with the described user (or null): the
// reconciliation needs the account's providers as they stand after the return.
let firstAuthResolve = null
const firstAuthPromise = new Promise(r => { firstAuthResolve = r })

/** Link Google to the signed-in account. The uid does not change, so the account's
 *  data under users/{uid} is untouched; this only adds a way in. On the redirect
 *  path a flag is left behind so the returning page can tell the collected redirect
 *  outcome (fbLinkOutcome) belongs to a link, not a sign-in. */
export async function fbLinkGoogle() {
  await ensureFirebase()
  if (!auth.currentUser) throw new Error('Sign in first')
  const authMod = authModCache || (await import('firebase/auth'))
  const provider = new authMod.GoogleAuthProvider()
  // A fresh attempt buries the marks of any earlier one: a stale pending mark
  // must never be reconciled as this attempt's outcome on a later start.
  clearLinkPending()
  clearSessionLinkFlag()
  if (standaloneDisplay()) {
    // The home-screen app is where the redirect leg loses the completion:
    // the round trip crosses storage contexts, getRedirectResult comes back
    // null with no error, and the link silently never registers (2026-11-07). A popup answers in THIS page instead: it resolves once
    // the link is on the account (refresh, and the card re-reads its list)
    // or rejects with a code the card can say out loud. Sign-in keeps the
    // redirect (fbGoogleLogin): a lost sign-in result still leaves the
    // session itself to be picked up by onAuthStateChanged, while a lost
    // link result left no trace at all.
    await authMod.linkWithPopup(auth.currentUser, provider)
    refreshFbUser()
    return { redirect: false, popup: true }
  }
  if (redirectPreferred()) {
    try { sessionStorage.setItem(LINK_REDIRECT_KEY, '1') } catch { /* the outcome is a nicety, the link itself still lands */ }
    setLinkPending(auth.currentUser?.uid)
    try {
      await authMod.linkWithRedirect(auth.currentUser, provider)
    } catch (e) {
      // The attempt never left (a code Firebase throws before navigating):
      // the marks must not survive it and be reconciled as a return later.
      clearLinkPending()
      clearSessionLinkFlag()
      throw e
    }
    return { redirect: true }
  }
  await authMod.linkWithPopup(auth.currentUser, provider)
  refreshFbUser()
  return { redirect: false }
}

/** The outcome of a Google LINK redirect once this page has come back from it:
 *  { ok: true } | { error: true, code, message } | null when no link redirect is
 *  pending. Consumed by the Sign-in methods card, once per return.
 *
 *  The answer normally comes from the startup reconciliation in startFirestoreSync,
 *  which decides from the durable pending mark, the account's providers as they now
 *  stand, and the collected redirect result (lib/signin-methods.js decides) — so a
 *  return that lost the redirect result itself on iOS still resolves: Google on the
 *  account means the link landed, and a redirect error is still said, once. */
export async function fbLinkOutcome() {
  if (linkOutcome !== undefined) { const v = linkOutcome; linkOutcome = undefined; return v }
  const myMark = readLinkPending()
  if (!myMark && !sessionLinkFlagged()) return null
  // A mark left by a DIFFERENT account has nothing to say to this one: the
  // startup path clears it if it is still the standing value; here it is
  // simply not this account's outcome.
  if (myMark?.uid && currentFbUser() && myMark.uid !== currentFbUser().uid) return null
  if (linkOutcomePromise) {
    // The card mounted while the reconciliation is still running: wait for it
    // rather than guess, then hand out what it decided.
    await linkOutcomePromise.catch(() => {})
    if (linkOutcome !== undefined) { const v = linkOutcome; linkOutcome = undefined; return v }
    return null
  }
  // Sync never started in this page (the module was loaded only for the card):
  // decide from the marks and the collected redirect result directly, with
  // the same decision the startup path makes.
  let flagged = false
  try {
    flagged = sessionStorage.getItem(LINK_REDIRECT_KEY) === '1'
    if (flagged) sessionStorage.removeItem(LINK_REDIRECT_KEY)
  } catch { /* storage unavailable: nothing to collect */ }
  const mark = readLinkPending()
  const pending = flagged || !!mark
  if (!pending || !redirectOutcomePromise) return null
  if (mark?.uid && currentFbUser() && mark.uid !== currentFbUser().uid) return null
  const rawAtStart = readLinkPendingRaw()
  const redirect = await redirectOutcomePromise
  if (readLinkPendingRaw() === rawAtStart) clearLinkPending()
  return linkRedirectOutcome({ pending, providers: currentFbUser()?.providers || [], redirect })
}

/** Unlink Google from the signed-in account. The passkey guard lives in the UI and,
 *  for passkey removal, on the server; Firebase itself also refuses to unlink an
 *  account's only provider. */
export async function fbUnlinkGoogle() {
  await ensureFirebase()
  if (!auth.currentUser) throw new Error('Sign in first')
  const authMod = authModCache || (await import('firebase/auth'))
  await authMod.unlink(auth.currentUser, 'google.com')
  refreshFbUser()
}

/** The account's sign-in methods, from the project's own server (the passkey
 *  collections are Admin-SDK-only, so the client cannot read them directly). */
export async function fbSignInMethods() {
  await ensureFirebase()
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : null
  if (!token) throw new Error('Sign in first')
  return postJSON('/api/passkey/list', {}, token)
}

/** The account's agent tokens, from the project's own server (the agentTokens
 *  collection is Admin-SDK-only, so the client cannot read it directly). One
 *  door for the Settings Agent connections card: op is 'list', 'create' or
 *  'revoke'; create returns the raw token exactly once. */
export async function fbAgentTokens(op, payload = {}) {
  await ensureFirebase()
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : null
  if (!token) throw new Error('Sign in first')
  return postJSON('/api/passkey/agent-tokens', { op, ...payload }, token)
}

/** Add a passkey to the signed-in account through the LINK ceremony
 *  (/api/passkey/link-*): the server binds the credential, and, for a Google-first
 *  user picking their first username, the username record, to the uid from the ID
 *  token. No new Auth user, no custom token, the session never changes hands.
 *  `username` is only needed when the account has no passkey username yet. */
export async function fbAddPasskeyLinked(username) {
  await ensureFirebase()
  if (!auth.currentUser) throw new Error('Sign in first')
  const token = await auth.currentUser.getIdToken()
  const name = (username || '').trim()
  const { startRegistration } = await import('@simplewebauthn/browser')
  const { options, challengeId } = await postJSON('/api/passkey/link-options', { username: name || undefined }, token)
  const response = await startRegistration({ optionsJSON: options })
  const out = await postJSON('/api/passkey/link-verify', { challengeId, response }, token)
  if (out.username) localStorage.setItem(USERNAME_KEY, out.username)
  return out
}

/** Remove one of the account's own passkey credentials. The server checks ownership
 *  and refuses to remove the account's last remaining sign-in method. */
export async function fbRemovePasskey(credentialId) {
  await ensureFirebase()
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : null
  if (!token) throw new Error('Sign in first')
  return postJSON('/api/passkey/remove', { credentialId }, token)
}

/** Add another passkey to the signed-in account (new phone/browser). */
export async function fbAddPasskey() {
  await ensureFirebase()
  if (!auth.currentUser) throw new Error('Sign in first')
  const name = localStorage.getItem(USERNAME_KEY) || ''
  if (!name) throw new Error('No username saved on this device')
  return fbRegister(name) // register-options accepts it: the bearer token proves the account
}

export async function fbSignOut() {
  await ensureFirebase()
  const { signOut } = await import('firebase/auth')
  await signOut(auth)
}

/** The signed-in user's Firebase ID token, or null when signed out. Lets the
 *  push client (lib/push.js) authenticate against this project's own
 *  /api/push/* functions with the same bearer credential the passkey ceremony
 *  uses, without the SDK being imported anywhere new. */
export async function fbIdToken() {
  await ensureFirebase()
  return auth.currentUser ? auth.currentUser.getIdToken() : null
}

// ---- sync engine
export function startFirestoreSync(useStore) {
  if (started) return
  started = true
  ensureFirebase().then(() => {
    const { onAuthStateChanged } = authModCache
    // A Google redirect (sign-in or account link) lands back on this page; its result
    // (or its failure) arrives here. The session itself is picked up by
    // onAuthStateChanged below either way, so this only keeps the outcome — an error
    // in particular, like a link whose Google account belongs to another account —
    // for whoever asked for it (fbLinkOutcome, read by Settings → Sign-in methods).
    if (typeof authModCache.getRedirectResult === 'function') {
      redirectOutcomePromise = authModCache.getRedirectResult(auth)
        .then(r => (r ? {
          ok: true,
          operationType: r.operationType || '',
          providers: (r.user?.providerData || []).map(p => p.providerId),
        } : null))
        .catch(e => {
          console.warn('[fb-sync] redirect failed', e)
          return { error: true, code: e?.code || '', message: e?.message || '' }
        })
    }
    // Pending-link reconciliation: if a Google link attempt was marked pending
    // before this page last left for Google, decide what came of it once both the
    // redirect result and the first auth state are in. The marks are consumed here
    // either way, so the question is asked exactly once per attempt.
    if (redirectOutcomePromise) {
      linkOutcomePromise = (async () => {
        // Capture the attempt this return belongs to BEFORE awaiting: the
        // marks are read once, for the account that left them, and cleared
        // at the end only while they still hold the captured value.
        const markRaw = readLinkPendingRaw()
        const mark = parseLinkPending(markRaw)
        const hadSession = sessionLinkFlagged()
        const redirect = await redirectOutcomePromise
        const user = await firstAuthPromise
        const foreign = !!mark?.uid && (!user || mark.uid !== user.uid)
        const pending = !foreign && (!!mark || hadSession)
        // The first auth snapshot can predate the link landing (the listener
        // is not guaranteed to refire for a link): reload the live user and
        // decide from what the account holds NOW, not from that snapshot.
        let providers = user?.providers || []
        if (pending && user && auth?.currentUser && auth.currentUser.uid === user.uid
            && typeof auth.currentUser.reload === 'function') {
          try {
            await auth.currentUser.reload()
            providers = describeUser(auth.currentUser)?.providers || providers
          } catch { /* the snapshot and the credential still get their say */ }
        }
        const out = linkRedirectOutcome({ pending, providers, redirect })
        if (readLinkPendingRaw() === markRaw) { clearLinkPending(); clearSessionLinkFlag() }
        if (out && out.ok) refreshFbUser()
        linkOutcome = out
        return out
      })().catch(() => {
        // A reconciliation that itself failed must not go silent while an
        // attempt stands marked: it is the did-not-finish answer.
        linkOutcome = (readLinkPendingRaw() !== null || sessionLinkFlagged())
          ? { error: true, code: LINK_NOT_COMPLETED_CODE, message: LINK_NOT_COMPLETED_TEXT }
          : null
      })
    }
    onAuthStateChanged(auth, user => {
      if (firstAuthResolve) { const r = firstAuthResolve; firstAuthResolve = null; r(user ? describeUser(user) : null) }
      if (user) {
        setFbUser(describeUser(user))
        attach(useStore, user.uid).catch(e => console.warn('[fb-sync] attach failed', e))
      } else {
        detach()
        setFbUser(null)
      }
    })
  }).catch(e => console.warn('[fb-sync] init failed', e))
}

// ensureFirebase stashes the auth module here so startFirestoreSync can subscribe.
let authModCache = null

let session = null // per-sign-in sync session, see attach()
function detach() {
  if (!session) return
  for (const off of session.unsubs) { try { off() } catch { /* already gone */ } }
  if (session.pushTm) clearTimeout(session.pushTm)
  if (session.storeOff) session.storeOff()
  session = null
}

async function attach(useStore, uid) {
  detach()
  const S = () => useStore.getState().S
  const userRef = fs.doc(db, 'users', uid)
  const collRef = coll => fs.collection(db, 'users', uid, coll)

  const sess = session = {
    uid, unsubs: [], pushTm: null, storeOff: null,
    ready: false, // initial load done, pushes/listeners only count from here
    known: null, // splitHashes of what the cloud is believed to hold right now
    remote: null, // latest assembled cloud state (joinDocs form), for echo checks
  }

  const readAll = async () => {
    const [metaSnap, ...snaps] = await Promise.all([
      fs.getDoc(userRef),
      ...['workouts', 'routines', 'exercises', 'bodyweight', 'measurements'].map(c => fs.getDocs(collRef(c))),
    ])
    const lists = {}
    const colls = ['workouts', 'routines', 'exercises', 'bodyweight', 'measurements']
    snaps.forEach((snap, i) => {
      const m = new Map()
      snap.forEach(d => m.set(keyForDocId(d.id), d.data()))
      lists[colls[i]] = m
    })
    return { exists: metaSnap.exists(), split: { meta: metaSnap.exists() ? metaSnap.data() : {}, lists }, joined: joinDocs({ meta: metaSnap.exists() ? metaSnap.data() : {}, lists }) }
  }

  // Write the diff between the cloud's believed state (sess.known) and `state`.
  const push = async state => {
    if (!sess.ready || session !== sess) return
    const split = splitState(state)
    const hashes = splitHashes(split)
    const batch = fs.writeBatch(db)
    let ops = 0
    if (hashes.meta !== sess.known.meta) {
      batch.set(userRef, { ...split.meta, _fbUpdatedAt: fs.serverTimestamp() }); ops++
    }
    for (const [coll, m] of Object.entries(split.lists)) {
      const knownMap = sess.known.lists[coll] || new Map()
      for (const [k, v] of m) {
        if (knownMap.get(k) !== entryHash(v)) { batch.set(fs.doc(collRef(coll), docIdFor(k)), v); ops++ }
      }
      for (const k of knownMap.keys()) {
        if (!m.has(k)) { batch.delete(fs.doc(collRef(coll), docIdFor(k))); ops++ }
      }
    }
    if (!ops) { sess.known = hashes; return }
    await batch.commit()
    sess.known = hashes
  }

  // ---- initial load: upload-on-first-sign-in, else merge cloud into local
  const { exists, split, joined } = await readAll()
  sess.remote = joined
  if (!exists && Object.values(split.lists).every(m => m.size === 0)) {
    sess.known = { meta: null, lists: { workouts: new Map(), routines: new Map(), exercises: new Map(), bodyweight: new Map(), measurements: new Map() } }
    sess.ready = true
    await push(S())
  } else {
    sess.known = splitHashes(split)
    const local = S()
    const merged = mergeStates(joined, local)
    merged.active = local.active // a workout in progress is this device's alone
    if (entryHash(merged) !== entryHash(local)) useStore.getState().replaceState(merged, false)
    sess.ready = true
    await push(useStore.getState().S)
  }

  // ---- live: snapshots from other devices merge in; our own pushes echo back identical
  const onSnap = async () => {
    if (!sess.ready || session !== sess) return
    const fresh = await readAll().catch(() => null)
    if (!fresh || session !== sess) return
    if (entryHash(fresh.joined) === entryHash(sess.remote)) return // echo / no-op
    sess.remote = fresh.joined
    sess.known = splitHashes(fresh.split)
    const local = S()
    const merged = mergeStates(fresh.joined, local)
    merged.active = local.active
    if (entryHash(merged) !== entryHash(local)) useStore.getState().replaceState(merged, false)
    await push(useStore.getState().S) // converge: local-only extras go up, tombstoned docs go away
  }
  sess.unsubs.push(fs.onSnapshot(userRef, onSnap, () => {}))
  for (const c of ['workouts', 'routines', 'exercises', 'bodyweight', 'measurements']) {
    sess.unsubs.push(fs.onSnapshot(collRef(c), onSnap, () => {}))
  }

  // ---- local changes go up, debounced, doc-diffed (in push)
  sess.storeOff = useStore.subscribe(() => {
    if (!sess.ready || session !== sess) return
    clearTimeout(sess.pushTm)
    sess.pushTm = setTimeout(() => { push(S()).catch(e => console.warn('[fb-sync] push failed', e)) }, PUSH_DEBOUNCE_MS)
  })
}
