// While the page scrolls, its content runs under the phone's status bar (the page is
// drawn full-bleed, viewport-fit=cover). #app's top padding clears the bar only at
// rest — the padding scrolls away with the page — and the connection bar covers the
// band only while a banner is up, which a signed-in, backed-up app does not show.
// The .sat-shield strip is the always-mounted ground for that band.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8')
const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8')

describe('status bar shield', () => {
  it('paints the page ground over exactly the top inset, under the connection bar', () => {
    const rule = css.match(/\.sat-shield\{([^}]*)\}/)?.[1] || ''
    expect(rule).toContain('position:fixed')
    expect(rule).toContain('height:var(--sat)')
    expect(rule).toContain('pointer-events:none')
    // the connection bar sits at z-index 45; the shield stays under it
    expect(rule).toContain('z-index:44')
    expect(rule).toContain('background:color-mix(in srgb,var(--bg) 94%,transparent)')
  })

  it('falls back to the solid ground where backdrop-filter is unknown', () => {
    expect(css).toMatch(/@supports not \(\(backdrop-filter:blur\(1px\)\) or \(-webkit-backdrop-filter:blur\(1px\)\)\)\{\s*\.sat-shield\{background:var\(--bg\)\}/)
  })

  it('is mounted with the fixed chrome, outside #app, beside the banner', () => {
    expect(app).toMatch(/<div className="sat-shield" aria-hidden="true" \/>\s*<SyncBanner \/>/)
  })
})
