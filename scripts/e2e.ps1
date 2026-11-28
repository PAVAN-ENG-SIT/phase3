$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "=== Starting stack ==="
docker compose up -d --build

Write-Host "=== Waiting for detector-api health ==="
for ($i = 0; $i -lt 30; $i++) {
    try {
        $r = Invoke-RestMethod -Uri "http://127.0.0.1:8000/health" -TimeoutSec 2
        if ($r.status -eq "healthy") { break }
    } catch {}
    Start-Sleep -Seconds 2
}

Write-Host "=== Provisioning owner, site, and site_keys.json ==="
docker compose exec -T detector-api python cli.py --owner-id demo-owner --site-id demo --out-keys-file /tmp/site_keys.json
docker compose cp detector-api:/tmp/site_keys.json "$root\services\watchman\site_keys.json"
docker compose restart watchman

$xlenBefore = docker compose exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_ADMIN_PASSWORD" redis-cli --no-auth-warning XLEN security:requests'
Write-Host "XLEN before: $xlenBefore"

Write-Host "=== Sending 200 normal requests ==="
1..200 | ForEach-Object {
    Invoke-WebRequest -Uri "http://127.0.0.1:8080/" -Headers @{ Host = "demo.localhost:8080" } -UseBasicParsing | Out-Null
}

$xlenAfterNormal = docker compose exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_ADMIN_PASSWORD" redis-cli --no-auth-warning XLEN security:requests'
Write-Host "XLEN after 200 normal: $xlenAfterNormal"

Write-Host "=== Running attack.py ==="
python "$root\scripts\attack.py"

Write-Host "=== Waiting 70s for Watchman window ==="
Start-Sleep -Seconds 70

Write-Host "=== Querying Postgres alert counts ==="
docker compose exec -T postgres psql -U $env:POSTGRES_USER -d $env:POSTGRES_DB -c "SELECT threat_type, COUNT(*) FROM alerts GROUP BY threat_type;"
docker compose exec -T postgres psql -U $env:POSTGRES_USER -d $env:POSTGRES_DB -c "SELECT alert_id, site_id, src_ip, threat_type, severity, status FROM alerts ORDER BY timestamp DESC LIMIT 5;"
