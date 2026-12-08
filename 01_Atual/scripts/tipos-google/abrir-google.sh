#!/bin/sh
# Abre um ficheiro .gdoc/.gsheet/.gform/... do Teldra no navegador (Linux).
# O trabalho é do abrir-google.py (escolhe o perfil do Chrome/Chromium com a conta certa).
# Sem Python, abre o endereço com o navegador por omissão.
f="$1"
d=$(dirname "$0")
if command -v python3 >/dev/null 2>&1; then exec python3 -I "$d/abrir-google.py" "$f"; fi
url=$(sed -n 's/.*"url" *: *"\([^"]*\)".*/\1/p' "$f" 2>/dev/null | head -n 1 | sed 's#\\/#/#g')
if [ -z "$url" ]; then
  id=$(sed -n 's/.*"doc_id" *: *"\([^"]*\)".*/\1/p' "$f" 2>/dev/null | head -n 1)
  if [ -n "$id" ]; then url="https://drive.google.com/open?id=$id"; else url="https://drive.google.com/"; fi
fi
case "$url" in
  https://*) exec xdg-open "$url" ;;
esac
