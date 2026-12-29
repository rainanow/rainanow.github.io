import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../../../assets/js/chat-call-peer.js', import.meta.url), 'utf8')

async function fixture(role, { domestic = true, refresh = 'ok', age = 65 } = {}) {
  let now = Date.now()
  const calls = []
  const current = {
    role, id: 'one', resumeToken: 'initial', phase: 'active', canRestart: true,
    media: Promise.resolve({ getTracks: () => [] }),
  }
  let live = current
  class Peer {
    constructor(config) { this.config = config; this.signalingState = 'stable' }
    getConfiguration() { return this.config }
    setConfiguration(config) { this.config = config; calls.push('updated') }
    async createOffer(options) { assert.equal(options.iceRestart, true); return { type: 'offer' } }
    async createAnswer() { return { type: 'answer' } }
    async setLocalDescription(value) { this.localDescription = value; calls.push(value.type) }
    async setRemoteDescription() { calls.push('remote') }
  }
  const window = { yuloCallNetwork: { preferH264() {} } }
  runInNewContext(source, {
    window, Date: { now: () => now }, setTimeout, clearTimeout, AbortController,
    RTCPeerConnection: Peer, MediaStream: class {},
  })
  const controller = window.createYuloCallPeer({
    getCall: () => live, room: 'general', send: () => true, render() {}, remoteVideo: {},
    audio: { start() {} }, camera: { configureRelay() {} }, finish: () => calls.push('ended'),
    api: async (_, { body }) => {
      calls.push(body.resumeToken)
      const renewing = body.resumeToken === 'renewed'
      if (renewing && refresh === 'hangup') live = null
      if (renewing && refresh === 'offline') throw new TypeError('network')
      return { ok: true, json: async () => ({
        iceServers: [{ urls: renewing ? 'turn:fresh' : 'turn:initial' }],
        iceTransportPolicy: domestic && !(renewing && refresh === 'wrong-route') ? 'relay' : 'all',
        expiresAt: now + 3_600_000,
      }) }
    },
  })
  await controller.connectMedia(current)
  now += age * 60_000
  current.resumeToken = 'renewed'
  controller.remoteSignal(current, role === 'caller'
    ? { action: 'restart' } : { action: 'offer', generation: 1, sdp: 'new' })
  await current.signalQueue
  return { calls, config: current.pc.config }
}

test('长通话主叫重连时使用新会话令牌续签，保留强制中转', async () => {
  const { calls, config } = await fixture('caller')
  assert.deepEqual(calls, ['initial', 'renewed', 'updated', 'offer'])
  assert.equal(config.iceTransportPolicy, 'relay')
  assert.equal(config.iceServers[0].urls, 'turn:fresh')
})

test('被叫在接收重连提议前续签，保留候选策略', async () => {
  const { calls, config } = await fixture('callee', { age: 56 })
  assert.deepEqual(calls, ['initial', 'renewed', 'updated', 'remote', 'answer'])
  assert.equal(config.iceTransportPolicy, 'all')
})

test('自动线路只在临近过期时续签', async () => {
  const early = await fixture('caller', { age: 15, domestic: false })
  assert.deepEqual(early.calls, ['initial', 'offer'])
  const late = await fixture('caller', { domestic: false })
  assert.deepEqual(late.calls, ['initial', 'renewed', 'updated', 'offer'])
  assert.equal(late.config.iceTransportPolicy, 'all')
})

test('接口暂不可用或线路与原通话不符时，不覆盖原连接配置', async () => {
  for (const refresh of ['offline', 'wrong-route']) {
    const { calls, config } = await fixture('caller', { refresh })
    assert.deepEqual(calls, ['initial', 'renewed', 'offer'])
    assert.equal(config.iceServers[0].urls, 'turn:initial')
  }
})

test('续签过程中已挂断，两端均停止协商', async () => {
  for (const role of ['caller', 'callee']) {
    assert.deepEqual((await fixture(role, { refresh: 'hangup' })).calls, ['initial', 'renewed'])
  }
})
