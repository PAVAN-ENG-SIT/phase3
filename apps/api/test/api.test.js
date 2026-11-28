const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { io: ioClient } = require('socket.io-client')
const { createApiApp } = require('../index')

function makeEnv() {
  return {
    AWS_REGION: 'ap-southeast-2',
    ECS_CLUSTER: 'test-cluster',
    ECS_TASK_DEFINITION: 'test-task',
    ECS_SUBNETS: 'subnet-1',
    ECS_SECURITY_GROUPS: 'sg-1',
    CLOUD_REDIS_URL: 'rediss://nidams_api:test@cloud.example.com:6379',
    PLATFORM_API_TOKEN: 'super-secret-test-token',
    WEB_ORIGIN: 'http://localhost:3000',
    PREVIEW_URL_TEMPLATE: 'http://{slug}.localhost:8080',
  }
}

function makeMockRedis() {
  const owners = new Map()
  return {
    on() {},
    psubscribe(pat, cb) { if (cb) cb(null) },
    async hexists(hash, key) { return owners.has(key) ? 1 : 0 },
    async hget(hash, key) { return owners.get(key) || null },
    async hset(hash, key, val) { owners.set(key, val); return 1 },
    async hsetnx(hash, key, val) { if (owners.has(key)) return 0; owners.set(key, val); return 1 },
    async hdel(hash, key) { return owners.delete(key) ? 1 : 0 },
  }
}

test('E-12: POST /project auth, validation, duplicate, ECS failure, success, and socket subscribe', async () => {
  const env = makeEnv()
  const mockRedis = makeMockRedis()
  let shouldFailEcs = false
  const mockEcs = {
    async send() {
      if (shouldFailEcs) throw new Error('ECS internal secret error details')
      return { tasks: [{ taskArn: 'arn:aws:ecs:test' }] }
    },
  }

  const { app, io } = createApiApp({ env, redis: mockRedis, subscriber: mockRedis, ecsClient: mockEcs })
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  const socketServer = http.createServer()
  io.attach(socketServer)
  await new Promise((resolve) => socketServer.listen(0, '127.0.0.1', resolve))
  const socketPort = socketServer.address().port

  const base = `http://127.0.0.1:${port}`
  const auth = { Authorization: `Bearer ${env.PLATFORM_API_TOKEN}`, 'Content-Type': 'application/json' }

  try {
    // 401 without token
    const r401 = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'my-app' }),
    })
    assert.equal(r401.status, 401)

    // 400 bad gitURL
    const rBadUrl = await fetch(`${base}/project`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ gitURL: 'http://evil.com/repo', slug: 'my-app' }),
    })
    assert.equal(rBadUrl.status, 400)

    // 400 bad slug
    const rBadSlug = await fetch(`${base}/project`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: '../bad' }),
    })
    assert.equal(rBadSlug.status, 400)

    // 200 on success
    const r200 = await fetch(`${base}/project`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'my-app' }),
    })
    assert.equal(r200.status, 200)
    const okBody = await r200.json()
    assert.equal(okBody.data.projectSlug, 'my-app')
    assert.equal(okBody.data.url, 'http://my-app.localhost:8080')

    // 409 duplicate slug
    const r409 = await fetch(`${base}/project`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'my-app' }),
    })
    assert.equal(r409.status, 409)

    // 502 when RunTask fails (no AWS error text leaked)
    shouldFailEcs = true
    const r502 = await fetch(`${base}/project`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'other-app' }),
    })
    assert.equal(r502.status, 502)
    const errBody = await r502.json()
    assert.ok(!JSON.stringify(errBody).includes('ECS internal secret'))

    // Socket subscribe refused for unknown channel
    const client = ioClient(`http://127.0.0.1:${socketPort}`, {
      auth: { token: env.PLATFORM_API_TOKEN },
      transports: ['websocket'],
    })
    await new Promise((resolve, reject) => {
      client.on('connect', resolve)
      client.on('connect_error', reject)
    })
    const errMsg = await new Promise((resolve) => {
      client.on('error', resolve)
      client.emit('subscribe', 'logs:unknown-slug')
    })
    assert.equal(errMsg, 'Forbidden channel')
    client.disconnect()
  } finally {
    io.close()
    socketServer.close()
    server.close()
  }
})
