// @vitest-environment happy-dom
// Mid-workout autosave (F1), Home side: an offered cloud backup of a running workout
// (store pendingActive — a session this device could not prove was its own) is
// presented by the today row exactly as a running workout is presented —
// "{name} (in progress)" with a Resume tag — and tapping the row resumes it into
// S.active and opens the workout screen. It is never auto-started on render.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { useStore } from '../store/useStore.js'
import { startFlow } from '../sheets.jsx'
import Home from './Home.jsx'

const nav = vi.fn()
vi.mock('react-router-dom', () => ({ useNavigate: () => nav }))
vi.mock('../sheets.jsx', () => ({
  starterPlanSheet: vi.fn(), bwSheet: vi.fn(), goalSheet: vi.fn(), dayOverrideSheet: vi.fn(),
  calendarSheet: vi.fn(), startFlow: vi.fn(), bwDeltaColor: () => '', weighInsSheet: vi.fn(),
}))

const routines = [{ id: 'r1', name: 'Push', emoji: null, ex: [{ id: '0025' }] }]
const foreign = {
  id: 'run-foreign', name: 'Legs', start: 1234, cur: 0,
  entries: [{ id: '0030', sets: [{ w: 80, r: 5, done: true }] }],
}

let host, root
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  nav.mockClear(); startFlow.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); useStore.setState({ pendingActive: null }) })

const setS = (over = {}) => useStore.setState(s => ({
  S: {
    ...s.S, routines, dayPlan: {}, workouts: [], active: null, weighIn: false,
    week: { 0: ['r1'], 1: ['r1'], 2: ['r1'], 3: ['r1'], 4: ['r1'], 5: ['r1'], 6: ['r1'] }, ...over,
  },
  user: null,
  pendingActive: { active: foreign, deviceId: 'dev_other456', unit: 'kg', updatedAt: 100 },
}))
const mount = () => act(() => root.render(<Home />))

describe('Home — an offered cloud backup of a running workout', () => {
  it('presents it like a running workout: in progress, with a Resume tag', () => {
    setS(); mount()
    const row = host.querySelector('.today-row')
    expect(row.querySelector('.ttl').textContent).toBe('Legs (in progress)')
    expect(row.querySelector('.tag').textContent).toBe('Resume')
    // Rendering the offer started nothing.
    expect(useStore.getState().S.active).toBeNull()
    expect(nav).not.toHaveBeenCalled()
  })

  it('tapping the row resumes the backup on this device and opens it', () => {
    setS(); mount()
    const row = host.querySelector('.today-row')
    act(() => { row.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(useStore.getState().S.active?.id).toBe('run-foreign')
    expect(useStore.getState().pendingActive).toBeNull()
    expect(nav).toHaveBeenCalledWith('/workout')
    expect(startFlow).not.toHaveBeenCalled()
  })

  it('a live session still wins the row over an offer', () => {
    setS({ active: { id: 'run-live', name: 'Push', start: Date.now(), cur: 0, entries: [] } })
    mount()
    const row = host.querySelector('.today-row')
    expect(row.querySelector('.ttl').textContent).toBe('Push (in progress)')
    act(() => { row.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(useStore.getState().S.active?.id).toBe('run-live')
  })
})
