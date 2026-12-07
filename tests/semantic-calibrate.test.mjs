/** The calibration tool's arithmetic, pinned on small hand-checked inputs. */
import assert from 'node:assert/strict'
import test from 'node:test'

import { nearestEarlier, parseCsv, summarise, textsFromCsv, textsFromText } from '../tools/semantic-calibrate.mjs'

test('csv parsing keeps quoted commas and doubled quotes', () => {
  const { header, rows } = parseCsv('a,b\n"x,y","he said ""hi"""\n1,2\n')
  assert.deepEqual(header, ['a', 'b'])
  assert.deepEqual(rows, [['x,y', 'he said "hi"'], ['1', '2']])
})

test('a column is required and named when missing', () => {
  const csv = 'time,text\n1,hello\n2,\n3,world\n'
  assert.deepEqual(textsFromCsv(csv, 'text'), ['hello', 'world'])
  assert.throws(() => textsFromCsv(csv, 'nope'), /column not found: nope/)
})

test('plain text input drops blank lines', () => {
  assert.deepEqual(textsFromText(' a \n\n b\r\n'), ['a', 'b'])
})

test('each line is compared only with the lines before it', () => {
  const nearest = nearestEarlier([[1, 0], [0, 1], [0.9, 0.1]])
  assert.equal(nearest.length, 2)
  assert.equal(nearest[0].score, 0)
  assert.equal(nearest[1].bestIndex, 0)
  assert.ok(Math.abs(nearest[1].score - 0.9) < 1e-9)
  assert.deepEqual(nearestEarlier([[1, 0]]), [])
})

test('summarise bands and drop counts follow the scores', () => {
  const nearest = [
    { index: 1, score: 0.62, bestIndex: 0 },
    { index: 2, score: 0.83, bestIndex: 1 },
    { index: 3, score: 0.91, bestIndex: 0 },
    { index: 4, score: 0.96, bestIndex: 2 },
  ]
  const report = summarise(nearest, [0.8, 0.9, 0.95])
  assert.equal(report.bands['0.60'], 1)
  assert.equal(report.bands['0.80'], 1)
  assert.equal(report.bands['0.90'], 1)
  assert.equal(report.bands['0.95'], 1)
  assert.deepEqual(report.drops.map((row) => row.dropped), [3, 2, 1])
  assert.equal(report.top[0].score, 0.96)
})
