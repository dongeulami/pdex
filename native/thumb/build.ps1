# Builds pdexthumb.dll (+ the thumbtest checker) with MSVC and renders test thumbnails.
# Needs a Developer environment (ilammy/msvc-dev-cmd in CI).
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force bin | Out-Null
$common = '/nologo','/O2','/EHsc','/std:c++20','/permissive-','/MT','/W3','/utf-8','/DUNICODE','/D_UNICODE'
cl @common /LD pdexthumb.cpp /Fobin\ /link /DEF:pdexthumb.def /OUT:bin\pdexthumb.dll
if ($LASTEXITCODE) { throw "pdexthumb build failed" }
cl @common thumbtest.cpp /Fobin\ /link ole32.lib /OUT:bin\thumbtest.exe
if ($LASTEXITCODE) { throw "thumbtest build failed" }
foreach ($f in 'korean','english','comic','annotated') {
  foreach ($s in 256, 96) {
    & bin\thumbtest.exe bin\pdexthumb.dll "..\..\test\fixtures\$f.pdf" "bin\thumb-$f-$s.bmp" $s
    if ($LASTEXITCODE) { throw "thumbnail render failed for $f ($s)" }
  }
}
Get-ChildItem bin | Format-Table Name, Length
# print two renders into the log so they can be inspected without downloading artifacts
foreach ($f in 'korean-256','comic-256') {
  Write-Output "BEGIN-BMP $f"
  [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot "bin\thumb-$f.bmp"))) -split '(.{4000})' | Where-Object { $_ } | ForEach-Object { Write-Output "B64 $_" }
  Write-Output "END-BMP $f"
}
