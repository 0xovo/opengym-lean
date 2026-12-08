import { afterEach, describe, expect, it, vi } from 'vitest'

// The auth domain derivation: a build whose env carries no VITE_FB_AUTH_DOMAIN
// must still hand Firebase Auth the project's own auth domain, or every Google
// sign-in and link dies client-side with auth/auth-domain-config-required.
const BASE_ENV = {
  VITE_FIREBASE: '1',
  VITE_FB_API_KEY: 'key-x',
  VITE_FB_PROJECT_ID: 'opengym-lean',
  VITE_FB_APP_ID: '1:000:web:abc',
}

async function loadConfig(extra = {}) {
  vi.resetModules()
  for (const [k, v] of Object.entries({ ...BASE_ENV, ...extra })) vi.stubEnv(k, v)
  if (!('VITE_FB_AUTH_DOMAIN' in extra)) vi.stubEnv('VITE_FB_AUTH_DOMAIN', '')
  return import('./firebase-config.js')
}

afterEach(() => { vi.unstubAllEnvs() })

describe('firebase-config authDomain', () => {
  it('derives <projectId>.firebaseapp.com when the env carries no auth domain', async () => {
    const m = await loadConfig()
    expect(m.firebaseConfig.authDomain).toBe('opengym-lean.firebaseapp.com')
    expect(m.firebaseEnabled).toBe(true)
  })

  it('an explicit VITE_FB_AUTH_DOMAIN wins over the derivation', async () => {
    const m = await loadConfig({ VITE_FB_AUTH_DOMAIN: 'auth.example.com' })
    expect(m.firebaseConfig.authDomain).toBe('auth.example.com')
  })

  it('no project id means no derivation and Firebase mode stays off', async () => {
    const m = await loadConfig({ VITE_FB_PROJECT_ID: '' })
    expect(m.firebaseConfig.authDomain).toBe('')
    expect(m.firebaseEnabled).toBe(false)
  })
})
