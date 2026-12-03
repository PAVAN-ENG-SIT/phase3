param(
    [Parameter(Mandatory=$true)][string]$RepoUrl,
    [string]$Slug = ("hybrid-demo-" + (Get-Random -Maximum 9999)),
    [string]$ApiUrl = "http://127.0.0.1:9000",
    [string]$SocketUrl = "http://127.0.0.1:9002",
    [string]$Token = $env:PLATFORM_API_TOKEN,
    [string]$Bucket = $env:S3_BUCKET,
    [string]$Region = $(if ($env:AWS_REGION) { $env:AWS_REGION } else { "ap-southeast-2" })
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not $Token) { throw "PLATFORM_API_TOKEN is required" }
if (-not $Bucket) { throw "S3_BUCKET is required" }

Write-Host "1. Checking local compose health..."
$detHealth = Invoke-RestMethod "http://127.0.0.1:8000/health"
if ($detHealth.status -ne "healthy") { throw "detector-api unhealthy" }
$proxyHealth = Invoke-RestMethod "http://127.0.0.1:8081/health"
if ($proxyHealth.status -ne "ok") { throw "edge-proxy unhealthy" }

Write-Host "2. Provisioning site in detector-api for Watchman..."
docker compose exec -T detector-api python cli.py --owner-id demo-owner --site-id $Slug --out-keys-file /tmp/site_keys.json
docker compose cp detector-api:/tmp/site_keys.json "$root\services\watchman\site_keys.json"
docker compose restart watchman | Out-Null

Write-Host "3. Triggering POST /project on host API..."
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$headers = @{ Authorization = "Bearer $Token"; "Content-Type" = "application/json" }
$body = @{ gitURL = $RepoUrl; slug = $Slug } | ConvertTo-Json
$deployResp = Invoke-RestMethod -Method Post -Uri "$ApiUrl/project" -Headers $headers -Body $body
Write-Host "Queued slug=$($deployResp.data.projectSlug) url=$($deployResp.data.url)"

Write-Host "4. Subscribing to logs:$Slug on Socket.IO (timeout 10m)..."
$logScript = @"
const { io } = require('socket.io-client');
const s = io('$SocketUrl', { auth: { token: '$Token' }, transports: ['websocket'] });
let count = 0;
const timer = setTimeout(() => { console.error('Timeout waiting for Done'); process.exit(1); }, 600000);
s.on('connect', () => s.emit('subscribe', 'logs:$Slug'));
s.on('message', (m) => {
  count++;
  const obj = JSON.parse(m);
  console.log('[log]', obj.log);
  if (obj.log === 'Done') {
    clearTimeout(timer);
    console.log('LOG_COUNT=' + count);
    s.disconnect();
    process.exit(0);
  }
});
s.on('error', (e) => { console.error('Socket error:', e); process.exit(1); });
"@
$logOut = node -e $logScript
if ($LASTEXITCODE -ne 0) { throw "Socket log wait failed" }
$sw.Stop()
Write-Host "Deploy finished in $([math]::Round($sw.Elapsed.TotalSeconds, 1))s"

Write-Host "5. Verifying S3 object __outputs/$Slug/index.html..."
aws s3api head-object --bucket $Bucket --key "__outputs/$Slug/index.html" --region $Region | Out-Null

Write-Host "6. Fetching http://$Slug.localhost:8081..."
$page = Invoke-WebRequest -Uri "http://127.0.0.1:8081/" -Headers @{ Host = "$Slug.localhost:8081" } -UseBasicParsing
if ($page.StatusCode -ne 200) { throw "Expected 200, got $($page.StatusCode)" }
Write-Host "Page OK (length=$($page.Content.Length))"

Write-Host "7. Running attack.py and waiting 70s for Watchman..."
python "$root\scripts\attack.py" --host "$Slug.localhost:8081"
Start-Sleep -Seconds 70
docker compose exec -T postgres psql -U $env:POSTGRES_USER -d $env:POSTGRES_DB -c "SELECT threat_type, COUNT(*) FROM alerts WHERE site_id = '$Slug' GROUP BY threat_type;"
