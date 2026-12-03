param(
    [Parameter(Mandatory=$true)][string]$Bucket,
    [string]$Region = $(if ($env:AWS_REGION) { $env:AWS_REGION } else { "ap-southeast-2" }),
    [string]$Slug = ("smoke-" + (Get-Random -Minimum 1000 -Maximum 9999))
)
$ErrorActionPreference = "Stop"

$body = "<html><body>S3 Smoke Test OK ($Slug)</body></html>"
$tmpFile = [System.IO.Path]::GetTempFileName()
Set-Content -Path $tmpFile -Value $body -NoNewline -Encoding utf8

try {
    aws s3 cp $tmpFile "s3://$Bucket/__outputs/$Slug/index.html" --region $Region --content-type "text/html" | Out-Null
    $resp = Invoke-WebRequest -Uri "http://127.0.0.1:8081/" -Headers @{ Host = "$Slug.localhost:8081" } -UseBasicParsing
    if ($resp.StatusCode -ne 200 -or $resp.Content -ne $body) {
        throw "Unexpected response: status=$($resp.StatusCode), body=$($resp.Content)"
    }
    Write-Host "S3 smoke test PASSED for $Slug.localhost:8081"
} finally {
    aws s3 rm "s3://$Bucket/__outputs/$Slug/index.html" --region $Region | Out-Null
    Remove-Item -Force $tmpFile -ErrorAction SilentlyContinue
}
