// Sign-in methods (Settings → account linking): the pure half. The component
// (components/SignInMethods.jsx) feeds it the account's provider ids and passkey
// credentials, read from the project's own /api/passkey/list, whose answer the server
// derives from the verified ID token, and every "may I remove this" answer comes from
// here, so the lockout guard is testable without Firebase in the room. The server
// enforces the same guard again on remove (the remove core in sync-server/api/passkey/_methods.js); this copy
// exists so the UI never offers a removal the server would refuse.

export const GOOGLE_PROVIDER_ID = 'google.com'

/** The app's own code for a link attempt that came back with no result and
 *  no error: the redirect leg lost the completion (the iOS home-screen
 *  round trip is the known place this happens). It is not a Firebase code;
 *  it exists so the return is said out loud instead of swallowed. */
export const LINK_NOT_COMPLETED_CODE = 'auth/link-not-completed'
export const LINK_NOT_COMPLETED_TEXT = 'The Google link did not finish. Try again.'

/** Derive the method state of an account from its provider ids + passkey list. */
export function deriveSignInMethods({ providers = [], passkeys = [] } = {}) {
  const googleLinked = providers.includes(GOOGLE_PROVIDER_ID)
  const passkeyCount = passkeys.length
  // A method is a way back in: Google while linked, passkeys while at least one
  // credential remains. Two passkeys are still ONE method family for the guard's
  // purpose only in the sense that removing one of them is always safe; the count
  // below is what the per-action checks reason about.
  const methodCount = (googleLinked ? 1 : 0) + (passkeyCount > 0 ? 1 : 0)
  return { googleLinked, passkeyCount, methodCount, onlyOneMethod: methodCount <= 1 }
}

/** Removing a passkey is safe while another credential remains, or Google stays. */
export function canRemovePasskey(m) {
  return m.passkeyCount > 1 || m.googleLinked
}

/** Unlinking Google is safe while at least one passkey credential remains. */
export function canUnlinkGoogle(m) {
  return m.googleLinked && m.passkeyCount > 0
}

/** Plain-language text (an i18n source string) for a Firebase Auth failure in a
 *  Google flow — sign-in, link, or unlink — or null when the code is not one the
 *  person can act on, in which case the caller shows the generic sentence with the
 *  code in parentheses (see fbErrorMessage in components/FirebaseAccount.jsx). The
 *  raw "Firebase: Error (auth/…)" string is never the message: every code a person
 *  is at all likely to hit has a sentence here. */
export function googleLinkErrorText(code) {
  switch (code) {
    case 'auth/credential-already-in-use':
    case 'auth/account-exists-with-different-credential':
    case 'auth/email-already-in-use':
      return 'That Google account is already used by another account.'
    case 'auth/provider-already-linked':
      return 'Google is already linked to this account.'
    case 'auth/auth-domain-config-required':
    case 'auth/unauthorized-domain':
      return 'This address is not approved for Google sign-in.'
    case 'auth/operation-not-allowed':
      return 'Google sign-in is not switched on for this app.'
    case 'auth/requires-recent-login':
    case 'auth/user-token-expired':
      return 'Sign out and back in, then try linking Google again.'
    case 'auth/operation-not-supported-in-this-environment':
      return 'Google linking is not supported in this view. Open the app in your browser, then try again.'
    case 'auth/web-storage-unsupported':
      return 'The browser blocked the storage this link needs. Allow site data for this app, then try again.'
    case 'auth/invalid-credential':
      return 'That Google sign-in could not be verified. Try again.'
    case 'auth/link-not-completed':
      return LINK_NOT_COMPLETED_TEXT
    case 'auth/popup-blocked':
      return 'The browser blocked the Google window. Allow popups for this site and try again.'
    case 'auth/cancelled-popup-request':
    case 'auth/popup-closed-by-user':
      return 'The Google window was closed before finishing.'
    case 'auth/network-request-failed':
      return 'The network failed. Check your connection and try again.'
    default:
      return null
  }
}

/** Plain-language text for a failed account action, or null when the error is
 *  not a Firebase Auth error and its own message should be shown instead (the
 *  sync server's messages are already plain language). Raw Firebase strings
 *  ("Firebase: Error (auth/...)") are never fit to show a user. */
export function accountErrorText(e) {
  const mapped = googleLinkErrorText(e?.code)
  if (mapped) return mapped
  if (typeof e?.code === 'string' && e.code.startsWith('auth/')) return 'That did not finish. Try again.'
  return null
}

/** What a finished Google LINK redirect means, decided from the three things the
 *  returning page can know: a link attempt was marked pending before the page left,
 *  the providers on the account as it now stands, and the collected redirect result
 *  (lib/firestore-sync.js gathers them; this stays pure so the decision is testable
 *  without Firebase in the room).
 *
 *    not pending            → null: nothing to reconcile
 *    Google on the account  → { ok: true }: the link landed, whatever the redirect
 *                             result says (on iOS the result itself is often lost)
 *    the credential itself  → { ok: true }: a link operation that came back with
 *                             its user (providers on the credential, or its
 *                             operation type) proves the link landed even while
 *                             the account snapshot the caller holds is still the
 *                             pre-link one
 *    a redirect error       → that error, to be said once, in plain words
 *    neither                → the did-not-finish outcome: an attempt was marked,
 *                             the person completed the Google side, and the app
 *                             holds no proof anything landed. Silence here was
 *                             the bug (the card just went on saying Not linked),
 *                             so this is said, with a retry, like any failure. */
export function linkRedirectOutcome({ pending, providers = [], redirect } = {}) {
  if (!pending) return null
  const seen = [...providers, ...((redirect && redirect.providers) || [])]
  if (seen.includes(GOOGLE_PROVIDER_ID)) return { ok: true }
  if (redirect && redirect.operationType === 'link') return { ok: true }
  if (redirect && redirect.error) return { error: true, code: redirect.code || '', message: redirect.message || '' }
  return { error: true, code: LINK_NOT_COMPLETED_CODE, message: LINK_NOT_COMPLETED_TEXT }
}
