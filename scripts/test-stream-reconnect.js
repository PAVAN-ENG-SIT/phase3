/**
 * Phase 2 Integration Script:
 * Connects to Redis (CLOUD_REDIS_URL or REDIS_URL), writes 200 lines via XADD,
 * disconnects a Socket.IO client after line 80, reconnects with lastId, and verifies
 * all 200 lines arrive in order with zero duplicates or gaps.
 */
const http = require('http')
const assert = require('node:assert/strict')
const Redis = require('ioredis')
const { io: ioClient } = require('socket.io-client')
const { createApiApp } = require('../apps/api/index')
const { createStreamLogger } = require('../apps/build/script')

async function main() {
  const redisUrl = process.env.CLOUD_REDIS_URL || process.env.REDIS_URL
  if (!redisUrl) {
    console.error('Set CLOUD_REDIS_URL or REDIS_URL to run this integration script.')
    process.exit(1)
  }

  const slug = `int-${Date.now()}`
  const redis = new Redis(redisUrl)
  const makeReader = () => new Redis(redisUrl)
  const mockSupabase = {
    auth: { async getUser() { return { data: { user: { id: 'user-1' } }, error: null } } },
    from(table) {
      if (table === 'deployments') {
        return {
          select() { return { eq() { return { async maybeSingle() { return { data: { user_id: 'user-1' }, error: null } } } } } },
          update() { return { async eq() { return { error: null } } } },
        }
      }
      return { async upsert() { return { error: null } } }
    },
  }

  const { app, io } = createApiApp({
    env: { ...process.env, CLOUD_REDIS_URL: redisUrl, SUPABASE_URL: 'https://x', SUPABASE_SERVICE_ROLE_KEY: 'x' },
    redis,
    makeReader,
    supabase: mockSupabase,
    ecsClient: { async send() { return {} } },
  })

  const socketServer = http.createServer(app)
  io.attach(socketServer)
  await new Promise((r) => socketServer.listen(0, '127.0.0.1', r))
  const port = socketServer.address().port

  const logger = createStreamLogger(redis, slug)
  for (let i = 1; i <= 200; i += 1) {
    await logger.writeLine(`line-${i}`, 'Building')
  }

  const seen = []
  let lastId = '0-0'
  const c1 = ioClient(`http://127.0.0.1:${port}`, { auth: { token: 't' }, transports: ['websocket'] })
  await new Promise((resolve) => {
    c1.on('connect', () => c1.emit('subscribe', { slug, lastId }))
    c1.on('message', (m) => {
      const obj = JSON.parse(m)
      seen.push(obj.line)
      lastId = obj.id
      if (seen.length === 80) resolve()
    })
  })
  c1.disconnect()

  const c2 = ioClient(`http://127.0.0.1:${port}`, { auth: { token: 't' }, transports: ['websocket'] })
  await new Promise((resolve) => {
    c2.on('connect', () => c2.emit('subscribe', { slug, lastId }))
    c2.on('message', (m) => {
      const obj = JSON.parse(m)
      seen.push(obj.line)
      if (seen.length === 200) resolve()
    })
  })
  c2.disconnect()

  assert.equal(seen.length, 200)
  for (let i = 0; i < 200; i += 1) {
    assert.equal(seen[i], `line-${i + 1}`)
  }
  console.log('Integration test PASSED: 200/200 lines in exact order, no gaps or duplicates.')

  await redis.del(`logs:${slug}`)
  io.close()
  socketServer.close()
  await redis.quit()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
