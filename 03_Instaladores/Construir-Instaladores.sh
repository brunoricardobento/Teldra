#!/usr/bin/env bash
# Constroi os instaladores do Teldra (.deb e, com o Wine, .exe). Resultado em dist/.
set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Fecha a janela sozinho quando corre bem; com erro, espera uma tecla para se ler.
pausa_se_erro() { local c=$?; if [[ $c -ne 0 && -t 0 ]]; then read -r -n 1 -p "Erro ($c). Prima uma tecla para fechar..." _ || true; echo; fi; exit $c; }
node "$DIR/construir.js" "$@"
pausa_se_erro
