// @vitest-environment happy-dom
// Unchecking a set takes back the rest that set's tick started (2026-11-04),
// against the real stores: the countdown the tick started is the untick's to stop, and
// stopping it is stopRest, so the booking the tick made with the server push is
// cancelled by the same call that cancels it for Skip. A signed-in user is what makes
// the timer book (and cancel) at all, so the api posts below are the booking and its
// cancellation seen end to end.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'

vi.mock('../lib/sound.js', () => ({ beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn() }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})), beacon: vi.fn() }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))
const posts = path => api.mock.calls.filter(c => c[0] === path)

let root
let container

function setActive() {
  const S = clone(DEF)
  S.active = {
    id: 'uncheck-rest', d: '2026-11-04', start: Date.now(), routineId: null,
    name: 'Uncheck rest test', bw: null, cur: 0,
    entries: [{
      id: 'bench',
      target: { sets: 3, reps: 5 },
      sets: [
        { w: 60, r: 5, done: false },
        { w: 60, r: 5, done: false },
        { w: 60, r: 5, done: false },
      ],
    }],
  }
  useStore.setState({ S, user: { name: 'Test' } })
}

function renderWorkout() {
  setActive()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}

async function tick(index) {
  const box = container.querySelectorAll('[role="checkbox"]')[index]
  expect(box).toBeTruthy()
  await act(async () => { box.dispatchEvent(new Event('click', { bubbles: true })) })
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  api.mockClear()
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
  useStore.setState({ S: clone(DEF), user: null })
  root = null
  container = null
})

afterEach(() => {
  if (root) act(() => root.unmount())
  if (container) container.remove()
  useUI.getState().stopRest()
  useUI.getState().stopWork()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('unchecking a set takes back the rest it started (real stores)', () => {
  it('books the rest on the tick and cancels the booking on the untick', async () => {
    renderWorkout()
    await tick(0)
    expect(useUI.getState().timer).toMatchObject({ forIdx: 0, forSet: 0 })
    expect(posts('/api/push/rest-timer')).toHaveLength(1)
    expect(posts('/api/push/rest-timer/cancel')).toHaveLength(0)

    await tick(0)
    expect(useStore.getState().S.active.entries[0].sets[0].done).toBe(false)
    expect(useUI.getState().timer).toBeNull()
    expect(posts('/api/push/rest-timer/cancel')).toHaveLength(1)
  })

  it('an untick of an earlier set leaves the rest a later set started running', async () => {
    renderWorkout()
    await tick(0)
    await tick(1)
    expect(useUI.getState().timer).toMatchObject({ forIdx: 0, forSet: 1 })
    // One cancel so far, and it is the second tick's startRest replacing the first
    // rest with its own. The untick of the earlier set must add none of its own.
    expect(posts('/api/push/rest-timer/cancel')).toHaveLength(1)

    await tick(0)
    expect(useUI.getState().timer).toMatchObject({ forIdx: 0, forSet: 1 })
    expect(posts('/api/push/rest-timer/cancel')).toHaveLength(1)

    await tick(1)
    expect(useUI.getState().timer).toBeNull()
    expect(posts('/api/push/rest-timer/cancel')).toHaveLength(2)
  })
})
