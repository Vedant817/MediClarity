# Builds a debug (dev-client) APK for the x86_64 emulator, pointing at the
# host dev backend (http://10.0.2.2:3101). Mirrors build-release-apk.ps1's
# short-path sync + prebuild-marker logic; debug bundles come from Metro,
# so this only needs to be rebuilt when native code/deps change.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File mobile/scripts/build-debug-apk.ps1

param(
  [string]$ApiUrl = "http://10.0.2.2:3101",
  [string]$ShortDir = "C:\m",
  [switch]$CleanPrebuild,
  [switch]$KeepBuildDir
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$MobileDir = Join-Path $RepoRoot "mobile"
$OutApk = Join-Path $RepoRoot "output\mediclarity-debug-emulator.apk"

$ClerkKey = $env:EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY
if (-not $ClerkKey -and (Test-Path (Join-Path $MobileDir ".env"))) {
  $match = Select-String -Path (Join-Path $MobileDir ".env") -Pattern '^EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=(.+)$' | Select-Object -First 1
  if ($match) { $ClerkKey = $match.Matches[0].Groups[1].Value.Trim() }
}
if (-not $ClerkKey -or -not ($ClerkKey -match '^pk_(test|live)_')) {
  throw "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY (pk_test_... or pk_live_...) is required."
}

Write-Host "Syncing mobile/ -> $ShortDir (excluding .git, android build caches, .expo)..."
New-Item -ItemType Directory -Force -Path $ShortDir | Out-Null
robocopy $MobileDir $ShortDir /MIR /NFL /NDL /NJH /NJS /NC /NS /NP `
  /XD (Join-Path $MobileDir ".expo") (Join-Path $MobileDir "android\.gradle") (Join-Path $MobileDir "android\build") (Join-Path $MobileDir "android\app\build") (Join-Path $MobileDir "android\app\.cxx") `
  /XF (Join-Path $MobileDir ".env") | Out-Null
if ($LASTEXITCODE -ge 8) {
  throw "robocopy failed with exit code $LASTEXITCODE"
}

@"
EXPO_PUBLIC_API_URL=$ApiUrl
EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=$ClerkKey
"@ | Set-Content -Path (Join-Path $ShortDir ".env") -Encoding UTF8

$env:EXPO_PUBLIC_API_URL = $ApiUrl
$env:EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY = $ClerkKey
$env:NODE_ENV = "development"
$env:CI = "1"

Push-Location $ShortDir
try {
  $AppGradleEarly = Join-Path $ShortDir "android\app\build.gradle"
  $NeedsPrebuild = $CleanPrebuild -or -not (Test-Path $AppGradleEarly)
  if (-not $NeedsPrebuild -and (Test-Path $AppGradleEarly)) {
    $NeedsPrebuild = -not ((Get-Content $AppGradleEarly -Raw) -match "withReleaseSizeOpts")
  }
  if ($NeedsPrebuild) {
    Write-Host "Running expo prebuild --platform android --no-install --clean..."
    npx expo prebuild --platform android --no-install --clean
    if ($LASTEXITCODE -ne 0) { throw "expo prebuild failed ($LASTEXITCODE)" }
  }

  $AppGradle = Join-Path $ShortDir "android\app\build.gradle"
  if (Test-Path $AppGradle) {
    $cxxStaging = (Join-Path $ShortDir "cxx").Replace('\', '/')
    $gradleContent = Get-Content $AppGradle -Raw
    if ($gradleContent -notmatch 'buildStagingDirectory') {
      $patch = "`n    externalNativeBuild {`n        cmake {`n            buildStagingDirectory file(`"$cxxStaging`")`n        }`n    }`n"
      $gradleContent = $gradleContent -replace '(^android\s*\{)', "`$1$patch"
      Set-Content -Path $AppGradle -Value $gradleContent -NoNewline
    }
  }

  Push-Location (Join-Path $ShortDir "android")
  try {
    Write-Host "Building debug APK (x86_64 emulator) ..."
    .\gradlew.bat assembleDebug --no-daemon --max-workers=2 "-PreactNativeArchitectures=x86_64"
    if ($LASTEXITCODE -ne 0) { throw "gradlew assembleDebug failed ($LASTEXITCODE)" }
  } finally {
    Pop-Location
  }

  $OutDir = Join-Path $ShortDir "android\app\build\outputs\apk\debug"
  $BuiltApk = Join-Path $OutDir "app-x86_64-debug.apk"
  if (-not (Test-Path $BuiltApk)) {
    $BuiltApk = Join-Path $OutDir "app-debug.apk"
  }
  if (-not (Test-Path $BuiltApk)) {
    throw "Expected debug APK not found under $OutDir"
  }
  New-Item -ItemType Directory -Force -Path (Split-Path $OutApk) | Out-Null
  Copy-Item -Path $BuiltApk -Destination $OutApk -Force
  $sizeMb = [Math]::Round((Get-Item $OutApk).Length / 1MB, 1)
  Write-Host "SUCCESS: $OutApk ($sizeMb MB)"
} finally {
  Pop-Location
  if (-not $KeepBuildDir -and (Test-Path $ShortDir)) {
    Write-Host "Cleaning up temporary build directory $ShortDir ..."
    Remove-Item -Path $ShortDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
