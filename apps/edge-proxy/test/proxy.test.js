const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { EventEmitter } = require('node:events')
const {
  createEdgeProxyApp,
  validateSubdomain,
  sanitizePath,
  getClientIp,
  parseTrustedProxies,
} = require('../index')

test('D-03: validateSubdomain allows valid slugs and rejects localhost/IPs', () => {
  assert.equal(validateSubdomain('my-site1.localhost:8081'), 'my-site1')
  assert.equal(validateSubdomain('a.apps.example.com', '.apps.example.com'), 'a')
  assert.equal(validateSubdomain('localhost:8081'), null)
  assert.equal(validateSubdomain('127.0.0.1:8081'), null)
  assert.equal(validateSubdomain('..bad.localhost'), null)
  assert.equal(validateSubdomain('-bad.localhost'), null)
})

test('D-05: sanitizePath maps trailing slash, strips query, rejects .. and %2e', () => {
  assert.deepEqual(sanitizePath('/'), { pathOnly: '/', mappedPath: '/index.html', queryLength: 0, needsCleanCheck: false })
  assert.deepEqual(sanitizePath('/docs/?q=123'), { pathOnly: '/docs/', mappedPath: '/docs/index.html', queryLength: 5, needsCleanCheck: false })
  assert.deepEqual(sanitizePath('/app.js?v=2'), { pathOnly: '/app.js', mappedPath: '/app.js', queryLength: 3, needsCleanCheck: false })
  assert.deepEqual(sanitizePath('/about'), { pathOnly: '/about', mappedPath: '/about', queryLength: 0, needsCleanCheck: true })
  assert.equal(sanitizePath('/../etc/passwd'), null)
  assert.equal(sanitizePath('/%2e%2e/secret'), null)
})

test('D-06: getClientIp trusts X-Forwarded-For only when TRUST_PROXY matches', () => {
  const req = { socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.5' } }
  assert.equal(getClientIp(req, null), '10.0.0.5')
  assert.equal(getClientIp(req, parseTrustedProxies('10.0.0.1')), '10.0.0.5')
  assert.equal(getClientIp(req, parseTrustedProxies('10.0.0.5')), '203.0.113.9')
})

function sendReq(port, path, hostHeader) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path, method: 'GET', headers: { Host: hostHeader } },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode))
      }
    )
    req.on('error', reject)
    req.end()
  })
}

test('D-03/D-04/D-07: rejects invalid host with 404, handles upstream 502, emits XADD non-blocking', async () => {
  const xaddCalls = []
  const mockRedis = {
    on() {},
    async xadd(...args) {
      xaddCalls.push(args)
      throw new Error('simulated redis failure')
    },
  }
  const fakeProxy = new EventEmitter()
  fakeProxy.web = (req, res) => {
    fakeProxy.emit('error', new Error('upstream down'), req, res)
  }

  const { app } = createEdgeProxyApp({
    s3OutputBaseUrl: 'http://origin:80',
    redisClient: mockRedis,
    proxy: fakeProxy,
  })

  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  try {
    const r404 = await sendReq(port, '/', 'localhost:8081')
    assert.equal(r404, 404)

    const r502 = await sendReq(port, '/test.html?a=1', 'demo.localhost:8081')
    assert.equal(r502, 502)

    await new Promise((r) => setTimeout(r, 20))
    assert.equal(xaddCalls.length >= 1, true)
    const lastCall = xaddCalls[xaddCalls.length - 1]
    assert.equal(lastCall[0], 'security:requests')
    assert.ok(lastCall.includes('site_id'))
    assert.ok(lastCall.includes('demo'))
    assert.ok(lastCall.includes('query_length'))
  } finally {
    server.close()
  }
})

test('Item 1: proxies GET / on shop1.localhost to <S3_OUTPUT_BASE_URL>/shop1/index.html (200 + body)', async () => {
  const origin = http.createServer((req, res) => {
    if (req.url === '/__outputs/shop1/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<html><body>Hello Shop1</body></html>')
      return
    }
    res.writeHead(404)
    res.end('Not found')
  })
  await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve))
  const originPort = origin.address().port

  const { app } = createEdgeProxyApp({
    s3OutputBaseUrl: `http://127.0.0.1:${originPort}/__outputs`,
    redisClient: null,
  })
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const proxyPort = server.address().port

  try {
    const res = await new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port: proxyPort, path: '/', method: 'GET', headers: { Host: 'shop1.localhost:8081' } },
        (r) => {
          let body = ''
          r.on('data', (c) => { body += c })
          r.on('end', () => resolve({ status: r.statusCode, body }))
        }
      )
      req.on('error', reject)
      req.end()
    })
    assert.equal(res.status, 200)
    assert.equal(res.body, '<html><body>Hello Shop1</body></html>')
  } finally {
    server.close()
    origin.close()
  }
})

test('B-2: clean URL /about maps to /about/index.html or /about.html if present, else 404', async () => {
  const origin = http.createServer((req, res) => {
    if (req.url === '/__outputs/shop1/about.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<h1>About Page</h1>')
      return
    }
    if (req.url === '/__outputs/shop1/docs/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<h1>Docs Index</h1>')
      return
    }
    res.writeHead(404)
    res.end('Not found')
  })
  await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve))
  const originPort = origin.address().port

  const { app } = createEdgeProxyApp({
    s3OutputBaseUrl: `http://127.0.0.1:${originPort}/__outputs`,
    redisClient: null,
  })
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const proxyPort = server.address().port

  const get = (p) => new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port: proxyPort, path: p, method: 'GET', headers: { Host: 'shop1.localhost:8081' } },
      (r) => {
        let body = ''
        r.on('data', (c) => { body += c })
        r.on('end', () => resolve({ status: r.statusCode, body }))
      }
    )
    req.on('error', reject)
    req.end()
  })

  try {
    const hit = await get('/about')
    assert.equal(hit.status, 200)
    assert.equal(hit.body, '<h1>About Page</h1>')

    const dirHit = await get('/docs')
    assert.equal(dirHit.status, 200)
    assert.equal(dirHit.body, '<h1>Docs Index</h1>')

    const miss = await get('/missing-page')
    assert.equal(miss.status, 404)
  } finally {
    server.close()
    origin.close()
  }
})

test('Step 1.2/1.3/2.2: rejects spoofed host (demo.evil.com) and reserved label (www) with 404 and NO stream event', async () => {
  const xaddCalls = []
  const mockRedis = {
    on() {},
    async xadd(...args) { xaddCalls.push(args) },
  }
  const { app } = createEdgeProxyApp({
    s3OutputBaseUrl: 'http://127.0.0.1:9999/__outputs',
    appDomainSuffix: '.localhost:8081',
    redisClient: mockRedis,
  })
  const server = http.createServer(app)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address()

  const reqHost = (host) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: '/', method: 'GET', headers: { Host: host } }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })
    req.on('error', reject)
    req.end()
  })

  try {
    assert.equal(await reqHost('demo.evil.com'), 404)
    assert.equal(await reqHost('www.localhost:8081'), 404)
    assert.equal(await reqHost('.hidden.localhost:8081'), 404)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(xaddCalls.length, 0)
  } finally {
    server.close()
  }
})

test('Step 3.2: createRedisOptions enables TLS for rediss:// and leaves plain redis:// without TLS', () => {
  const { createRedisOptions } = require('../index')
  const plain = createRedisOptions('redis://nidams_proxy:p@localhost:6379')
  const tls = createRedisOptions('rediss://nidams_proxy:p@cloud.example.com:6379')
  assert.equal(plain.tls, undefined)
  assert.deepEqual(tls.tls, {})
})

test('Gate 0 Fix 1: createRedisClient reads REDIS_HOST/PORT/USERNAME/PASSWORD (+ REDIS_TLS) and fails loudly if unconfigured', () => {
  const { createRedisClient } = require('../index')
  let captured = null
  class FakeRedis {
    constructor(opts) {
      captured = opts
    }
  }
  const client = createRedisClient(
    {
      REDIS_HOST: 'redis',
      REDIS_PORT: '6379',
      REDIS_USERNAME: 'nidams_proxy',
      REDIS_PASSWORD: 'deadbeef01234567',
      REDIS_TLS: 'true',
    },
    FakeRedis
  )
  assert.ok(client instanceof FakeRedis)
  assert.equal(captured.host, 'redis')
  assert.equal(captured.port, 6379)
  assert.equal(captured.username, 'nidams_proxy')
  assert.equal(captured.password, 'deadbeef01234567')
  assert.deepEqual(captured.tls, {})

  assert.throws(
    () => createEdgeProxyApp({ s3OutputBaseUrl: 'http://127.0.0.1:9999/__outputs', env: {} }),
    /Redis telemetry is enabled/
  )
})

test('Gate 0 Step B: 200 response for published slug writes one event to security:requests', async () => {
  const origin = http.createServer((req, res) => {
    if (req.url === '/__outputs/demo-site/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<html><title>Demo Site</title><body>OK</body></html>')
      return
    }
    res.writeHead(404)
    res.end('Not found')
  })
  await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve))
  const originPort = origin.address().port

  const xaddCalls = []
  const mockRedis = {
    on() {},
    async xadd(...args) {
      xaddCalls.push(args)
      return `${xaddCalls.length}-0`
    },
  }

  const { app } = createEdgeProxyApp({
    s3OutputBaseUrl: `http://127.0.0.1:${originPort}/__outputs`,
    appDomainSuffix: '.localhost:8081',
    redisClient: mockRedis,
  })
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const proxyPort = server.address().port

  try {
    const status = await new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port: proxyPort, path: '/', method: 'GET', headers: { Host: 'demo-site.localhost:8081' } },
        (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode))
        }
      )
      req.on('error', reject)
      req.end()
    })
    assert.equal(status, 200)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(xaddCalls.length, 1)
    assert.equal(xaddCalls[0][0], 'security:requests')
    assert.ok(xaddCalls[0].includes('demo-site'))
    assert.ok(xaddCalls[0].includes('200'))
  } finally {
    server.close()
    origin.close()
  }
})
