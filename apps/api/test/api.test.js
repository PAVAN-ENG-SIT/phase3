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
    DETECTOR_API_URL: 'http://127.0.0.1:8000',
    DASHBOARD_API_KEY: 'dash-secret',
    WEB_ORIGIN: 'http://localhost:3000',
    PREVIEW_URL_TEMPLATE: 'http://{slug}.localhost:8080',
  }
}

function makeMockRedis(initialStreams = {}) {
  const owners = new Map()
  const streams = new Map(Object.entries(initialStreams))
  return {
    streams,
    on() {},
    async hexists(hash, key) { return owners.has(key) ? 1 : 0 },
    async hget(hash, key) { return owners.get(key) || null },
    async hset(hash, key, val) { owners.set(key, val); return 1 },
    async hsetnx(hash, key, val) { if (owners.has(key)) return 0; owners.set(key, val); return 1 },
    async hdel(hash, key) { return owners.delete(key) ? 1 : 0 },
    async xrange(key, start, end) {
      const list = streams.get(key) || []
      if (start === '-') return list
      const after = start.startsWith('(') ? start.slice(1) : start
      return list.filter(([id]) => id > after)
    },
  }
}

function makeMockSupabase(tokens = { 'valid-token-u1': 'user-1', 'valid-token-u2': 'user-2' }) {
  const deployments = new Map()
  const logs = []
  const seenStreamIds = new Set()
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
          async upsert(row, opts = {}) {
            if (opts.onConflict === 'stream_id' && seenStreamIds.has(row.stream_id)) {
              return { error: null }
            }
            if (row.stream_id) seenStreamIds.add(row.stream_id)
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
  const mockRedis = opts.redis || makeMockRedis()
  const mockSupabase = opts.supabase || makeMockSupabase()
  const mockEcs = opts.ecsClient || { async send() { return { tasks: [{ taskArn: 'arn:aws:ecs:test' }] } } }
  const makeReader = opts.makeReader || (() => ({
    on() {},
    disconnect() {},
    async xread() {
      await new Promise((r) => setTimeout(r, 30))
      return null
    },
  }))

  const ctx = createApiApp({
    env,
    redis: mockRedis,
    makeReader,
    ecsClient: mockEcs,
    supabase: mockSupabase,
    fetchImpl: opts.fetchImpl,
  })
  const server = http.createServer(ctx.app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  const socketServer = http.createServer()
  ctx.io.attach(socketServer)
  await new Promise((resolve) => socketServer.listen(0, '127.0.0.1', resolve))
  const socketPort = socketServer.address().port

  try {
    await fn({ base: `http://127.0.0.1:${port}`, socketUrl: `http://127.0.0.1:${socketPort}`, mockSupabase, mockRedis, ctx })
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
      client.emit('subscribe', { slug: 'u1-site', lastId: '0-0' })
    })
    assert.equal(errMsg, 'Forbidden channel')
    client.disconnect()
  })
})

test('Phase 2: saveStreamEntry deduplicates stream_id and updates status to ready or failed', async () => {
  await withServer({}, async ({ mockSupabase, ctx }) => {
    mockSupabase.deployments.set('site-a', { id: '1', user_id: 'user-1', slug: 'site-a', status: 'queued' })
    await ctx.saveStreamEntry('site-a', '100-0', { line: 'Building...', stage: 'Building', ts: '1' })
    await ctx.saveStreamEntry('site-a', '100-0', { line: 'Building...', stage: 'Building', ts: '1' })
    assert.equal(mockSupabase.logs.length, 1)

    await ctx.saveStreamEntry('site-a', '101-0', { line: 'Deployment Complete!', stage: 'Uploading', ts: '2' })
    assert.equal(mockSupabase.deployments.get('site-a').status, 'ready')

    mockSupabase.deployments.set('site-b', { id: '2', user_id: 'user-1', slug: 'site-b', status: 'queued' })
    await ctx.saveStreamEntry('site-b', '200-0', { line: 'Deployment failed: exit 1', stage: 'log', ts: '3' })
    assert.equal(mockSupabase.deployments.get('site-b').status, 'failed')
  })
})

test('Phase 2: socket backlog-then-live and reconnect with lastId avoids duplicates/gaps', async () => {
  const initialStreams = {
    'logs:stream-site': [
      ['1-0', ['line', 'Cloning repository', 'stage', 'Cloning repository', 'ts', '1']],
      ['2-0', ['line', 'Installing dependencies', 'stage', 'Installing dependencies', 'ts', '2']],
    ],
  }
  const redis = makeMockRedis(initialStreams)
  let liveEmitted = false
  const makeReader = () => ({
    on() {},
    disconnect() {},
    async xread(_c, _n, _b, _ms, _s, _k, cursor) {
      if (!liveEmitted && cursor === '2-0') {
        liveEmitted = true
        return [['logs:stream-site', [['3-0', ['line', 'Deployment Complete!', 'stage', 'Uploading', 'ts', '3']]]]]
      }
      await new Promise((r) => setTimeout(r, 30))
      return null
    },
  })

  await withServer({ redis, makeReader }, async ({ socketUrl, mockSupabase }) => {
    mockSupabase.deployments.set('stream-site', { id: '1', user_id: 'user-1', slug: 'stream-site', status: 'queued' })

    // First client connects from 0-0 -> receives 1-0, 2-0 (backlog) then 3-0 (live)
    const c1 = ioClient(socketUrl, { auth: { token: 'valid-token-u1' }, transports: ['websocket'] })
    const received1 = []
    await new Promise((resolve) => {
      c1.on('connect', () => c1.emit('subscribe', { slug: 'stream-site', lastId: '0-0' }))
      c1.on('message', (m) => {
        received1.push(JSON.parse(m))
        if (received1.length === 3) resolve()
      })
    })
    c1.disconnect()
    assert.deepEqual(received1.map((r) => r.id), ['1-0', '2-0', '3-0'])

    // Reconnect client with lastId='1-0' -> receives only 2-0 (no 1-0 duplicate)
    const c2 = ioClient(socketUrl, { auth: { token: 'valid-token-u1' }, transports: ['websocket'] })
    const received2 = []
    await new Promise((resolve) => {
      c2.on('connect', () => c2.emit('subscribe', { slug: 'stream-site', lastId: '1-0' }))
      c2.on('message', (m) => {
        received2.push(JSON.parse(m))
        if (received2.length === 1) resolve()
      })
    })
    c2.disconnect()
    assert.deepEqual(received2.map((r) => r.id), ['2-0'])
  })
})

test('Phase 2: GET /projects/:slug/runtime-logs enforces 401, 403 non-owner, and 200 owner', async () => {
  const fakeFetch = async (url, init) => {
    assert.equal(init.headers['X-Dashboard-Key'], 'dash-secret')
    assert.ok(url.includes('site_id=u1-site'))
    return new Response(JSON.stringify([{ id: '1-0', method: 'GET', path: '/', status: 200 }]), { status: 200 })
  }
  await withServer({ fetchImpl: fakeFetch }, async ({ base, mockSupabase }) => {
    mockSupabase.deployments.set('u1-site', { id: '1', user_id: 'user-1', slug: 'u1-site', status: 'ready' })

    const r401 = await fetch(`${base}/projects/u1-site/runtime-logs`)
    assert.equal(r401.status, 401)

    const r403 = await fetch(`${base}/projects/u1-site/runtime-logs`, {
      headers: { Authorization: 'Bearer valid-token-u2' },
    })
    assert.equal(r403.status, 403)

    const r200 = await fetch(`${base}/projects/u1-site/runtime-logs`, {
      headers: { Authorization: 'Bearer valid-token-u1' },
    })
    assert.equal(r200.status, 200)
    const rows = await r200.json()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].status, 200)
  })
})
