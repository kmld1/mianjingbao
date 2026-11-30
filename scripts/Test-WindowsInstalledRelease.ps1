#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$SignedBuildDirectory,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][ValidatePattern('^S-1-5-21-(\d+-){3}\d+$')][string]$TestAccountSid,
    [Parameter(Mandatory)][ValidatePattern('^S-1-5-21-(\d+-){3}\d+$')][string]$OwnerAccountSid,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{40}$')][string]$CertificateThumbprint,
    [Parameter(Mandatory)][string]$SignTool,
    [Parameter(Mandatory)][string]$Prior031Installer
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64' -or
    ![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
    throw 'Run in the dedicated local account desktop session on Windows x64.'
}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if ($identity.User.Value -cne $TestAccountSid -or $TestAccountSid -ceq $OwnerAccountSid -or
    $identity.Name.Split('\')[0] -ine [Environment]::MachineName -or
    $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Use a separate local test account and start this script without elevation.'
}
$SignTool = (Get-Item -LiteralPath $SignTool).FullName

function Assert-Ordinary([string]$Path) {
    for ($cursor = [IO.Path]::GetFullPath($Path); $cursor; $cursor = [IO.Path]::GetDirectoryName($cursor)) {
        $item = Get-Item -LiteralPath $cursor
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Redirected path: $cursor" }
    }
}

function Assert-File([string]$Path, [string]$Sha256) {
    Assert-Ordinary $Path
    if ($Sha256 -notmatch '^[a-fA-F0-9]{64}$' -or (Get-FileHash -LiteralPath $Path).Hash -ine $Sha256) {
        throw "SHA-256 mismatch: $Path"
    }
}

function Assert-Signed([string]$Path) {
    Assert-Ordinary $Path
    $result = Get-AuthenticodeSignature -LiteralPath $Path
    if ($result.Status -ne 'Valid' -or $result.SignatureType -ne 'Authenticode' -or
        $result.SignerCertificate.Thumbprint -ine $CertificateThumbprint -or !$result.TimeStamperCertificate) {
        throw "Trusted, timestamped publisher signature missing: $Path"
    }
    & $SignTool verify /pa /all /tw $Path | Out-Host
}

function Get-Registration {
    $uninstall = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'
    foreach ($hive in [Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryHive]::CurrentUser) {
        foreach ($view in [Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32) {
            $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
            try {
                $parent = $base.OpenSubKey($uninstall)
                if (!$parent) { continue }
                try {
                    foreach ($name in $parent.GetSubKeyNames()) {
                        $key = $parent.OpenSubKey($name)
                        if (!$key) { throw "Registry changed during preflight: $hive/$view/$name" }
                        try {
                            if ($key.GetValue('DisplayName') -match '面经宝|MianJingBao' -or
                                $key.GetValue('UninstallString') -match 'mianjingbao|面经宝') {
                                [pscustomobject]@{hive=$hive.ToString(); view=$view.ToString(); name=$name;
                                    path=([string]$key.GetValue('InstallLocation')).Trim('"');
                                    version=[string]$key.GetValue('DisplayVersion')}
                            }
                        } finally { $key.Dispose() }
                    }
                } finally { $parent.Dispose() }
            } finally { $base.Dispose() }
        }
    }
}

function Assert-NoRunningProduct {
    if (Get-Process -Name 'mianjingbao-desktop','mianjingbao','面经宝' -ErrorAction SilentlyContinue) {
        throw 'A MianJingBao process is running. Machine-wide setup was stopped.'
    }
}

$publisherKey = 'SOFTWARE\mianjingbao\面经宝'
$registryViews = [Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32
foreach ($view in $registryViews) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, $view)
    try {
        $key = $base.OpenSubKey($publisherKey)
        if ($key) {
            $key.Dispose()
            throw 'A machine-wide product installation location already exists.'
        }
    } finally { $base.Dispose() }
}
$profile = [Environment]::GetFolderPath('UserProfile')
$appData = [Environment]::GetFolderPath('ApplicationData')
$localData = [Environment]::GetFolderPath('LocalApplicationData')
Assert-Ordinary $profile
foreach ($path in $appData,$localData) {
    Assert-Ordinary $path
    if (!$path.StartsWith($profile + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The dedicated account AppData folders must reside under its own profile.'
    }
    foreach ($name in 'com.mianjingbao.desktop','MianJingBao','面经宝') {
        if (Test-Path -LiteralPath (Join-Path $path $name)) { throw 'Use a fresh dedicated account profile.' }
    }
}
if (@(Get-Registration).Count -ne 0) { throw 'A product installation is already registered on this host.' }
$edgeClient = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
$webView2 = foreach ($view in $registryViews) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, $view)
    try {
        $key = $base.OpenSubKey($edgeClient)
        if ($key) {
            try { $key.GetValue('pv') } finally { $key.Dispose() }
        }
    } finally { $base.Dispose() }
}
if (!($webView2 | Where-Object { ($_ -as [version]) -gt [version]'0.0.0.0' })) {
    throw 'Machine-wide WebView2 must already be installed before this isolated installer trial.'
}
foreach ($dir in $env:ProgramFiles,${env:ProgramFiles(x86)},[Environment]::GetFolderPath('CommonPrograms'),
    [Environment]::GetFolderPath('CommonDesktopDirectory')) {
    if (!$dir) { throw 'Could not identify the machine-wide install or shortcut directory.' }
    Assert-Ordinary $dir
    foreach ($name in '面经宝','MianJingBao','面经宝.lnk','MianJingBao.lnk') {
        if (Test-Path -LiteralPath (Join-Path $dir $name)) { throw "A product directory or shortcut exists under $dir." }
    }
}
Assert-NoRunningProduct

$root = (Get-Item -LiteralPath $SignedBuildDirectory).FullName
$manifestPath = Join-Path $root 'signed-build.json'
Assert-Ordinary $manifestPath
$build = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
if ($build.commit -notmatch '^[a-f0-9]{40}$' -or $build.tree -notmatch '^[a-f0-9]{40}$' -or
    $build.signerThumbprint -ine $CertificateThumbprint -or $build.installerSigning -cne 'AUTHENTICODE_VERIFIED' -or
    $build.installer -cne 'MianJingBao_1.0.0_x64-setup.exe' -or $build.architecture -cne 'x64') {
    throw 'The signed build receipt does not match the release candidate.'
}
$installer = Join-Path $root $build.installer
Assert-File $installer $build.sha256
Assert-Signed $installer
$priorHash = '92585C016CA4723FDED2A22B54F46FDE265A75A949ACC89884DE53421193D3D7'
$priorMainHash = '45E6D3D7432F05CF1324AC37045909DBAC22B2BB8771C675C6800CFA575FADA2'
$priorCliHash = '0B280430424F8A10710F4D7E5BF3C6797167EC46D5A8ACAC99ED92C1BEC7993D'
$Prior031Installer = (Get-Item -LiteralPath $Prior031Installer).FullName
Assert-File $Prior031Installer $priorHash
if ((Get-Item -LiteralPath $Prior031Installer).VersionInfo.ProductVersion -cne '0.1.0') {
    throw 'Expected the verified 031 Windows x64 NSIS precursor.'
}
if ((node -p 'process.arch') -cne 'x64' -or [int](node -p 'process.versions.node.split(".")[0]') -lt 24) {
    throw 'Node.js 24 or later x64 is required to seed the synthetic upgrade library.'
}

$output = [IO.Path]::GetFullPath($OutputDirectory)
$parent = [IO.Path]::GetDirectoryName($output)
Assert-Ordinary $parent
if (Test-Path -LiteralPath $output) { throw 'Use a new output directory in the test account profile.' }
if (!$output.StartsWith($profile + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'The receipt directory must be in the test profile.' }
New-Item -ItemType Directory -Path $output | Out-Null
# Create the elevated payload in Program Files so the unelevated process cannot replace it.
$installPath = Join-Path $env:ProgramFiles ('MianJingBao-032-test-' + [guid]::NewGuid().ToString('N'))
if (Test-Path -LiteralPath $installPath) { throw 'The isolated install path already exists.' }
$productProfile = Join-Path $appData 'com.mianjingbao.desktop'
$library = Join-Path $productProfile 'library'
$database = Join-Path $library 'mianjingbao-v3.db'
$executable = Join-Path $installPath 'mianjingbao-desktop.exe'
$cli = Join-Path $installPath 'mjb-cli.exe'
$uninstaller = Join-Path $installPath 'uninstall.exe'
$state = [ordered]@{commit=$build.commit; tree=$build.tree; sha256=$build.sha256;
    signerThumbprint=$CertificateThumbprint.ToUpperInvariant(); testAccountSid=$TestAccountSid;
    installPath=$installPath; priorSha256=$priorHash; install='NOT_RUN'; signedUninstaller='NOT_RUN'; appLaunch='NOT_RUN';
    uninstall='NOT_RUN'; reinstall='NOT_RUN'; dataRetention='NOT_RUN'; backupRestore='NOT_RUN';
    upgrade='NOT_RUN'; installedBusiness='NOT_RUN'; ownerVisual='NOT_RUN'; testInstallCleanup='NOT_RUN'}

function Invoke-SameAccountElevation([string]$Binary, [string]$Arguments, [string]$ExpectedSha256, [switch]$Historical031,
    [switch]$RemoveTestLocation) {
    $request = @{
        account=$TestAccountSid; binary=$Binary; arguments=$Arguments;
        sha256=$ExpectedSha256; thumbprint=$CertificateThumbprint; historical031=[bool]$Historical031;
        removeTestLocation=[bool]$RemoveTestLocation; installPath=$installPath
    } | ConvertTo-Json -Compress
    $serialized = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($request))
    $worker = @'
$ErrorActionPreference = 'Stop'
try {
    $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('REQUEST_BASE64')) | ConvertFrom-Json
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($identity.User.Value -cne $request.account -or
        !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 70 }
    $actual = (Get-FileHash -LiteralPath $request.binary).Hash
    if ($actual -ine $request.sha256) { exit 71 }
    if ($request.historical031) {
        if ($actual -cne '92585C016CA4723FDED2A22B54F46FDE265A75A949ACC89884DE53421193D3D7') { exit 71 }
    } else {
        $signature = Get-AuthenticodeSignature -LiteralPath $request.binary
        if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
            $signature.SignerCertificate.Thumbprint -ine $request.thumbprint -or !$signature.TimeStamperCertificate) { exit 71 }
    }
    if (!$request.removeTestLocation) {
        $child = Start-Process -FilePath $request.binary -ArgumentList $request.arguments -WindowStyle Hidden -Wait -PassThru
        exit $child.ExitCode
    }
    foreach ($view in [Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32) {
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, $view)
        try {
            $publisher = $base.OpenSubKey('SOFTWARE\mianjingbao', $true)
            if (!$publisher) { continue }
            try {
                $product = $publisher.OpenSubKey('面经宝')
                if (!$product) { continue }
                try {
                    if ($product.GetValue('') -ine $request.installPath -or $product.SubKeyCount -ne 0 -or
                        $product.ValueCount -ne 1) { exit 73 }
                } finally { $product.Dispose() }
                $publisher.DeleteSubKey('面经宝', $false)
            } finally { $publisher.Dispose() }
        } finally { $base.Dispose() }
    }
    exit 0
} catch { exit 72 }
'@
    $command = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($worker.Replace('REQUEST_BASE64', $serialized)))
    $arguments = @('-NoProfile','-NonInteractive','-EncodedCommand',$command)
    $child = Start-Process -FilePath (Join-Path $PSHOME 'pwsh.exe') -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList $arguments
    if ($child.ExitCode -ne 0) { throw "Elevated operation returned $($child.ExitCode) (70 identity; 71 signature or hash; 72 execution; 73 unexpected registry values)." }
}

function Assert-Registration([string]$Version) {
    $registered = @(Get-Registration)
    if (!$registered.Count -or @($registered | Where-Object {
            $_.hive -ne 'LocalMachine' -or $_.path -ine $installPath -or $_.version -cne $Version
        }).Count) {
        throw "The expected $Version installation did not register exclusively at the test path."
    }
}

function Invoke-Setup([switch]$Upgrade) {
    if ($Upgrade) { Assert-Registration '0.1.0' }
    elseif (@(Get-Registration).Count -ne 0) { throw 'A product appeared after preflight.' }
    Assert-NoRunningProduct
    Assert-File $installer $build.sha256
    Assert-Signed $installer
    Invoke-SameAccountElevation $installer "/S /NS /D=$installPath" $build.sha256
    Assert-Registration '1.0.0'
    Assert-File $executable $build.signedPayload.'mianjingbao-desktop.exe'
    Assert-File $cli $build.signedPayload.'mjb-cli.exe'
    foreach ($path in $executable,$cli,$uninstaller) { Assert-Signed $path }
    if ((& $cli --version) -cne 'mjb-cli 1.0.0') { throw 'The installed CLI version does not match.' }
}

function Invoke-Uninstall {
    Assert-NoRunningProduct
    Assert-Registration '1.0.0'
    Assert-Signed $uninstaller
    Invoke-SameAccountElevation $uninstaller '/S' (Get-FileHash -LiteralPath $uninstaller).Hash
    if ((Test-Path -LiteralPath $executable) -or @(Get-Registration).Count -ne 0) {
        throw 'The silent uninstall did not remove the known test installation.'
    }
    Assert-Ordinary $database
}

function Invoke-Desktop([switch]$Historical031) {
    if ($Historical031) { Assert-File $executable $priorMainHash }
    else { Assert-Signed $executable }
    $process = Start-Process -FilePath $executable -PassThru
    try {
        $timeout = [Diagnostics.Stopwatch]::StartNew()
        do {
            Start-Sleep -Milliseconds 500
            $process.Refresh()
            if ($process.HasExited) { throw "The desktop program exited during startup ($($process.ExitCode))." }
            if ($timeout.Elapsed.TotalSeconds -gt 45) { throw 'No installed app window and library appeared within 45 seconds.' }
        } while (!$process.MainWindowHandle -or !(Test-Path -LiteralPath $database -PathType Leaf))
        if (!$process.CloseMainWindow() -or !$process.WaitForExit(30000) -or $process.ExitCode -ne 0) {
            throw 'The installed app did not close normally. Preserve its test session for inspection.'
        }
    } finally { $process.Dispose() }
    Assert-Ordinary $database
}

function Get-LibraryStatus([string]$Path) {
    Assert-Ordinary (Join-Path $Path 'mianjingbao-v3.db')
    $status = & $cli status --library $Path | ConvertFrom-Json
    if (!$status.ok -or !$status.libraryId) { throw "Unable to verify library identity at $Path." }
    $status
}

function Assert-EquivalentCounts($First, $Second) {
    if (($First.counts | ConvertTo-Json -Compress) -cne ($Second.counts | ConvertTo-Json -Compress)) {
        throw 'The synthetic record counts changed during the installer lifecycle.'
    }
}

$environment = @{}
foreach ($name in @('MJB_QA_DATA_DIR','WEBVIEW2_USER_DATA_FOLDER','WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS',
        'APPDATA','LOCALAPPDATA') + @(Get-ChildItem Env: | Where-Object Name -Like 'WEBVIEW2_*' | Select-Object -ExpandProperty Name)) {
    $environment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
try {
    foreach ($name in $environment.Keys) { [Environment]::SetEnvironmentVariable($name, [NullString]::Value, 'Process') }
    $env:APPDATA = $appData
    $env:LOCALAPPDATA = $localData
    Invoke-Setup
    $state.install = 'PASS'
    $state.signedUninstaller = 'PASS'
    Invoke-Desktop
    $clean = Get-LibraryStatus $library
    if ($clean.counts.resumes -ne 0) { throw 'The freshly installed library started with unexpected data.' }
    $state.appLaunch = 'PASS'
    Invoke-Uninstall
    $state.uninstall = 'PASS'
    # Archive only the test profile created by the clean install, so 031 opens its own fresh library.
    Assert-Ordinary $productProfile
    Move-Item -LiteralPath $productProfile -Destination (Join-Path $output 'clean-install-roaming-profile')
    $localProductProfile = Join-Path $localData 'com.mianjingbao.desktop'
    if (Test-Path -LiteralPath $localProductProfile) {
        Assert-Ordinary $localProductProfile
        Move-Item -LiteralPath $localProductProfile -Destination (Join-Path $output 'clean-install-local-profile')
    }
    Invoke-SameAccountElevation $Prior031Installer "/S /NS /D=$installPath" $priorHash -Historical031
    Assert-Registration '0.1.0'
    Assert-File $cli $priorCliHash
    Invoke-Desktop -Historical031
    $seed = @'
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[2]);
try {
  const now = new Date().toISOString();
  const row = db.prepare(
    "INSERT INTO resume (id, owner_id, title, content, created_at, updated_at) " +
    "SELECT ?, id, ?, ?, ?, ? FROM local_owner"
  ).run("mjb-032-synthetic", "SYNTHETIC MJB-032", "Fictional installer acceptance record.", now, now);
  if (row.changes !== 1) throw new Error("Expected one synthetic resume");
} finally {
  db.close();
}
'@
    $seed | node - $database
    $prior = Get-LibraryStatus $library
    if ($prior.counts.resumes -ne 1) { throw 'The 031 synthetic fixture was not saved.' }
    Invoke-Setup -Upgrade
    Invoke-Desktop
    $initial = Get-LibraryStatus $library
    if ($initial.libraryId -cne $prior.libraryId) { throw 'Upgrade opened a different library.' }
    Assert-EquivalentCounts $prior $initial
    $state.upgrade = 'PASS_0.1.0_TO_1.0.0'
    $backup = Join-Path $output 'synthetic.mjbbackup'
    $backupResult = & $cli backup --library $library --out $backup | ConvertFrom-Json
    if (!$backupResult.ok -or !(Test-Path -LiteralPath $backup -PathType Leaf)) { throw 'The installed CLI backup failed.' }
    $beforeUninstall = (Get-FileHash -LiteralPath $database).Hash
    Invoke-Uninstall
    $state.uninstall = 'PASS'
    Assert-File $database $beforeUninstall
    Invoke-Setup
    Assert-File $database $beforeUninstall
    Invoke-Desktop
    $after = Get-LibraryStatus $library
    if ($initial.libraryId -cne $after.libraryId) { throw 'Reinstall opened a different library.' }
    Assert-EquivalentCounts $initial $after
    $state.reinstall = 'PASS'
    $state.dataRetention = 'PASS'
    $restored = Join-Path $output 'restored-library'
    $restore = & $cli restore --library $library --backup $backup --target $restored | ConvertFrom-Json
    if (!$restore.ok) { throw 'The installed CLI restore failed.' }
    $restoredStatus = Get-LibraryStatus $restored
    if ($restoredStatus.libraryId -ceq $initial.libraryId) { throw 'Restore did not create a distinct test library.' }
    Assert-EquivalentCounts $initial $restoredStatus
    $state.backupRestore = 'PASS'
    Invoke-Uninstall
    Invoke-SameAccountElevation $installer '' $build.sha256 -RemoveTestLocation
    $state.testInstallCleanup = 'PASS'
} catch {
    $state.error = $_.Exception.Message
    throw
} finally {
    foreach ($name in $environment.Keys) {
        $value = $environment[$name]
        if ($null -eq $value) { $value = [NullString]::Value }
        [Environment]::SetEnvironmentVariable($name, $value, 'Process')
    }
    $state | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $output 'installed-gate.json') -Encoding utf8
}
