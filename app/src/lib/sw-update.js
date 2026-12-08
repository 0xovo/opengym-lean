// Update delivery for the web build: making sure a newly deployed build actually
// reaches and applies on an installed client, instead of the client silently
// running a cached old build forever.
//
// The worker itself (public/sw.js) already does its half: its cache name carries
// a build stamp, install precaches strictly and calls skipWaiting(), and
// activate sweeps old build caches and calls clients.claim(). So a new worker
// takes control promptly once the browser knows about it.
//
// The missing half was here, in the page:
//   - the browser only checks for a new worker on navigation, throttled, and
//     only if sw.js itself is not served from the HTTP cache;
//   - an already-open page keeps running the OLD bundle after the new worker
//     takes control, until a manual reload;
//   - an installed home-screen app that iOS resumes from suspension instead
//     of cold-launching may never navigate again, so it could run a stale
//     build indefinitely.
//
// This module closes those gaps, in the smallest honest way:
//   - register with updateViaCache: 'none', so update checks never read sw.js
//     itself from the HTTP cache;
//   - call registration.update() once at startup and again every time the
//     document becomes visible, so a resumed installed app checks on return;
//   - on controllerchange, reload exactly once — but only when this page
//     already had a controller at load time (a first-ever install must not
//     reload a page that is already running the current build), and never
//     while a reload is unsafe (a workout in progress: the caller reports
//     that through isReloadSafe; when it says no, the reload is skipped and
//     the next cold open or manual reload converges, since the new worker
//     is already in control).
//
// The reload guard is a plain in-memory flag: it lives for this page load
// only, which is exactly the scope that prevents a loop (a reloaded page
// starts fresh, and if it still had an old controller it would be the new
// page's own decision, not a chain from this one). No storage flag is used,
// so a suppressed or completed reload can never wedge a later update.

/**
 * Start service-worker update delivery.
 *
 * @param {object} [options]
 * @param {() => boolean} [options.isReloadSafe] Reports whether reloading
 *   right now is safe. Called at controllerchange time, not at startup, so
 *   it reads live state (main.jsx passes a check on S.active). Defaults to
 *   always safe. If it throws, the reload proceeds: a broken safety check
 *   must not strand the client on an old build forever.
 * @param {object} [options.nav] Navigator-like object (tests).
 * @param {object} [options.doc] Document-like object (tests).
 * @param {() => void} [options.reload] Reload implementation (tests).
 * @returns {Function & { ready: Promise<object|null> }} A stop function that
 *   removes the listeners; `stop.ready` resolves to the registration (or
 *   null when registration was unavailable or failed).
 */
export function startSwUpdate(options = {}) {
  const nav = options.nav ?? (typeof navigator !== 'undefined' ? navigator : null)
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  const reloadFn = options.reload ?? (() => { try { globalThis.location?.reload() } catch { /* no location to reload */ } })
  const isReloadSafe = typeof options.isReloadSafe === 'function' ? options.isReloadSafe : () => true

  const sw = nav?.serviceWorker
  if (!sw || typeof sw.register !== 'function') {
    const stop = () => {}
    stop.ready = Promise.resolve(null)
    return stop
  }

  // Captured synchronously, before register() resolves: whether a worker was
  // already in control when this page loaded. Only then does a later
  // controllerchange mean "a NEW worker replaced the one that served this
  // page", as opposed to the first install claiming a page that was served
  // without any worker.
  const hadController = !!sw.controller
  let reloaded = false
  let stopped = false
  let registration = null

  const tryUpdate = () => {
    if (!registration || stopped) return
    try {
      const p = registration.update()
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch { /* an update check that fails is retried on the next visibility return */ }
  }

  const onVisibilityChange = () => {
    // Only a return to visible counts. A document without a visibilityState
    // is treated as visible on this event, matching the event's meaning.
    if (doc && doc.visibilityState && doc.visibilityState !== 'visible') return
    tryUpdate()
  }

  const onControllerChange = () => {
    if (!hadController) return
    if (reloaded) return
    let safe = true
    try { safe = isReloadSafe() } catch { safe = true }
    if (!safe) return
    reloaded = true
    try { reloadFn() } catch { /* nothing else to do if reload itself refuses */ }
  }

  if (typeof sw.addEventListener === 'function') sw.addEventListener('controllerchange', onControllerChange)
  if (doc && typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', onVisibilityChange)

  const ready = (async () => {
    try {
      registration = await sw.register('sw.js', { updateViaCache: 'none' })
    } catch {
      return null
    }
    // One explicit check at startup, on top of the check register() itself
    // performs: with updateViaCache 'none' it can never be answered from
    // the HTTP cache, and it also covers a registration that was already
    // known to the browser and returned without a fresh check.
    if (!stopped) tryUpdate()
    return registration
  })()

  const stop = () => {
    stopped = true
    if (typeof sw.removeEventListener === 'function') sw.removeEventListener('controllerchange', onControllerChange)
    if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibilityChange)
  }
  stop.ready = ready
  return stop
}
