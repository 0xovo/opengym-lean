// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { deriveSignInMethods, canRemovePasskey, canUnlinkGoogle, googleLinkErrorText, linkRedirectOutcome } from './signin-methods.js'

/* The lockout guard, client half: the UI must never offer removing the account's last
   remaining sign-in method. State is derived from a mocked auth shape (provider ids)
   plus the passkey list the server returns. */

const cred = id => ({ id, createdAt: 1, deviceType: null, backedUp: false })

describe('deriveSignInMethods', () => {
  it('a passkey-only account has one method', () => {
    const m = deriveSignInMethods({ providers: [], passkeys: [cred('a')] })
    expect(m).toMatchObject({ googleLinked: false, passkeyCount: 1, methodCount: 1, onlyOneMethod: true })
  })
  it('a Google-only account has one method', () => {
    const m = deriveSignInMethods({ providers: ['google.com'], passkeys: [] })
    expect(m).toMatchObject({ googleLinked: true, passkeyCount: 0, methodCount: 1, onlyOneMethod: true })
  })
  it('Google plus passkeys is two methods', () => {
    const m = deriveSignInMethods({ providers: ['google.com'], passkeys: [cred('a'), cred('b')] })
    expect(m).toMatchObject({ googleLinked: true, passkeyCount: 2, methodCount: 2, onlyOneMethod: false })
  })
  it('unrelated providers do not count as Google', () => {
    const m = deriveSignInMethods({ providers: ['password'], passkeys: [] })
    expect(m.googleLinked).toBe(false)
  })
})

describe('the lockout guard', () => {
  it('the only passkey of a passkey-only account cannot be removed', () => {
    expect(canRemovePasskey(deriveSignInMethods({ providers: [], passkeys: [cred('a')] }))).toBe(false)
  })
  it('one of two passkeys can be removed', () => {
    expect(canRemovePasskey(deriveSignInMethods({ providers: [], passkeys: [cred('a'), cred('b')] }))).toBe(true)
  })
  it('the last passkey can be removed when Google stays linked', () => {
    expect(canRemovePasskey(deriveSignInMethods({ providers: ['google.com'], passkeys: [cred('a')] }))).toBe(true)
  })
  it('Google cannot be unlinked from a Google-only account', () => {
    expect(canUnlinkGoogle(deriveSignInMethods({ providers: ['google.com'], passkeys: [] }))).toBe(false)
  })
  it('Google can be unlinked while a passkey remains', () => {
    expect(canUnlinkGoogle(deriveSignInMethods({ providers: ['google.com'], passkeys: [cred('a')] }))).toBe(true)
  })
  it('nothing can be unlinked when Google is not linked', () => {
    expect(canUnlinkGoogle(deriveSignInMethods({ providers: [], passkeys: [cred('a')] }))).toBe(false)
  })
})

describe('googleLinkErrorText', () => {
  it('names the already-used case plainly', () => {
    expect(googleLinkErrorText('auth/credential-already-in-use')).toBe('That Google account is already used by another account.')
    expect(googleLinkErrorText('auth/account-exists-with-different-credential')).toBe('That Google account is already used by another account.')
    expect(googleLinkErrorText('auth/email-already-in-use')).toBe('That Google account is already used by another account.')
  })
  it('names the already-linked case plainly', () => {
    expect(googleLinkErrorText('auth/provider-already-linked')).toBe('Google is already linked to this account.')
  })
  it('names the address-not-approved case plainly (the raw Firebase text that kept surfacing)', () => {
    expect(googleLinkErrorText('auth/auth-domain-config-required')).toBe('This address is not approved for Google sign-in.')
  })
  it('names the provider-not-enabled case plainly', () => {
    expect(googleLinkErrorText('auth/operation-not-allowed')).toBe('Google sign-in is not switched on for this app.')
  })
  it('names the popup cases plainly', () => {
    expect(googleLinkErrorText('auth/popup-blocked')).toBe('The sign-in window was blocked. Allow popups for this site, then try again.')
    expect(googleLinkErrorText('auth/cancelled-popup-request')).toBe('The sign-in window was closed before it finished.')
    expect(googleLinkErrorText('auth/popup-closed-by-user')).toBe('The sign-in window was closed before it finished.')
  })
  it('names the network case plainly', () => {
    expect(googleLinkErrorText('auth/network-request-failed')).toBe('The network failed. Check your connection and try again.')
  })
  it('names the return-leg codes plainly (the ones the old map dropped)', () => {
    expect(googleLinkErrorText('auth/unauthorized-domain')).toBe('This address is not approved for Google sign-in.')
    expect(googleLinkErrorText('auth/requires-recent-login')).toBe('Sign out and back in, then try linking Google again.')
    expect(googleLinkErrorText('auth/user-token-expired')).toBe('Sign out and back in, then try linking Google again.')
    expect(googleLinkErrorText('auth/operation-not-supported-in-this-environment')).toBe('Google linking is not supported in this view. Open the app in your browser, then try again.')
    expect(googleLinkErrorText('auth/web-storage-unsupported')).toBe('The browser blocked the storage this link needs. Allow site data for this app, then try again.')
    expect(googleLinkErrorText('auth/invalid-credential')).toBe('That Google sign-in could not be verified. Try again.')
    expect(googleLinkErrorText('auth/link-not-completed')).toBe('The Google link did not finish. Try again.')
  })
  it('an unlisted code gets no sentence here; the caller shows the generic one with the code', () => {
    expect(googleLinkErrorText('auth/invalid-custom-token')).toBe(null)
    expect(googleLinkErrorText('')).toBe(null)
    expect(googleLinkErrorText(undefined)).toBe(null)
  })
})

describe('linkRedirectOutcome', () => {
  const err = { error: true, code: 'auth/credential-already-in-use', message: 'Firebase: Error (auth/credential-already-in-use).' }
  it('no pending attempt: nothing to reconcile, whatever else is true', () => {
    expect(linkRedirectOutcome({ pending: false, providers: ['google.com'], redirect: { ok: true } })).toBe(null)
    expect(linkRedirectOutcome({ pending: false, providers: [], redirect: err })).toBe(null)
    expect(linkRedirectOutcome({})).toBe(null)
    expect(linkRedirectOutcome()).toBe(null)
  })
  it('Google on the account means the link landed, even when the redirect result was lost', () => {
    expect(linkRedirectOutcome({ pending: true, providers: ['google.com'], redirect: null })).toEqual({ ok: true })
  })
  it('Google on the account wins over a redirect error (a stale result from the same trip)', () => {
    expect(linkRedirectOutcome({ pending: true, providers: ['google.com'], redirect: err })).toEqual({ ok: true })
  })
  it('no Google and a redirect error: the error is the outcome, said once in plain words', () => {
    expect(linkRedirectOutcome({ pending: true, providers: [], redirect: err })).toEqual(err)
    expect(linkRedirectOutcome({ pending: true, providers: ['password'], redirect: { error: true } })).toEqual({ error: true, code: '', message: '' })
  })
  it('no Google and no error: the did-not-finish outcome, said out loud with its own code', () => {
    const want = { error: true, code: 'auth/link-not-completed', message: 'The Google link did not finish. Try again.' }
    expect(linkRedirectOutcome({ pending: true, providers: [], redirect: null })).toEqual(want)
    expect(linkRedirectOutcome({ pending: true, providers: [], redirect: { ok: true } })).toEqual(want)
    expect(linkRedirectOutcome({ pending: true, providers: [], redirect: undefined })).toEqual(want)
  })
  it('the credential itself proves the link: its providers, or its link operation type', () => {
    expect(linkRedirectOutcome({ pending: true, providers: [], redirect: { ok: true, providers: ['google.com'] } })).toEqual({ ok: true })
    expect(linkRedirectOutcome({ pending: true, providers: [], redirect: { ok: true, operationType: 'link' } })).toEqual({ ok: true })
  })
})
