const { execFileSync, exec } = require('child_process')
const path = require('path')
const fs = require('fs')
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3')
const mime = require('mime-types')
const Redis = require('ioredis')

const BUILD_REDIS_URL = process.env.BUILD_REDIS_URL
const PROJECT_ID = process.env.PROJECT_ID
const GIT_REPOSITORY__URL = process.env.GIT_REPOSITORY__URL
const S3_BUCKET = process.env.S3_BUCKET || 'minivercel-outputs'
const AWS_REGION = process.env.AWS_REGION || 'ap-southeast-2'

if (!BUILD_REDIS_URL || !PROJECT_ID || !GIT_REPOSITORY__URL) {
  console.error('Missing required env: BUILD_REDIS_URL, PROJECT_ID, or GIT_REPOSITORY__URL')
  process.exit(1)
}

const parsedUrl = new URL(GIT_REPOSITORY__URL)
if (parsedUrl.protocol !== 'https:') {
  console.error('GIT_REPOSITORY__URL must use https://')
  process.exit(1)
}

const publisher = new Redis(BUILD_REDIS_URL)
publisher.on('error', (err) => console.error('[build] Redis error:', err?.message || err))

// Uses ECS task role or local AWS CLI profile via default credential provider chain.
const s3Client = new S3Client({ region: AWS_REGION })

function publishLog(log) {
  publisher.publish(`logs:${PROJECT_ID}`, JSON.stringify({ log })).catch(() => {})
}

async function init() {
  const outDirPath = path.join(__dirname, 'output')
  publishLog('Cloning repository...')
  execFileSync(
    'git',
    ['clone', '--depth', '1', '-c', 'http.followRedirects=false', GIT_REPOSITORY__URL, outDirPath],
    { stdio: 'inherit' }
  )

  publishLog('Build Started...')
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
      publishLog(`Build failed with exit code ${code}`)
      publisher.quit()
      process.exit(code || 1)
    }

    const distFolderPath = path.join(outDirPath, 'dist')
    const distFolderContents = fs.readdirSync(distFolderPath, { recursive: true })
    publishLog('Starting to upload')

    for (const file of distFolderContents) {
      const filePath = path.join(distFolderPath, file)
      if (fs.lstatSync(filePath).isDirectory()) continue

      const command = new PutObjectCommand({
        Bucket: S3_BUCKET,
        Key: `__outputs/${PROJECT_ID}/${file}`,
        Body: fs.createReadStream(filePath),
        ContentType: mime.lookup(filePath) || 'application/octet-stream',
      })

      await s3Client.send(command)
      publishLog(`uploaded ${file}`)
    }
    publishLog('Done')
    publisher.quit()
  })
}

init()
