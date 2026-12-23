<# : Qorvex Tally Bridge. Double-click to start. Keep the window open while you use AI Accounts.
@echo off
title Qorvex Tally Bridge
powershell -NoProfile -ExecutionPolicy Bypass -Command "iex ([IO.File]::ReadAllText('%~f0'))"
echo.
pause
goto :eof
#>
# Carries work between Qorvex and the Tally on this PC. Qorvex can't reach Tally over the internet, so this asks
# Qorvex for work, hands it to Tally (http://localhost:9000) and brings Tally's reply back. It only talks to Tally
# and to the Qorvex address below. Your key is kept on this PC, encrypted for your Windows user.
$ErrorActionPreference = 'Stop'
$Version = '1.0'
$Server = if ($env:QVX_SERVER) { $env:QVX_SERVER } else { '__SERVER__' }
$TallyUrl = if ($env:QVX_TALLY) { $env:QVX_TALLY } else { 'http://localhost:9000' }
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Log($msg) { Write-Host ("[{0:HH:mm:ss}] {1}" -f (Get-Date), $msg) }

$Dir = Join-Path $env:LOCALAPPDATA 'QorvexTally'
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
$KeyFile = Join-Path $Dir 'key.dat'
if ($env:QVX_KEY) { $Key = $env:QVX_KEY }
elseif (Test-Path $KeyFile) {
  $sec = Get-Content $KeyFile | ConvertTo-SecureString
  $Key = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
} else {
  Write-Host 'First time here. In Qorvex open AI Accounts > Setup > Tally, press "Connect Tally" and copy the key.'
  $Key = (Read-Host 'Paste the key and press Enter').Trim()
  if (-not $Key) { Write-Host 'No key given.'; return }
  ConvertTo-SecureString $Key -AsPlainText -Force | ConvertFrom-SecureString | Set-Content $KeyFile
}

function Send-Bytes([string]$url, [byte[]]$body, [hashtable]$headers, [string]$type) {
  $wc = New-Object Net.WebClient
  foreach ($k in $headers.Keys) { $wc.Headers.Add($k, $headers[$k]) }
  $wc.Headers['Content-Type'] = $type
  return $wc.UploadData($url, 'POST', $body)
}

Log "Qorvex Tally Bridge $Version. Keep this window open."
Log "Qorvex: $Server   Tally: $TallyUrl"
$lastState = ''
while ($true) {
  $wait = 15
  try {
    $tallyOk = $true; $tallyErr = $null
    try { $null = (New-Object Net.WebClient).DownloadString($TallyUrl) }
    catch { $tallyOk = $false; $tallyErr = "Tally isn't answering on $TallyUrl. Open Tally and turn on its XML server (F1 Help > Settings > Connectivity, port 9000)." }
    $state = if ($tallyOk) { 'Connected to Tally.' } else { $tallyErr }
    if ($state -ne $lastState) { Log $state; $lastState = $state }

    $body = @{ version = $Version; tally_ok = $tallyOk; tally_error = $tallyErr } | ConvertTo-Json -Compress
    $raw = Send-Bytes "$Server/api/accounts/tally/bridge/poll" ([Text.Encoding]::UTF8.GetBytes($body)) @{ 'X-Bridge-Key' = $Key } 'application/json'
    $resp = [Text.Encoding]::UTF8.GetString($raw) | ConvertFrom-Json
    if ($resp.wait) { $wait = [int]$resp.wait }
    foreach ($t in @($resp.tasks)) {
      if (-not $t) { continue }
      Log "Working: $($t.label)"
      $hdr = @{ 'X-Bridge-Key' = $Key }
      try { $reply = Send-Bytes $TallyUrl ([Text.Encoding]::UTF8.GetBytes([string]$t.xml)) @{} 'text/xml; charset=utf-8' }
      catch {
        $reply = [byte[]]@()
        $hdr['X-Bridge-Error'] = [Uri]::EscapeDataString("Couldn't reach Tally: " + $_.Exception.Message)
      }
      $done = Send-Bytes "$Server/api/accounts/tally/bridge/result/$($t.id)" $reply $hdr 'application/octet-stream'
      $res = [Text.Encoding]::UTF8.GetString($done) | ConvertFrom-Json
      Log ("  " + $res.message)
    }
  } catch {
    $code = 0
    $ex = $_.Exception
    while ($ex -and -not ($ex -is [Net.WebException])) { $ex = $ex.InnerException }
    if ($ex -and $ex.Response) { $code = [int]$ex.Response.StatusCode }
    if ($code -eq 401) {
      if (Test-Path $KeyFile) { Remove-Item $KeyFile -Force }
      Log 'Qorvex did not accept this key (it may have been replaced). Start the bridge again and paste the new key.'
      break
    }
    Log "Can't reach Qorvex right now: $($_.Exception.Message)"
    $wait = 30
  }
  if ($env:QVX_ONCE) { break }
  Start-Sleep -Seconds $wait
}
