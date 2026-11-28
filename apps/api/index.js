const crypto = require('crypto')
const express = require('express')
const { generateSlug } = require('random-word-slugs')
const { ECSClient, RunTaskCommand } = require('@aws-sdk/client-ecs')
const { Server } = require('socket.io')
const Redis = require('ioredis')

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const ALLOWED_GIT_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org'])
const TRAVERSAL_RE = /(\.\.|%2e)/i

const REQUIRED_ENV = [
  'AWS_REGION',
  'ECS_CLUSTER',
  'ECS_TASK_DEFINITION',
  'ECS_SUBNETS',
  'ECS_SECURITY_GROUPS',
  'CLOUD_REDIS_URL',
  'PLATFORM_API_TOKEN',
]

function validateEnv(env = process.env) {
  const missing = REQUIRED_ENV.filter((k) => !env[k] || !String(env[k]).trim())
  if (missing.length > 0) {
    console.error(`Missing required environment variables: ${missing.join(', ')}`)
    process.exit(1)
  }
}

function safeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

function validateGitUrl(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 200) return false
  if (TRAVERSAL_RE.test(raw)) return false
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (!ALLOWED_GIT_HOSTS.has(parsed.hostname.toLowerCase())) return false
  if (parsed.username || parsed.password) return false
  if (parsed.port) return false
  return true
}

function createApiApp(options = {}) {
  const env = options.env || process.env
  const token = env.PLATFORM_API_TOKEN
  const webOrigin = env.WEB_ORIGIN || 'http://localhost:3000'
  const previewTemplate = env.PREVIEW_URL_TEMPLATE || 'http://{slug}.localhost:8080'

  const redis = options.redis || new Redis(env.CLOUD_REDIS_URL)
  const subscriber = options.subscriber || new Redis(env.CLOUD_REDIS_URL)

  if (typeof redis.on === 'function') {
    redis.on('error', (err) => console.error('[api] Redis error:', err?.message || err))
  }
  if (typeof subscriber.on === 'function') {
    subscriber.on('error', (err) => console.error('[api] Redis subscriber error:', err?.message || err))
  }

  const ecsClient = options.ecsClient || new ECSClient({ region: env.AWS_REGION })

  const io = new Server({
    cors: { origin: webOrigin, methods: ['GET', 'POST'] },
  })

  io.use((socket, next) => {
    const authHeader = socket.handshake.headers?.authorization
    const bearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : null
    const provided = socket.handshake.auth?.token || bearer
    if (!safeTokenEqual(provided, token)) {
      return next(new Error('Unauthorized'))
    }
    socket.data.creator = crypto.createHash('sha256').update(provided).digest('hex').slice(0, 16)
    return next()
  })

  io.on('connection', (socket) => {
    socket.on('subscribe', async (channel) => {
      if (typeof channel !== 'string' || !channel.startsWith('logs:')) {
        socket.emit('error', 'Invalid channel')
        return
      }
      const slug = channel.slice('logs:'.length)
      if (!SLUG_RE.test(slug)) {
        socket.emit('error', 'Invalid channel')
        return
      }
      try {
        const owner = await redis.hget('deployments:owners', slug)
        if (!owner || owner !== socket.data.creator) {
          socket.emit('error', 'Forbidden channel')
          return
        }
        socket.join(channel)
        socket.emit('message', JSON.stringify({ log: `Joined ${channel}` }))
      } catch (err) {
        console.error('[api] Socket subscribe error:', err?.message || err)
        socket.emit('error', 'Subscription failed')
      }
    })
  })

  const app = express()
  app.use(express.json())

  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', webOrigin)
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    if (req.method === 'OPTIONS') return res.sendStatus(204)
    return next()
  })

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok' })
  })

  app.post('/project', async (req, res) => {
    const authHeader = req.headers.authorization || ''
    const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''
    if (!safeTokenEqual(provided, token)) {
      return res.status(401).json({ error: 'Unauthorized' })
    }

    const body = req.body
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'Invalid request body' })
    }
    const unknownKeys = Object.keys(body).filter((k) => k !== 'gitURL' && k !== 'slug')
    if (unknownKeys.length > 0) {
      return res.status(400).json({ error: `Unknown fields: ${unknownKeys.join(', ')}` })
    }

    const { gitURL, slug } = body
    if (!validateGitUrl(gitURL)) {
      return res.status(400).json({ error: 'Invalid gitURL' })
    }

    let projectSlug
    if (slug !== undefined && slug !== null && slug !== '') {
      if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
        return res.status(400).json({ error: 'Invalid slug' })
      }
      projectSlug = slug
    } else {
      projectSlug = generateSlug()
    }

    const creator = crypto.createHash('sha256').update(provided).digest('hex').slice(0, 16)
    try {
      const reserved = await redis.hsetnx('deployments:owners', projectSlug, creator)
      if (!reserved) {
        return res.status(409).json({ error: 'Slug already exists' })
      }
    } catch (err) {
      console.error('[api] Redis error reserving slug:', err?.message || err)
      return res.status(502).json({ error: 'State store unavailable' })
    }

    const command = new RunTaskCommand({
      cluster: env.ECS_CLUSTER,
      taskDefinition: env.ECS_TASK_DEFINITION,
      launchType: 'FARGATE',
      count: 1,
      networkConfiguration: {
        awsvpcConfiguration: {
          assignPublicIp: 'ENABLED',
          subnets: String(env.ECS_SUBNETS).split(',').map((s) => s.trim()).filter(Boolean),
          securityGroups: String(env.ECS_SECURITY_GROUPS).split(',').map((s) => s.trim()).filter(Boolean),
        },
      },
      overrides: {
        containerOverrides: [
          {
            name: 'builder-image',
            environment: [
              { name: 'GIT_REPOSITORY__URL', value: gitURL },
              { name: 'PROJECT_ID', value: projectSlug },
            ],
          },
        ],
      },
    })

    try {
      await ecsClient.send(command)
    } catch (err) {
      console.error('[api] ECS RunTask failed:', err?.message || err)
      try {
        await redis.hdel('deployments:owners', projectSlug)
      } catch (cleanupErr) {
        console.error('[api] Redis error releasing slug:', cleanupErr?.message || cleanupErr)
      }
      return res.status(502).json({ error: 'Failed to queue build' })
    }

    const previewUrl = previewTemplate.replace('{slug}', projectSlug)
    return res.status(200).json({
      status: 'queued',
      data: { projectSlug, url: previewUrl },
    })
  })

  function initRedisSubscribe() {
    subscriber.psubscribe('logs:*', (err) => {
      if (err) {
        console.error('[api] psubscribe error:', err?.message || err)
      }
    })
    subscriber.on('pmessage', (pattern, channel, message) => {
      try {
        JSON.parse(message)
        io.to(channel).emit('message', message)
      } catch (err) {
        console.error('[api] Malformed log message:', err?.message || err)
      }
    })
  }

  return { app, io, initRedisSubscribe, redis, subscriber }
}

if (require.main === module) {
  validateEnv()
  const port = Number(process.env.PORT || 9000)
  const socketPort = Number(process.env.SOCKET_PORT || 9002)
  const { app, io, initRedisSubscribe } = createApiApp()
  initRedisSubscribe()
  io.listen(socketPort)
  console.log(`Socket Server ${socketPort}`)
  app.listen(port, () => console.log(`API Server Running..${port}`))
}

module.exports = {
  createApiApp,
  validateEnv,
  validateGitUrl,
  safeTokenEqual,
  SLUG_RE,
}
