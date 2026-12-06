# Migracao do nome antigo do produto para Teldra no Windows (04/12/2026).
# Apaga o atalho antigo do Ambiente de Trabalho. O arranque automatico antigo e
# substituido pela propria app no primeiro arranque (src/migracao-nome.js).
# Pode correr-se varias vezes. Sai quando todas as instalacoes estiverem migradas.
$antigo = Join-Path ([Environment]::GetFolderPath('Desktop')) 'TeleDiscoDrive.lnk'
if (Test-Path $antigo) {
  Remove-Item $antigo -Force -ErrorAction SilentlyContinue
  Write-Host ('[Migracao] Atalho antigo removido: ' + $antigo)
}
