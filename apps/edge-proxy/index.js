const express = require('express')
const httpProxy = require('http-proxy')
const net = require('net')
const path = require('path')
const http = require('http')
const https = require('https')
const Redis = require('ioredis')

const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const RESERVED_LABELS = ['www', 'api', 'app', 'apps', 'admin', 'mail', 'static', 'assets', '_']
const TRAVERSAL_RE = /(\.\.|%2e)/i

function parseTrustedProxies(raw) {
  if (!raw || !raw.trim()) return null
  return raw.split(',').map((s) => s.trim()).filter(Boolean)
}

function getClientIp(req, trustedProxies) {
  const remote = req.socket?.remoteAddress || req.ip || '127.0.0.1'
  if (!trustedProxies) return remote
  const isTrusted = trustedProxies.includes('*') || trustedProxies.includes(remote)
  if (!isTrusted) return remote
  const xff = req.headers['x-forwarded-for']
  if (!xff) return remote
  return String(xff).split(',')[0].trim() || remote
}

function validateSubdomain(hostname, domainSuffix = process.env.APP_DOMAIN_SUFFIX || '.localhost:8080') {
  if (!hostname || !domainSuffix) return null
  const rawLower = String(hostname).trim().toLowerCase()
  const hostNoPort = rawLower.split(':')[0]
  if (hostNoPort === 'localhost' || net.isIP(hostNoPort) !== 0) return null

  const suffixLower = String(domainSuffix).trim().toLowerCase()
  const candidate = suffixLower.includes(':') ? rawLower : hostNoPort
  if (!candidate.endsWith(suffixLower)) return null

  const label = candidate.slice(0, candidate.length - suffixLower.length)
  if (!label || label.includes('.') || label.startsWith('.')) return null
  if (RESERVED_LABELS.includes(label)) return null
  return SUBDOMAIN_RE.test(label) ? label : null
}

function createRedisOptions(redisUrl) {
  const base = { maxRetriesPerRequest: 1, enableOfflineQueue: false }
  if (!redisUrl) return base
  const parsed = new URL(redisUrl)
  if (parsed.protocol === 'rediss:') {
    return { ...base, tls: {} }
  }
  return base
}

function buildRedisConfig(env = process.env) {
  if (env.REDIS_URL) {
    return { type: 'url', url: env.REDIS_URL, options: createRedisOptions(env.REDIS_URL) }
  }
  if (env.REDIS_HOST) {
    const opts = {
      host: env.REDIS_HOST,
      port: Number(env.REDIS_PORT || 6379),
      username: env.REDIS_USERNAME || undefined,
      password: env.REDIS_PASSWORD || undefined,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    }
    if (String(env.REDIS_TLS || '').toLowerCase() === 'true') {
      opts.tls = {}
    }
    return { type: 'params', options: opts }
  }
  return null
}

function createRedisClient(env = process.env, RedisCtor = Redis) {
  const cfg = buildRedisConfig(env)
  if (!cfg) return null
  return cfg.type === 'url' ? new RedisCtor(cfg.url, cfg.options) : new RedisCtor(cfg.options)
}

function checkUpstreamExists(urlStr) {
  return new Promise((resolve) => {
    const mod = urlStr.startsWith('https:') ? https : http
    const req = mod.request(urlStr, { method: 'HEAD', timeout: 3000 }, (res) => {
      res.resume()
      resolve(res.statusCode >= 200 && res.statusCode < 300)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
    req.end()
  })
}

function sanitizePath(rawUrl) {
  if (!rawUrl || TRAVERSAL_RE.test(rawUrl)) return null
  const qIdx = rawUrl.indexOf('?')
  const pathOnly = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx)
  const queryStr = qIdx === -1 ? '' : rawUrl.slice(qIdx + 1)
  const mappedPath = pathOnly.endsWith('/') ? `${pathOnly}index.html` : pathOnly
  const needsCleanCheck = !pathOnly.endsWith('/') && !path.posix.extname(pathOnly)
  return { pathOnly, mappedPath, queryLength: queryStr.length, needsCleanCheck }
}

function createEdgeProxyApp(options = {}) {
  const s3BaseUrl = (options.s3OutputBaseUrl ?? process.env.S3_OUTPUT_BASE_URL ?? '').replace(/\/+$/, '')
  if (!s3BaseUrl) {
    throw new Error('S3_OUTPUT_BASE_URL must be set')
  }
  const s3Parsed = new URL(s3BaseUrl)
  const s3Origin = s3Parsed.origin
  const s3BasePath = s3Parsed.pathname.replace(/\/+$/, '')
  if (s3Parsed.hostname.includes('amazonaws.com') && !s3BasePath.endsWith('/__outputs')) {
    console.warn(`[edge-proxy] Warning: S3_OUTPUT_BASE_URL (${s3BaseUrl}) should end with /__outputs`)
  }

  const domainSuffix = options.appDomainSuffix ?? process.env.APP_DOMAIN_SUFFIX ?? '.localhost:8080'
  const trustedProxies = parseTrustedProxies(options.trustProxy ?? process.env.TRUST_PROXY)
  const telemetryEnabled = options.telemetryEnabled ?? (process.env.TELEMETRY_ENABLED !== 'false')
  const redisClient = options.redisClient !== undefined
    ? options.redisClient
    : createRedisClient(options.env ?? process.env, options.RedisCtor ?? Redis)

  if (options.redisClient === undefined && telemetryEnabled && !redisClient) {
    throw new Error('Redis telemetry is enabled but neither REDIS_URL nor REDIS_HOST is configured')
  }

  let redisErrorCount = 0
  let lastRedisLogAt = 0

  function logRedisError(err) {
    redisErrorCount += 1
    const now = Date.now()
    if (now - lastRedisLogAt >= 60_000) {
      lastRedisLogAt = now
      console.error(`[edge-proxy] Redis error (count=${redisErrorCount}): ${err?.message || err}`)
    }
  }

  if (redisClient && typeof redisClient.on === 'function') {
    redisClient.on('error', logRedisError)
  }

  const proxy = options.proxy || httpProxy.createProxyServer({
    proxyTimeout: 10_000,
    timeout: 10_000,
  })

  proxy.on('error', (err, req, res) => {
    if (res && !res.headersSent) {
      res.status(502).json({ error: 'Upstream unavailable' })
    }
  })

  proxy.on('proxyReq', (proxyReq, req) => {
    if (req._siteId && req._mappedPath) {
      proxyReq.path = `${s3BasePath}/${req._siteId}${req._mappedPath}`
    }
  })

  const app = express()

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok' })
  })

  app.use(async (req, res) => {
    const startNs = process.hrtime.bigint()
    const siteId = validateSubdomain(req.headers.host || req.hostname, domainSuffix)
    const clientIp = getClientIp(req, trustedProxies)
    const parsed = sanitizePath(req.originalUrl || req.url)

    let responseBytes = 0
    const origWrite = res.write.bind(res)
    const origEnd = res.end.bind(res)
    res.write = (chunk, ...args) => {
      if (chunk) responseBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk))
      return origWrite(chunk, ...args)
    }
    res.end = (chunk, ...args) => {
      if (chunk) responseBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk))
      return origEnd(chunk, ...args)
    }

    res.on('finish', () => {
      // Do not write stream events for rejected/spoofed/reserved hosts
      if (!redisClient || !siteId) return
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6
      const ua = String(req.headers['user-agent'] || '').slice(0, 200)
      const qLen = parsed ? parsed.queryLength : 0
      const reqPath = parsed ? parsed.pathOnly : String(req.path || '/')
      try {
        const p = redisClient.xadd(
          'security:requests',
          'MAXLEN',
          '~',
          '100000',
          '*',
          'ts', (Date.now() / 1000).toFixed(3),
          'site_id', siteId,
          'ip', clientIp,
          'method', req.method,
          'path', reqPath,
          'query_length', String(qLen),
          'status', String(res.statusCode),
          'bytes', String(responseBytes),
          'duration_ms', durationMs.toFixed(2),
          'user_agent', ua
        )
        if (p && typeof p.catch === 'function') {
          p.catch(logRedisError)
        }
      } catch (err) {
        logRedisError(err)
      }
    })

    if (!siteId) {
      return res.status(404).json({ error: 'Site not found' })
    }
    if (!parsed) {
      return res.status(400).json({ error: 'Invalid request path' })
    }

    req._siteId = siteId
    if (parsed.needsCleanCheck) {
      const indexClean = `${parsed.pathOnly}/index.html`
      const htmlClean = `${parsed.pathOnly}.html`
      if (await checkUpstreamExists(`${s3Origin}${s3BasePath}/${siteId}${indexClean}`)) {
        req._mappedPath = indexClean
      } else if (await checkUpstreamExists(`${s3Origin}${s3BasePath}/${siteId}${htmlClean}`)) {
        req._mappedPath = htmlClean
      } else {
        return res.status(404).json({ error: 'Not found' })
      }
    } else {
      req._mappedPath = parsed.mappedPath
    }
    return proxy.web(req, res, { target: s3Origin, changeOrigin: true, proxyTimeout: 10_000, timeout: 10_000 })
  })

  return { app, proxy }
}

if (require.main === module) {
  const port = Number(process.env.PROXY_PORT || 8080)
  const { app } = createEdgeProxyApp()
  app.listen(port, () => console.log(`Edge Proxy Running on ${port}`))
}

module.exports = {
  createEdgeProxyApp,
  validateSubdomain,
  sanitizePath,
  getClientIp,
  parseTrustedProxies,
  createRedisOptions,
  buildRedisConfig,
  createRedisClient,
  RESERVED_LABELS,
}
