#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{40}$')][string]$CertificateThumbprint,
    [Parameter(Mandatory)][uri]$TimestampUrl,
    [Parameter(Mandatory)][string]$SignTool,
    [Parameter(Mandatory)][string]$SevenZip,
    [Parameter(Mandatory)][string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'A native Windows x64 build host is required.'
}
if (!$TimestampUrl.IsAbsoluteUri -or $TimestampUrl.Scheme -notin 'http', 'https') {
    throw 'Provide the Authenticode issuer RFC 3161 timestamp URL.'
}
$SignTool = (Get-Item -LiteralPath $SignTool).FullName
$SevenZip = (Get-Item -LiteralPath $SevenZip).FullName
$cert = Get-Item -LiteralPath "Cert:/CurrentUser/My/$CertificateThumbprint"
if (!$cert.HasPrivateKey -or $cert.NotBefore -gt (Get-Date) -or $cert.NotAfter -lt (Get-Date) -or
    '1.3.6.1.5.5.7.3.3' -notin @($cert.EnhancedKeyUsageList | ForEach-Object { $_.ObjectId.Value })) {
    throw 'The current account needs a valid code-signing certificate with signing access.'
}

function Assert-Signature([string]$File) {
    $signature = Get-AuthenticodeSignature -LiteralPath $File
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
        $signature.SignerCertificate.Thumbprint -ine $CertificateThumbprint -or !$signature.TimeStamperCertificate) {
        throw "Trusted, timestamped publisher signature missing from $File ($($signature.Status))."
    }
    & $SignTool verify /pa /all /tw $File | Out-Host
}

$repo = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
$targetTriple = 'x86_64-pc-windows-msvc'
$output = [IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $output) { throw 'Use a new output directory.' }
$envNames = @('CARGO_TARGET_DIR', 'TAURI_WINDOWS_SIGNTOOL_PATH', 'TAURI_CONFIG', 'TAURI_BUNDLE', 'CARGO_BUILD_TARGET')
$saved = @{}
foreach ($name in $envNames) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }

Push-Location -LiteralPath $repo
try {
    if (@(git status --porcelain).Count -ne 0) { throw 'Build only a clean, reviewed Git checkout.' }
    $commit = git rev-parse HEAD
    $tree = git rev-parse 'HEAD^{tree}'
    if ((node -p 'process.arch') -ne 'x64' -or
        !(rustc -vV | Select-String "^host: $targetTriple$")) {
        throw 'Windows x64 Node.js and the native MSVC Rust toolchain are required.'
    }
    New-Item -ItemType Directory -Path $output | Out-Null
    $env:CARGO_TARGET_DIR = Join-Path $output 'cargo'
    $env:TAURI_WINDOWS_SIGNTOOL_PATH = $SignTool
    foreach ($name in 'TAURI_CONFIG', 'TAURI_BUNDLE', 'CARGO_BUILD_TARGET') {
        [Environment]::SetEnvironmentVariable($name, [NullString]::Value, 'Process')
    }
    $desktop = Join-Path $repo 'apps/desktop/src-tauri'
    $config = Get-Content -Raw -LiteralPath (Join-Path $desktop 'tauri.conf.json') | ConvertFrom-Json
    if ($config.identifier -cne 'com.mianjingbao.desktop' -or $config.version -cne '1.0.0' -or
        $config.bundle.windows.nsis.installMode -cne 'perMachine') {
        throw 'Unexpected distribution configuration.'
    }
    $overlay = Join-Path $output 'windows-signing.json'
    @{bundle=@{windows=@{certificateThumbprint=$CertificateThumbprint; digestAlgorithm='sha256';
        timestampUrl=$TimestampUrl.AbsoluteUri; tsp=$true}}} |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $overlay -Encoding utf8

    npm.cmd run build:tauri --workspace=@mianjingbao/desktop -- --target $targetTriple --ci --no-bundle -- --locked
    $release = Join-Path $env:CARGO_TARGET_DIR "$targetTriple/release"
    $cli = Join-Path $release 'mjb-cli.exe'
    & $SignTool sign /sha1 $CertificateThumbprint /fd SHA256 /tr $TimestampUrl.AbsoluteUri /td SHA256 $cli
    Assert-Signature $cli
    npm.cmd exec --workspace=@mianjingbao/desktop -- tauri bundle --target $targetTriple --bundles nsis --config $overlay

    $installers = @(Get-ChildItem -Path "$release/bundle/nsis/*.exe" -File)
    if ($installers.Count -ne 1) { throw 'Expected one Windows x64 NSIS installer.' }
    Assert-Signature $installers[0].FullName
    $extracted = Join-Path $output 'payload'
    & $SevenZip x "-o$extracted" $installers[0].FullName | Out-Host
    $files = [ordered]@{}
    foreach ($name in 'mianjingbao-desktop.exe','mjb-cli.exe') {
        $file = Join-Path $extracted $name
        Assert-Signature $file
        $hash = (Get-FileHash -LiteralPath $file).Hash
        if ($hash -cne (Get-FileHash -LiteralPath (Join-Path $release $name)).Hash) {
            throw "NSIS payload differs from the signed build output for $name."
        }
        $files[$name] = $hash
    }
    if ((git rev-parse HEAD) -cne $commit -or @(git status --porcelain).Count -ne 0) {
        throw 'The reviewed checkout changed during the build.'
    }
    $publishedName = 'MianJingBao_1.0.0_x64-setup.exe'
    $installer = Join-Path $output $publishedName
    Copy-Item -LiteralPath $installers[0].FullName -Destination $installer
    $installerHash = (Get-FileHash -LiteralPath $installer).Hash
    "$($installerHash.ToLowerInvariant())  $publishedName" |
        Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding ascii
    [ordered]@{commit=$commit; tree=$tree; version='1.0.0'; architecture='x64'; installer=$publishedName;
        sha256=$installerHash; signedPayload=$files; signerThumbprint=$CertificateThumbprint.ToUpperInvariant();
        installerSigning='AUTHENTICODE_VERIFIED'; installedUninstaller='REQUIRES_INSTALLATION'} |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $output 'signed-build.json') -Encoding utf8
} finally {
    Pop-Location
    foreach ($name in $envNames) {
        $value = $saved[$name]
        if ($null -eq $value) { $value = [NullString]::Value }
        [Environment]::SetEnvironmentVariable($name, $value, 'Process')
    }
}
