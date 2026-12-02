const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  validateBuildConfig,
  createRedisOptions,
  detectPackageManager,
  checkNextJsExport,
  isPlainStaticRepo,
  detectOutputDir,
  inspectLifecycleScripts,
  runStepWithTimeout,
} = require('../script')

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nidams-build-test-'))
}

test('C-05: rediss:// URL enables TLS options', () => {
  assert.deepEqual(createRedisOptions('rediss://user:pass@cloud.example.com:6379'), { tls: {} })
  assert.deepEqual(createRedisOptions('redis://user:pass@localhost:6379'), {})
})

test('C-01/C-02/C-03: validateBuildConfig requires S3_BUCKET, AWS_REGION, valid slug & https URL', () => {
  assert.throws(
    () => validateBuildConfig({
      BUILD_REDIS_URL: 'rediss://x@c:6379',
      PROJECT_ID: 'demo',
      GIT_REPOSITORY__URL: 'https://github.com/org/repo',
      AWS_REGION: 'ap-southeast-2',
    }),
    /S3_BUCKET/
  )

  assert.throws(
    () => validateBuildConfig({
      BUILD_REDIS_URL: 'rediss://x@c:6379',
      PROJECT_ID: '../bad',
      GIT_REPOSITORY__URL: 'https://github.com/org/repo',
      S3_BUCKET: 'my-bucket',
      AWS_REGION: 'ap-southeast-2',
    }),
    /PROJECT_ID/
  )
})

test('Phase 1: detects lockfiles (npm, pnpm, yarn) and falls back with warning when missing', () => {
  const dirNpm = makeTempDir()
  fs.writeFileSync(path.join(dirNpm, 'package-lock.json'), '{}')
  assert.equal(detectPackageManager(dirNpm).manager, 'npm')
  assert.deepEqual(detectPackageManager(dirNpm).installCmd, ['npm', ['ci', '--ignore-scripts']])

  const dirPnpm = makeTempDir()
  fs.writeFileSync(path.join(dirPnpm, 'pnpm-lock.yaml'), 'lockfileVersion: 9')
  assert.equal(detectPackageManager(dirPnpm).manager, 'pnpm')
  assert.deepEqual(detectPackageManager(dirPnpm).installCmd, ['pnpm', ['install', '--frozen-lockfile', '--ignore-scripts']])

  const dirYarn = makeTempDir()
  fs.writeFileSync(path.join(dirYarn, 'yarn.lock'), '')
  assert.equal(detectPackageManager(dirYarn).manager, 'yarn')
  assert.deepEqual(detectPackageManager(dirYarn).installCmd, ['yarn', ['install', '--frozen-lockfile', '--ignore-scripts']])

  const dirNone = makeTempDir()
  const fallback = detectPackageManager(dirNone)
  assert.ok(fallback.warning.includes('No lockfile found'))
})

test('Phase 1: plain HTML repo without package.json or build script is detected as static', () => {
  const dir = makeTempDir()
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Static</h1>')
  assert.equal(isPlainStaticRepo(dir), true)
})

test('Phase 1: Next.js static export passes and SSR without export fails clearly', () => {
  const dirExport = makeTempDir()
  fs.writeFileSync(path.join(dirExport, 'package.json'), JSON.stringify({ dependencies: { next: '16.4.3' } }))
  fs.writeFileSync(path.join(dirExport, 'next.config.ts'), 'export default { output: "export" }')
  assert.doesNotThrow(() => checkNextJsExport(dirExport))

  const dirSsr = makeTempDir()
  fs.writeFileSync(path.join(dirSsr, 'package.json'), JSON.stringify({ dependencies: { next: '16.4.3' } }))
  fs.writeFileSync(path.join(dirSsr, 'next.config.ts'), 'export default {}')
  assert.throws(() => checkNextJsExport(dirSsr), /Next\.js SSR is not supported in this phase/)
})

test('Phase 1: output directory detection order (override -> dist -> build -> out)', () => {
  const dir = makeTempDir()
  fs.mkdirSync(path.join(dir, 'out'))
  assert.equal(path.basename(detectOutputDir(dir)), 'out')
  fs.mkdirSync(path.join(dir, 'build'))
  assert.equal(path.basename(detectOutputDir(dir)), 'build')
  fs.mkdirSync(path.join(dir, 'dist'))
  assert.equal(path.basename(detectOutputDir(dir)), 'dist')
  assert.equal(path.basename(detectOutputDir(dir, 'out')), 'out')
})

test('Phase 1: lifecycle scripts allowlist & per-step timeout reporting', async () => {
  const dir = makeTempDir()
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    dependencies: { esbuild: '0.24.0' },
    scripts: { postinstall: 'echo evil' },
  }))
  const { skipped, allowed } = inspectLifecycleScripts(dir)
  assert.deepEqual(skipped, ['root:postinstall'])
  assert.deepEqual(allowed, ['esbuild'])

  await assert.rejects(
    () => runStepWithTimeout('Building', 'node', ['-e', 'setTimeout(() => {}, 5000)'], dir, 0.2, () => {}),
    /Building timed out after 0\.2s/
  )
})

test('Phase 1 defect fix: plain static repo excludes .env, .npmrc, *.pem, package.json, node_modules', () => {
  const { collectFiles } = require('../script')
  const dir = makeTempDir()
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Home</h1>')
  fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(1)')
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=123')
  fs.writeFileSync(path.join(dir, '.npmrc'), '//registry/:_authToken=secret')
  fs.writeFileSync(path.join(dir, 'private.pem'), 'KEY')
  fs.writeFileSync(path.join(dir, 'package.json'), '{}')
  fs.mkdirSync(path.join(dir, 'node_modules'))
  fs.writeFileSync(path.join(dir, 'node_modules', 'x.js'), 'x')

  const published = collectFiles(dir, { plainStatic: true }).map((f) => f.rel).sort()
  assert.deepEqual(published, ['app.js', 'index.html'])
})

test('Phase 2: stream logger writes lines in order, retries 3 times, and fails on status line failure', async () => {
  const { createStreamLogger } = require('../script')
  const entries = []
  let failCount = 2
  const fakeRedis = {
    async xadd(key, maxlen, tilde, count, id, ...kv) {
      if (failCount > 0) {
        failCount -= 1
        throw new Error('transient redis error')
      }
      entries.push({ key, kv })
      return `${entries.length}-0`
    },
  }

  const logger = createStreamLogger(fakeRedis, 'demo-slug', { maxRetries: 3, baseDelayMs: 1 })
  await logger.writeChunk('line 1\nline 2\n', 'Building')
  assert.equal(entries.length, 2)
  assert.equal(entries[0].key, 'logs:demo-slug')
  assert.equal(entries[0].kv[1], 'line 1')
  assert.equal(entries[1].kv[1], 'line 2')

  const alwaysFailRedis = {
    async xadd() { throw new Error('redis down') },
  }
  const failLogger = createStreamLogger(alwaysFailRedis, 'demo-slug', { maxRetries: 3, baseDelayMs: 1 })
  // Non-status line logs to stderr and does not throw
  await failLogger.writeLine('regular log line', 'Building')
  // Status line throws
  await assert.rejects(() => failLogger.writeLine('Deployment Complete!', 'Uploading'), /Failed to write status line/)
})

test('Step 0.3: serial write queue preserves exact order across 3 interleaved chunks', async () => {
  const { createStreamLogger } = require('../script')
  const written = []
  let toggle = 0
  const fakeRedis = {
    async xadd(_k, _m, _t, _c, _id, _lk, line) {
      toggle += 1
      // Varying async delays to verify serial queue prevents interleaving
      await new Promise((r) => setTimeout(r, toggle % 2 === 0 ? 15 : 2))
      written.push(line)
      return `${written.length}-0`
    },
  }
  const logger = createStreamLogger(fakeRedis, 'q-site')
  logger.writeChunk('c1-a\nc1-b', 'Building')
  logger.writeChunk('c2-a\nc2-b', 'Building')
  logger.writeChunk('c3-a\nc3-b', 'Building')
  await logger.flush()
  await logger.writeLine('Deployment Complete!', 'Uploading')

  assert.deepEqual(written, ['c1-a', 'c1-b', 'c2-a', 'c2-b', 'c3-a', 'c3-b', 'Deployment Complete!'])
})
