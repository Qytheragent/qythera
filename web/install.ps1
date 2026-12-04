# Qythera installer for Windows:  irm __BASE__/install.ps1 | iex
# Installs the `qythera` agent to %LOCALAPPDATA%\Qythera\bin (added to your PATH), the wallet (Qythera.html)
# to %LOCALAPPDATA%\Qythera, and a Start-menu shortcut to the wallet. No admin rights needed.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # the progress bar makes Invoke-WebRequest very slow on big files
  $base = if ($env:QYTHERA_BASE) { $env:QYTHERA_BASE } else { '__BASE__' }
  $dir = if ($env:QYTHERA_DIR) { $env:QYTHERA_DIR } else { Join-Path $env:LOCALAPPDATA 'Qythera' }
  $bin = Join-Path $dir 'bin'
  $pkg = 'qythera-windows.zip'
  $agent = 'qythera-agent-windows-x64.exe'
  if (-not [Environment]::Is64BitOperatingSystem) { throw 'Qythera needs 64-bit Windows.' }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('qythera-' + [guid]::NewGuid())
  New-Item -ItemType Directory $tmp | Out-Null
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Write-Host "Downloading Qythera from $base"
    $sums = (Invoke-WebRequest "$base/release/SHA256SUMS" -UseBasicParsing).Content
    if ($sums -is [byte[]]) { $sums = [Text.Encoding]::ASCII.GetString($sums) }
    Invoke-WebRequest "$base/release/$pkg" -OutFile "$tmp\$pkg" -UseBasicParsing
    Write-Host "Downloading the agent ($agent, a large file)"
    Invoke-WebRequest "$base/release/$agent" -OutFile "$tmp\$agent" -UseBasicParsing
    foreach ($f in $pkg, $agent) {
      $line = $sums -split "`n" | Where-Object { $_ -match (' ' + [regex]::Escape($f) + '\s*$') } | Select-Object -First 1
      $want = if ($line) { ($line -split ' ')[0] } else { '' }
      $got = (Get-FileHash "$tmp\$f" -Algorithm SHA256).Hash.ToLower()
      if ($want -ne $got) { throw "$f doesn't match its checksum. Nothing was installed." }
    }

    Expand-Archive "$tmp\$pkg" $tmp -Force
    New-Item -ItemType Directory -Force $dir, $bin | Out-Null
    Copy-Item "$tmp\Qythera\Qythera.html" $dir -Force
    Copy-Item "$tmp\$agent" (Join-Path $bin 'qythera.exe') -Force
    $app = Join-Path $dir 'Qythera.html'

    $lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Qythera.lnk'
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
    $s.TargetPath = $app
    $s.Description = 'Qythera post-quantum vault wallet (testnet and mainnet beta)'
    $s.Save()

    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not (($userPath -split ';') -contains $bin)) {
      [Environment]::SetEnvironmentVariable('Path', ((@($userPath, $bin) | Where-Object { $_ }) -join ';'), 'User')
    }
    $env:Path = "$env:Path;$bin"

    Write-Host "Qythera installed: $bin\qythera.exe (agent) and $app (wallet)"
    Write-Host 'Open a new terminal and type: qythera   (the wallet: qythera wallet, or Qythera in the Start menu)'
    Write-Host 'Without a key, NVIDIA and Anthropic run on Qythera''s shared key (limited per day); add your own with /key in the agent. The wallet runs on testnet, or in an unaudited mainnet beta capped at 0.05 ETH.'
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
