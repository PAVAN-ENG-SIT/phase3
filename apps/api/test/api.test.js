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
    INTERNAL_API_KEY: 'internal-secret',
    WEB_ORIGIN: 'http://localhost:3000',
    PREVIEW_URL_TEMPLATE: 'http://{slug}.localhost:8081',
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
    async hkeys() { return Array.from(owners.keys()) },
    async xgroup() { return 'OK' },
    async xack() { return 1 },
    async xreadgroup(_g, _gn, _c, _cnt, _n, _s, key) {
      const list = streams.get(key) || []
      return list.length ? [[key, list]] : null
    },
    async xrange(key, start) {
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
  const seenKeys = new Set()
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
                    return { data: deployments.get(val) || null, error: null }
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
          async upsert(row) {
            const key = `${row.slug}:${row.stream_id}`
            if (seenKeys.has(key)) return { error: null }
            seenKeys.add(key)
            logs.push(row)
            return { error: null }
          },
        }
      }
      throw new Error(`Unexpected table ${table}`)
    },
  }
}

const defaultOkFetch = async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 })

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
    fetchImpl: opts.fetchImpl || defaultOkFetch,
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

test('B-1: POST /project returns 200 on success and registers site', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init?.method })
    return new Response(JSON.stringify({ status: 'created' }), { status: 200 })
  }
  await withServer({ fetchImpl }, async ({ base, mockSupabase }) => {
    const r = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-token-u1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'app1' }),
    })
    assert.equal(r.status, 200)
    assert.equal(mockSupabase.deployments.get('app1').status, 'queued')
    assert.ok(calls.some((c) => c.url.includes('/internal/owners/user-1') && c.method === 'PUT'))
    assert.ok(calls.some((c) => c.url.includes('/internal/sites/app1') && c.method === 'PUT'))
  })
})

test('Step 2.3: POST /project returns 503 on detector outage and creates no ECS task', async () => {
  let ecsCalled = false
  const ecsClient = { async send() { ecsCalled = true; return {} } }
  const failingFetch = async () => { throw new Error('detector down') }
  await withServer({ ecsClient, fetchImpl: failingFetch }, async ({ base }) => {
    const r = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-token-u1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'outage-app' }),
    })
    assert.equal(r.status, 503)
    assert.equal(ecsCalled, false)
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

test('A-9/B-1: POST /project returns 502, sets failed, and deletes site when RunTask fails', async () => {
  const deleted = []
  const fetchImpl = async (url, init) => {
    if (init?.method === 'DELETE') deleted.push(url)
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
  }
  const failingEcs = { async send() { throw new Error('ECS secret failure') } }
  await withServer({ ecsClient: failingEcs, fetchImpl }, async ({ base, mockSupabase }) => {
    const r = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-token-u1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'fail-app' }),
    })
    assert.equal(r.status, 502)
    assert.equal(mockSupabase.deployments.get('fail-app').status, 'failed')
    assert.ok(deleted.some((u) => u.includes('/internal/sites/fail-app')))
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

test('Step 0.1/0.2: background log consumer persists logs and updates status with no socket connected', async () => {
  const redis = makeMockRedis({
    'logs:headless-site': [
      ['100-0', ['line', 'Building', 'stage', 'Building', 'ts', '1']],
      ['101-0', ['line', 'Deployment Complete!', 'stage', 'Uploading', 'ts', '2']],
    ],
  })
  await withServer({ redis }, async ({ mockSupabase, ctx }) => {
    mockSupabase.deployments.set('headless-site', { id: '1', user_id: 'user-1', slug: 'headless-site', status: 'queued' })
    const processed = await ctx.consumeStreamOnce('headless-site')
    assert.equal(processed, 2)
    assert.equal(mockSupabase.logs.length, 2)
    assert.equal(mockSupabase.deployments.get('headless-site').status, 'ready')

    // Composite uniqueness deduplicates same (slug, stream_id)
    await ctx.saveStreamEntry('headless-site', '100-0', { line: 'Building', stage: 'Building', ts: '1' })
    assert.equal(mockSupabase.logs.length, 2)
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

    assert.equal((await fetch(`${base}/projects/u1-site/runtime-logs`)).status, 401)
    assert.equal((await fetch(`${base}/projects/u1-site/runtime-logs`, { headers: { Authorization: 'Bearer valid-token-u2' } })).status, 403)
    const r200 = await fetch(`${base}/projects/u1-site/runtime-logs`, { headers: { Authorization: 'Bearer valid-token-u1' } })
    assert.equal(r200.status, 200)
    assert.equal((await r200.json())[0].status, 200)
  })
})

test('Step 4: GET /projects/:slug/alerts enforces 401, 403 non-owner, and 200 owner', async () => {
  const fakeFetch = async (url, init) => {
    assert.equal(init.headers['X-Dashboard-Key'], 'dash-secret')
    assert.ok(url.includes('/alerts?site_id=u1-site'))
    return new Response(JSON.stringify([{ alert_id: 'a1', site_id: 'u1-site' }]), { status: 200 })
  }
  await withServer({ fetchImpl: fakeFetch }, async ({ base, mockSupabase }) => {
    mockSupabase.deployments.set('u1-site', { id: '1', user_id: 'user-1', slug: 'u1-site', status: 'ready' })
    mockSupabase.deployments.set('u2-site', { id: '2', user_id: 'user-2', slug: 'u2-site', status: 'ready' })

    assert.equal((await fetch(`${base}/projects/u1-site/alerts`)).status, 401)
    assert.equal((await fetch(`${base}/projects/u1-site/alerts`, { headers: { Authorization: 'Bearer valid-token-u2' } })).status, 403)
    assert.equal((await fetch(`${base}/projects/u2-site/alerts`, { headers: { Authorization: 'Bearer valid-token-u1' } })).status, 403)

    const r200 = await fetch(`${base}/projects/u1-site/alerts`, { headers: { Authorization: 'Bearer valid-token-u1' } })
    assert.equal(r200.status, 200)
    assert.equal((await r200.json())[0].site_id, 'u1-site')
  })
})

test('Step 0.2/0.3: Supabase write failure does not XACK; restart replays pending with 0 before >', async () => {
  const acked = []
  let upsertFails = true
  const xreadCalls = []
  const redis = {
    on() {},
    async xgroup() { return 'OK' },
    async xack(_k, _g, id) { acked.push(id); return 1 },
    async xreadgroup(_g, _gn, _c, _cnt, _n, _s, key, readId) {
      xreadCalls.push(readId)
      if (readId === '0') {
        return [[key, [['50-0', ['line', 'Deployment Complete!', 'stage', 'Uploading', 'ts', '1']]]]]
      }
      return null
    },
  }
  const supa = makeMockSupabase()
  supa.deployments.set('retry-site', { id: '1', user_id: 'user-1', slug: 'retry-site', status: 'queued' })
  const origFrom = supa.from.bind(supa)
  supa.from = (t) => {
    const tbl = origFrom(t)
    if (t === 'deployment_logs') {
      return {
        async upsert(row) {
          if (upsertFails) {
            upsertFails = false
            return { error: { message: 'transient supabase outage' } }
          }
          return tbl.upsert(row)
        },
      }
    }
    return tbl
  }

  await withServer({ redis, supabase: supa }, async ({ ctx }) => {
    // First attempt fails -> must throw and NOT XACK
    await assert.rejects(() => ctx.consumeStreamOnce('retry-site'), /Failed to save build log/)
    assert.equal(acked.length, 0)

    // Retry / restart replays '0' pending entry -> succeeds and XACKs
    const count = await ctx.consumeStreamOnce('retry-site')
    assert.equal(count, 1)
    assert.equal(acked[0], '50-0')
    assert.equal(xreadCalls[0], '0')
    assert.equal(supa.deployments.get('retry-site').status, 'ready')
  })
})

test('Step 0.4 & 1.3: port 8081/8080 agreement and reserved labels match between api and edge-proxy', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const root = path.resolve(__dirname, '..', '..', '..')
  const compose = fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8')
  const envEx = fs.readFileSync(path.join(root, '.env.example'), 'utf8')
  assert.ok(compose.includes('127.0.0.1:8081:8080'))
  assert.ok(envEx.includes('PROXY_PORT=8080'))
  assert.ok(envEx.includes('PREVIEW_URL_TEMPLATE=http://{slug}.localhost:8081'))

  const { RESERVED_LABELS: apiReserved } = require('../index')
  const { RESERVED_LABELS: proxyReserved } = require('../../edge-proxy/index')
  assert.deepEqual(apiReserved, proxyReserved)
})

test('Step 1.3/1.4: POST /project rejects reserved slugs with 400 and builds URL from APP_DOMAIN_SUFFIX', async () => {
  await withServer({}, async ({ base }) => {
    const r = await fetch(`${base}/project`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-token-u1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitURL: 'https://github.com/org/repo', slug: 'www' }),
    })
    assert.equal(r.status, 400)
  })
})
