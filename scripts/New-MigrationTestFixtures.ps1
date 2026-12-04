#requires -Version 7.0
param(
    [ValidatePattern('^g2-[a-z0-9][a-z0-9-]{0,49}$')]
    [string]$Name = 'g2-maintenance'
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

function Assert-OrdinaryDirectory([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Fixture path must be an ordinary directory: $Path"
    }
}

$repo = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
for ($ancestor = $repo; $ancestor; $ancestor = [IO.Path]::GetDirectoryName($ancestor)) {
    Assert-OrdinaryDirectory $ancestor
}
$root = Join-Path $repo 'testdata'
[IO.Directory]::CreateDirectory($root) | Out-Null
Assert-OrdinaryDirectory $root

$output = Join-Path $root $Name
if (Test-Path -LiteralPath $output) {
    throw "Fixture destination exists: $output. Choose a new -Name."
}

$stage = Join-Path $root ('.fixture-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
$oldProvider = $env:DATABASE_PROVIDER
$oldUrl = $env:DATABASE_URL

Push-Location $repo
try {
    $schema = Join-Path $stage 'legacy-schema.db'
    $env:DATABASE_PROVIDER = 'sqlite'
    $env:DATABASE_URL = 'file:' + $schema.Replace([char]92, [char]47)
    # Prisma's Windows schema engine needs an existing file for this absolute SQLite URL.
    node -e 'const db = new (require("node:sqlite").DatabaseSync)(process.argv[1]); db.exec("PRAGMA user_version = 0"); db.close();' $schema | Out-Host
    npm run db:migrate --workspace=@mianjingbao/web | Out-Host
    node scripts/g2-synthetic-legacy-fixture.cjs $stage $schema | Out-Host

    Assert-OrdinaryDirectory $stage
    Assert-OrdinaryDirectory $root
    [IO.Directory]::Move($stage, $output)
    $output
} finally {
    Pop-Location
    $env:DATABASE_PROVIDER = $oldProvider
    $env:DATABASE_URL = $oldUrl
    if (Test-Path -LiteralPath $stage) {
        Assert-OrdinaryDirectory $root
        Assert-OrdinaryDirectory $stage
        $resolved = (Resolve-Path -LiteralPath $stage).ProviderPath
        if ($resolved -cne $stage -or [IO.Path]::GetDirectoryName($resolved) -cne $root) {
            throw "Refusing to remove a redirected fixture staging path: $stage"
        }
        $redirects = Get-ChildItem -LiteralPath $stage -Recurse -Force -Attributes ReparsePoint
        if ($redirects) { throw "Unexpected redirection in fixture staging path: $stage" }
        Remove-Item -LiteralPath $resolved -Recurse
    }
}
