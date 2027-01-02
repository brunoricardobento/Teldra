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

link() { echo "https://www.virustotal.com/gui/file/$(sha256sum "$1" | cut -d' ' -f1)"; }

# Prints the id of the analysis
send() {
  local url id
  url="$(vt "$API/files/upload_url" | jq -r .data)" || return 1
  case "$url" in https://*.virustotal.com/*) ;; *) return 1 ;; esac
  pause
  id="$(vt -F "file=@$1" "$url" | jq -r '.data.id // empty')" || return 1
  [ -n "$id" ] && echo "$id"
}

# Sets HITS and WHO from a finished analysis, or fails when it holds no valid result
read_result() {
  local file="$1" result="$2" scanned
  HITS="$(jq -r '.data.attributes.stats | .malicious + .suspicious' <<< "$result")" || return 1
  scanned="$(jq -r '.data.attributes.stats | .malicious + .suspicious + .undetected + .harmless' <<< "$result")" || return 1
  [[ "$HITS" =~ ^[0-9]+$ && "$scanned" =~ ^[0-9]+$ && "$scanned" -gt 0 ]] || return 1
  WHO="$(jq -r '[.data.attributes.results[] | select(.category == "malicious" or .category == "suspicious") | "\(.engine_name): \(.result)"] | join(", ")' <<< "$result")" || return 1
  echo "- $(basename "$file"): [$HITS de $scanned antivírus deram alarme]($(link "$file"))${WHO:+ ($WHO)}" | tee -a "$GITHUB_STEP_SUMMARY"
}

echo "## VirusTotal" >> "$GITHUB_STEP_SUMMARY"
MISSING=""; ALERTS=""
# All are sent first, so that they are analysed at the same time
declare -A WAITING=()
for f in "$@"; do
  if id="$(send "$f")"; then WAITING[$f]="$id"; echo "$(date -u +%T) sent $(basename "$f")"
  else MISSING="$MISSING $(basename "$f")"; fi
  pause
done

END=$(( SECONDS + ${VT_LIMIT:-3000} ))
while [ "${#WAITING[@]}" -gt 0 ] && [ "$SECONDS" -lt "$END" ]; do
  for f in "${!WAITING[@]}"; do
    pause
    result="$(vt "$API/analyses/${WAITING[$f]}")" || continue
    [ "$(jq -r .data.attributes.status <<< "$result" || true)" = completed ] || continue
    unset "WAITING[$f]"
    echo "$(date -u +%T) finished $(basename "$f")"
    HITS=0; WHO=""
    if ! read_result "$f" "$result"; then MISSING="$MISSING $(basename "$f")"
    elif [ "$HITS" -gt 0 ]; then ALERTS="$ALERTS $(basename "$f") ($WHO)."; fi
  done
done
for f in "${!WAITING[@]}"; do
  echo "$(basename "$f"): no result in time, see $(link "$f")"
  MISSING="$MISSING $(basename "$f")"
done

[ -z "$MISSING" ] || soft "Sem resultado do VirusTotal para:$MISSING"
[ -n "$ALERTS" ] || exit 0
if [ "${ACCEPT_ALERTS:-false}" = true ]; then echo "::warning::Alarmes aceites à mão:$ALERTS"; exit 0; fi
soft "O VirusTotal deu alarme:$ALERTS"
