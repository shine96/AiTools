$out = @{ smart = @(); rel = @(); nvme = @() }
$hex = { param($b) if ($b) { [BitConverter]::ToString([byte[]]$b) -replace '-', '' } else { '' } }
$st = @{}; try { Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictStatus -ErrorAction Stop | ForEach-Object { $st[[string]$_.InstanceName] = [bool]$_.PredictFailure } } catch {}
$th = @{}; try { Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictThresholds -ErrorAction Stop | ForEach-Object { $th[[string]$_.InstanceName] = & $hex $_.VendorSpecific } } catch {}
try { Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictData -ErrorAction Stop | ForEach-Object {
  $n = [string]$_.InstanceName; $out.smart += @{ inst = $n; data = (& $hex $_.VendorSpecific); thresh = $th[$n]; predict = [bool]$st[$n] } } } catch {}
try { foreach ($k in @($st.Keys)) { if (-not ($out.smart | Where-Object { $_.inst -eq $k })) { $out.smart += @{ inst = $k; data = ''; thresh = ''; predict = [bool]$st[$k] } } } } catch {}
$disks = @(); try { $disks = @(Get-PhysicalDisk -ErrorAction Stop) } catch {}
foreach ($p in $disks) {
  try { $c = $p | Get-StorageReliabilityCounter -ErrorAction Stop
    $out.rel += @{ id = [string]$p.DeviceId; temp = $c.Temperature; tempMax = $c.TemperatureMax; wear = $c.Wear; readErr = $c.ReadErrorsUncorrected; writeErr = $c.WriteErrorsUncorrected
      hours = $c.PowerOnHours; startStop = $c.StartStopCycleCount; loadUnload = $c.LoadUnloadCycleCount } } catch {}
}
$nv = @(__IDS__)
if ($nv.Count) {
  $cs = @'

using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class AiToolsNvme {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool DeviceIoControl(SafeFileHandle h, uint code, byte[] inBuf, int inSize, byte[] outBuf, int outSize, out int returned, IntPtr overlapped);
  // 读取 NVMe 健康日志（Log Page 02h），返回 512 字节的十六进制，失败返回 ERR:错误码
  public static string Health(int disk) {
    using (SafeFileHandle h = CreateFile(@"\\.\PhysicalDrive" + disk, 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) {
      if (h.IsInvalid) return "ERR:" + Marshal.GetLastWin32Error();
      byte[] q = new byte[48 + 512];
      BitConverter.GetBytes(50).CopyTo(q, 0);   // StorageDeviceProtocolSpecificProperty
      BitConverter.GetBytes(0).CopyTo(q, 4);    // PropertyStandardQuery
      BitConverter.GetBytes(3).CopyTo(q, 8);    // ProtocolTypeNvme
      BitConverter.GetBytes(2).CopyTo(q, 12);   // NVMeDataTypeLogPage
      BitConverter.GetBytes(2).CopyTo(q, 16);   // NVME_LOG_PAGE_HEALTH_INFO
      BitConverter.GetBytes(40).CopyTo(q, 24);  // ProtocolDataOffset
      BitConverter.GetBytes(512).CopyTo(q, 28); // ProtocolDataLength
      byte[] o = new byte[q.Length];
      int n;
      if (!DeviceIoControl(h, 0x2D1400, q, q.Length, o, o.Length, out n, IntPtr.Zero)) return "ERR:" + Marshal.GetLastWin32Error();
      int off = BitConverter.ToInt32(o, 24), len = BitConverter.ToInt32(o, 28);
      if (len < 512 || 8 + off + 512 > o.Length) return "ERR:short";
      return BitConverter.ToString(o, 8 + off, 512).Replace("-", "");
    }
  }
}
'@
  $ok = $true
  try { Add-Type -TypeDefinition $cs -ErrorAction Stop } catch { $ok = $false; $out.nvmeError = $_.Exception.Message }
  if ($ok) { foreach ($i in $nv) { try { $out.nvme += @{ id = [string]$i; log = [AiToolsNvme]::Health([int]$i) } } catch { $out.nvme += @{ id = [string]$i; log = 'ERR:' + $_.Exception.Message } } } }
}
$out