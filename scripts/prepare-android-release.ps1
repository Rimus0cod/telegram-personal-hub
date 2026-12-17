# Run after :app:assemblePersonal. Only this private installation line uses the original USB key.
param(
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\android-releases'),
    [string]$Sdk = $(if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" })
)
$ErrorActionPreference = 'Stop'
$apk = Get-Item -LiteralPath (Join-Path $PSScriptRoot '..\frontend\android\app\build\outputs\apk\personal\app-personal.apk')
$tools = Join-Path $Sdk 'build-tools\35.0.0'
$cert = 'b5ee9983e52eed4f02c8466655e16beccbc82fdb5f0ba23269541d0376fa4352'
$result = & "$tools\apksigner.bat" verify --print-certs $apk.FullName
if ($LASTEXITCODE -ne 0 -or $result -notcontains "Signer #1 certificate SHA-256 digest: $cert") {
    throw 'This certificate cannot update the original Personal Hub installation.'
}
$info = & "$tools\aapt.exe" dump badging $apk.FullName
$pattern = "^package: name='ua\.pp\.telegramhub\.gym' versionCode='([0-9]+)' versionName='([0-9]+\.[0-9]+\.[0-9]+)'"
if ($LASTEXITCODE -ne 0 -or ($info -match '^application-debuggable') -or $info[0] -notmatch $pattern) {
    throw 'Expected a non-debuggable Personal Hub APK with a numeric version.'
}
$release = [ordered]@{
    code = [int]$Matches[1]
    version = $Matches[2]
    size = $apk.Length
    sha256 = (Get-FileHash -LiteralPath $apk.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
}
if ($release.size -gt 64MB -or $release.code -lt 1) { throw 'Invalid release size or code.' }
$null = New-Item -ItemType Directory -Force -Path $OutputDirectory
$manifest = Join-Path $OutputDirectory 'latest.json'
if (Test-Path -LiteralPath $manifest) {
    $previous = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
    if ($previous.code -gt $release.code -or ($previous.code -eq $release.code -and $previous.sha256 -ne $release.sha256)) {
        throw 'Increment versionCode before publishing another build.'
    }
}
$destination = Join-Path $OutputDirectory ($release.sha256 + '.apk')
Copy-Item -LiteralPath $apk.FullName -Destination $destination
if ((Get-FileHash -LiteralPath $destination).Hash -ne $release.sha256) { throw 'APK copy failed.' }
$release | ConvertTo-Json | Set-Content -LiteralPath "$manifest.tmp" -Encoding ascii
Move-Item -LiteralPath "$manifest.tmp" -Destination $manifest -Force
$release
