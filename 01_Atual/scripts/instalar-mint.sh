#!/usr/bin/env bash
# Instalador do Teldra para Linux (Ubuntu, Debian e derivados)
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
echo "=== Teldra — Instalador Linux ==="
echo "Pasta: $DIR"

# O Teldra precisa do Node 20.19 (ou 22.12) para cima: as bibliotecas atuais são módulos ES e o
# Node mais antigo não as consegue abrir. O pacote «nodejs» de algumas versões do Ubuntu e do Mint é o 18.
verificar_node() {
  if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)||(a===20&&b>=19)?0:1)'; then
    echo "[ERRO] O Node.js instalado é o $(node -v); é necessário o 20.19, o 22.12 ou mais recente."
    echo "       Instale uma versão LTS (https://nodejs.org ou NodeSource) e volte a correr ./Instalar-Linux.sh"
    exit 1
  fi
}

# 1. Verificar dependências do sistema
FALTA=()
if ! command -v node >/dev/null 2>&1; then
  FALTA+=("nodejs" "npm")
else
  verificar_node
fi
command -v rclone >/dev/null 2>&1 || FALTA+=("rclone")
command -v fusermount3 >/dev/null 2>&1 || command -v fusermount >/dev/null 2>&1 || FALTA+=("fuse3")
if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  FALTA+=("ffmpeg")
fi
# Colar ficheiros copiados no Nemo precisa do xclip para ler a area de transferencia
command -v xclip >/dev/null 2>&1 || FALTA+=("xclip")
# Trazer para a frente o painel já aberto (clique no ícone da bandeja)
command -v wmctrl >/dev/null 2>&1 || FALTA+=("wmctrl")

if [[ ${#FALTA[@]} -gt 0 ]]; then
  echo ""
  echo "[!] Faltam pacotes do sistema: ${FALTA[*]}"
  echo "    Instale primeiro com:"
  echo "      sudo apt update && sudo apt install -y ${FALTA[*]}"
  echo ""
  read -r -p "Deseja executar esse comando sudo apt agora? [s/N] " resp || resp=""
  if [[ "${resp,,}" == "s" || "${resp,,}" == "y" ]]; then
    sudo apt-get update && sudo apt-get install -y "${FALTA[@]}"
  else
    echo "Instale os pacotes acima e volte a correr ./Instalar-Linux.sh"
    exit 1
  fi
fi

# 2. Garantir LF, permissões de execução e npm install
for f in "$DIR"/*.sh "$DIR/scripts"/*.sh; do
  [[ -f "$f" ]] || continue
  tr -d '\r' < "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  chmod +x "$f"
done
cd "$DIR"
verificar_node   # outra vez: o Node pode ter acabado de ser instalado pelo apt
echo "A instalar dependências Node.js..."
npm install

# 2b. Migrar uma instalacao antiga (servico, atalho e pontos de montagem com o nome antigo)
bash "$DIR/scripts/migrar-nome-antigo.sh" || true

# 3. Criar atalho no menu e no ambiente de trabalho
bash "$DIR/scripts/criar-atalho-linux.sh"

# 4. Opcional: serviço systemd --user para montar automaticamente ao iniciar sessão
echo ""
read -r -p "Deseja ativar arranque automático ao iniciar sessão no Linux (systemd)? [s/N] " sd || sd=""
if [[ "${sd,,}" == "s" || "${sd,,}" == "y" ]]; then
  SD_DIR="$HOME/.config/systemd/user"
  mkdir -p "$SD_DIR"
  sed "s|__APP_DIR__|$DIR|g" "$DIR/scripts/teldra.service" > "$SD_DIR/teldra.service"
  systemctl --user daemon-reload
  systemctl --user enable --now teldra.service
  echo "Serviço systemd ativado! Unidades configuradas em ~/Teldra / ~/Teldra-GoogleDrive"
fi

echo ""
echo "Instalação concluída!"
echo "  • Iniciar:           $DIR/Iniciar-Teldra-Linux.sh"
echo "  • Parar/desmontar:   $DIR/Parar-Teldra-Linux.sh"
echo "  • Ou abre 'Teldra' no Menu do sistema."
echo "  • O login (Google Drive e/ou Telegram) faz-se diretamente na janela da app."
