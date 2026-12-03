#!/bin/sh
# Envoie la version courante à addons.mozilla.org (listée). Clés : ~/.config/web-ext/amo.env, jamais dans le dépôt.
set -eu
cd "$(dirname "$0")/.."
keys="${AMO_ENV:-$HOME/.config/web-ext/amo.env}"
[ -r "$keys" ] || { echo "Clés absentes : $keys (voir store/README.md)" >&2; exit 1; }
set -a
. "$keys"
set +a
npm test
npm run build
version=$(node -p 'require("./manifest.json").version')
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
unzip -q "dist/wikimastered-extension-$version-firefox.zip" -d "$dir"
# --approval-timeout 0 : ne pas attendre l'examen de Mozilla.
npx --yes web-ext sign --source-dir "$dir" --artifacts-dir dist --channel listed \
  --amo-metadata "$PWD/store/amo.json" --approval-timeout 0
