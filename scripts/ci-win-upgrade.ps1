# 在一次性的 Windows 测试机上运行：安装已发布的 Electron 版，再按旧版应用内更新的方式运行新安装包，检查能否平滑升级
param([string]$OldVersion, [string]$NewVersion, [string]$Setup, [string]$Portable, [string]$OutDir)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$bad = 0
function Check([string]$name, $ok, $detail) { if ($ok) { "OK   $name  $detail" } else { $script:bad++; "FAIL $name  $detail" } }
function Shot([string]$name) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $bmp.Save("$OutDir\$name.png"); $g.Dispose(); $bmp.Dispose()
}
function Entries { @(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'AiTools*' }) }
function WaitFor([scriptblock]$cond, [int]$sec) { for ($i = 0; $i -lt $sec * 2; $i++) { if (& $cond) { return $true }; Start-Sleep -Milliseconds 500 }; return $false }
function Pending([string]$from) { New-Item -ItemType Directory -Force $data | Out-Null; $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); [IO.File]::WriteAllText("$data\update-pending.json", "{`"from`":`"$from`",`"to`":`"$NewVersion`",`"at`":$at}") }
New-Item -ItemType Directory -Force $OutDir | Out-Null
$data = Join-Path $env:APPDATA 'AiTools'

$old = Join-Path $env:TEMP "AiTools-$OldVersion-win-x64-setup.exe"
Invoke-WebRequest -UseBasicParsing "https://github.com/shine96/AiTools/releases/download/v$OldVersion/AiTools-$OldVersion-win-x64-setup.exe" -OutFile $old
Start-Process $old -ArgumentList '/S', '/currentuser' -Wait
$e1 = @(Entries)
Check '安装 Electron 版' ($e1.Count -eq 1) "$($e1.DisplayName) $($e1.DisplayVersion) $($e1.PSChildName)"
$exe = ($e1[0].DisplayIcon -replace ',\d+$', '').Trim('"')
$dir = Split-Path $exe
Check '旧版是 Electron' (Test-Path "$dir\resources\app.asar") $dir
Start-Process $exe
Check '旧版已启动' (WaitFor { Get-Process AiTools -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } } 40)
Start-Sleep 5; Shot '1-old'
[IO.File]::WriteAllText("$data\update-settings.json", '{"source":"github","mirror":""}')
Pending $OldVersion
# 与旧版 src/updater.js 相同：启动安装包，然后退出自己
Start-Process $Setup -ArgumentList '--updated', '--force-run', '/currentuser'
Start-Sleep 1
Get-Process AiTools -ErrorAction SilentlyContinue | Stop-Process -Force
Check '升级完成' (WaitFor { -not (Test-Path "$dir\resources\app.asar") -and (Test-Path $exe) -and @(Entries)[0].DisplayVersion -eq $NewVersion } 120)
Check '新版自动启动并显示界面' (WaitFor { Get-Process AiTools -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } } 60)
Check '界面已读取升级记录' (WaitFor { -not (Test-Path "$data\update-pending.json") } 60)
Start-Sleep 3; Shot '2-new'
$e2 = @(Entries)
Check '卸载记录沿用同一条' ($e2.Count -eq 1 -and $e2[0].PSChildName -eq $e1[0].PSChildName) "$($e2.DisplayName) $($e2.DisplayVersion)"
Check '安装位置不变' ((Test-Path $exe) -and (Get-Item $exe).Length -lt 40MB) "$([math]::Round((Get-Item $exe).Length / 1MB, 1)) MB"
Check '设置保留' ((Get-Content "$data\update-settings.json" -Raw) -match 'github')
$lnk = @(@("$env:APPDATA\Microsoft\Windows\Start Menu\Programs\AiTools.lnk", "$([Environment]::GetFolderPath('Desktop'))\AiTools.lnk") | Where-Object { Test-Path $_ })
Check '快捷方式' ($lnk.Count -ge 1) ($lnk -join ', ')
Check '安装程序已自动关闭' (WaitFor { -not (Get-Process | Where-Object { $_.Path -eq (Resolve-Path $Setup).Path }) } 20)
Get-ChildItem $dir | ForEach-Object { "     $($_.Name) $($_.Length)" }
Get-Process AiTools -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 2
# 便携版
Pending $OldVersion
Start-Process $Portable
Check '便携版启动' (WaitFor { -not (Test-Path "$data\update-pending.json") } 90)
Shot '3-portable'
Get-Process AiTools -ErrorAction SilentlyContinue | Stop-Process -Force
"`n$bad 项失败"
if ($bad) { exit 1 }
