param(
    [string]$DSCode = "$PSScriptRoot\..\target\release\dscode.exe",
    [string]$VSCode = "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe",
    [switch]$SampleTray,
    [ValidateRange(1, 10)][int]$Runs = 3,
    [ValidateRange(3, 60)][int]$SampleSeconds = 10
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if ($SampleTray -and !('Bench.DSCodeWindow' -as [type])) {
    Add-Type -Name DSCodeWindow -Namespace Bench -MemberDefinition @'
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern bool IsWindowVisible(System.IntPtr handle);
'@
}
$root = Join-Path $env:TEMP "opencode\desktop-$([guid]::NewGuid())"
$null = New-Item $root -ItemType Directory
$originalProfile = $env:WEBVIEW2_USER_DATA_FOLDER
$originalFlags = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS

function Measure-Tree($process, $name, $run, $windowMs, $controlsMs) {
    $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,PrivatePageCount,Name
    $ids = @($process.Id)
    do {
        $children = @($all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId })
        $ids += @($children | ForEach-Object { $_.ProcessId })
    } while ($children.Count)
    $tree = @($all | Where-Object { $ids -contains $_.ProcessId })
    [pscustomobject]@{
        App = $name
        Run = $run
        WindowMs = $windowMs
        EightButtonsMs = $controlsMs
        Processes = $tree.Count
        PrivateMiB = [math]::Round(($tree | Measure-Object PrivatePageCount -Sum).Sum / 1MB, 1)
        WorkingSetMiB = [math]::Round(($tree | Measure-Object WorkingSetSize -Sum).Sum / 1MB, 1)
        Node = [bool]($tree | Where-Object Name -like 'node*.exe')
    }
}

function Measure-Window($name, $exe, $run) {
    $exe = (Resolve-Path $exe).Path
    $profile = Join-Path $root $name
    $params = @{ FilePath = $exe; PassThru = $true; WorkingDirectory = $root }
    if ($name -eq 'DSCode') {
        $env:WEBVIEW2_USER_DATA_FOLDER = $profile
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--force-renderer-accessibility'
    } else {
        $env:WEBVIEW2_USER_DATA_FOLDER = $originalProfile
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $originalFlags
        $params.ArgumentList = "--user-data-dir=`"$profile`" --extensions-dir=`"$root\extensions`" --disable-extensions --disable-telemetry --skip-welcome --skip-release-notes --new-window --force-renderer-accessibility"
    }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $process = Start-Process @params
    try {
        $windowMs = $null
        $controlsMs = $null
        $button = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
        while ($clock.ElapsedMilliseconds -lt $SampleSeconds * 1000) {
            if ($process.WaitForExit(40)) { throw "$name exited before sampling" }
            $process.Refresh()
            if ($process.MainWindowHandle -eq [IntPtr]::Zero) { continue }
            if ($null -eq $windowMs) { $windowMs = $clock.ElapsedMilliseconds }
            $window = [Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
            $controls = $window.FindAll([Windows.Automation.TreeScope]::Descendants, $button)
            if ($controls.Count -ge 8) {
                $controlsMs = $clock.ElapsedMilliseconds
                break
            }
        }
        $remaining = $SampleSeconds * 1000 - $clock.ElapsedMilliseconds
        if ($remaining -gt 0 -and $process.WaitForExit([int]$remaining)) { throw "$name exited early" }
        Measure-Tree $process $name $run $windowMs $controlsMs
        if ($SampleTray) {
            $handle = $process.MainWindowHandle
            if (!$process.CloseMainWindow()) { throw 'Could not request tray mode' }
            if ($process.WaitForExit($SampleSeconds * 1000)) { throw 'DSCode exited instead of hiding' }
            if ([Bench.DSCodeWindow]::IsWindowVisible($handle)) { throw 'Window still visible' }
            Measure-Tree $process 'Tray' $run $null $null
        }
    } finally {
        if (!$process.HasExited) {
            taskkill /PID $process.Id /T /F | Out-Null
            $null = $process.WaitForExit(5000)
        }
    }
}

try {
    for ($run = 1; $run -le $Runs; $run++) {
        if ($SampleTray) {
            Measure-Window 'DSCode' $DSCode $run
        } elseif ($run % 2) {
            Measure-Window 'DSCode' $DSCode $run
            Measure-Window 'VSCode' $VSCode $run
        } else {
            Measure-Window 'VSCode' $VSCode $run
            Measure-Window 'DSCode' $DSCode $run
        }
    }
} finally {
    $env:WEBVIEW2_USER_DATA_FOLDER = $originalProfile
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $originalFlags
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
