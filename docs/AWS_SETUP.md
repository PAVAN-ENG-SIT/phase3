# AWS Setup Guide (Hybrid Local Control Plane + Cloud Build & S3)

Follow these steps in order:

1. **S3 Bucket & Public Read Policy**
   - Create your output S3 bucket (e.g. `minivercel-outputs` in `ap-southeast-2`).
   - Disable "Block all public access" for bucket policy only if serving `__outputs/*` publicly, and apply [infra/aws/s3-public-outputs-policy.json](../infra/aws/s3-public-outputs-policy.json) (replace `BUCKET`).
2. **Secrets Manager Secret (`BUILD_REDIS_URL`)**
   - Store your hosted `rediss://...` URL as `nidams/build/redis-url` in AWS Secrets Manager.
3. **IAM Roles**
   - `nidams-build-task-role`: grant `s3:PutObject` on `arn:aws:s3:::BUCKET/__outputs/*` only.
   - `nidams-ecs-execution-role`: attach `AmazonECSTaskExecutionRolePolicy` + `secretsmanager:GetSecretValue` on `nidams/build/redis-url`.
4. **ECR Push**
   - Run `.\scripts\push-builder.ps1` (or `./scripts/push-builder.sh`) and copy the printed image URI.
5. **ECS Cluster**
   - Create a Fargate cluster (e.g. `nidams-cluster`).
6. **ECS Task Definition**
   - Fill placeholders in [infra/aws/task-definition.json](../infra/aws/task-definition.json) (`ACCOUNT_ID`, `REGION`, `BUCKET`, image URI) and register it:
     `aws ecs register-task-definition --cli-input-json file://infra/aws/task-definition.json`
   - Note: `S3_BUCKET`, `AWS_REGION`, and `BUILD_REDIS_URL` live in the task definition; `RunTask` overrides pass only `GIT_REPOSITORY__URL` and `PROJECT_ID`.
7. **Local API AWS Profile**
   - Create an IAM user for the local platform API with [infra/aws/iam-api-policy.json](../infra/aws/iam-api-policy.json), then run `aws configure --profile nidams-api`.
