/**
 * Source-level wiring for the settings page's "鱼你一起" backend option.
 *
 * The client half cannot be imported in Node (it registers into the browser's
 * module loader), so this pins the three places the new backend must appear:
 * the select, the draft normalisation, and the save-time normalisation — plus
 * the panel that reports the in-process pet's state.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')

test('the "显示在哪" select offers the new pet', () => {
  assert.match(source, /\{ value: 'fish-withu', label: '鱼你一起（dsh-fish-withu）' \}/)
  assert.match(source, /hint: '把陪看的一句话交给外部窗口显示：dsh-pet 是现成的桌面宠物；鱼你一起（dsh-fish-withu）/)
})

test('both petBackend normalisers accept fish-withu', () => {
  const allowlists = source.match(/'standalone', 'fish-withu'/g) || []
  assert.equal(allowlists.length, 2, 'the draft kind and the save-time normaliser both list it')
})

test('the fish-withu panel is defined and wired to its two host routes', () => {
  assert.match(source, /function FishWithUPanel\(\)/)
  assert.match(source, /fetch\('\/dsh-game-companion\/pet-fish-withu\/status'/)
  assert.match(source, /fetch\('\/dsh-game-companion\/pet-fish-withu\/test', \{ method: 'POST'/)
  assert.match(source, /petKind === 'fish-withu'/)
})

test('the endpoint row is only shown for dsh-pet and webhook', () => {
  // fish-withu has no URL: the select must not fall through to the "后端地址" row.
  const index = source.indexOf(": petKind === 'fish-withu'")
  const endpoint = source.indexOf("{ label: '后端地址'", index)
  assert.ok(index > 0, 'the fish-withu branch exists')
  assert.ok(endpoint > index, 'the endpoint row comes after that branch')
})

test('the two script switches are carried by the form', () => {
  assert.match(source, /FIELDS\.push\('fishWithUScript', 'fishWithUTone'\)/)
  assert.match(source, /if \(next\.fishWithUScript === undefined\) next\.fishWithUScript = true/)
  assert.match(source, /if \(next\.fishWithUTone === undefined\) next\.fishWithUTone = false/)
  assert.match(source, /if \(key === 'fishWithUScript'\) value = value !== false/)
  assert.match(source, /if \(key === 'fishWithUTone'\) value = value === true/)
})

test('strict tags are an opt-in Fish with U setting, independent of the script switch', () => {
  const branch = source.indexOf(": petKind === 'fish-withu'")
  const connection = source.indexOf("label: '连接与测试'", branch)
  const strictRow = source.indexOf("label: '严格动作标签'", branch)
  assert.ok(strictRow > branch && strictRow < connection)
  assert.match(source.slice(strictRow, connection), /checked: draft\.values\.fishWithURequireTag === true,\s*disabled,\s*onChange: \(on\) => update\('fishWithURequireTag', on\)/)
  assert.match(source, /FIELDS\.push\('fishWithURequireTag'\)/)
  assert.match(source, /if \(next\.fishWithURequireTag === undefined\) next\.fishWithURequireTag = false/)
  assert.match(source, /if \(key === 'fishWithURequireTag'\) value = value === true/)
})

test('the fish-withu panel offers 脚本 and 语气词 before the connection test', () => {
  const branch = source.indexOf(": petKind === 'fish-withu'")
  const connection = source.indexOf("label: '连接与测试'", branch)
  const script = source.indexOf("label: '脚本'", branch)
  const tone = source.indexOf("label: '语气词'", branch)
  assert.ok(script > branch && tone > script, 'both switches live in the fish-withu branch')
  assert.ok(connection > tone, 'the connection panel stays last')
  // The tone switch is meaningless while the script switch is off.
  assert.match(source, /disabled: disabled \|\| draft\.values\.fishWithUScript === false/)
})
