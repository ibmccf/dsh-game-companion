/** Evidence frames survive rolling frame pruning. */

import assert from 'node:assert/strict'
import { access, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { pruneFrames } from '../lib/capture.js'

test('pinned evidence frames are kept while old unpinned frames are removed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-evidence-pin-'))
  try {
    const pinned = join(dir, 'frame-old-evidence.png')
    const middle = join(dir, 'frame-middle.png')
    const newest = join(dir, 'frame-newest.png')
    await writeFile(pinned, 'a')
    await writeFile(middle, 'b')
    await writeFile(newest, 'c')
    // The three writes land in the same millisecond often enough that the
    // mtime sort is a tie; pruning then keeps whichever name readdir returned
    // first. Stamp the order the test means instead of hoping for clock drift.
    const base = Date.now() - 10_000
    await utimes(pinned, new Date(base), new Date(base))
    await utimes(middle, new Date(base + 1000), new Date(base + 1000))
    await utimes(newest, new Date(base + 2000), new Date(base + 2000))
    await pruneFrames(dir, 1, { pin: (path) => path === pinned })
    await access(pinned)
    await access(newest)
    await assert.rejects(access(middle))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
