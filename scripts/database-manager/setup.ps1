# Owner-local interactive setup. Run only after explicit approval of the exact
# service/roles; no provider calls, no upload, no plaintext secret file.
param([Parameter(Mandatory=$true)][string]$PublicConfig,[Parameter(Mandatory=$true)][string]$EncryptedConfig)
$ErrorActionPreference='Stop'
$publicPath=[IO.Path]::GetFullPath($PublicConfig)
$privatePath=[IO.Path]::GetFullPath($EncryptedConfig)
if($publicPath -eq $privatePath){throw 'Use a separate encrypted output file'}
& node (Join-Path $PSScriptRoot 'private-config-check.mjs') new $privatePath
if($LASTEXITCODE -ne 0){throw 'Destination must be a new file in an owner-private folder'}
$c=Get-Content -LiteralPath $publicPath -Raw | ConvertFrom-Json
foreach($folder in @($c.recoveryArchiveDirectory,$c.localRecovery.workRoot)){
 if(!$folder){throw 'Incomplete local folder configuration'}
 if(!(Test-Path -LiteralPath $folder)){
  & node (Join-Path $PSScriptRoot 'private-config-check.mjs') folder $folder
  if($LASTEXITCODE -ne 0){throw 'Unable to create protected local folder'}
 }
}
if($c.postgres.PSObject.Properties.Name -contains 'adminPassword' -or $c.render.PSObject.Properties.Name -contains 'token'){throw 'Public config must not contain secrets'}
function Read-LocalSecret([string]$prompt) {
  $s=Read-Host $prompt -AsSecureString
  $p=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try{return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p)}
  finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p)}
}
$adminPassword=Read-LocalSecret 'Пароль адміністратора Aiven (лише на ПК)'
$renderToken=Read-LocalSecret 'Окремий погоджений Render API token (лише на ПК)'
$probeToken=Read-LocalSecret 'Захищений код перевірки з Render MRNODE_MANAGER_PROBE_TOKEN (64 hex)'
if(!$adminPassword -or !$renderToken -or $probeToken -notmatch '^[a-f0-9]{64}$'){throw 'Incomplete configuration'}
$c.postgres | Add-Member -NotePropertyName adminPassword -NotePropertyValue $adminPassword
$c.render | Add-Member -NotePropertyName token -NotePropertyValue $renderToken
$c.render | Add-Member -NotePropertyName probeToken -NotePropertyValue $probeToken
$json=$c | ConvertTo-Json -Depth 12 -Compress
$secure=ConvertTo-SecureString -String $json -AsPlainText -Force
$cipher=ConvertFrom-SecureString -SecureString $secure
# CreateNew prevents replacing an existing configuration; protected parent ACL verified above.
$f=[IO.File]::Open($privatePath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
try{$bytes=[Text.UTF8Encoding]::new($false).GetBytes($cipher);$f.Write($bytes,0,$bytes.Length);$f.Flush()}
finally{$f.Dispose()}
& node (Join-Path $PSScriptRoot 'private-config-check.mjs') existing $privatePath
if($LASTEXITCODE -ne 0){throw 'Encrypted configuration written but ACL check needs reconciliation'}
Write-Output 'Захищена DPAPI-конфігурація збережена. Секрети залишилися на цьому ПК.'
