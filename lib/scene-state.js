/**
 * Lightweight internal scene state.
 *
 * The 2026-12-05 review mixed three different things under one `scene.kind`:
 * reply policy (menu/credits silence), tension (a scare), and segment (a new
 * run). This module names the state that policy reads; tension stays an event
 * layer (the scare gate), never a scene state.
 *
 * `kind` keeps the historical labels for existing call sites; `state` is the
 * normalized value used in logs and new checks.
 *
 * @module dsh-game-companion/lib/scene-state
 */

export const SCENE_STATE = Object.freeze({
  narrative: 'narrative',
  gameplay: 'gameplay',
  menu: 'menu',
  externalUi: 'external-ui',
  transition: 'transition',
  endingNarrative: 'ending-narrative',
  credits: 'credits',
  unknown: 'unknown',
})

/** States that silence automatic output while they are current. */
export const SUPPRESSING_STATES = Object.freeze(['menu', 'credits', 'external-ui', 'transition'])

/** States that mark a real segment boundary (queued lines must be dropped). */
export const BOUNDARY_STATES = Object.freeze(['menu', 'credits', 'external-ui', 'transition', 'ending-narrative'])

/**
 * @param {string} kind historical scene kind or a normalized state
 * @returns {string} one of SCENE_STATE
 */
export function sceneStateOf(kind) {
  switch (String(kind || '')) {
    case 'dialogue':
    case 'revelation':
    case 'emotional':
    case 'narrative':
      return SCENE_STATE.narrative
    case 'gameplay':
      return SCENE_STATE.gameplay
    case 'menu':
      return SCENE_STATE.menu
    case 'credits':
      return SCENE_STATE.credits
    case 'transition':
      return SCENE_STATE.transition
    case 'external-ui':
    case 'externalUi':
      return SCENE_STATE.externalUi
    case 'ending-narrative':
    case 'endingNarrative':
      return SCENE_STATE.endingNarrative
    default:
      return SCENE_STATE.unknown
  }
}

export function isSuppressingState(kind) {
  return SUPPRESSING_STATES.includes(sceneStateOf(kind))
}

export function isBoundaryState(kind) {
  return BOUNDARY_STATES.includes(sceneStateOf(kind))
}
