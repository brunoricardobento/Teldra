#!/usr/bin/env bash
# Cria (ou refaz) o atalho do Teldra no menu do Linux e no ambiente de trabalho.
# Correr outra vez depois de mudar a pasta da app de sitio.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
chmod +x "$DIR"/*.sh "$DIR"/scripts/*.sh 2>/dev/null || true

conteudo() {
  cat <<DESKTOP
[Desktop Entry]
Type=Application
Name=Teldra
Comment=Teldra (compatível com o formato TeleDrive)
Exec="$DIR/Iniciar-Teldra-Linux.sh"
Path=$DIR
Icon=folder-remote
Terminal=false
Categories=Utility;Network;FileTools;
DESKTOP
}

# 1. Menu (Cinnamon e outros)
APP_DIR="$HOME/.local/share/applications"
mkdir -p "$APP_DIR"
conteudo > "$APP_DIR/teldra.desktop"
chmod +x "$APP_DIR/teldra.desktop"
echo "Atalho criado no menu: $APP_DIR/teldra.desktop"

# 2. Ambiente de trabalho (a pasta tem o nome do idioma: Desktop, Área de Trabalho...)
DESK="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
[[ -n "$DESK" && -d "$DESK" ]] || DESK="$HOME/Desktop"
if [[ -d "$DESK" ]]; then
  conteudo > "$DESK/Teldra.desktop"
  chmod +x "$DESK/Teldra.desktop"
  # Sem isto o Nemo pergunta se confia no lançador antes de o abrir
  gio set "$DESK/Teldra.desktop" metadata::trusted true 2>/dev/null || true
  echo "Atalho criado no ambiente de trabalho: $DESK/Teldra.desktop"
fi
