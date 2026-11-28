const express = require('express')
const { generateSlug } = require('random-word-slugs')
const { ECSClient, RunTaskCommand } = require('@aws-sdk/client-ecs')
const { Server } = require('socket.io')
const Redis = require('ioredis')
const { createClient } = require('@supabase/supabase-js')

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
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
]

function validateEnv(env = process.env) {
  const missing = REQUIRED_ENV.filter((k) => !env[k] || !String(env[k]).trim())
  if (missing.length > 0) {
    console.error(`Missing required environment variables: ${missing.join(', ')}`)
    process.exit(1)
  }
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

function statusFromLog(log) {
  if (log.includes('Deployment Complete!')) return 'ready'
  if (log.startsWith('Deployment failed')) return 'failed'
  return null
}

function createApiApp(options = {}) {
  const env = options.env || process.env
  const webOrigin = env.WEB_ORIGIN || 'http://localhost:3000'
  const previewTemplate = env.PREVIEW_URL_TEMPLATE || 'http://{slug}.localhost:8080'

  const supabase = options.supabase || createClient(
    env.SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false } }
  )

  const redis = options.redis || new Redis(env.CLOUD_REDIS_URL)
  const subscriber = options.subscriber || new Redis(env.CLOUD_REDIS_URL)

  if (typeof redis.on === 'function') {
    redis.on('error', (err) => console.error('[api] Redis error:', err?.message || err))
  }
  if (typeof subscriber.on === 'function') {
    subscriber.on('error', (err) => console.error('[api] Redis subscriber error:', err?.message || err))
  }

  const ecsClient = options.ecsClient || new ECSClient({ region: env.AWS_REGION })

  async function verifySupabaseToken(token) {
    if (!token || typeof token !== 'string') return null
    try {
      const { data, error } = await supabase.auth.getUser(token)
      if (error || !data?.user?.id) return null
      return data.user
    } catch {
      return null
    }
  }

  async function saveLog(channel, message) {
    const slug = channel.slice('logs:'.length)
    let log = message
    try {
      log = JSON.parse(message).log ?? message
    } catch {}
    const logText = String(log)

    const { error } = await supabase
      .from('deployment_logs')
      .insert({ slug, log: logText })

    if (error) {
      console.error('[api] Failed to save build log:', error.message)
      return
    }

    const status = statusFromLog(logText)
    if (status) {
      await supabase.from('deployments').update({ status }).eq('slug', slug)
    }
  }

  const io = new Server({
    cors: { origin: webOrigin, methods: ['GET', 'POST'] },
  })

  io.use(async (socket, next) => {
    const authHeader = socket.handshake.headers?.authorization
    const bearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : null
    const provided = socket.handshake.auth?.token || bearer
    const user = await verifySupabaseToken(provided)
    if (!user) {
      return next(new Error('Unauthorized'))
    }
    socket.data.userId = user.id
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
        // Source of truth: Supabase deployments table; Redis is a cache.
        const { data: deployment, error } = await supabase
          .from('deployments')
          .select('user_id')
          .eq('slug', slug)
          .maybeSingle()

        if (error || !deployment || deployment.user_id !== socket.data.userId) {
          socket.emit('error', 'Forbidden channel')
          return
        }
        try {
          await redis.hset('deployments:owners', slug, deployment.user_id)
        } catch {}
        await socket.join(channel)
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
    const user = await verifySupabaseToken(provided)
    if (!user) {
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

    // Source of truth: Supabase deployments table
    const { data: existing, error: lookupErr } = await supabase
      .from('deployments')
      .select('id, user_id, status')
      .eq('slug', projectSlug)
      .maybeSingle()

    if (lookupErr) {
      console.error('[api] Supabase lookup error:', lookupErr.message)
      return res.status(502).json({ error: 'Database unavailable' })
    }

    if (existing) {
      // Allow web server action's pre-inserted queued row for the same user, else 409
      if (existing.user_id !== user.id || existing.status !== 'queued') {
        return res.status(409).json({ error: 'Slug already exists' })
      }
    } else {
      const { error: insertErr } = await supabase
        .from('deployments')
        .insert({ user_id: user.id, git_url: gitURL, slug: projectSlug, status: 'queued' })
      if (insertErr) {
        if (insertErr.code === '23505') {
          return res.status(409).json({ error: 'Slug already exists' })
        }
        console.error('[api] Supabase insert error:', insertErr.message)
        return res.status(502).json({ error: 'Database unavailable' })
      }
    }

    // Cache slug -> user_id in Redis (best effort)
    try {
      await redis.hset('deployments:owners', projectSlug, user.id)
    } catch (err) {
      console.error('[api] Redis cache error:', err?.message || err)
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
      await supabase.from('deployments').update({ status: 'failed' }).eq('slug', projectSlug)
      try {
        await redis.hdel('deployments:owners', projectSlug)
      } catch {}
      return res.status(502).json({ error: 'Failed to queue build' })
    }

    const previewUrl = previewTemplate.replace('{slug}', projectSlug)
    await supabase.from('deployments').update({ url: previewUrl }).eq('slug', projectSlug)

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
        saveLog(channel, message).catch((err) => {
          console.error('[api] Failed to persist log:', err?.message || err)
        })
      } catch (err) {
        console.error('[api] Malformed log message:', err?.message || err)
      }
    })
  }

  return { app, io, initRedisSubscribe, redis, subscriber, saveLog }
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
  statusFromLog,
  SLUG_RE,
}
