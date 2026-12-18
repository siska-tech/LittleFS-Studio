param(
    [Parameter(Mandatory)] [string] $Source,
    [string] $Vcvars = 'C:/Program Files/Microsoft Visual Studio/2022/Community/VC/Auxiliary/Build/vcvars64.bat'
)

$ErrorActionPreference = 'Stop'
$sourcePath = (Resolve-Path -LiteralPath $Source).Path
$hashes = @{
    'lfs.c' = 'A36D6A095785DDEA9571D541D68D3E4EF01D5B255A99D17D3F07FB6EA60EA132'
    'lfs.h' = 'B1BEFD7288D08815ACCC8F9AF744C55686C0B9E3AC0061C32CEEE38A1B3EB96D'
    'lfs_util.c' = 'F2FBDE533670560434BD9F5A547174CC7C5A4670A02C47B4BD85180DCED8B2EC'
    'lfs_util.h' = '548D46AA524DC7449E16739286C1A422A52F9DE727FF0BE0C2FFC5593F5CA981'
}
foreach ($file in $hashes.Keys) {
    if ((Get-FileHash -LiteralPath (Join-Path $sourcePath $file)).Hash -ne $hashes[$file]) {
        throw "Expected LittleFS v2.11.3 source hash for $file"
    }
}
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$destination = Join-Path $root 'target/oracle'
New-Item -ItemType Directory -Force -Path $destination | Out-Null
Push-Location -LiteralPath $destination
try {
    $command = 'call "{0}" && cl /nologo /O2 /std:c11 /DLFS_NO_DEBUG /I "{1}" "{2}/tests/oracle.c" "{1}/lfs.c" "{1}/lfs_util.c" /Fe:oracle.exe' -f $Vcvars, $sourcePath, $root
    & $env:ComSpec /d /c $command
    if ($LASTEXITCODE -ne 0) { throw 'C oracle build failed' }
} finally {
    Pop-Location
}
