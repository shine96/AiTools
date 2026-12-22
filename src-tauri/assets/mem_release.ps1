
$exe = __EXE__
$argv = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','__INNER__')
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
function Basic {
  Add-Type -TypeDefinition @'

using System; using System.Diagnostics; using System.Runtime.InteropServices;
public static class AiToolsMem {
  [DllImport("ntdll.dll")] static extern int NtSetSystemInformation(int cls, ref int info, int len);
  [DllImport("psapi.dll")] static extern bool EmptyWorkingSet(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr h, uint acc, out IntPtr tok);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool LookupPrivilegeValue(string sys, string name, out long luid);
  [StructLayout(LayoutKind.Sequential, Pack = 4)] struct TP { public int Count; public long Luid; public int Attr; }
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool AdjustTokenPrivileges(IntPtr tok, bool dis, ref TP n, int len, IntPtr p, IntPtr r);
  public static bool Enable(string name) {
    IntPtr t; if (!OpenProcessToken(GetCurrentProcess(), 0x28, out t)) return false;
    TP tp = new TP(); tp.Count = 1; tp.Attr = 2;
    if (!LookupPrivilegeValue(null, name, out tp.Luid)) return false;
    return AdjustTokenPrivileges(t, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero) && Marshal.GetLastWin32Error() == 0;
  }
  // 2 = 清空所有工作集，3 = 写回已修改页，4 = 清空备用列表
  public static int Cmd(int c) { int v = c; return NtSetSystemInformation(80, ref v, 4); }
  public static int TrimAll() {
    int n = 0;
    foreach (Process p in Process.GetProcesses()) { try { if (EmptyWorkingSet(p.Handle)) n++; } catch { } finally { p.Dispose(); } }
    return n;
  }
}
'@
  [AiToolsMem]::TrimAll() | Out-Null
}
if ($isAdmin) {
  $p = Start-Process -FilePath $exe -ArgumentList $argv -WindowStyle Hidden -PassThru -Wait
  @{ mode = 'deep'; code = $p.ExitCode } | ConvertTo-Json -Compress; exit 0
}
try {
  $p = Start-Process -FilePath $exe -ArgumentList $argv -Verb RunAs -WindowStyle Hidden -PassThru -Wait -ErrorAction Stop
  @{ mode = 'deep'; code = $p.ExitCode } | ConvertTo-Json -Compress; exit 0
} catch {
  $e = $_.Exception; $userCanceled = $false
  while ($e) { if ($e.NativeErrorCode -eq 1223 -or $e.HResult -eq -2147023673) { $userCanceled = $true }; $e = $e.InnerException }
  Basic
  @{ mode = 'basic'; canceled = $userCanceled } | ConvertTo-Json -Compress
}