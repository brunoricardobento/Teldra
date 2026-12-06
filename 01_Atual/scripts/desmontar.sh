#!/usr/bin/env bash
# Desmonta os discos do Teldra (ou os pontos indicados) de forma limpa no Linux.
set -euo pipefail
PONTOS=("$@")
if [[ ${#PONTOS[@]} -eq 0 ]]; then
  PONTOS=()
  while IFS= read -r mp; do [[ -n "$mp" ]] && PONTOS+=("$mp"); done < <(awk '$1 ~ /^tdd_/ && $3 ~ /^fuse/ { gsub(/\\040/, " ", $2); print $2 }' /proc/mounts 2>/dev/null || true)
  [[ ${#PONTOS[@]} -eq 0 ]] && { echo "Nenhum disco do Teldra montado."; exit 0; }
fi
for PONTO in "${PONTOS[@]}"; do
  if [[ $# -gt 0 ]] || awk -v a="$PONTO" '{ gsub(/\\040/, " ", $2); if ($2 == a) f = 1 } END { exit !f }' /proc/mounts 2>/dev/null; then
    if command -v fusermount3 >/dev/null 2>&1; then
      fusermount3 -u "$PONTO" && echo "Desmontado: $PONTO" || true
    else
      fusermount -u "$PONTO" && echo "Desmontado: $PONTO" || true
    fi
  fi
done
