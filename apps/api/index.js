const express = require('express')
const { generateSlug } = require('random-word-slugs')
const { ECSClient, RunTaskCommand } = require('@aws-sdk/client-ecs')
const { Server } = require('socket.io')
const Redis = require('ioredis')
const { createClient } = require('@supabase/supabase-js')

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const RESERVED_LABELS = ['www', 'api', 'app', 'apps', 'admin', 'mail', 'static', 'assets', '_']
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
  'INTERNAL_API_KEY',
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

function parseStreamFields(arr) {
  if (!Array.isArray(arr)) return { line: String(arr || ''), stage: 'log', ts: '' }
  const obj = {}
  for (let i = 0; i < arr.length; i += 2) {
    obj[arr[i]] = arr[i + 1]
  }
  return {
    line: obj.line ?? obj.log ?? '',
    stage: obj.stage ?? 'log',
    ts: obj.ts ?? '',
  }
}

function createApiApp(options = {}) {
  const env = options.env || process.env
  const webOrigin = env.WEB_ORIGIN || 'http://localhost:3000'
  const appDomainSuffix = env.APP_DOMAIN_SUFFIX || '.localhost:8081'
  const appScheme = env.APP_URL_SCHEME || (appDomainSuffix.includes('localhost') ? 'http' : 'https')
  const previewTemplate = env.PREVIEW_URL_TEMPLATE || `${appScheme}://{slug}${appDomainSuffix}`
  const detectorApiUrl = (env.DETECTOR_API_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '')
  const internalKey = env.INTERNAL_API_KEY || ''
  const fetchImpl = options.fetchImpl || fetch

  const supabase = options.supabase || createClient(
    env.SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false } }
  )

  const redis = options.redis || new Redis(env.CLOUD_REDIS_URL)
  const makeReader = options.makeReader || (() => new Redis(env.CLOUD_REDIS_URL))

  if (typeof redis.on === 'function') {
    redis.on('error', (err) => console.error('[api] Redis error:', err?.message || err))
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

  async function saveStreamEntry(slug, streamId, fields) {
    const logText = String(fields.line ?? '')
    const { error } = await supabase
      .from('deployment_logs')
      .upsert(
        { slug, log: logText, stream_id: streamId },
        { onConflict: 'slug,stream_id', ignoreDuplicates: true }
      )

    if (error) {
      throw new Error(`Failed to save build log: ${error.message}`)
    }

    const status = statusFromLog(logText)
    if (status) {
      const { error: statusErr } = await supabase
        .from('deployments')
        .update({ status })
        .eq('slug', slug)
      if (statusErr) {
        throw new Error(`Failed to update deployment status: ${statusErr.message}`)
      }
    }
  }

  const createdGroups = new Set()
  const replayedPending = new Set()

  async function ensureConsumerGroup(slug, group = 'api-log-consumer') {
    const streamKey = `logs:${slug}`
    const cacheKey = `${streamKey}:${group}`
    if (createdGroups.has(cacheKey)) return
    try {
      await redis.xgroup('CREATE', streamKey, group, '0', 'MKSTREAM')
    } catch (err) {
      if (!String(err?.message || '').includes('BUSYGROUP')) throw err
    }
    createdGroups.add(cacheKey)
  }

  async function consumeStreamOnce(slug, group = 'api-log-consumer', consumer = 'api-1') {
    const streamKey = `logs:${slug}`
    await ensureConsumerGroup(slug, group)

    const replayKey = `${streamKey}:${group}:${consumer}`
    let processed = 0

    // Replay pending entries ('0') first on startup before reading new ones ('>')
    const readId = replayedPending.has(replayKey) ? '>' : '0'
    const resp = await redis.xreadgroup('GROUP', group, consumer, 'COUNT', 200, 'STREAMS', streamKey, readId)
    if (!resp || resp.length === 0 || !resp[0]?.[1]?.length) {
      if (readId === '0') {
        replayedPending.add(replayKey)
        const newResp = await redis.xreadgroup('GROUP', group, consumer, 'COUNT', 200, 'STREAMS', streamKey, '>')
        if (!newResp) return 0
        for (const [, entries] of newResp) {
          for (const [entryId, rawFields] of entries) {
            const fields = parseStreamFields(rawFields)
            await saveStreamEntry(slug, entryId, fields)
            await redis.xack(streamKey, group, entryId)
            processed += 1
          }
        }
      }
      return processed
    }

    for (const [, entries] of resp) {
      for (const [entryId, rawFields] of entries) {
        const fields = parseStreamFields(rawFields)
        await saveStreamEntry(slug, entryId, fields)
        await redis.xack(streamKey, group, entryId)
        processed += 1
      }
    }
    return processed
  }

  function startLogConsumer(intervalMs = 2000) {
    let timer = null
    const tick = async () => {
      try {
        const slugs = await redis.hkeys('deployments:owners')
        for (const slug of slugs || []) {
          await consumeStreamOnce(slug)
        }
      } catch (err) {
        console.error('[api] Background log consumer error:', err?.message || err)
      }
    }
    timer = setInterval(tick, intervalMs)
    return () => clearInterval(timer)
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
    let active = true
    let reader = null

    socket.on('disconnect', () => {
      active = false
      if (reader && typeof reader.disconnect === 'function') {
        reader.disconnect()
      }
    })

    socket.on('subscribe', async (payload) => {
      let slug
      let lastId = '0-0'
      if (typeof payload === 'string' && payload.startsWith('logs:')) {
        slug = payload.slice('logs:'.length)
      } else if (payload && typeof payload === 'object') {
        slug = String(payload.slug || '')
        lastId = String(payload.lastId || '0-0')
      }

      if (!slug || !SLUG_RE.test(slug)) {
        socket.emit('error', 'Invalid channel')
        return
      }

      try {
        const { data: deployment, error } = await supabase
          .from('deployments')
          .select('user_id')
          .eq('slug', slug)
          .maybeSingle()

        if (error || !deployment || deployment.user_id !== socket.data.userId) {
          socket.emit('error', 'Forbidden channel')
          return
        }

        const streamKey = `logs:${slug}`
        let cursor = lastId

        while (active && socket.connected) {
          const startId = cursor === '0-0' ? '-' : `(${cursor}`
          const batch = await redis.xrange(streamKey, startId, '+', 'COUNT', 500)
          if (!batch || batch.length === 0) break
          for (const [entryId, rawFields] of batch) {
            const fields = parseStreamFields(rawFields)
            cursor = entryId
            socket.emit('message', JSON.stringify({ id: entryId, ...fields, log: fields.line }))
          }
          if (batch.length < 500) break
        }

        reader = makeReader()
        if (typeof reader.on === 'function') {
          reader.on('error', (err) => console.error('[api] Redis reader error:', err?.message || err))
        }
        while (active && socket.connected) {
          const resp = await reader.xread('COUNT', 100, 'BLOCK', 5000, 'STREAMS', streamKey, cursor)
          if (!active || !socket.connected) break
          if (!resp) continue
          for (const [, entries] of resp) {
            for (const [entryId, rawFields] of entries) {
              const fields = parseStreamFields(rawFields)
              cursor = entryId
              socket.emit('message', JSON.stringify({ id: entryId, ...fields, log: fields.line }))
            }
          }
        }
      } catch (err) {
        if (active) {
          console.error('[api] Socket subscribe error:', err?.message || err)
          socket.emit('error', 'Subscription failed')
        }
      } finally {
        if (reader && typeof reader.disconnect === 'function') {
          reader.disconnect()
          reader = null
        }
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

  async function requireOwnedDeployment(req, res) {
    const authHeader = req.headers.authorization || ''
    const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''
    const user = await verifySupabaseToken(provided)
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' })
      return null
    }
    const { slug } = req.params
    if (!SLUG_RE.test(slug)) {
      res.status(400).json({ error: 'Invalid slug' })
      return null
    }
    const { data: deployment, error } = await supabase
      .from('deployments')
      .select('user_id')
      .eq('slug', slug)
      .maybeSingle()

    if (error) {
      res.status(502).json({ error: 'Database unavailable' })
      return null
    }
    if (!deployment || deployment.user_id !== user.id) {
      res.status(403).json({ error: 'Forbidden' })
      return null
    }
    return { user, slug }
  }

  app.get('/projects/:slug/runtime-logs', async (req, res) => {
    const ctx = await requireOwnedDeployment(req, res)
    if (!ctx) return

    const dashKey = env.DASHBOARD_API_KEY || ''
    if (!dashKey) {
      return res.status(503).json({ error: 'Runtime logs unavailable' })
    }
    const limit = Math.min(Math.max(Number(req.query.limit || 50), 1), 200)
    try {
      const upstream = await fetchImpl(
        `${detectorApiUrl}/runtime-logs?site_id=${encodeURIComponent(ctx.slug)}&limit=${limit}`,
        { headers: { 'X-Dashboard-Key': dashKey } }
      )
      if (!upstream.ok) {
        return res.status(502).json({ error: 'Runtime logs unavailable' })
      }
      return res.status(200).json(await upstream.json())
    } catch {
      return res.status(502).json({ error: 'Runtime logs unavailable' })
    }
  })

  app.get('/projects/:slug/alerts', async (req, res) => {
    const ctx = await requireOwnedDeployment(req, res)
    if (!ctx) return

    const dashKey = env.DASHBOARD_API_KEY || ''
    if (!dashKey) {
      return res.status(503).json({ error: 'Alerts unavailable' })
    }
    const limit = Math.min(Math.max(Number(req.query.limit || 100), 1), 500)
    try {
      const upstream = await fetchImpl(
        `${detectorApiUrl}/alerts?site_id=${encodeURIComponent(ctx.slug)}&limit=${limit}`,
        { headers: { 'X-Dashboard-Key': dashKey } }
      )
      if (!upstream.ok) {
        return res.status(502).json({ error: 'Alerts unavailable' })
      }
      return res.status(200).json(await upstream.json())
    } catch {
      return res.status(502).json({ error: 'Alerts unavailable' })
    }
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
      if (
        typeof slug !== 'string' ||
        slug.startsWith('.') ||
        RESERVED_LABELS.includes(slug) ||
        !SLUG_RE.test(slug)
      ) {
        return res.status(400).json({ error: 'Invalid or reserved slug' })
      }
      projectSlug = slug
    } else {
      projectSlug = generateSlug()
    }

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

    // Step 2: Register owner & site in detector-api before RunTask
    try {
      const internalHeaders = { 'Content-Type': 'application/json', 'X-Internal-Key': internalKey }
      const ownerResp = await fetchImpl(`${detectorApiUrl}/internal/owners/${encodeURIComponent(user.id)}`, {
        method: 'PUT',
        headers: internalHeaders,
        body: JSON.stringify({ name: user.id }),
      })
      if (!ownerResp.ok) throw new Error(`owner registration HTTP ${ownerResp.status}`)

      const siteResp = await fetchImpl(`${detectorApiUrl}/internal/sites/${encodeURIComponent(projectSlug)}`, {
        method: 'PUT',
        headers: internalHeaders,
        body: JSON.stringify({ name: projectSlug, owner_id: user.id }),
      })
      if (!siteResp.ok) throw new Error(`site registration HTTP ${siteResp.status}`)
    } catch (err) {
      console.error('[api] Detector registration failed:', err?.message || err)
      await supabase.from('deployments').update({ status: 'failed' }).eq('slug', projectSlug)
      return res.status(503).json({ error: 'Monitoring service unavailable' })
    }

    try {
      await redis.hset('deployments:owners', projectSlug, user.id)
      await ensureConsumerGroup(projectSlug)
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
        await fetchImpl(`${detectorApiUrl}/internal/sites/${encodeURIComponent(projectSlug)}`, {
          method: 'DELETE',
          headers: { 'X-Internal-Key': internalKey },
        })
      } catch {}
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

  return { app, io, redis, saveStreamEntry, consumeStreamOnce, startLogConsumer }
}

if (require.main === module) {
  validateEnv()
  const port = Number(process.env.PORT || 9000)
  const socketPort = Number(process.env.SOCKET_PORT || 9002)
  const { app, io, startLogConsumer } = createApiApp()
  startLogConsumer()
  io.listen(socketPort)
  console.log(`Socket Server ${socketPort}`)
  app.listen(port, () => console.log(`API Server Running..${port}`))
}

module.exports = {
  createApiApp,
  validateEnv,
  validateGitUrl,
  statusFromLog,
  parseStreamFields,
  SLUG_RE,
  RESERVED_LABELS,
}
