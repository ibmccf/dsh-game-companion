/** Internal scene states: policy, boundary and log naming. */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BOUNDARY_STATES,
  SCENE_STATE,
  SUPPRESSING_STATES,
  isBoundaryState,
  isSuppressingState,
  sceneStateOf,
} from '../lib/scene-state.js'

test('historical kinds map to one normalized state', () => {
  assert.equal(sceneStateOf('dialogue'), SCENE_STATE.narrative)
  assert.equal(sceneStateOf('revelation'), SCENE_STATE.narrative)
  assert.equal(sceneStateOf('menu'), SCENE_STATE.menu)
  assert.equal(sceneStateOf('credits'), SCENE_STATE.credits)
  assert.equal(sceneStateOf('transition'), SCENE_STATE.transition)
  assert.equal(sceneStateOf('external-ui'), SCENE_STATE.externalUi)
  assert.equal(sceneStateOf('ending-narrative'), SCENE_STATE.endingNarrative)
  assert.equal(sceneStateOf('something-else'), SCENE_STATE.unknown)
})

test('only menu/credits/external/transition suppress automatic output', () => {
  for (const kind of SUPPRESSING_STATES) assert.equal(isSuppressingState(kind), true, kind)
  assert.equal(isSuppressingState('ending-narrative'), false)
  assert.equal(isSuppressingState('dialogue'), false)
  assert.equal(isBoundaryState('ending-narrative'), true)
  assert.equal(isBoundaryState('dialogue'), false)
  for (const kind of BOUNDARY_STATES) assert.equal(isBoundaryState(kind), true, kind)
})
