const test = require('node:test')
const assert = require('node:assert/strict')
const { validateBuildConfig, createRedisOptions } = require('../script')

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

  const cfg = validateBuildConfig({
    BUILD_REDIS_URL: 'rediss://x@c:6379',
    PROJECT_ID: 'demo-app',
    GIT_REPOSITORY__URL: 'https://github.com/org/repo',
    S3_BUCKET: 'my-bucket',
    AWS_REGION: 'ap-southeast-2',
  })
  assert.equal(cfg.outputDir, 'dist')
})
