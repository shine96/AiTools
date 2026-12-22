
$r = @{}
$r.pd = @(); try { $r.pd = @(Get-CimInstance -Namespace root\Microsoft\Windows\Storage -ClassName MSFT_PhysicalDisk -ErrorAction Stop | ForEach-Object {
  @{ id = [string]$_.DeviceId; name = [string]$_.FriendlyName; model = [string]$_.Model; media = [int]$_.MediaType; bus = [int]$_.BusType; size = [double]$_.Size
     health = [int]$_.HealthStatus; op = @($_.OperationalStatus | ForEach-Object { [int]$_ }); rpm = [double]$_.SpindleSpeed; fw = [string]$_.FirmwareVersion; serial = ([string]$_.SerialNumber).Trim() } }) } catch {}
$r.dd = @(Get-CimInstance Win32_DiskDrive -ErrorAction SilentlyContinue | ForEach-Object {
  $d = $_; $letters = @()
  foreach ($p in @(Get-CimAssociatedInstance -InputObject $d -ResultClassName Win32_DiskPartition -ErrorAction SilentlyContinue)) {
    foreach ($l in @(Get-CimAssociatedInstance -InputObject $p -ResultClassName Win32_LogicalDisk -ErrorAction SilentlyContinue)) { $letters += [string]$l.DeviceID } }
  @{ idx = [int]$d.Index; model = [string]$d.Model; pnp = [string]$d.PNPDeviceID; status = [string]$d.Status; iface = [string]$d.InterfaceType; size = [double]$d.Size
     fw = [string]$d.FirmwareRevision; serial = ([string]$d.SerialNumber).Trim(); letters = @($letters | Sort-Object) } })
$r.events = @()
try { $r.events = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'disk'; Id = 7, 11, 51, 153; StartTime = (Get-Date).AddDays(-30) } -MaxEvents 500 -ErrorAction Stop | ForEach-Object {
  @{ id = $_.Id; disk = [regex]::Match(([string]$_.Properties[0].Value + ' ' + [string]$_.Message), 'Harddisk(\d+)').Groups[1].Value } }) } catch {}
$r | ConvertTo-Json -Depth 5 -Compress