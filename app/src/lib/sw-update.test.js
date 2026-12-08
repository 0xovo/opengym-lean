// @vitest-environment node

/* Update delivery in the page (lib/sw-update.js): the worker half already
 * takes over promptly (skipWaiting + claim in public/sw.js); this half has
 * to notice the new worker and apply it. Faked navigator.serviceWorker,
 * document and registration, in the style of the other sw*.test.js files:
 * the thing under test is the shipped module, driven through its real
 * listeners. */
import { describe, expect, it, vi } from 'vitest'
import { startSwUpdate } from './sw-update.js'

function fakeEnv({ controller = { id: 'old-worker' }, safe = true } = {}) {
  const registration = { update: vi.fn(async () => {}) }
  const swListeners = new Map()
  const sw = {
    controller,
    register: vi.fn(async () => registration),
    addEventListener: (type, fn) => { if (!swListeners.has(type)) swListeners.set(type, new Set()); swListeners.get(type).add(fn) },
    removeEventListener: (type, fn) => { swListeners.get(type)?.delete(fn) },
    fire: type => { for (const fn of [...(swListeners.get(type) || [])]) fn() },
    listenerCount: type => swListeners.get(type)?.size || 0,
  }
  const docListeners = new Map()
  const doc = {
    visibilityState: 'visible',
    addEventListener: (type, fn) => { if (!docListeners.has(type)) docListeners.set(type, new Set()); docListeners.get(type).add(fn) },
    removeEventListener: (type, fn) => { docListeners.get(type)?.delete(fn) },
    fire: type => { for (const fn of [...(docListeners.get(type) || [])]) fn() },
    listenerCount: type => docListeners.get(type)?.size || 0,
  }
  const reload = vi.fn()
  const isReloadSafe = vi.fn(() => safe)
  const nav = { serviceWorker: sw }
  return { registration, sw, doc, reload, isReloadSafe, nav }
}

const start = env => startSwUpdate({ nav: env.nav, doc: env.doc, reload: env.reload, isReloadSafe: env.isReloadSafe })

describe('sw-update registration', () => {
  it('registers sw.js with updateViaCache none, so update checks never read sw.js from the HTTP cache', async () => {
    const env = fakeEnv()
    const stop = start(env)
    await stop.ready
    expect(env.sw.register).toHaveBeenCalledTimes(1)
    expect(env.sw.register).toHaveBeenCalledWith('sw.js', { updateViaCache: 'none' })
    stop()
  })

  it('calls registration.update() once at startup', async () => {
    const env = fakeEnv()
    const stop = start(env)
    const reg = await stop.ready
    expect(reg).toBe(env.registration)
    expect(env.registration.update).toHaveBeenCalledTimes(1)
    stop()
  })

  it('a failed registration resolves to null and never throws', async () => {
    const env = fakeEnv()
    env.sw.register = vi.fn(async () => { throw new Error('no worker here') })
    const stop = start(env)
    await expect(stop.ready).resolves.toBeNull()
    // Visibility returns and controller changes stay harmless without one.
    env.doc.fire('visibilitychange')
    env.sw.fire('controllerchange')
    stop()
  })

  it('without serviceWorker support it is a no-op', async () => {
    const stop = startSwUpdate({ nav: {}, doc: fakeEnv().doc, reload: vi.fn(), isReloadSafe: () => true })
    await expect(stop.ready).resolves.toBeNull()
    expect(() => stop()).not.toThrow()
  })
})

describe('sw-update visibility checks', () => {
  it('checks again every time the document becomes visible, and not when it hides', async () => {
    const env = fakeEnv()
    const stop = start(env)
    await stop.ready
    expect(env.registration.update).toHaveBeenCalledTimes(1)

    env.doc.visibilityState = 'visible'
    env.doc.fire('visibilitychange')
    expect(env.registration.update).toHaveBeenCalledTimes(2)

    env.doc.fire('visibilitychange')
    expect(env.registration.update).toHaveBeenCalledTimes(3)

    env.doc.visibilityState = 'hidden'
    env.doc.fire('visibilitychange')
    expect(env.registration.update).toHaveBeenCalledTimes(3)

    env.doc.visibilityState = 'visible'
    env.doc.fire('visibilitychange')
    expect(env.registration.update).toHaveBeenCalledTimes(4)
    stop()
  })

  it('stop() removes the listeners, so a stopped page checks and reloads no more', async () => {
    const env = fakeEnv()
    const stop = start(env)
    await stop.ready
    stop()
    expect(env.doc.listenerCount('visibilitychange')).toBe(0)
    expect(env.sw.listenerCount('controllerchange')).toBe(0)
    env.doc.fire('visibilitychange')
    env.sw.fire('controllerchange')
    expect(env.registration.update).toHaveBeenCalledTimes(1)
    expect(env.reload).not.toHaveBeenCalled()
  })
})

describe('sw-update controllerchange reload', () => {
  it('reloads when a new worker takes control of a page that already had a controller', async () => {
    const env = fakeEnv({ controller: { id: 'old-worker' } })
    const stop = start(env)
    await stop.ready
    env.sw.fire('controllerchange')
    expect(env.reload).toHaveBeenCalledTimes(1)
    stop()
  })

  it('reloads exactly once, however many controllerchange events arrive', async () => {
    const env = fakeEnv()
    const stop = start(env)
    await stop.ready
    env.sw.fire('controllerchange')
    env.sw.fire('controllerchange')
    env.sw.fire('controllerchange')
    expect(env.reload).toHaveBeenCalledTimes(1)
    stop()
  })

  it('a first-ever install does not reload: there was no controller at load time', async () => {
    const env = fakeEnv({ controller: null })
    const stop = start(env)
    await stop.ready
    env.sw.fire('controllerchange')
    expect(env.reload).not.toHaveBeenCalled()
    stop()
  })

  it('an active workout suppresses the reload', async () => {
    const env = fakeEnv({ safe: false })
    const stop = start(env)
    await stop.ready
    env.sw.fire('controllerchange')
    expect(env.isReloadSafe).toHaveBeenCalled()
    expect(env.reload).not.toHaveBeenCalled()
    stop()
  })

  it('the safety check runs at controllerchange time, so a workout started after load still suppresses', async () => {
    const env = fakeEnv()
    let safe = true
    env.isReloadSafe = vi.fn(() => safe)
    const stop = startSwUpdate({ nav: env.nav, doc: env.doc, reload: env.reload, isReloadSafe: env.isReloadSafe })
    await stop.ready
    safe = false
    env.sw.fire('controllerchange')
    expect(env.reload).not.toHaveBeenCalled()
    stop()
  })

  it('a later controllerchange reloads once the workout is over and a new update lands', async () => {
    const env = fakeEnv()
    let safe = false
    env.isReloadSafe = vi.fn(() => safe)
    const stop = startSwUpdate({ nav: env.nav, doc: env.doc, reload: env.reload, isReloadSafe: env.isReloadSafe })
    await stop.ready
    env.sw.fire('controllerchange')
    expect(env.reload).not.toHaveBeenCalled()
    safe = true
    env.sw.fire('controllerchange')
    expect(env.reload).toHaveBeenCalledTimes(1)
    stop()
  })
})
