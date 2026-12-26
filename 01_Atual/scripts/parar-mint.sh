#!/usr/bin/env bash
# Encerra o Teldra e desmonta as unidades virtuais (Telegram + Google Drive) no Linux.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Pasta dos dados (igual ao server.js): TELDRA_DIR, pasta do utilizador se instalado, ou dados/
if [[ -n "${TELDRA_DIR:-}" ]]; then DADOS="$TELDRA_DIR"
elif [[ -f "$DIR/instalado.txt" ]]; then DADOS="${XDG_DATA_HOME:-$HOME/.local/share}/teldra"
else DADOS="$DIR/dados"; fi
# Node embutido pelo instalador, se existir
[[ -x "$DIR/node/bin/node" ]] && export PATH="$DIR/node/bin:$PATH"
SRV="$DADOS/servidor.json"
PONTOS=()

if [[ $# -gt 0 ]]; then
  PONTOS+=("$@")
fi

if [[ -f "$SRV" ]]; then
  PID=$(node -e "try{console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).pid||'')}catch{}" "$SRV" 2>/dev/null || true)
  while IFS= read -r mp; do
    [[ -n "$mp" ]] && PONTOS+=("$mp")
  done < <(node -e "
    try {
      const s = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
      const out = new Set();
      if (s.mount) out.add(s.mount);
      if (s.mounts && s.mounts.telegram) out.add(s.mounts.telegram);
      if (s.mounts && s.mounts.gdrive) out.add(s.mounts.gdrive);
      for (const p of out) console.log(p);
    } catch {}
  " "$SRV" 2>/dev/null || true)
  if [[ -n "$PID" ]] && kill -0 "$PID" 2>/dev/null; then
    kill "$PID" 2>/dev/null || true
    sleep 1
    # Preso, o servidor nao ouve o pedido normal: da-lhe 10 s e termina-o a forca
    for _ in $(seq 1 20); do kill -0 "$PID" 2>/dev/null || break; sleep 0.5; done
    kill -9 "$PID" 2>/dev/null || true
    echo "Servidor Teldra parado (PID $PID)."
  fi
  rm -f "$SRV"
fi

if command -v pgrep >/dev/null 2>&1; then
  for OPID in $(pgrep -f "$DIR/server.js" 2>/dev/null || true); do
    [[ -n "$OPID" ]] || continue
    kill "$OPID" 2>/dev/null || true
    echo "Servidor orfao Teldra parado (PID $OPID)."
  done
fi

PONTOS+=("$HOME/Teldra" "$HOME/Teldra-GoogleDrive")
# Todos os discos do Teldra (remotos tdd_*), com o nome do disco ou "Google Drive" (o /proc/mounts escreve
# os espaços como \040).
while IFS= read -r mp; do
  [[ -n "$mp" ]] && PONTOS+=("$mp")
done < <(awk '$1 ~ /^tdd_/ && $3 ~ /^fuse/ { gsub(/\\040/, " ", $2); print $2 }' /proc/mounts 2>/dev/null || true)

esta_montado() {
  awk -v alvo="$1" '{ gsub(/\\040/, " ", $2); if ($2 == alvo) f = 1 } END { exit !f }' /proc/mounts 2>/dev/null
}

desmontar_um() {
  local p="$1"
  if esta_montado "$p"; then
    if command -v fusermount3 >/dev/null 2>&1; then
      fusermount3 -u "$p" && echo "Desmontado: $p"
    else
      fusermount -u "$p" && echo "Desmontado: $p"
    fi
  fi
}

declare -A VISTOS=()
for p in "${PONTOS[@]}"; do
  [[ -z "$p" ]] && continue
  [[ -n "${VISTOS[$p]:-}" ]] && continue
  VISTOS[$p]=1
  desmontar_um "$p"
done
# Fecha a janela do painel (perfil proprio em dados/janela) e o icone da bandeja
if command -v pkill >/dev/null 2>&1; then
  pkill -f -- "--user-data-dir=$DADOS/janela" 2>/dev/null && echo "Janela do painel fechada." || true
  pkill -f -- "bandeja-linux.py $DIR" 2>/dev/null || true
fi
echo "Teldra encerrado."
