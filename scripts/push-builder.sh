#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-ap-southeast-2}"
REPO="${ECR_REPO:-nidams-builder}"
TAG="${IMAGE_TAG:-latest}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

docker info --format '{{.ServerVersion}}' >/dev/null
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
REGISTRY="${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com"
IMAGE_URI="${REGISTRY}/${REPO}:${TAG}"

aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRY"
aws ecr describe-repositories --repository-names "$REPO" --region "$REGION" >/dev/null 2>&1 \
  || aws ecr create-repository --repository-name "$REPO" --region "$REGION" >/dev/null

docker build -t "${REPO}:${TAG}" "${ROOT_DIR}/apps/build"
docker tag "${REPO}:${TAG}" "$IMAGE_URI"
docker push "$IMAGE_URI"

echo "Image URI for task-definition.json: ${IMAGE_URI}"
