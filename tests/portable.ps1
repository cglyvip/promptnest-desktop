$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$version = (Get-Content -LiteralPath (Join-Path $workspace 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$binary = Join-Path $workspace "release\PromptNest-Portable-$version-x64.exe"
$profileRoot = Join-Path $workspace 'test-results'
$profileId = 'portable-' + [guid]::NewGuid().ToString('N')
$qaProfile = Join-Path $profileRoot $profileId
New-Item -ItemType Directory -Force -Path $qaProfile | Out-Null
$process = Start-Process -FilePath $binary -ArgumentList ('"--user-data-dir=' + $qaProfile + '"') -WindowStyle Hidden -PassThru
$limit = [DateTime]::UtcNow.AddSeconds(32)
$program = $null
try {
    do {
        Start-Sleep -Milliseconds 400
        $candidate = Get-CimInstance Win32_Process -Filter "Name='PromptNest.exe'" | Where-Object {
            $_.CommandLine -like "*$profileId*" -and $_.CommandLine -notlike '*--type=*'
        } | Select-Object -First 1
        if ($candidate) {
            $program = Get-Process -Id $candidate.ProcessId -ErrorAction SilentlyContinue
        }
        if ($program -and $program.MainWindowTitle -like 'PromptNest*' -and (Test-Path -LiteralPath (Join-Path $qaProfile 'library.sqlite'))) {
            Write-Output ('Portable window title: ' + $program.MainWindowTitle)
            break
        }
    } while ([DateTime]::UtcNow -lt $limit -and !$process.HasExited)
    if (!$program -or $program.MainWindowTitle -notlike 'PromptNest*') { throw 'Portable startup did not create a PromptNest window.' }
    if (!$program.Responding) { throw 'Portable window failed to respond.' }
} finally {
    if ($program -and !$program.HasExited) {
        if (!$program.CloseMainWindow()) { throw 'Cannot close the test window.' }
        if (!$program.WaitForExit(8000)) { throw 'Portable app is still running.' }
    }
}
if (!$process.WaitForExit(8000) -or $process.ExitCode -ne 0) { throw 'Portable launcher failed to exit normally.' }
$database = Join-Path $qaProfile 'library.sqlite'
node --input-type=module -e "import{DatabaseSync}from'node:sqlite';const db=new DatabaseSync(process.argv[1],{readOnly:true});const check=db.prepare('PRAGMA integrity_check').get().integrity_check;console.log('SQLite integrity:',check);const n=db.prepare('SELECT COUNT(*) AS n FROM items').get().n;db.close();console.log('Initial records:',n);if(check!=='ok'||n!==7)process.exit(1)" $database
if ($LASTEXITCODE -ne 0) { throw 'Portable database check failed.' }
$actual = (Resolve-Path -LiteralPath $qaProfile).Path
if ($actual -eq $qaProfile -and (Split-Path $actual -Parent) -eq $profileRoot -and $profileId -match '^portable-[a-f0-9]{32}$') {
    Remove-Item -LiteralPath $actual -Recurse -Force
}
