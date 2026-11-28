$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

Write-Host "=== 1. apps/api (node:test) ==="
Push-Location "$root\apps\api"
npm test
Pop-Location

Write-Host "=== 2. apps/edge-proxy (node:test) ==="
Push-Location "$root\apps\edge-proxy"
npm test
Pop-Location

Write-Host "=== 3. services/detector-api (pytest) ==="
Push-Location "$root\services\detector-api"
python -m pytest tests
Pop-Location

Write-Host "=== 4. services/watchman (pytest) ==="
Push-Location "$root\services\watchman"
python -m pytest tests
Pop-Location
