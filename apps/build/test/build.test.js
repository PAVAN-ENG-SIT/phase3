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
