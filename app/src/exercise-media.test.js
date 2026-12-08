// The exercise media pin. The app loads every built-in still and clip from
// <app>/exercise-media/ (lib/exercises.js), and the files live in
// app/public/exercise-media, which Vite copies into the built app — so both
// deploy shapes (the demo built from app/ alone, and the sync-server deploy
// that copies the app build) carry them. A tree without them still builds
// and runs; every exercise picture just 404s behind the placeholder tile.
// This pin keeps the catalogue and the shipped media from drifting apart:
// every file the catalogue names has to be in the repo.
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const mediaRoot = fileURLToPath(new URL('../public/exercise-media', import.meta.url))
const data = readFileSync(new URL('./lib/exercises-data.js', import.meta.url), 'utf8')

const stills = new Set()
const clips = new Set()
for (const m of data.matchAll(/"img":"([^"]+)"/g)) stills.add(m[1])
for (const m of data.matchAll(/"gif":"([^"]+)"/g)) clips.add(m[1])
for (const m of data.matchAll(/"(?:fv|mv)":"([^"]+)"/g)) { stills.add(m[1] + '.webp'); clips.add(m[1] + '.mp4') }

describe('exercise media', () => {
  it('ships every still and clip the catalogue names under app/public/exercise-media', () => {
    expect(stills.size).toBeGreaterThan(5000)
    expect(clips.size).toBeGreaterThan(5000)
    const missing = []
    for (const f of stills) if (!existsSync(join(mediaRoot, 'still', f))) missing.push('still/' + f)
    for (const f of clips) if (!existsSync(join(mediaRoot, 'clip', f))) missing.push('clip/' + f)
    expect(missing).toEqual([])
  })
})
