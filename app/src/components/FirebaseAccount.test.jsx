// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { sessionLabel, fbErrorMessage, fbActionError } from './FirebaseAccount.jsx'

/* The session's name and the words a failed Firebase Auth call is reported in.
   The label is the one the Cloud sync card has always used, now shared with the
   surfaces that used to call a signed-in person a guest (Settings' account card);
   the message is what keeps a raw "Firebase: Error (auth/...)" string off the
   screen in the Google sign-in and account-linking flows. */

describe('sessionLabel', () => {
  it('the passkey username wins over everything', () => {
    expect(sessionLabel({ username: 'Alex', email: 'alex@gmail.com', displayName: 'Alex A' })).toBe('Alex')
  })
  it('a Google session names its email before its display name', () => {
    expect(sessionLabel({ username: '', email: 'alex@gmail.com', displayName: 'Alex A' })).toBe('alex@gmail.com')
    expect(sessionLabel({ email: 'alex@gmail.com', displayName: 'Alex A' })).toBe('alex@gmail.com')
  })
  it('the display name is the last resort', () => {
    expect(sessionLabel({ username: '', email: '', displayName: 'Alex A' })).toBe('Alex A')
  })
  it('no session, or a session with no name at all, labels as nothing', () => {
    expect(sessionLabel(null)).toBe(null)
    expect(sessionLabel(undefined)).toBe(null)
    expect(sessionLabel({ username: '', email: '', displayName: '' })).toBe(null)
    expect(sessionLabel({})).toBe(null)
  })
})

describe('fbErrorMessage', () => {
  const err = code => Object.assign(new Error('Firebase: Error (' + code + ').'), { code })
  it('a known code becomes its plain sentence, never the raw Firebase text', () => {
    expect(fbErrorMessage(err('auth/auth-domain-config-required'))).toBe('This address is not approved for Google sign-in.')
    expect(fbErrorMessage(err('auth/credential-already-in-use'))).toBe('That Google account is already used by another account.')
    expect(fbErrorMessage(err('auth/network-request-failed'))).toBe('The network failed. Check your connection and try again.')
    for (const code of ['auth/auth-domain-config-required', 'auth/credential-already-in-use', 'auth/network-request-failed']) {
      expect(fbErrorMessage(err(code))).not.toContain('Firebase: Error')
    }
  })
  it('an unlisted auth code gets the generic sentence with the code kept for support', () => {
    expect(fbErrorMessage(err('auth/too-many-requests'))).toBe('Something went wrong with Google sign-in. (auth/too-many-requests)')
  })
  it('an error with no code is not Firebase to word: null, and the caller uses its message', () => {
    expect(fbErrorMessage(new Error('Sign in first'))).toBe(null)
    expect(fbErrorMessage({ message: 'Request failed (500)' })).toBe(null)
    expect(fbErrorMessage(null)).toBe(null)
    expect(fbErrorMessage(undefined)).toBe(null)
  })
  it('the redirect outcome shape ({ error, code, message }) words the same way', () => {
    expect(fbErrorMessage({ error: true, code: 'auth/provider-already-linked', message: 'Firebase: Error (auth/provider-already-linked).' }))
      .toBe('Google is already linked to this account.')
  })
})

describe('fbActionError', () => {
  const err = code => Object.assign(new Error('Firebase: Error (' + code + ').'), { code })
  it('an unlisted auth code keeps the code for support, not just the generic sentence', () => {
    expect(fbActionError(err('auth/too-many-requests'))).toBe('Something went wrong with Google sign-in. (auth/too-many-requests)')
  })
  it('a known code becomes its plain sentence', () => {
    expect(fbActionError(err('auth/network-request-failed'))).toBe('The network failed. Check your connection and try again.')
  })
  it('a non-auth error keeps its own plain message, and a bare failure the generic words', () => {
    expect(fbActionError(new Error('Sign in first'))).toBe('Sign in first')
    expect(fbActionError(null)).toBe('Something went wrong')
  })
})
