#!/usr/bin/env bash
# Migracao do nome antigo do produto para Teldra no Linux (04/12/2026).
# Desliga e apaga o servico systemd, o atalho do menu e o arranque automatico com o
# nome antigo, e desmonta/remove os pontos de montagem antigos se estiverem vazios.
# Pode correr-se varias vezes. Sai quando todas as instalacoes estiverem migradas.
set -uo pipefail
ANTIGO="TeleDiscoDrive"
antigo_min="$(echo "$ANTIGO" | tr '[:upper:]' '[:lower:]')"

if systemctl --user list-unit-files 2>/dev/null | grep -q "^${antigo_min}.service"; then
  systemctl --user disable --now "${antigo_min}.service" 2>/dev/null || true
  echo "[Migracao] Servico systemd antigo desligado."
fi
for f in "$HOME/.config/systemd/user/${antigo_min}.service" \
         "$HOME/.local/share/applications/${antigo_min}.desktop" \
         "$HOME/.config/autostart/${antigo_min}.desktop"; do
  if [[ -f "$f" ]]; then rm -f "$f"; echo "[Migracao] Removido: $f"; fi
done
systemctl --user daemon-reload 2>/dev/null || true

for p in "$HOME/$ANTIGO" "$HOME/TeleDisco-GoogleDrive"; do
  [[ -d "$p" ]] || continue
  if mountpoint -q "$p" 2>/dev/null; then
    fusermount3 -u "$p" 2>/dev/null || fusermount -u "$p" 2>/dev/null || true
  fi
  rmdir "$p" 2>/dev/null && echo "[Migracao] Ponto de montagem antigo removido: $p" || true
done
exit 0
