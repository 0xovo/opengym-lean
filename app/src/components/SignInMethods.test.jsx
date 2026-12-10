// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SignInMethods from './SignInMethods.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

/* Settings → Sign-in methods against a mocked firestore-sync module: the card lists
   what the server says the account has, offers link/add, and, the lockout guard,
   disables removing the account's last remaining way in. */
const mocks = vi.hoisted(() => {
  const state = { user: null, methods: null, sheets: [], authListeners: new Set() }
  state.toast = vi.fn()
  state.fbSignInMethods = vi.fn(async () => state.methods)
  state.fbLinkGoogle = vi.fn(async () => ({ redirect: false }))
  state.fbUnlinkGoogle = vi.fn(async () => {})
  state.fbAddPasskeyLinked = vi.fn(async () => ({ ok: true, username: 'Alex' }))
  state.fbRemovePasskey = vi.fn(async () => ({ ok: true, passkeys: 0 }))
  state.fbLinkOutcome = vi.fn(async () => null)
  state.mod = {
    onFbAuthChange: fn => { state.authListeners.add(fn); fn({ user: state.user, ready: true }); return () => state.authListeners.delete(fn) },
    fbSignInMethods: (...a) => state.fbSignInMethods(...a),
    fbLinkGoogle: (...a) => state.fbLinkGoogle(...a),
    fbUnlinkGoogle: (...a) => state.fbUnlinkGoogle(...a),
    fbAddPasskeyLinked: (...a) => state.fbAddPasskeyLinked(...a),
    fbRemovePasskey: (...a) => state.fbRemovePasskey(...a),
    fbLinkOutcome: (...a) => state.fbLinkOutcome(...a),
  }
  return state
})
vi.mock('../lib/firestore-sync.js', () => mocks.mod)
vi.mock('../store/useUI.js', () => {
  const snap = () => ({ toast: (...a) => mocks.toast(...a), openSheet: vi.fn() })
  const useUI = selector => selector ? selector(snap()) : snap()
  useUI.getState = snap
  return { useUI }
})
vi.mock('../sheets.jsx', () => ({ confirmSheet: opts => { mocks.sheets.push(opts) } }))

const passkeyUser = { uid: 'u1', username: 'Alex', email: '', displayName: '', provider: '', providers: [] }
const googleUser = { uid: 'u2', username: '', email: 'friend@gmail.com', displayName: '', provider: 'google.com', providers: ['google.com'] }
const cred = (id, extra = {}) => ({ id, createdAt: 1730000000000, deviceType: 'multiDevice', backedUp: true, ...extra })

let host, root
beforeEach(() => {
  vi.clearAllMocks()
  mocks.user = null
  mocks.methods = null
  mocks.sheets = []
  mocks.authListeners = new Set()
  mocks.fbSignInMethods.mockImplementation(async () => mocks.methods)
  mocks.fbLinkGoogle.mockImplementation(async () => ({ redirect: false }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

async function render() {
  await act(async () => { root.render(<SignInMethods />) })
  await act(async () => {})
}
const btn = text => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === text)
const click = async el => { await act(async () => { el.click() }) }

describe('SignInMethods', () => {
  it('renders nothing when signed out', async () => {
    mocks.user = null
    await render()
    expect(host.textContent).toBe('')
  })

  it('a passkey account without Google: link offered, the only passkey cannot be removed', async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: 'Alex', providers: [], passkeys: [cred('cred-1')] }
    await render()
    expect(host.textContent).toContain('Sign-in methods')
    expect(host.textContent).toContain('Not linked')
    expect(btn('Link Google')).toBeTruthy()
    expect(btn('Remove').disabled).toBe(true)
    expect(host.textContent).toContain('This is your only way in, so it cannot be removed.')
    expect(btn('Add a passkey')).toBeTruthy()
  })

  it('adding a passkey under the existing username runs the link ceremony and reloads', async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: 'Alex', providers: [], passkeys: [cred('cred-1')] }
    await render()
    await click(btn('Add a passkey'))
    expect(mocks.fbAddPasskeyLinked).toHaveBeenCalledWith()
    expect(mocks.fbSignInMethods.mock.calls.length).toBeGreaterThan(1)
    expect(mocks.toast).toHaveBeenCalledWith('Passkey added')
  })

  it('linking Google runs and reloads the list', async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: 'Alex', providers: [], passkeys: [cred('cred-1')] }
    await render()
    await click(btn('Link Google'))
    expect(mocks.fbLinkGoogle).toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenCalledWith('Google linked')
  })

  it('a redirect return whose list fetch raced the link still lands on Linked (the outcome re-reads the list)', async () => {
    mocks.user = passkeyUser
    let calls = 0
    mocks.fbSignInMethods.mockImplementation(async () => (++calls < 2
      ? { username: 'Alex', providers: [], passkeys: [cred('cred-1')] }
      : { username: 'Alex', providers: ['google.com'], passkeys: [cred('cred-1')] }))
    mocks.fbLinkOutcome.mockImplementation(async () => ({ ok: true }))
    await render()
    await act(async () => {})
    await act(async () => {})
    expect(host.textContent).not.toContain('Not linked')
    expect(mocks.toast).toHaveBeenCalledWith('Google linked')
  })

  it('a did-not-finish return is said in the card, and its retry links for real', async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: 'Alex', providers: [], passkeys: [cred('cred-1')] }
    mocks.fbLinkOutcome.mockImplementation(async () => ({ error: true, code: 'auth/link-not-completed', message: 'The Google link did not finish. Try again.' }))
    mocks.fbLinkGoogle.mockImplementation(async () => {
      mocks.methods = { username: 'Alex', providers: ['google.com'], passkeys: [cred('cred-1')] }
      return { redirect: false, popup: true }
    })
    await render()
    await act(async () => {})
    await act(async () => {})
    expect(host.textContent).toContain('The Google link did not finish. Try again.')
    const retry = btn('Try again')
    expect(retry).toBeTruthy()
    await click(retry)
    expect(mocks.fbLinkGoogle).toHaveBeenCalled()
    expect(host.textContent).not.toContain('Not linked')
    expect(host.textContent).not.toContain('did not finish')
  })

  it('a stale error outcome loses to a fresh list that shows Google linked', async () => {
    mocks.user = passkeyUser
    let calls = 0
    mocks.fbSignInMethods.mockImplementation(async () => (++calls < 2
      ? { username: 'Alex', providers: [], passkeys: [cred('cred-1')] }
      : { username: 'Alex', providers: ['google.com'], passkeys: [cred('cred-1')] }))
    mocks.fbLinkOutcome.mockImplementation(async () => ({ error: true, code: 'auth/credential-already-in-use', message: 'Firebase: Error (auth/credential-already-in-use).' }))
    await render()
    await act(async () => {})
    await act(async () => {})
    expect(host.textContent).not.toContain('Not linked')
    expect(host.textContent).not.toContain('already used by another account')
    expect(mocks.toast).toHaveBeenCalledWith('Google linked')
    expect(mocks.toast).not.toHaveBeenCalledWith('That Google account is already used by another account.')
  })

  it('an outcome that fails to collect is shown in the card, not swallowed', async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: 'Alex', providers: [], passkeys: [cred('cred-1')] }
    mocks.fbLinkOutcome.mockImplementation(async () => { throw Object.assign(new Error('Firebase: Error (auth/network-request-failed).'), { code: 'auth/network-request-failed' }) })
    await render()
    await act(async () => {})
    await act(async () => {})
    expect(host.textContent).toContain('The network failed. Check your connection and try again.')
  })

  it('a Google account already in use by someone else gets the plain message, not the raw error', async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: 'Alex', providers: [], passkeys: [cred('cred-1')] }
    mocks.fbLinkGoogle.mockImplementation(async () => { throw Object.assign(new Error('Firebase: Error (auth/credential-already-in-use).'), { code: 'auth/credential-already-in-use' }) })
    await render()
    await click(btn('Link Google'))
    expect(mocks.toast).toHaveBeenCalledWith('That Google account is already used by another account.')
    // …and the same sentence stands in the card, not only in the passing toast.
    expect(host.textContent).toContain('That Google account is already used by another account.')
  })

  it('an address Firebase has not approved gets its plain sentence, not the raw error', async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: 'Alex', providers: [], passkeys: [cred('cred-1')] }
    mocks.fbLinkGoogle.mockImplementation(async () => { throw Object.assign(new Error('Firebase: Error (auth/auth-domain-config-required).'), { code: 'auth/auth-domain-config-required' }) })
    await render()
    await click(btn('Link Google'))
    expect(mocks.toast).toHaveBeenCalledWith('This address is not approved for Google sign-in.')
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.stringContaining('Firebase: Error'))
  })

  it('an unlisted Firebase code gets the generic sentence with the code kept visible', async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: 'Alex', providers: [], passkeys: [cred('cred-1')] }
    mocks.fbLinkGoogle.mockImplementation(async () => { throw Object.assign(new Error('Firebase: Error (auth/too-many-requests).'), { code: 'auth/too-many-requests' }) })
    await render()
    await click(btn('Link Google'))
    expect(mocks.toast).toHaveBeenCalledWith('Something went wrong with Google sign-in. (auth/too-many-requests)')
  })

  it('a pending link that came back with an error is reported in plain words, once, on the next view', async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: 'Alex', providers: [], passkeys: [cred('cred-1')] }
    mocks.fbLinkOutcome.mockImplementation(async () => ({ error: true, code: 'auth/credential-already-in-use', message: 'Firebase: Error (auth/credential-already-in-use).' }))
    await render()
    await act(async () => {})
    await act(async () => {})
    expect(mocks.toast).toHaveBeenCalledWith('That Google account is already used by another account.')
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.stringContaining('Firebase: Error'))
    expect(host.textContent).toContain('That Google account is already used by another account.')
  })

  it('a Google-first account: unlink is locked, and the first passkey asks for a username', async () => {
    mocks.user = googleUser
    mocks.methods = { username: null, providers: ['google.com'], passkeys: [] }
    await render()
    expect(host.textContent).toContain('friend@gmail.com')
    expect(btn('Unlink').disabled).toBe(true)
    await click(btn('Add a passkey'))
    const input = host.querySelector('input')
    expect(input).toBeTruthy()
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      set.call(input, 'NewName')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(btn('Add a passkey'))
    expect(mocks.fbAddPasskeyLinked).toHaveBeenCalledWith('NewName')
  })

  it('with two passkeys a remove is offered, confirmed, then sent to the server', async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: 'Alex', providers: [], passkeys: [cred('cred-1'), cred('cred-2')] }
    await render()
    const removeBtns = [...host.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Remove')
    expect(removeBtns.length).toBe(2)
    expect(removeBtns[0].disabled).toBe(false)
    await click(removeBtns[0])
    expect(mocks.sheets.length).toBe(1)
    expect(mocks.sheets[0].title).toBe('Remove this passkey?')
    await act(async () => { await mocks.sheets[0].onConfirm() })
    expect(mocks.fbRemovePasskey).toHaveBeenCalledWith('cred-1')
  })

  it('with Google linked, the last passkey CAN be removed and Google CAN be unlinked', async () => {
    mocks.user = { ...passkeyUser, email: 'alex@gmail.com', providers: ['google.com'] }
    mocks.methods = { username: 'Alex', providers: ['google.com'], passkeys: [cred('cred-1')] }
    await render()
    expect(btn('Remove').disabled).toBe(false)
    expect(btn('Unlink').disabled).toBe(false)
    expect(host.textContent).not.toContain('only way in')
  })
})


describe("SignInMethods account switch", () => {
  it("never shows the previous account list after switching accounts in place", async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: "Alex", providers: [], passkeys: [cred("cred-1"), cred("cred-2")] }
    await render()
    expect(btn("Remove")).toBeTruthy()
    // Sign out and into another account without leaving Settings; its list load fails.
    mocks.fbSignInMethods.mockImplementation(async () => { throw new Error("offline") })
    await act(async () => {
      for (const fn of [...mocks.authListeners]) fn({ user: googleUser, ready: true })
    })
    await act(async () => {})
    expect(btn("Remove")).toBeFalsy()
    expect(host.textContent).toContain("Try again")
  })

  it("a typed username does not carry to the next account", async () => {
    mocks.user = googleUser
    mocks.methods = { username: null, providers: ["google.com"], passkeys: [] }
    await render()
    await click(btn("Add a passkey"))
    const input = host.querySelector("input")
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set
      set.call(input, "HalfTyped")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(host.querySelector("input").value).toBe("HalfTyped")
    await act(async () => {
      for (const fn of [...mocks.authListeners]) fn({ user: { ...googleUser, uid: "u3", email: "other@gmail.com" }, ready: true })
    })
    await act(async () => {})
    expect(host.querySelector("input")).toBeFalsy() // ask-name form reset for the new account
  })

  it("an in-flight action finishing after a switch does not toast for the new account", async () => {
    mocks.user = passkeyUser
    mocks.methods = { username: "Alex", providers: [], passkeys: [cred("cred-1")] }
    let release
    mocks.fbLinkGoogle.mockImplementation(() => new Promise(r => { release = () => r({ redirect: false }) }))
    await render()
    await act(async () => { btn("Link Google").click() })
    await act(async () => {
      for (const fn of [...mocks.authListeners]) fn({ user: googleUser, ready: true })
    })
    await act(async () => { release() })
    await act(async () => {})
    expect(mocks.toast).not.toHaveBeenCalledWith("Google linked")
  })
})
