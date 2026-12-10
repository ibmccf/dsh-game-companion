import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../index.js'
import { CaptureAgent } from '../lib/agent-client.js'

test('environment check reports the saved OCR quality without starting Watch', async (t) => {
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { return this })
  const routes = new Map()
  const disposers = []
  const config = { decisionLog: false, captureMode: 'screen' }
  let configured = false
  let credentialLookups = 0
  t.mock.method(globalThis, 'fetch', async () => { assert.fail('OCR self-check must never send a request') })
  apply({
    tools: { register() {} }, systemPrompt: { section() {} }, on() {},
    get(name) {
      if (name === 'credentials') return {
        describe(ref) { assert.equal(ref, 'DEEPSEEK_API_KEY'); credentialLookups += 1; return { configured } },
        resolve() { assert.fail('OCR self-check must not resolve secret bytes') },
      }
    },
    effect(fn) { disposers.push(fn()) },
    inject(deps, fn) {
      if (deps.includes('webServer')) fn({
        effect(register) { register() },
        webServer: { register(route) { routes.set(route.path, route.handler) } },
      })
    },
  }, config)
  const check = () => new Promise((resolve, reject) => {
    const route = routes.get('/dsh-game-companion/selfcheck')
    let status
    route({ method: 'GET', socket: { remoteAddress: '127.0.0.1' } }, {
      writeHead(code) { status = code },
      end(data) {
        const value = JSON.parse(data)
        if (status !== 200) return reject(new Error(value.error))
        resolve(value.checks.find(({ id }) => id === 'ocr'))
      },
    })
  })
  try {
    assert.match((await check()).detail, /RapidOCR · 标准 · CPU.*盯屏关闭/u)
    config.ocrQuality = 'high'
    assert.match((await check()).detail, /RapidOCR · 高精度 · CPU.*盯屏关闭/u)
    config.ocrEngine = 'windows'
    assert.match((await check()).detail, /windows.*盯屏关闭/u)
    config.ocrEngine = 'off'
    assert.match((await check()).detail, /没有启用/u)
    assert.equal(credentialLookups, 0)
    config.ocrEngine = 'deepseek-flash'
    assert.match((await check()).detail, /DeepSeek Flash.*官方 API Key.*自检不会上传素材/u)
    configured = true
    assert.match((await check()).detail, /DeepSeek Flash.*盯屏关闭/u)
    assert.equal(credentialLookups, 2)
    assert.equal(globalThis.fetch.mock.callCount(), 0)
  } finally {
    for (const dispose of disposers) if (typeof dispose === 'function') dispose()
  }
})
