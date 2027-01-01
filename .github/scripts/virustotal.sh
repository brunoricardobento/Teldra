#!/usr/bin/env bash
# Sends the installers to VirusTotal and waits for the results. All of them are scanned before deciding.
# A release stops on any detection or missing result, unless ACCEPT_ALERTS=true accepts the detections. A test only reports.
# Usage: virustotal.sh <file>...   Environment: VT_KEY, KIND, ACCEPT_ALERTS, GITHUB_STEP_SUMMARY
set -euo pipefail

API=https://www.virustotal.com/api/v3
soft() { if [ "$KIND" = release ]; then echo "::error::$1"; exit 1; else echo "::warning::$1"; exit 0; fi; }
# The key goes through stdin, never in the command line
vt() { printf 'x-apikey: %s\n' "$VT_KEY" | curl -sS --fail --retry 4 --retry-delay 20 -H @- "$@"; }
pause() { sleep "${VT_WAIT:-20}"; }   # the free key allows 4 requests a minute

[ -n "${VT_KEY:-}" ] || soft "Falta o segredo VIRUSTOTAL_API_KEY: os instaladores não foram verificados no VirusTotal."

# Sets HITS and WHO, or fails when there is no valid result
scan() {
  local file="$1" name url id status="" result="" scanned link
  name="$(basename "$file")"
  link="https://www.virustotal.com/gui/file/$(sha256sum "$file" | cut -d' ' -f1)"
  url="$(vt "$API/files/upload_url" | jq -r .data)" || return 1
  case "$url" in https://*.virustotal.com/*) ;; *) return 1 ;; esac
  pause
  id="$(vt -F "file=@$file" "$url" | jq -r .data.id)" || return 1
  for _ in $(seq 1 "${VT_TRIES:-60}"); do
    pause
    result="$(vt "$API/analyses/$id")" || continue
    status="$(jq -r .data.attributes.status <<< "$result")" || continue
    if [ "$status" = completed ]; then break; fi
  done
  [ "$status" = completed ] || { echo "$name: no result in time, see $link"; return 1; }
  HITS="$(jq -r '.data.attributes.stats | .malicious + .suspicious' <<< "$result")" || return 1
  scanned="$(jq -r '.data.attributes.stats | .malicious + .suspicious + .undetected + .harmless' <<< "$result")" || return 1
  [[ "$HITS" =~ ^[0-9]+$ && "$scanned" =~ ^[0-9]+$ && "$scanned" -gt 0 ]] || return 1
  WHO="$(jq -r '[.data.attributes.results[] | select(.category == "malicious" or .category == "suspicious") | "\(.engine_name): \(.result)"] | join(", ")' <<< "$result")" || return 1
  echo "- $name: [$HITS de $scanned antivírus deram alarme]($link)${WHO:+ ($WHO)}" | tee -a "$GITHUB_STEP_SUMMARY"
}

echo "## VirusTotal" >> "$GITHUB_STEP_SUMMARY"
MISSING=""; ALERTS=""
for f in "$@"; do
  HITS=0; WHO=""
  if scan "$f"; then
    if [ "$HITS" -gt 0 ]; then ALERTS="$ALERTS $(basename "$f") ($WHO)."; fi
  else
    MISSING="$MISSING $(basename "$f")"
  fi
  pause
done

[ -z "$MISSING" ] || soft "Sem resultado do VirusTotal para:$MISSING"
[ -n "$ALERTS" ] || exit 0
if [ "${ACCEPT_ALERTS:-false}" = true ]; then echo "::warning::Alarmes aceites à mão:$ALERTS"; exit 0; fi
soft "O VirusTotal deu alarme:$ALERTS"
