#!/usr/bin/env bash
# Publishes the four installers as one GitHub release. It is prepared as a draft and only becomes public once
# the four files are there, whole. If anything fails the draft is deleted; other releases are never touched.
# The names matter: Teldra finds its update by them (01_Atual/src/atualizacoes.js).
# Usage: publish-installers.sh <folder>   Environment: GH_TOKEN, KIND (test | release), NAME, TAG, GITHUB_*
set -euo pipefail

DIR="$1"
REPO="repos/$GITHUB_REPOSITORY"
BODY="$(mktemp)"
fail() { echo "::error::$1"; exit 1; }

FILES=("Teldra-Setup-$NAME.exe" "Teldra-Setup-$NAME-light.exe" "teldra_${NAME}_amd64.deb" "teldra-ffmpeg_${NAME}_amd64.deb")
for f in "${FILES[@]}"; do [ -s "$DIR/$f" ] || fail "Missing installer: $f"; done

if [ "$KIND" = test ]; then
  printf '%s\n\n' "**Test version.** It may have defects. For the normal version, use the [latest release](https://github.com/$GITHUB_REPOSITORY/releases/latest)." > "$BODY"
else
  # Release notes written beforehand, if there are any. They can also be edited on GitHub afterwards.
  NOTES=".github/release-notes/$NAME.md"
  if [ -f "$NOTES" ]; then cat "$NOTES" > "$BODY"; echo >> "$BODY"; fi
fi
printf '%s\n' "**Which file?**" \
  "- Windows: \`${FILES[0]}\` includes ffmpeg; \`${FILES[1]}\` updates Teldra and keeps the ffmpeg you already have." \
  "- Linux: \`${FILES[2]}\`, plus \`${FILES[3]}\` for video conversion and casting." \
  "" "**Teldra for Android:** https://github.com/brunoricardobento/teldra-android/releases/latest" >> "$BODY"
[ "$KIND" = test ] && printf '\n%s\n' "Commit $GITHUB_SHA." >> "$BODY"

PRE=false; [ "$KIND" = test ] && PRE=true
ID="$(jq -n --arg tag "$TAG" --arg sha "$GITHUB_SHA" --arg name "Teldra $NAME" --rawfile body "$BODY" --argjson pre "$PRE" \
  '{tag_name: $tag, target_commitish: $sha, name: $name, body: $body, draft: true, prerelease: $pre}' \
  | gh api -X POST "$REPO/releases" --input - --jq .id)"
DONE=false
trap '[ "$DONE" = true ] || gh api -X DELETE "$REPO/releases/$ID" >/dev/null 2>&1 || true' EXIT

for f in "${FILES[@]}"; do
  gh api -X POST "https://uploads.github.com/$REPO/releases/$ID/assets?name=$f" -H 'Content-Type: application/octet-stream' \
    --input "$DIR/$f" --jq '.name + " " + .state'
done
gh api "$REPO/releases/$ID" --jq '.assets[] | [.name, .state, .digest] | @tsv' > "$BODY"
for f in "${FILES[@]}"; do
  grep -qxF "$(printf '%s\tuploaded\tsha256:%s' "$f" "$(sha256sum "$DIR/$f" | cut -d' ' -f1)")" "$BODY" \
    || fail "The file on GitHub is not the one that was built: $f"
done

LATEST=true; [ "$KIND" = test ] && LATEST=false
publish() { gh api -X PATCH "$REPO/releases/$ID" -F draft=false -F prerelease="$PRE" -f make_latest="$LATEST" "$@" --jq .html_url; }
if ! URL="$(publish)"; then
  # GitHub may refuse a tag on a branch whose workflow differs from the main one. The notes of a test
  # already say which commit it is, so its tag can stay on main. A release never falls back.
  [ "$KIND" = test ] || fail "GitHub refused to publish the release."
  URL="$(publish -f target_commitish=main)" || fail "GitHub refused to publish the test version."
fi
DONE=true
printf '%s\n' "## Publicado: Teldra $NAME" "" "[Página da versão]($URL)" >> "$GITHUB_STEP_SUMMARY"
echo "Published: $URL"
