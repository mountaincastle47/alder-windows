$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$PortableDir = Join-Path $ProjectRoot "portable_config"
$ShadersDir = Join-Path $PortableDir "shaders"
$ReleaseDir = Join-Path $ProjectRoot "src-tauri\target\release"
$TempDir = Join-Path $ProjectRoot ".runtime-tmp"

New-Item -ItemType Directory -Force -Path $ShadersDir | Out-Null
New-Item -ItemType Directory -Force -Path $TempDir | Out-Null

# 1. Fetch libmpv-2.dll from shinchiro/mpv-winbuild-cmake if not already present
$DllTarget = Join-Path $ProjectRoot "libmpv-2.dll"
if (-not (Test-Path $DllTarget)) {
    Write-Host "[runtime] Fetching latest mpv-dev-x86_64 release from shinchiro/mpv-winbuild-cmake..."
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/shinchiro/mpv-winbuild-cmake/releases/latest" -Headers @{"User-Agent"="AlderWindows"}
    $asset = $release.assets | Where-Object { $_.name -match "^mpv-dev-x86_64-\d+.*\.7z$" -and $_.name -notmatch "v3" } | Select-Object -First 1
    if (-not $asset) {
        $asset = $release.assets | Where-Object { $_.name -match "^mpv-dev-x86_64-.*\.7z$" } | Select-Object -First 1
    }
    if (-not $asset) { throw "Could not find mpv-dev-x86_64 .7z asset in latest release." }

    $archivePath = Join-Path $TempDir $asset.name
    Write-Host "[runtime] Downloading $($asset.name)..."
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $archivePath

    $sevenZip = Get-Command "7z" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source
    if (-not $sevenZip -and (Test-Path "C:\Program Files\VapourSynth\vsrepo\7z.exe")) {
        $sevenZip = "C:\Program Files\VapourSynth\vsrepo\7z.exe"
    }
    if (-not $sevenZip -and (Test-Path "C:\Program Files\7-Zip\7z.exe")) {
        $sevenZip = "C:\Program Files\7-Zip\7z.exe"
    }
    if (-not $sevenZip) { throw "7z.exe not found. Please install 7-Zip or ensure 7z is in PATH." }

    $extractDir = Join-Path $TempDir "mpv-dev"
    if (Test-Path $extractDir) { Remove-Item -Recurse -Force $extractDir }
    & $sevenZip x $archivePath "-o$extractDir" -y | Out-Null
    $foundDll = Get-ChildItem -Path $extractDir -Recurse -Filter "libmpv-2.dll" | Select-Object -First 1
    if (-not $foundDll) { throw "libmpv-2.dll not found in extracted archive." }
    Copy-Item $foundDll.FullName $DllTarget -Force
    Write-Host "[runtime] Installed libmpv-2.dll -> $DllTarget"
} else {
    Write-Host "[runtime] libmpv-2.dll already present."
}

# 2. Fetch Anime4K GLSL shaders from bloc97/Anime4K if shaders folder is empty
$existingShaders = Get-ChildItem -Path $ShadersDir -Filter "*.glsl" -ErrorAction SilentlyContinue
if (-not $existingShaders -or $existingShaders.Count -lt 5) {
    Write-Host "[runtime] Fetching Anime4K v4.0.1 GLSL shaders..."
    $a4kUrl = "https://github.com/bloc97/Anime4K/releases/download/v4.0.1/Anime4K_v4.0.zip"
    $a4kZip = Join-Path $TempDir "Anime4K_v4.0.zip"
    try {
        Invoke-WebRequest -Uri $a4kUrl -OutFile $a4kZip
        $a4kExtract = Join-Path $TempDir "anime4k"
        if (Test-Path $a4kExtract) { Remove-Item -Recurse -Force $a4kExtract }
        Expand-Archive -Path $a4kZip -DestinationPath $a4kExtract -Force
        Get-ChildItem -Path $a4kExtract -Recurse -Filter "*.glsl" | ForEach-Object {
            Copy-Item $_.FullName (Join-Path $ShadersDir $_.Name) -Force
        }
        Write-Host "[runtime] Installed $((Get-ChildItem $ShadersDir -Filter '*.glsl').Count) Anime4K shaders."
    } catch {
        Write-Warning "[runtime] Could not download Anime4K shaders: $_"
    }
} else {
    Write-Host "[runtime] Anime4K shaders already present ($($existingShaders.Count) files)."
}

# 3. Sync libmpv-2.dll & portable_config next to release exe if release dir exists
if (Test-Path $ReleaseDir) {
    Copy-Item $DllTarget (Join-Path $ReleaseDir "libmpv-2.dll") -Force
    $ReleasePortable = Join-Path $ReleaseDir "portable_config"
    if (-not (Test-Path $ReleasePortable)) { New-Item -ItemType Directory -Force -Path $ReleasePortable | Out-Null }
    Copy-Item -Path "$PortableDir\*" -Destination $ReleasePortable -Recurse -Force
    Write-Host "[runtime] Synced libmpv-2.dll & portable_config to $ReleaseDir"
}

if (Test-Path $TempDir) { Remove-Item -Recurse -Force $TempDir -ErrorAction SilentlyContinue }
Write-Host "[runtime] Done."
