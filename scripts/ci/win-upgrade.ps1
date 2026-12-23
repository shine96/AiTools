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
# 图标：读取窗口的大图标；在桌面截图里查找程序的图标，返回差异最小处的平均色差（0～255，越小越像）
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices;
public static class Ico {
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint PrivateExtractIcons(string f, int i, int cx, int cy, IntPtr[] h, IntPtr id, uint n, uint fl);
  static int[] Px(Bitmap b) { var d = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb); var a = new int[b.Width * b.Height]; Marshal.Copy(d.Scan0, a, 0, a.Length); b.UnlockBits(d); return a; }
  public static double Find(string shot, string exe, int size) {
    var h = new IntPtr[1]; if (PrivateExtractIcons(exe, 0, size, size, h, IntPtr.Zero, 1, 0) < 1 || h[0] == IntPtr.Zero) return -1;
    using (var ib = Icon.FromHandle(h[0]).ToBitmap()) using (var sb = new Bitmap(shot)) {
      int[] a = Px(ib), s = Px(sb); double best = 255; int W = sb.Width, mx = Math.Min(W - size, 400), my = sb.Height - size;
      for (int y = 0; y < my; y++) for (int x = 0; x < mx; x++) {
        long d = 0; int n = 0;
        // 左下角有快捷方式的小箭头，不比较；每隔 2 个像素取一个
        for (int j = 0; j < size; j += 2) for (int i = 0; i < size; i += 2) {
          if (j > size / 2 && i < size / 2) continue;
          int p = a[j * size + i]; if (((p >> 24) & 255) < 250) continue;
          int q = s[(y + j) * W + x + i]; n++;
          d += Math.Abs(((p >> 16) & 255) - ((q >> 16) & 255)) + Math.Abs(((p >> 8) & 255) - ((q >> 8) & 255)) + Math.Abs((p & 255) - (q & 255));
          if (n > 20 && d > best * 3 * 800) break;
        }
        if (n > 0 && d / 3.0 / n < best) best = d / 3.0 / n;
      }
      return Math.Round(best, 1);
    }
  }
}
'@
function DesktopIcon([string]$name) {
  (New-Object -ComObject Shell.Application).MinimizeAll(); Start-Sleep 2; Shot $name
  $r = @(32, 48, 64 | ForEach-Object { [Ico]::Find("$OutDir\$name.png", $exe, $_) }); "$($r -join ' / ')（32 / 48 / 64 像素）"
}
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
# 与旧版应用内更新相同：启动安装包，然后退出自己
Start-Process $Setup -ArgumentList '--updated', '--force-run', '/currentuser'
Start-Sleep 1
Get-Process AiTools -ErrorAction SilentlyContinue | Stop-Process -Force
Check '升级完成' (WaitFor { -not (Test-Path "$dir\resources\app.asar") -and (Test-Path $exe) -and @(Entries)[0].DisplayVersion -eq $NewVersion } 120)
Check '新版自动启动并显示界面' (WaitFor { Get-Process AiTools -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } } 60)
Check '界面已读取升级记录' (WaitFor { -not (Test-Path "$data\update-pending.json") } 60)
Start-Sleep 3; Shot '2-new'
$h = (Get-Process AiTools -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle
Check '任务栏图标已设置' ($h -and [Ico]::SendMessage($h, 0x7F, [IntPtr]1, [IntPtr]::Zero) -ne [IntPtr]::Zero)
Check '已通知系统刷新图标' (WaitFor { Test-Path "$data\icon-id.txt" } 30)
# 只记录，不算失败：测试机的桌面不一定显示图标
try { "INFO 桌面图标与新图标的色差  $(DesktopIcon '2-desktop')" } catch { "INFO 桌面图标没有比对成功  $_" }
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
