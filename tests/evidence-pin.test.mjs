/** Evidence frames survive rolling frame pruning. */

import assert from 'node:assert/strict'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
    await pruneFrames(dir, 1, { pin: (path) => path === pinned })
    await access(pinned)
    await access(newest)
    await assert.rejects(access(middle))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
