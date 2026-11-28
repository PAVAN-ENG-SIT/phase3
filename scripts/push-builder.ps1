param(
    [string]$Region = $(if ($env:AWS_REGION) { $env:AWS_REGION } else { "ap-southeast-2" }),
    [string]$Repo = "nidams-builder",
    [string]$Tag = "latest"
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

docker info --format "{{.ServerVersion}}" | Out-Null
$accountId = (aws sts get-caller-identity --query Account --output text).Trim()
$registry = "$accountId.dkr.ecr.$Region.amazonaws.com"
$imageUri = "$registry/${Repo}:${Tag}"

aws ecr get-login-password --region $Region | docker login --username AWS --password-stdin $registry

$repoExists = $true
try {
    aws ecr describe-repositories --repository-names $Repo --region $Region | Out-Null
} catch {
    $repoExists = $false
}
if (-not $repoExists) {
    aws ecr create-repository --repository-name $Repo --region $Region | Out-Null
}

docker build -t "${Repo}:${Tag}" "$root\apps\build"
docker tag "${Repo}:${Tag}" $imageUri
docker push $imageUri

Write-Host "Image URI for task-definition.json: $imageUri"
