#!/usr/bin/env bash
# Arranque 1-clique no Linux: sobe servidor, monta ~/Teldra e abre a janela Web App.
# (Mesmo na 1a vez sem sessao, abre logo a janela Web para configurar credenciais e fazer login!)
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Pasta dos dados (igual ao server.js): TELDRA_DIR, pasta do utilizador se instalado, ou dados/
if [[ -n "${TELDRA_DIR:-}" ]]; then DADOS="$TELDRA_DIR"
elif [[ -f "$DIR/instalado.txt" ]]; then DADOS="${XDG_DATA_HOME:-$HOME/.local/share}/teldra"
else DADOS="$DIR/dados"; fi
# Node embutido pelo instalador, se existir
[[ -x "$DIR/node/bin/node" ]] && export PATH="$DIR/node/bin:$PATH"
SRV="$DADOS/servidor.json"
cd "$DIR"

if [[ -f "$SRV" ]]; then
  INFO=$(node -e "
    const fs = require('fs');
    try {
      const s = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
      process.kill(s.pid, 0);
      console.log('http://127.0.0.1:' + s.port + '/?token=' + s.token);
    } catch {}
  " "$SRV" 2>/dev/null || true)
  if [[ -n "$INFO" ]]; then
    # O servidor abre (ou traz para a frente) a janela com o perfil proprio do Teldra
    if node -e "
      const s = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
      fetch('http://127.0.0.1:' + s.port + '/_api/janela/abrir', { method: 'POST', body: '{}', headers: { Authorization: 'Bearer ' + s.token, 'Content-Type': 'application/json' } })
        .then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1));
    " "$SRV" 2>/dev/null; then
      exit 0
    fi
    xdg-open "$INFO" >/dev/null 2>&1 &
    exit 0
  fi
fi

# Já há um servidor a arrancar (ainda sem servidor.json): não se lança outro, que só iria desistir e
# apagar os registos deste. O painel abre sozinho quando esse ficar pronto.
LOCK="$DADOS/servidor.lock"
if [[ -f "$LOCK" ]]; then
  PL=$(tr -dc '0-9' < "$LOCK" 2>/dev/null || true)
  if [[ -n "$PL" ]] && kill -0 "$PL" 2>/dev/null && grep -qa 'server.js' "/proc/$PL/cmdline" 2>/dev/null; then
    echo "O Teldra já está a arrancar (processo $PL). O painel abre sozinho quando estiver pronto."
    exit 0
  fi
fi

# Arranca o servidor em segundo plano, desligado deste terminal, para a janela
# poder fechar sozinha (os discos continuam montados).
mkdir -p "$DADOS"
# Guarda os registos da sessão anterior (se o Teldra caiu, o erro fica em servidor-err-anterior.log).
for f in servidor servidor-err; do [ -f "$DADOS/$f.log" ] && cp -f "$DADOS/$f.log" "$DADOS/$f-anterior.log"; done
ANTES=$(stat -c %Y "$SRV" 2>/dev/null || echo 0)
setsid nohup node "$DIR/server.js" serve --porta 8388 --montar auto --abrir-ui \
  >"$DADOS/servidor.log" 2>"$DADOS/servidor-err.log" < /dev/null &
PID_NOVO=$!

# Espera até 90 s; o painel abre sozinho quando o servidor ficar pronto.
for _ in $(seq 1 180); do
  sleep 0.5
  kill -0 "$PID_NOVO" 2>/dev/null || break
  AGORA=$(stat -c %Y "$SRV" 2>/dev/null || echo 0)
  if [[ "$AGORA" != "$ANTES" ]]; then
    echo "Teldra pronto (discos ativos em segundo plano)."
    exit 0
  fi
done

if kill -0 "$PID_NOVO" 2>/dev/null; then
  echo "O Teldra ainda está a arrancar em segundo plano. O painel abre sozinho quando estiver pronto."
  sleep 3
  exit 0
fi

echo "[ERRO] O servidor do Teldra parou ao arrancar. Veja $DADOS/servidor-err.log:"
tail -n 15 "$DADOS/servidor-err.log" 2>/dev/null || true
# Aberto pelo menu ou pelo ícone (sem terminal): mostra o erro numa janela
if [[ ! -t 1 ]]; then
  MSG="O Teldra não conseguiu arrancar.\n\nO registo do erro está em:\n$DADOS/servidor-err.log\n\nÚltimas linhas:\n$(tail -n 8 "$DADOS/servidor-err.log" 2>/dev/null | cut -c1-160)"
  if command -v zenity >/dev/null 2>&1; then
    zenity --error --title="Teldra" --width=520 --text="$MSG" >/dev/null 2>&1 || true
  elif command -v notify-send >/dev/null 2>&1; then
    notify-send -u critical "Teldra" "Não conseguiu arrancar. Veja $DADOS/servidor-err.log" || true
  fi
fi
exit 1
