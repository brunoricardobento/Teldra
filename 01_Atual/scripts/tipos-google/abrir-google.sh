#!/bin/sh
# Abre um ficheiro .gdoc/.gsheet/.gform/... do Teldra no navegador (Linux).
# O ficheiro tem o endereço do documento ("url"); se faltar, usa o "doc_id" (formato da app oficial).
f="$1"
url=$(sed -n 's/.*"url" *: *"\([^"]*\)".*/\1/p' "$f" 2>/dev/null | head -n 1 | sed 's#\\/#/#g')
if [ -z "$url" ]; then
  id=$(sed -n 's/.*"doc_id" *: *"\([^"]*\)".*/\1/p' "$f" 2>/dev/null | head -n 1)
  if [ -n "$id" ]; then url="https://drive.google.com/open?id=$id"; else url="https://drive.google.com/"; fi
fi
case "$url" in
  https://*) exec xdg-open "$url" ;;
esac
