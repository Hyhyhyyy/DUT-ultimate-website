# Package the HTTP function only. No cloud writes.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root ('.cloudbase/frisbee-' + [guid]::NewGuid().ToString('N'))
$fn = Join-Path $out 'cloudfunctions/frisbee-api'
New-Item -Path $fn -ItemType Directory -Force | Out-Null
Push-Location $root
try {
    foreach ($name in 'index.js', 'validation.cjs', 'http.cjs', 'login.cjs', 'postgres.cjs') {
        Copy-Item -LiteralPath "cloudfunctions/member-api/$name" -Destination $fn
    }
    [IO.File]::WriteAllText("$fn/scf_bootstrap", "#!/bin/bash`nexec node index.js`n")
    [IO.File]::WriteAllText("$fn/package.json", '{"name":"frisbee-api","version":"1.0.0","type":"commonjs","private":true,"dependencies":{"@cloudbase/node-sdk":"4.2.3"}}')
    Copy-Item -LiteralPath 'scripts/frisbee.cloudbaserc.json' -Destination "$out/cloudbaserc.json"
    Push-Location $fn
    try {
        npm.cmd install --omit=dev --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE) { throw 'Dependency installation failed' }
        if (Get-ChildItem -LiteralPath node_modules -Attributes ReparsePoint) {
            throw 'Unexpected linked dependency in the function package'
        }
    } finally {
        Pop-Location
    }
    Write-Output $out
} finally {
    Pop-Location
}
