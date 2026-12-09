export const RESULT_LABELS = Object.freeze({
  'not-run': '没做', 'no-result': '做了没结果', result: '有结果',
})

/** Result describes the requested channel's output, not merely service health. */
export function resultState({ attempted = false, hasResult = false, reason = '' } = {}) {
  const state = hasResult ? 'result' : attempted ? 'no-result' : 'not-run'
  return { state, label: RESULT_LABELS[state], reason }
}
