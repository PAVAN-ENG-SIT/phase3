const { execFileSync, spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3')
const mime = require('mime-types')
const Redis = require('ioredis')

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const ALLOWED_GIT_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org'])
const TRAVERSAL_RE = /(\.\.|%2e)/i
const SCRIPT_ALLOWLIST = new Set(['esbuild'])

const PLAIN_STATIC_EXTS = new Set([
  '.html', '.css', '.js', '.mjs', '.json', '.png', '.jpg',
  '.svg', '.ico', '.webp', '.woff', '.woff2', '.txt', '.xml', '.webmanifest',
])
const PLAIN_STATIC_EXCLUDED_FILES = new Set([
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock',
])
const PLAIN_STATIC_SECRET_EXTS = new Set(['.pem', '.key', '.crt', '.p12'])
const LOG_RETENTION_SECONDS = 7 * 24 * 60 * 60 // 7 days

function validateBuildGitUrl(raw) {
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
  if (parsed.username || parsed.password || parsed.port) return false
  return true
}

function validateBuildConfig(env = process.env) {
  const missing = []
  for (const key of ['BUILD_REDIS_URL', 'PROJECT_ID', 'GIT_REPOSITORY__URL', 'S3_BUCKET', 'AWS_REGION']) {
    if (!env[key] || !String(env[key]).trim()) missing.push(key)
  }
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
  }
  if (!SLUG_RE.test(env.PROJECT_ID)) {
    throw new Error('PROJECT_ID failed slug validation')
  }
  if (!validateBuildGitUrl(env.GIT_REPOSITORY__URL)) {
    throw new Error('GIT_REPOSITORY__URL must be https:// on an allowlisted host (github.com, gitlab.com, bitbucket.org)')
  }
  return {
    buildRedisUrl: env.BUILD_REDIS_URL,
    projectId: env.PROJECT_ID,
    gitUrl: env.GIT_REPOSITORY__URL,
    s3Bucket: env.S3_BUCKET,
    awsRegion: env.AWS_REGION,
    outputDirOverride: env.BUILD_OUTPUT_DIR ? String(env.BUILD_OUTPUT_DIR).trim() : '',
    buildTimeoutSec: Number(env.BUILD_TIMEOUT_SECONDS || 900),
    installTimeoutSec: Number(env.INSTALL_TIMEOUT_SECONDS || 300),
    buildStepTimeoutSec: Number(env.BUILD_STEP_TIMEOUT_SECONDS || 600),
  }
}

function createRedisOptions(redisUrl) {
  const parsed = new URL(redisUrl)
  if (parsed.protocol === 'rediss:') {
    return { tls: {} }
  }
  return {}
}

function detectPackageManager(repoDir) {
  if (fs.existsSync(path.join(repoDir, 'package-lock.json'))) {
    return { manager: 'npm', installCmd: ['npm', ['ci', '--ignore-scripts']], buildCmd: ['npm', ['run', 'build']], warning: null }
  }
  if (fs.existsSync(path.join(repoDir, 'pnpm-lock.yaml'))) {
    return { manager: 'pnpm', installCmd: ['pnpm', ['install', '--frozen-lockfile', '--ignore-scripts']], buildCmd: ['pnpm', ['run', 'build']], warning: null }
  }
  if (fs.existsSync(path.join(repoDir, 'yarn.lock'))) {
    return { manager: 'yarn', installCmd: ['yarn', ['install', '--frozen-lockfile', '--ignore-scripts']], buildCmd: ['yarn', ['build']], warning: null }
  }
  return {
    manager: 'npm',
    installCmd: ['npm', ['install', '--ignore-scripts']],
    buildCmd: ['npm', ['run', 'build']],
    warning: 'WARNING: No lockfile found; falling back to npm install --ignore-scripts',
  }
}

function checkNextJsExport(repoDir) {
  const pkgPath = path.join(repoDir, 'package.json')
  if (!fs.existsSync(pkgPath)) return
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  const hasNext = Boolean(pkg?.dependencies?.next || pkg?.devDependencies?.next)
  const configCandidates = ['next.config.js', 'next.config.mjs', 'next.config.ts']
  const configFile = configCandidates.find((f) => fs.existsSync(path.join(repoDir, f)))
  if (!hasNext && !configFile) return

  const configText = configFile ? fs.readFileSync(path.join(repoDir, configFile), 'utf8') : ''
  if (!/output\s*:\s*['"]export['"]/.test(configText)) {
    throw new Error("Next.js SSR is not supported in this phase. Enable output: 'export' or wait for Phase 5.")
  }
}

function isPlainStaticRepo(repoDir) {
  const pkgPath = path.join(repoDir, 'package.json')
  const indexHtmlPath = path.join(repoDir, 'index.html')
  if (!fs.existsSync(pkgPath)) {
    return fs.existsSync(indexHtmlPath)
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  return !pkg?.scripts?.build && fs.existsSync(indexHtmlPath)
}

function detectOutputDir(repoDir, overrideDir = '') {
  if (overrideDir) {
    const p = path.join(repoDir, overrideDir)
    if (!fs.existsSync(p)) {
      throw new Error(`Configured BUILD_OUTPUT_DIR '${overrideDir}' not found`)
    }
    return p
  }
  for (const candidate of ['dist', 'build', 'out']) {
    const p = path.join(repoDir, candidate)
    if (fs.existsSync(p)) return p
  }
  throw new Error('No build output directory found (checked dist, build, out)')
}

function inspectLifecycleScripts(repoDir) {
  const skipped = []
  const allowed = []
  const pkgPath = path.join(repoDir, 'package.json')
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    for (const name of Object.keys(deps)) {
      if (SCRIPT_ALLOWLIST.has(name)) {
        allowed.push(name)
      }
    }
    for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
      if (pkg?.scripts?.[hook]) {
        skipped.push(`root:${hook}`)
      }
    }
  }
  return { skipped, allowed }
}

function runStepWithTimeout(stepName, cmd, args, cwd, timeoutSec, onLog) {
  return new Promise((resolve, reject) => {
    const useShell = process.platform === 'win32' && !['node', 'git'].includes(cmd)
    const child = spawn(cmd, args, { cwd, shell: useShell })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutSec * 1000)

    child.stdout.on('data', (d) => onLog(d.toString()))
    child.stderr.on('data', (d) => onLog(d.toString()))
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(new Error(`${stepName} failed: ${err.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) {
        reject(new Error(`${stepName} timed out after ${timeoutSec}s`))
        return
      }
      if (code !== 0) {
        reject(new Error(`${stepName} exited with code ${code}`))
        return
      }
      resolve()
    })
  })
}

function isAllowedPlainStaticFile(relUnix) {
  const segments = relUnix.split('/')
  if (segments.some((s) => s.startsWith('.') || s === 'node_modules')) return false
  const base = segments[segments.length - 1].toLowerCase()
  if (PLAIN_STATIC_EXCLUDED_FILES.has(base)) return false
  if (base.includes('.env')) return false
  const ext = path.posix.extname(base)
  if (PLAIN_STATIC_SECRET_EXTS.has(ext)) return false
  return PLAIN_STATIC_EXTS.has(ext)
}

function collectFiles(rootDir, options = {}) {
  const plainStatic = Boolean(options.plainStatic)
  const entries = fs.readdirSync(rootDir, { recursive: true })
  const files = []
  for (const rel of entries) {
    const relUnix = String(rel).replace(/\\/g, '/')
    if (relUnix === '.git' || relUnix.startsWith('.git/')) continue
    const full = path.join(rootDir, relUnix)
    if (fs.lstatSync(full).isDirectory()) continue
    if (plainStatic && !isAllowedPlainStaticFile(relUnix)) continue
    files.push({ rel: relUnix, full })
  }
  return files
}

function isStatusLine(line) {
  return line.includes('Deployment Complete!') || line.startsWith('Deployment failed')
}

function createStreamLogger(redis, slug, options = {}) {
  const streamKey = `logs:${slug}`
  const maxRetries = options.maxRetries ?? 3
  const baseDelayMs = options.baseDelayMs ?? 100
  const sleep = options.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)))
  let queue = Promise.resolve()

  function enqueue(task) {
    const next = queue.then(task, task)
    queue = next.catch(() => {})
    return next
  }

  async function writeLineImmediate(line, stage = 'log') {
    const ts = String(Date.now())
    let lastErr
    for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
      try {
        return await redis.xadd(streamKey, 'MAXLEN', '~', '5000', '*', 'line', line, 'stage', stage, 'ts', ts)
      } catch (err) {
        lastErr = err
        if (attempt < maxRetries) {
          await sleep(baseDelayMs * (2 ** (attempt - 1)))
        }
      }
    }
    process.stderr.write(`[build-log-fallback] ${stage}: ${line} (err=${lastErr?.message || lastErr})\n`)
    if (isStatusLine(line)) {
      throw new Error(`Failed to write status line to Redis stream: ${lastErr?.message || lastErr}`)
    }
    return null
  }

  function writeLine(line, stage = 'log') {
    return enqueue(() => writeLineImmediate(line, stage))
  }

  function writeChunk(chunk, stage = 'log') {
    const lines = String(chunk).split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean)
    return enqueue(async () => {
      for (const line of lines) {
        await writeLineImmediate(line, stage)
      }
    })
  }

  function flush() {
    return queue
  }

  return { writeLine, writeChunk, flush, streamKey }
}

async function init() {
  let cfg
  try {
    cfg = validateBuildConfig(process.env)
  } catch (err) {
    console.error(`[build] ${err.message}`)
    process.exit(1)
  }

  const publisher = new Redis(cfg.buildRedisUrl, createRedisOptions(cfg.buildRedisUrl))
  publisher.on('error', (err) => console.error('[build] Redis error:', err?.message || err))

  const s3Client = new S3Client({ region: cfg.awsRegion })
  const logger = createStreamLogger(publisher, cfg.projectId)

  const outDirPath = path.join(__dirname, 'output')
  try {
    await logger.writeLine('Cloning repository', 'Cloning repository')
    try {
      execFileSync(
        'git',
        ['clone', '--depth', '1', '-c', 'http.followRedirects=false', cfg.gitUrl, outDirPath],
        { stdio: 'inherit', timeout: cfg.buildTimeoutSec * 1000 }
      )
    } catch (err) {
      throw new Error(`clone error (${err?.message || 'git clone'})`)
    }

    let publishDir
    let plainStatic = false
    if (isPlainStaticRepo(outDirPath)) {
      plainStatic = true
      await logger.writeLine('Detected plain static repository (root index.html)', 'log')
      publishDir = outDirPath
    } else {
      checkNextJsExport(outDirPath)
      const pm = detectPackageManager(outDirPath)
      if (pm.warning) await logger.writeLine(pm.warning, 'log')

      const { skipped, allowed } = inspectLifecycleScripts(outDirPath)
      for (const s of skipped) await logger.writeLine(`Skipped lifecycle script: ${s} (--ignore-scripts)`, 'log')

      await logger.writeLine('Installing dependencies', 'Installing dependencies')
      await runStepWithTimeout(
        'Installing dependencies',
        pm.installCmd[0],
        pm.installCmd[1],
        outDirPath,
        cfg.installTimeoutSec,
        (t) => { logger.writeChunk(t, 'Installing dependencies').catch(() => {}) }
      )

      for (const pkgName of allowed) {
        await logger.writeLine(`Running allowlisted build script for ${pkgName}`, 'Installing dependencies')
        await runStepWithTimeout(
          `Allowlisted rebuild (${pkgName})`,
          'npm',
          ['rebuild', pkgName],
          outDirPath,
          120,
          (t) => { logger.writeChunk(t, 'Installing dependencies').catch(() => {}) }
        )
      }

      await logger.writeLine('Building', 'Building')
      await runStepWithTimeout(
        'Building',
        pm.buildCmd[0],
        pm.buildCmd[1],
        outDirPath,
        cfg.buildStepTimeoutSec,
        (t) => { logger.writeChunk(t, 'Building').catch(() => {}) }
      )

      publishDir = detectOutputDir(outDirPath, cfg.outputDirOverride)
    }

    await logger.writeLine('Uploading', 'Uploading')
    const files = collectFiles(publishDir, { plainStatic })
    for (const file of files) {
      const command = new PutObjectCommand({
        Bucket: cfg.s3Bucket,
        Key: `__outputs/${cfg.projectId}/${file.rel}`,
        Body: fs.createReadStream(file.full),
        ContentType: mime.lookup(file.full) || 'application/octet-stream',
      })
      await s3Client.send(command)
      await logger.writeLine(`uploaded ${file.rel}`, 'Uploading')
    }
    await logger.flush()
    await logger.writeLine('Deployment Complete!', 'Uploading')
  } catch (err) {
    try {
      await logger.flush()
      await logger.writeLine(`Deployment failed: ${err?.message || 'unknown error'}`, 'log')
    } catch {
      process.exitCode = 1
    }
    process.exitCode = 1
  } finally {
    try {
      await publisher.expire(logger.streamKey, LOG_RETENTION_SECONDS)
    } catch {}
    await publisher.quit()
  }
}

if (require.main === module) {
  init()
}

module.exports = {
  validateBuildConfig,
  validateBuildGitUrl,
  createRedisOptions,
  detectPackageManager,
  checkNextJsExport,
  isPlainStaticRepo,
  detectOutputDir,
  inspectLifecycleScripts,
  runStepWithTimeout,
  collectFiles,
  isAllowedPlainStaticFile,
  createStreamLogger,
}
