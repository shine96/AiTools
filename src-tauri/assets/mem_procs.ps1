
$me = [Diagnostics.Process]::GetCurrentProcess().SessionId
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object {
  [pscustomobject]@{ pid=[int]$_.ProcessId; ppid=[int]$_.ParentProcessId; name=$_.Name; exe=$_.ExecutablePath; cmd=$_.CommandLine;
    mem=[int64]$_.WorkingSetSize; session=[int]$_.SessionId; mine=([int]$_.SessionId -eq $me) }
} | ConvertTo-Json -Depth 2 -Compress