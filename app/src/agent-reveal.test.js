// The one-time token reveal in Settings → Agent connections opens mid-page,
// above the form that made it. Scrolled to the top of the screen it used to
// land flush under the status bar, its first lines under the clock (owner
// report 2026-11-06), and its token, address and client config wrapped with
// word-break:break-all, which shattered them mid-word at the box edge. The
// .agent-reveal rules in index.css carry the fix: a scroll margin that lands
// the panel below the status bar and the connection bar, and overflow-wrap
// wrapping that breaks on natural points first. These pins keep both halves
// from quietly falling out.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8')
const card = readFileSync(new URL('./components/AgentConnections.jsx', import.meta.url), 'utf8')

describe('agent token reveal panel', () => {
  it('lands below the status bar and the connection bar when scrolled to the top', () => {
    const rule = css.match(/\.agent-reveal\{([^}]*)\}/)?.[1] || ''
    expect(rule).toContain('scroll-margin-top:calc(var(--sat) + var(--conn) + 12px)')
  })

  it('wraps the token, address and config on natural break points first', () => {
    const rule = css.match(/\.agent-reveal code,\.agent-reveal pre\{([^}]*)\}/)?.[1] || ''
    expect(rule).toContain('overflow-wrap:anywhere')
  })

  it('is the class the reveal renders with, with no inline break-all left to override it', () => {
    expect(card).toContain('className="agent-reveal"')
    expect(card).not.toContain("wordBreak: 'break-all'")
  })
})
