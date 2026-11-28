const { execFileSync, exec } = require('child_process')
const path = require('path')
const fs = require('fs')
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3')
const mime = require('mime-types')
const Redis = require('ioredis')

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const ALLOWED_GIT_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org'])
const TRAVERSAL_RE = /(\.\.|%2e)/i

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
    outputDir: env.BUILD_OUTPUT_DIR || 'dist',
  }
}

function createRedisOptions(redisUrl) {
  const parsed = new URL(redisUrl)
  if (parsed.protocol === 'rediss:') {
    return { tls: {} }
  }
  return {}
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
  await publishLog('Cloning repository...')
  try {
    execFileSync(
      'git',
      ['clone', '--depth', '1', '-c', 'http.followRedirects=false', cfg.gitUrl, outDirPath],
      { stdio: 'inherit' }
    )
  } catch (err) {
    await publishLog(`Deployment failed: clone error (${err?.message || 'git clone'})`)
    await publisher.quit()
    process.exit(1)
  }

  await publishLog('Build Started...')
  const p = exec('npm ci && npm run build', { cwd: outDirPath })

  p.stdout.on('data', (data) => {
    process.stdout.write(data)
    publishLog(data.toString())
  })

  p.stderr.on('data', (data) => {
    process.stderr.write(data)
    publishLog(data.toString())
  })

  p.on('close', async (code) => {
    if (code !== 0) {
      await publishLog(`Deployment failed: build exited with code ${code}`)
      await publisher.quit()
      process.exit(code || 1)
    }

    const distFolderPath = path.join(outDirPath, cfg.outputDir)
    if (!fs.existsSync(distFolderPath)) {
      await publishLog(`Deployment failed: output directory '${cfg.outputDir}' not found`)
      await publisher.quit()
      process.exit(1)
    }

    const distFolderContents = fs.readdirSync(distFolderPath, { recursive: true })
    await publishLog('Starting to upload')

    for (const file of distFolderContents) {
      const filePath = path.join(distFolderPath, file)
      if (fs.lstatSync(filePath).isDirectory()) continue

      const command = new PutObjectCommand({
        Bucket: cfg.s3Bucket,
        Key: `__outputs/${cfg.projectId}/${file}`,
        Body: fs.createReadStream(filePath),
        ContentType: mime.lookup(filePath) || 'application/octet-stream',
      })

      await s3Client.send(command)
      await publishLog(`uploaded ${file}`)
    }
    await publishLog('Deployment Complete!')
    await publisher.quit()
  })
}

if (require.main === module) {
  init()
}

module.exports = {
  validateBuildConfig,
  validateBuildGitUrl,
  createRedisOptions,
}
