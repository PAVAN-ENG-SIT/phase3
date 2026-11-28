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
    SUPABASE_URL: 'https://proj.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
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

function makeMockSupabase(tokens = { 'valid-token-u1': 'user-1', 'valid-token-u2': 'user-2' }) {
  const deployments = new Map()
  const logs = []
  return {
    deployments,
    logs,
    auth: {
      async getUser(token) {
        const uid = tokens[token]
        if (!uid) return { data: { user: null }, error: new Error('Invalid token') }
        return { data: { user: { id: uid } }, error: null }
      },
    },
    from(table) {
      if (table === 'deployments') {
        return {
          select() {
            return {
              eq(col, val) {
                return {
                  async maybeSingle() {
                    const row = deployments.get(val) || null
                    return { data: row, error: null }
                  },
                }
              },
            }
          },
          async insert(row) {
            if (deployments.has(row.slug)) {
              return { error: { code: '23505', message: 'duplicate' } }
            }
            deployments.set(row.slug, { id: `id-${row.slug}`, ...row })
            return { error: null }
          },
          update(patch) {
            return {
              async eq(col, val) {
                const cur = deployments.get(val)
                if (cur) deployments.set(val, { ...cur, ...patch })
                return { error: null }
              },
            }
          },
        }
      }
      if (table === 'deployment_logs') {
        return {
          async insert(row) {
            logs.push(row)
            return { error: null }
          },
        }
      }
      throw new Error(`Unexpected table ${table}`)
    },
  }
}

async function withServer(opts = {}, fn) {
  const env = makeEnv()
  const mockRedis = makeMockRedis()
  const mockSupabase = opts.supabase || makeMockSupabase()
  const mockEcs = opts.ecsClient || { async send() { return { tasks: [{ taskArn: 'arn:aws:ecs:test' }] } } }

  const ctx = createApiApp({ env, redis: mockRedis, subscriber: mockRedis, ecsClient: mockEcs, supabase: mockSupabase })
  const server = http.createServer(ctx.app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  const socketServer = http.createServer()
  ctx.io.attach(socketServer)
  await new Promise((resolve) => socketServer.listen(0, '127.0.0.1', resolve))
  const socketPort = socketServer.address().port

  try {
    await fn({ base: `http://127.0.0.1:${port}`, socketUrl: `http://127.0.0.1:${socketPort}`, mockSupabase, ctx })
  } finally {
    ctx.io.close()
    socketServer.close()
    server.close()
  }
}

test('A-9/B-1: POST /project returns 401 without token', async () => {
  await withServer({}, async ({ base }) => {
    const r = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'app1' }),
    })
    assert.equal(r.status, 401)
  })
})

test('A-9/B-1: POST /project returns 401 with invalid token', async () => {
  await withServer({}, async ({ base }) => {
    const r = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer bad-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'app1' }),
    })
    assert.equal(r.status, 401)
  })
})

test('B-1: POST /project returns 400 for bad gitURL', async () => {
  await withServer({}, async ({ base }) => {
    const r = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-token-u1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'http://evil.com/repo', slug: 'app1' }),
    })
    assert.equal(r.status, 400)
  })
})

test('B-1: POST /project returns 400 for bad slug', async () => {
  await withServer({}, async ({ base }) => {
    const r = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-token-u1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: '../bad' }),
    })
    assert.equal(r.status, 400)
  })
})

test('B-1: POST /project returns 200 on success and creates queued deployment', async () => {
  await withServer({}, async ({ base, mockSupabase }) => {
    const r = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-token-u1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'app1' }),
    })
    assert.equal(r.status, 200)
    const body = await r.json()
    assert.equal(body.data.projectSlug, 'app1')
    assert.equal(mockSupabase.deployments.get('app1').status, 'queued')
  })
})

test('B-1: POST /project returns 409 for duplicate slug', async () => {
  await withServer({}, async ({ base }) => {
    await fetch(`${base}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-token-u1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'dup-app' }),
    })
    const r = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-token-u2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'dup-app' }),
    })
    assert.equal(r.status, 409)
  })
})

test('A-9/B-1: POST /project returns 502 and sets deployment status failed when RunTask fails', async () => {
  const failingEcs = { async send() { throw new Error('ECS secret failure') } }
  await withServer({ ecsClient: failingEcs }, async ({ base, mockSupabase }) => {
    const r = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-token-u1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'fail-app' }),
    })
    assert.equal(r.status, 502)
    assert.equal(mockSupabase.deployments.get('fail-app').status, 'failed')
  })
})

test('A-9/B-1: socket subscribe refused for another user slug', async () => {
  await withServer({}, async ({ socketUrl, mockSupabase }) => {
    mockSupabase.deployments.set('u1-site', { id: '1', user_id: 'user-1', slug: 'u1-site', status: 'queued' })
    const client = ioClient(socketUrl, {
      auth: { token: 'valid-token-u2' },
      transports: ['websocket'],
    })
    await new Promise((resolve, reject) => {
      client.on('connect', resolve)
      client.on('connect_error', reject)
    })
    const errMsg = await new Promise((resolve) => {
      client.on('error', resolve)
      client.emit('subscribe', 'logs:u1-site')
    })
    assert.equal(errMsg, 'Forbidden channel')
    client.disconnect()
  })
})

test('A-9: saveLog inserts deployment_logs row and updates status to ready or failed', async () => {
  await withServer({}, async ({ mockSupabase, ctx }) => {
    mockSupabase.deployments.set('site-a', { id: '1', user_id: 'user-1', slug: 'site-a', status: 'queued' })
    await ctx.saveLog('logs:site-a', JSON.stringify({ log: 'Building...' }))
    assert.equal(mockSupabase.logs.length, 1)
    assert.equal(mockSupabase.deployments.get('site-a').status, 'queued')

    await ctx.saveLog('logs:site-a', JSON.stringify({ log: 'Deployment Complete!' }))
    assert.equal(mockSupabase.deployments.get('site-a').status, 'ready')

    mockSupabase.deployments.set('site-b', { id: '2', user_id: 'user-1', slug: 'site-b', status: 'queued' })
    await ctx.saveLog('logs:site-b', JSON.stringify({ log: 'Deployment failed: exit 1' }))
    assert.equal(mockSupabase.deployments.get('site-b').status, 'failed')
  })
})
