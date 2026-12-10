import assert from 'node:assert/strict'
import test from 'node:test'
import { Config } from '../index.js'

// Run this in DSH's Electron (ELECTRON_RUN_AS_NODE=1) to exercise its packaged
// Schemastery. A stock Node install without Schemastery uses the schema-less path.
test('the real DSH schema loads and validates the recognition settings', {
  skip: !Config && !process.versions.electron ? 'Harness Schemastery is not available in this Node runtime' : false,
}, () => {
  assert.equal(typeof Config, 'function', 'Desktop must expose the Config schema for settings')
  const defaults = Config({})
  assert.equal(defaults.ocrQuality.get(), 'standard')
  assert.equal(defaults.asrQwenDevice.get(), 'cpu')
  assert.equal(defaults.ocrXiaomiPort.get(), 11434)
  const values = Config({ ocrQuality: 'high', asrQwenDevice: 'cuda', ocrXiaomiPort: 24000,
    ocrEngine: 'deepseek-flash', asrEngine: 'deepseek-asr' })
  assert.equal(values.ocrQuality.get(), 'high')
  assert.equal(values.asrQwenDevice.get(), 'cuda')
  assert.equal(values.ocrXiaomiPort.get(), 24000)
  assert.equal(values.ocrEngine.get(), 'deepseek-flash')
  assert.equal(values.asrEngine.get(), 'deepseek-asr')
  for (const invalid of [{ ocrQuality: 'bad' }, { asrQwenDevice: 'bad' }, { ocrXiaomiPort: 1234.5 }, { ocrXiaomiPort: 80 }]) {
    assert.throws(() => Config(invalid))
  }
})
