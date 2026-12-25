param([switch]$InstallMsi, [version]$UpgradeFrom)

$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot
$version = (Get-Content "$repo\src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json).version
$bundle = "$repo\target\release\bundle"
$setup = (Get-Item "$bundle\nsis\DSCode_${version}_x64-setup.exe").FullName
$msi = (Get-Item "$bundle\msi\DSCode_${version}_x64_en-US.msi").FullName
if ($UpgradeFrom) {
    if ($UpgradeFrom -ge [version]$version) { throw 'UpgradeFrom must be older than this build' }
    $oldSetup = (Get-Item "$bundle\nsis\DSCode_${UpgradeFrom}_x64-setup.exe").FullName
    if ($InstallMsi) {
        $oldMsi = (Get-Item "$bundle\msi\DSCode_${UpgradeFrom}_x64_en-US.msi").FullName
    }
}
$keys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
if ((Get-Process dscode -ErrorAction SilentlyContinue) -or
    (Get-ChildItem $keys -ErrorAction SilentlyContinue | Where-Object { $_.GetValue('DisplayName') -like 'DSCode*' })) {
    throw 'Use a clean Windows account without an existing DSCode installation or running instance.'
}

function Run-Installer($program, $arguments) {
    $p = Start-Process -FilePath $program -ArgumentList $arguments -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "$program failed with exit code $($p.ExitCode)" }
}

function Assert-InstalledVersion($expected) {
    $entries = @(Get-ChildItem $keys -ErrorAction SilentlyContinue | Where-Object { $_.GetValue('DisplayName') -eq 'DSCode' })
    if ($entries.Count -ne 1 -or $entries[0].GetValue('DisplayVersion') -ne "$expected") {
        throw "Expected one installed copy of DSCode $expected"
    }
}

function Test-Runtime($folder) {
    foreach ($file in 'dscode.exe','node.exe','allowed-hashes.json','extension-host\package.json','extension-host\dist\main.js') {
        if (!(Test-Path -LiteralPath "$folder\$file" -PathType Leaf)) { throw "Missing $folder\$file" }
    }
    $hash = (Get-FileHash "$folder\node.exe").Hash
    if ($hash -notin (Get-Content "$folder\allowed-hashes.json" -Raw | ConvertFrom-Json)) { throw 'Unexpected Node.js hash' }
    & node "$PSScriptRoot\check-extension-host.mjs" "$folder\dscode.exe"
    if ($LASTEXITCODE) { throw 'Installed application failed the extension-host check' }
}

$root = Join-Path $env:TEMP "opencode\DSCode installer $([guid]::NewGuid())"
New-Item -ItemType Directory -Path $root | Out-Null
$nsisDir = "$root\NSIS"
$msiDir = "$root\MSI"
try {
    $firstSetup = if ($UpgradeFrom) { $oldSetup } else { $setup }
    Run-Installer $firstSetup "/S /NS /D=$nsisDir"
    try {
        if ($UpgradeFrom) {
            Assert-InstalledVersion $UpgradeFrom
            Test-Runtime $nsisDir
            Run-Installer $setup "/S /NS /UPDATE /D=$nsisDir"
            Write-Host "Checking NSIS upgrade from $UpgradeFrom to $version"
        }
        Assert-InstalledVersion $version
        Test-Runtime $nsisDir
    } finally {
        Run-Installer "$nsisDir\uninstall.exe" "/S _?=$nsisDir"
    }
    if (Test-Path "$nsisDir\dscode.exe") { throw 'NSIS uninstall failed' }
    Write-Host 'NSIS install, launch and uninstall passed'
    if ($InstallMsi) {
        $installed = if ($UpgradeFrom) { $oldMsi } else { $msi }
        Run-Installer msiexec.exe "/i `"$installed`" /qn /norestart INSTALLDIR=`"$msiDir`""
        try {
            if ($UpgradeFrom) {
                Assert-InstalledVersion $UpgradeFrom
                Test-Runtime $msiDir
                Run-Installer msiexec.exe "/i `"$msi`" /qn /norestart INSTALLDIR=`"$msiDir`""
                $installed = $msi
                Write-Host "Checking MSI upgrade from $UpgradeFrom to $version"
            }
            Assert-InstalledVersion $version
            Test-Runtime $msiDir
        } finally {
            Run-Installer msiexec.exe "/x `"$installed`" /qn /norestart"
        }
        if (Test-Path "$msiDir\dscode.exe") { throw 'MSI uninstall failed' }
        Write-Host 'MSI install, launch and uninstall passed'
    } else {
        Run-Installer msiexec.exe "/a `"$msi`" /qn TARGETDIR=`"$msiDir`""
        $app = @(Get-ChildItem $msiDir -Recurse -File -Filter dscode.exe)
        if ($app.Count -ne 1) { throw 'Expected one DSCode executable in MSI image' }
        Test-Runtime $app[0].DirectoryName
        Write-Host 'MSI administrative extraction and launch passed'
    }
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
