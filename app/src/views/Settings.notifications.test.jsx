// @vitest-environment happy-dom
// @vitest-environment-options { "url": "https://gym.test/" }
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from './Settings.jsx'
import { PAGES, pageVisible, searchSettings } from './settings-pages.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// Settings → Reminders → Notifications (the dedicated screen): the permission
// state as the platform reports it, the Turn on tap that asks from the tap
// and runs the enable path on a grant, the denial state, and the test
// notification through the local layer. Before this screen the permission
// was only ever asked by the old card's switch toggle, so anyone who never
// flipped it was never asked at all.
const mocks = vi.hoisted(() => {
  const state = {
    S: null, fb: false, pushOn: false, navs: [], toast: vi.fn(), user: { id: 'u1', name: 'One' },
    requestPermission: vi.fn(async () => 'granted'),
    enablePush: vi.fn(async () => {}), disablePush: vi.fn(async () => {}),
    showRestDone: vi.fn(async () => true),
  }
  state.snapshot = () => ({
    S: state.S, user: state.user, sync: null, config: null,
    update: mut => { const next = structuredClone(state.S); mut(next); state.S = next },
    replaceState: vi.fn(), setUser: vi.fn(), pullState: vi.fn(), pushState: vi.fn(), setUnit: vi.fn(),
    resetEverything: vi.fn(), resetDemo: vi.fn(), importBackup: vi.fn(), importConflict: vi.fn(),
  })
  return state
})
vi.mock('../store/useStore.js', () => {
  const useStore = selector => selector ? selector(mocks.snapshot()) : mocks.snapshot()
  useStore.getState = mocks.snapshot
  return { useStore, DEF: { reminder: { time: '17:30' } }, hasData: () => false }
})
vi.mock('../store/useUI.js', () => {
  const snap = () => ({ toast: mocks.toast, openSheet: vi.fn() })
  const useUI = selector => selector ? selector(snap()) : snap()
  useUI.getState = snap
  return { useUI }
})
vi.mock('react-router-dom', () => ({
  useNavigate: () => (...a) => mocks.navs.push(a),
  useParams: () => ({}), useLocation: () => ({ state: null }), Navigate: () => null,
}))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})), webauthnOK: () => false, passkeyLogin: vi.fn(), passkeyRegister: vi.fn(), IS_ANDROID: false }))
vi.mock('../lib/push.js', () => ({
  pushSupported: () => true,
  enablePush: mocks.enablePush, disablePush: mocks.disablePush,
  sendTestPush: vi.fn(), syncPushSubscription: vi.fn(() => Promise.resolve(mocks.pushOn)),
}))
vi.mock('../lib/firebase-config.js', async importOriginal => {
  const real = await importOriginal()
  return { ...real, FIREBASE_MODE: false, get firebaseEnabled() { return mocks.fb } }
})
vi.mock('../lib/rest-notify.js', async importOriginal => {
  const real = await importOriginal()
  return { ...real, showRestDoneNotification: mocks.showRestDone }
})
vi.mock('../lib/wakelock.js', () => ({ wakeLockSupported: () => true }))
vi.mock('../lib/mobile.js', () => ({ MOBILE: false, isAndroid: () => Promise.resolve(false), shareExport: vi.fn(), shareExportBlob: vi.fn(), syncReminder: vi.fn() }))
vi.mock('../sheets.jsx', () => ({
  starterPlanSheet: vi.fn(), confirmSheet: vi.fn(), importFromApp: vi.fn(), importFromHevy: vi.fn(),
  equipmentProfileSheet: vi.fn(), plateInventorySheet: vi.fn(), dumbbellInventorySheet: vi.fn(), menuSheet: vi.fn(),
}))

globalThis.__APP_VERSION__ ??= 'test'

let host, root
const setPermission = (perm, answer) => {
  mocks.requestPermission.mockReset()
  mocks.requestPermission.mockImplementation(async () => { globalThis.Notification.permission = answer ?? perm; return answer ?? perm })
  globalThis.Notification = { permission: perm, requestPermission: mocks.requestPermission }
}
beforeEach(() => {
  mocks.S = {
    unit: 'kg', restSec: 90, restPauseSec: 15, sound: false, vibrate: true, effort: 'none', gifSize: 'full', lang: 'en',
    workouts: [], routines: [], exWeights: {}, equipProfiles: [], reminder: { on: false, time: '17:30' },
  }
  mocks.fb = false
  mocks.user = { id: 'u1', name: 'One' }
  mocks.pushOn = false
  mocks.navs = []
  mocks.toast = vi.fn()
  mocks.enablePush.mockClear()
  mocks.disablePush.mockClear()
  mocks.showRestDone.mockClear()
  localStorage.removeItem('gym_rest_notify')
  setPermission('default')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete globalThis.Notification
})

const mount = async (page = 'notifications') => { await act(async () => { root.render(<Settings page={page} />) }) }
const button = label => [...host.querySelectorAll('.btn')].find(b => b.textContent.trim() === label)
const rowTitled = title => [...host.querySelectorAll('.lrow')].find(r => r.querySelector('.lrow-t')?.textContent === title)

describe('the permission state, read live', () => {
  it('shows "not asked yet" with the Turn on button, and does not ask on mount', async () => {
    await mount()
    expect(rowTitled('Permission').querySelector('.lrow-v').textContent).toBe('Not asked yet')
    expect(host.textContent).toContain('Your browser will ask when you turn notifications on.')
    expect(button('Turn on notifications')).toBeTruthy()
    expect(mocks.requestPermission).not.toHaveBeenCalled()
  })

  it('shows "Allowed" when granted, with the switch and no Turn on button', async () => {
    setPermission('granted')
    localStorage.setItem('gym_rest_notify', '1')
    await mount()
    expect(rowTitled('Permission').querySelector('.lrow-v').textContent).toBe('Allowed')
    expect(host.textContent).toContain('Rest alerts will show as notifications on this device.')
    expect(button('Turn on notifications')).toBeFalsy()
    expect(rowTitled('Notifications').querySelector('[role="switch"]').getAttribute('aria-checked')).toBe('true')
    expect(mocks.requestPermission).not.toHaveBeenCalled()
  })

  it('shows "Blocked" when denied, with where to turn it back on', async () => {
    setPermission('denied')
    await mount()
    expect(rowTitled('Permission').querySelector('.lrow-v').textContent).toBe('Blocked')
    expect(host.textContent).toContain('Notifications are blocked. Turn them on again in your browser or system settings.')
    expect(button('Turn on notifications')).toBeTruthy()
  })

  it('says plainly when there is no Notification API, and offers no dead button', async () => {
    delete globalThis.Notification
    await mount()
    expect(host.textContent).toContain('This browser cannot show notifications, so rest alerts are not available here.')
    expect(button('Turn on notifications')).toBeFalsy()
  })
})

describe('turning on', () => {
  it('asks from the tap, then runs the enable path and persists the local choice on a grant', async () => {
    setPermission('default', 'granted')
    await mount()
    await act(async () => { button('Turn on notifications').click() })
    expect(mocks.requestPermission).toHaveBeenCalledTimes(1)
    expect(mocks.enablePush).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('gym_rest_notify')).toBe('1')
    expect(mocks.toast).toHaveBeenCalledWith('Notifications on')
    await mount()
    expect(rowTitled('Permission').querySelector('.lrow-v').textContent).toBe('Allowed')
  })

  it('a denial updates the screen to the blocked state and enables nothing', async () => {
    setPermission('default', 'denied')
    await mount()
    await act(async () => { button('Turn on notifications').click() })
    expect(mocks.requestPermission).toHaveBeenCalledTimes(1)
    expect(mocks.enablePush).not.toHaveBeenCalled()
    expect(localStorage.getItem('gym_rest_notify')).not.toBe('1')
    expect(rowTitled('Permission').querySelector('.lrow-v').textContent).toBe('Blocked')
    expect(host.textContent).toContain('Notifications are blocked. Turn them on again in your browser or system settings.')
  })

  it('in the Firebase build the same tap persists the local layer and subscribes', async () => {
    mocks.fb = true
    setPermission('default', 'granted')
    await mount()
    expect(host.textContent).toContain('A push is also booked for when the app is closed, when the server side is set up.')
    await act(async () => { button('Turn on notifications').click() })
    expect(localStorage.getItem('gym_rest_notify')).toBe('1')
    expect(mocks.enablePush).toHaveBeenCalledTimes(1)
  })

  it('in the local build the footer says alerts show while the app is alive, and on return', async () => {
    await mount()
    expect(host.textContent).toContain('If a rest ends while you are away, the alert shows when you come back.')
  })
})

describe('the test notification', () => {
  it('fires the local layer notification when permission is granted', async () => {
    setPermission('granted')
    await mount()
    await act(async () => { button('Send test notification').click() })
    expect(mocks.showRestDone).toHaveBeenCalledWith('Rest’s over. Next set!')
    expect(mocks.toast).toHaveBeenCalledWith('Test sent! Should pop up any second')
  })

  it('explains instead of failing silently when permission is not granted', async () => {
    setPermission('default')
    await mount()
    await act(async () => { button('Send test notification').click() })
    expect(mocks.showRestDone).not.toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenCalledWith('Turn on notifications first, then try the test again.')
  })
})

describe('the Reminders page doorway', () => {
  it('the notifications row names the state and leads to the screen', async () => {
    setPermission('default')
    await mount('reminders')
    const row = rowTitled('Push notifications')
    expect(row).toBeTruthy()
    expect(row.querySelector('.lrow-s').textContent).toBe('Rest-timer alerts, sent as notifications.')
    expect(row.querySelector('.lrow-v').textContent).toBe('Not asked yet')
    expect(row.querySelector('[role="switch"]')).toBeNull()
    await act(async () => { row.click() })
    expect(mocks.navs.at(-1)).toEqual(['/settings/notifications'])
  })
})

// B1 (Hunter B, HIGH): in the Firebase build, sign-in enters through the
// store's guest door (views/Login.jsx calls setGuest(true) even after a
// Firebase sign-in), so the store user is never set. Every gate that keyed
// on that user — the Reminders page's visibility and its search entries —
// made the notifications flow unreachable there, restNotifyEnabled() could
// never be turned on, and no rest alert was ever booked. The gates now key
// on the Firebase build itself (ctx.fb), not on the store server user.
describe('Firebase build reachability (B1)', () => {
  const guestWeb = {
    user: null, mobile: false, android: false, demo: false, wakeOK: true, hasMedia: false, pwOn: false, webauthn: false,
    sound: true, playOnSilent: false, canVibrate: true, vibrate: true, profiles: false, nameLang: false,
    pushOK: true, reminderOn: false, nudge: false, autoBackup: false, synced: false, installTip: false, androidWeb: false,
  }
  const fbGuest = { ...guestWeb, fb: true }

  it('the Reminders page, and so the Notifications route under it, resolves with no store user in Firebase mode', () => {
    expect(pageVisible('reminders', fbGuest)).toBe(true)
    // SettingsRoute guards a page by its parent: notifications hangs under reminders.
    expect(PAGES.notifications.parent).toBe('reminders')
    expect(pageVisible(PAGES.notifications.parent, fbGuest)).toBe(true)
    // A self-hosted guest is unchanged: no account, no phone, no Firebase build, no page.
    expect(pageVisible('reminders', guestWeb)).toBe(false)
  })

  it('the search finds the notifications screen and its rows in Firebase mode with no store user', () => {
    const tr = s => s
    const hits = searchSettings('notifications', fbGuest, tr)
    expect(hits.map(h => h.title)).toContain('Notifications')
    expect(searchSettings('turn on notifications', fbGuest, tr).map(h => h.title)).toContain('Turn on notifications')
    expect(searchSettings('test notification', fbGuest, tr).map(h => h.title)).toEqual(['Send test notification'])
    expect(searchSettings('test notification', guestWeb, tr)).toEqual([])
  })

  it('the doorway row renders and the full turn-on flow works with no store user in Firebase mode', async () => {
    mocks.user = null
    mocks.fb = true
    setPermission('default', 'granted')
    await mount('reminders')
    const row = rowTitled('Notifications')
    expect(row).toBeTruthy()
    await act(async () => { row.click() })
    expect(mocks.navs.at(-1)).toEqual(['/settings/notifications'])
    await mount('notifications')
    await act(async () => { button('Turn on notifications').click() })
    expect(localStorage.getItem('gym_rest_notify')).toBe('1')
    expect(mocks.enablePush).toHaveBeenCalledTimes(1)
  })
})

describe('the new strings in every locale pack', () => {
  const packs = import.meta.glob('../locales/*.js', { eager: true, import: 'default' })
  const NEW_KEYS = [
    'Turn on notifications', 'Turn off notifications', 'Permission', 'Allowed', 'Blocked', 'Not asked yet',
    'Notifications are blocked. Turn them on again in your browser or system settings.',
    'Your browser will ask when you turn notifications on.',
    'This browser cannot show notifications, so rest alerts are not available here.',
    'Turn on notifications first, then try the test again.',
    'Rest alerts will show as notifications on this device.',
    'A rest alert shows on this device when a rest ends. A push is also booked for when the app is closed, when the server side is set up.',
    'A rest alert shows while the app is open or still running. If a rest ends while you are away, the alert shows when you come back.',
  ]
  it('has all 18 packs, each carrying every new key, none blank', () => {
    expect(Object.keys(packs)).toHaveLength(18)
    for (const [file, pack] of Object.entries(packs)) {
      for (const k of NEW_KEYS) {
        expect(Object.hasOwn(pack, k), `${file} is missing ${k}`).toBe(true)
        expect(String(pack[k]).trim(), `${file} has a blank ${k}`).not.toBe('')
      }
    }
  })
  it('every pack has the same number of keys', () => {
    const counts = Object.values(packs).map(p => Object.keys(p).length)
    expect(new Set(counts).size).toBe(1)
  })
})
