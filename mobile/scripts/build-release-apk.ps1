# Builds a standalone Android release APK pointing at the deployed Vercel backend.
# Works around Windows' 260-character path limit for CMake/React Native codegen
# by syncing mobile/ into a short directory (default: C:\m).
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File mobile/scripts/build-release-apk.ps1
#   powershell -ExecutionPolicy Bypass -File mobile/scripts/build-release-apk.ps1 -ApiUrl "https://mediclarity.vedant31.tech"

param(
  [string]$ApiUrl = "https://my-mediclarity.vercel.app",
  [string]$ShortDir = "C:\m",
  [string]$Architectures = "arm64-v8a,x86_64",
  [switch]$CleanPrebuild,
  [switch]$KeepBuildDir
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$MobileDir = Join-Path $RepoRoot "mobile"
$OutApk = Join-Path $RepoRoot "output\mediclarity-release.apk"

# Resolve the publishable Clerk key from environment, mobile/.env, or root .env (never secret keys).
$ClerkKey = $env:EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY
if (-not $ClerkKey -and (Test-Path (Join-Path $MobileDir ".env"))) {
  $match = Select-String -Path (Join-Path $MobileDir ".env") -Pattern '^EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=(.+)$' | Select-Object -First 1
  if ($match) { $ClerkKey = $match.Matches[0].Groups[1].Value.Trim() }
}
if (-not $ClerkKey -and (Test-Path (Join-Path $RepoRoot ".env"))) {
  $match = Select-String -Path (Join-Path $RepoRoot ".env") -Pattern '^NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=(.+)$' | Select-Object -First 1
  if ($match) { $ClerkKey = $match.Matches[0].Groups[1].Value.Trim() }
}
if (-not $ClerkKey -or -not ($ClerkKey -match '^pk_(test|live)_')) {
  throw "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY (pk_test_... or pk_live_...) is required."
}
if (-not ($ApiUrl -match '^https://')) {
  throw "ApiUrl must start with https:// for a shareable release APK (got '$ApiUrl')."
}

Write-Host "Syncing mobile/ -> $ShortDir (excluding .git, android build caches, .expo)..."
New-Item -ItemType Directory -Force -Path $ShortDir | Out-Null
# Do NOT exclude bare "build" — node_modules packages contain compiled build/ outputs.
robocopy $MobileDir $ShortDir /MIR /NFL /NDL /NJH /NJS /NC /NS /NP `
  /XD (Join-Path $MobileDir ".expo") (Join-Path $MobileDir "android\.gradle") (Join-Path $MobileDir "android\build") (Join-Path $MobileDir "android\app\build") (Join-Path $MobileDir "android\app\.cxx") `
  /XF (Join-Path $MobileDir ".env") | Out-Null
if ($LASTEXITCODE -ge 8) {
  throw "robocopy failed with exit code $LASTEXITCODE"
}

# Write release env into the short build directory (gitignored).
@"
EXPO_PUBLIC_API_URL=$ApiUrl
EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=$ClerkKey
"@ | Set-Content -Path (Join-Path $ShortDir ".env") -Encoding UTF8

$env:EXPO_PUBLIC_API_URL = $ApiUrl
$env:EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY = $ClerkKey
$env:NODE_ENV = "production"
$env:CI = "1"

Push-Location $ShortDir
try {
  # Prebuild when forced, when android/ is absent, OR when the generated
  # gradle predates the local release-size plugin (stale C:\m/android from
  # an older tree silently shipped a universal APK — caught 2026-12-31).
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

  # Disable the dev-client network inspector in release builds if present.
  $GradleProps = Join-Path $ShortDir "android\gradle.properties"
  if (Test-Path $GradleProps) {
    $props = Get-Content $GradleProps -Raw
    $props = $props -replace 'EX_DEV_CLIENT_NETWORK_INSPECTOR=true', 'EX_DEV_CLIENT_NETWORK_INSPECTOR=false'
    Set-Content -Path $GradleProps -Value $props -NoNewline
  }

  # Relocate AGP CMake staging directory to stay under Windows' 260-char path limit
  # (patched inside the temporary build copy only).
  $AppGradle = Join-Path $ShortDir "android\app\build.gradle"
  if (Test-Path $AppGradle) {
    $cxxStaging = (Join-Path $ShortDir "cxx").Replace('\', '/')
    $gradleContent = Get-Content $AppGradle -Raw
    if ($gradleContent -notmatch 'buildStagingDirectory') {
      $patch = "`n    externalNativeBuild {`n        cmake {`n            buildStagingDirectory file(`"$cxxStaging`")`n        }`n    }`n"
      $gradleContent = $gradleContent -replace '(?m)(^android\s*\{)', "`$1$patch"
      Set-Content -Path $AppGradle -Value $gradleContent -NoNewline
    }
  }

  Push-Location (Join-Path $ShortDir "android")
  try {
    Write-Host "Building standalone release APK for $ApiUrl (ABIs: $Architectures) ..."
    .\gradlew.bat assembleRelease --no-daemon --max-workers=2 "-PreactNativeArchitectures=$Architectures"
    if ($LASTEXITCODE -ne 0) { throw "gradlew assembleRelease failed ($LASTEXITCODE)" }
  } finally {
    Pop-Location
  }

  # Per-ABI splits (plugins/withReleaseSizeOpts): prefer the arm64 device APK as
  # the shareable release; also publish the x86_64 emulator APK alongside.
  # Falls back to the universal APK if splits are ever disabled.
  $OutDir = Join-Path $ShortDir "android\app\build\outputs\apk\release"
  $BuiltApk = Join-Path $OutDir "app-arm64-v8a-release.apk"
  if (-not (Test-Path $BuiltApk)) {
    $BuiltApk = Join-Path $OutDir "app-release.apk"
  }
  if (-not (Test-Path $BuiltApk)) {
    throw "Expected APK not found under $OutDir"
  }
  New-Item -ItemType Directory -Force -Path (Split-Path $OutApk) | Out-Null
  Copy-Item -Path $BuiltApk -Destination $OutApk -Force
  $sizeMb = [Math]::Round((Get-Item $OutApk).Length / 1MB, 1)
  Write-Host "SUCCESS: $OutApk ($sizeMb MB)"
  $EmulatorApk = Join-Path $OutDir "app-x86_64-release.apk"
  if (($Architectures -match "x86_64") -and (Test-Path $EmulatorApk)) {
    $EmulatorOut = Join-Path (Split-Path $OutApk) "mediclarity-emulator.apk"
    Copy-Item -Path $EmulatorApk -Destination $EmulatorOut -Force
    $emuMb = [Math]::Round((Get-Item $EmulatorOut).Length / 1MB, 1)
    Write-Host "SUCCESS: $EmulatorOut ($emuMb MB)"
  }
} finally {
  Pop-Location
  if (-not $KeepBuildDir -and (Test-Path $ShortDir)) {
    Write-Host "Cleaning up temporary build directory $ShortDir ..."
    Remove-Item -Path $ShortDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
