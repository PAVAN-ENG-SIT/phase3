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

function collectFiles(rootDir) {
  const entries = fs.readdirSync(rootDir, { recursive: true })
  const files = []
  for (const rel of entries) {
    const relStr = String(rel)
    if (relStr === '.git' || relStr.startsWith(`.git${path.sep}`)) continue
    const full = path.join(rootDir, relStr)
    if (fs.lstatSync(full).isDirectory()) continue
    files.push({ rel: relStr.replace(/\\/g, '/'), full })
  }
  return files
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
  const publishLog = (log) =>
    publisher.publish(`logs:${cfg.projectId}`, JSON.stringify({ log })).catch(() => {})

  const outDirPath = path.join(__dirname, 'output')
  try {
    await publishLog('Cloning repository')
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
    if (isPlainStaticRepo(outDirPath)) {
      await publishLog('Detected plain static repository (root index.html)')
      publishDir = outDirPath
    } else {
      checkNextJsExport(outDirPath)
      const pm = detectPackageManager(outDirPath)
      if (pm.warning) await publishLog(pm.warning)

      const { skipped, allowed } = inspectLifecycleScripts(outDirPath)
      for (const s of skipped) await publishLog(`Skipped lifecycle script: ${s} (--ignore-scripts)`)

      await publishLog('Installing dependencies')
      await runStepWithTimeout('Installing dependencies', pm.installCmd[0], pm.installCmd[1], outDirPath, cfg.installTimeoutSec, (t) => publishLog(t))

      for (const pkgName of allowed) {
        await publishLog(`Running allowlisted build script for ${pkgName}`)
        await runStepWithTimeout(`Allowlisted rebuild (${pkgName})`, 'npm', ['rebuild', pkgName], outDirPath, 120, (t) => publishLog(t))
      }

      await publishLog('Building')
      await runStepWithTimeout('Building', pm.buildCmd[0], pm.buildCmd[1], outDirPath, cfg.buildStepTimeoutSec, (t) => publishLog(t))

      publishDir = detectOutputDir(outDirPath, cfg.outputDirOverride)
    }

    await publishLog('Uploading')
    const files = collectFiles(publishDir)
    for (const file of files) {
      const command = new PutObjectCommand({
        Bucket: cfg.s3Bucket,
        Key: `__outputs/${cfg.projectId}/${file.rel}`,
        Body: fs.createReadStream(file.full),
        ContentType: mime.lookup(file.full) || 'application/octet-stream',
      })
      await s3Client.send(command)
      await publishLog(`uploaded ${file.rel}`)
    }
    await publishLog('Deployment Complete!')
    await publisher.quit()
  } catch (err) {
    await publishLog(`Deployment failed: ${err?.message || 'unknown error'}`)
    await publisher.quit()
    process.exit(1)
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
}
