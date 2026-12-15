# Abre a célula de paletização direto no óculos conectado por USB (Meta Quest).
#
#   npm run vr:usb
#
# 1. Garante o adb (baixa o platform-tools oficial do Google para .\tools na primeira vez)
# 2. Aguarda o óculos (cabo de dados + Modo Desenvolvedor + "Permitir depuração USB")
# 3. Sobe o servidor USB (http://127.0.0.1:5175) se ainda não estiver rodando
# 4. adb reverse → o óculos acessa http://localhost:5175 (contexto seguro: WebXR sem HTTPS)
# 5. Abre o navegador do óculos já na página, com a tela "toque para entrar em VR"
param([int]$Port = 5175, [int]$WaitSeconds = 120)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

function Info($t) { Write-Host "[VR-USB] $t" -ForegroundColor Cyan }
function Warn($t) { Write-Host "[VR-USB] $t" -ForegroundColor Yellow }

# 1. adb
$adb = (Get-Command adb -ErrorAction SilentlyContinue).Source
if (-not $adb) {
  $adb = Join-Path $root 'tools\platform-tools\adb.exe'
  if (-not (Test-Path $adb)) {
    Info 'Baixando Android platform-tools (adb) do site oficial do Google...'
    $zip = Join-Path $env:TEMP 'platform-tools-latest-windows.zip'
    Invoke-WebRequest 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile $zip -UseBasicParsing
    Expand-Archive $zip -DestinationPath (Join-Path $root 'tools') -Force
    Remove-Item $zip -Force
  }
}
Info "adb: $adb"
# inicia o servidor adb em processo separado (evita travar o PowerShell no pipe herdado pelo daemon)
Start-Process -FilePath $adb -ArgumentList 'start-server' -WindowStyle Hidden
Start-Sleep -Seconds 2

# 2. óculos
$deadline = (Get-Date).AddSeconds($WaitSeconds)
$serial = $null
$lastMsg = ''
while (-not $serial) {
  $lines = (& $adb devices) | Select-Object -Skip 1 | Where-Object { $_ -match '\S' }
  $ok = $lines | Where-Object { $_ -match "`tdevice$" } | Select-Object -First 1
  $unauth = $lines | Where-Object { $_ -match "`tunauthorized$" }
  if ($ok) { $serial = ($ok -split "`t")[0]; break }
  $msg = if ($unauth) {
    'Óculos encontrado, mas NÃO AUTORIZADO: coloque o óculos e aceite "Permitir depuração USB" (marque "Sempre permitir").'
  } else {
    'Aguardando o óculos... Verifique: cabo USB-C de DADOS, Modo Desenvolvedor ativado (app Meta Horizon no celular) e o aviso "Permitir acesso / depuração USB" dentro do óculos.'
  }
  if ($msg -ne $lastMsg) { Warn $msg; $lastMsg = $msg }
  if ((Get-Date) -gt $deadline) { throw 'Óculos não detectado pelo adb dentro do tempo limite.' }
  Start-Sleep -Seconds 2
}
$model = (& $adb -s $serial shell getprop ro.product.model).Trim()
Info "Óculos conectado: $model ($serial)"

# 3. servidor USB
function Test-Server { try { (Invoke-WebRequest "http://127.0.0.1:$Port/" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { $false } }
if (-not (Test-Server)) {
  Info "Iniciando servidor em http://127.0.0.1:$Port ..."
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/k', "cd /d `"$root`" && npx vite --config vite.config.usb.js" -WindowStyle Minimized
  $t = (Get-Date).AddSeconds(40)
  while (-not (Test-Server)) {
    if ((Get-Date) -gt $t) { throw 'Servidor não respondeu.' }
    Start-Sleep -Milliseconds 500
  }
}

# 4. redirecionamento de porta pelo cabo
& $adb -s $serial reverse "tcp:$Port" "tcp:$Port" | Out-Null
Info "Porta $Port redirecionada pelo USB (óculos → PC)."

# 5. abre no navegador do óculos
$url = "http://localhost:$Port/?vr=1"
& $adb -s $serial shell am start -a android.intent.action.VIEW -d $url com.oculus.browser | Out-Null
Info "Aberto no óculos: $url"
Info 'Coloque o óculos e aperte o gatilho em qualquer ponto da tela para entrar em VR.'
