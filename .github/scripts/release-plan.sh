#!/usr/bin/env bash
# Decides what this run builds, and writes it to GITHUB_OUTPUT: kind, name, tag.
# Everything that can be refused is refused here, before the long build.
# Input (environment): KIND (test | release | build), VERSION, HAS_VT, GITHUB_REF, GITHUB_REPOSITORY.
set -euo pipefail

LATEST="${LATEST_FILE:-}"   # only for trying this script without GitHub
fail() { echo "::error::$1"; exit 1; }

NAME="$(jq -r .version 01_Atual/package.json)"
TAG=""
if [ "$KIND" != build ]; then
  VERSION="$(printf '%s' "$VERSION" | tr -d '[:space:]')"
  VERSION="${VERSION#v}"
  [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Versão inválida. Escreve só números, por exemplo 3.18.0."

  if [ -n "$LATEST" ]; then TAGS="$(cat "$LATEST")"; else
    # Published releases and plain tags: a version that exists is never published again
    RELEASES="$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" --jq '.[] | select(.draft | not) | .tag_name')"
    TAGS="$(gh api --paginate "repos/$GITHUB_REPOSITORY/tags?per_page=100" --jq '.[].name')"
    TAGS="$RELEASES"$'\n'"$TAGS"
  fi
  TOP="$(printf '%s\n' "$TAGS" | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1 || true)"
  if [ -n "$TOP" ]; then
    [ "v$VERSION" != "$TOP" ] && [ "$(printf '%s\n%s\n' "$TOP" "v$VERSION" | sort -V | tail -n 1)" = "v$VERSION" ] \
      || fail "A versão $VERSION tem de ser maior do que a última publicada (${TOP#v})."
  fi

  if [ "$KIND" = release ]; then
    [ "$GITHUB_REF" = refs/heads/main ] || fail "A publicação normal só sai do main. Escolhe o main em «Use workflow from»."
    [ "$HAS_VT" = true ] || fail "Falta o segredo VIRUSTOTAL_API_KEY, obrigatório na publicação normal."
    NAME="$VERSION"
  else
    LAST="$(printf '%s\n' "$TAGS" | sed -n "s/^v${VERSION//./\\.}-beta\([0-9][0-9]*\)$/\1/p" | sort -n | tail -n 1)"
    NAME="$VERSION-beta$(( ${LAST:-0} + 1 ))"
  fi
  TAG="v$NAME"
fi

{ echo "kind=$KIND"; echo "name=$NAME"; echo "tag=$TAG"; } >> "$GITHUB_OUTPUT"
echo "Teldra $NAME, kind $KIND${TAG:+, tag $TAG}"
