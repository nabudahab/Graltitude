#!/bin/sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
project=${ENCIRCLE_PROJECT:-"$root/../Encircle"}
mkdir -p "$root/dist/shared-assets"
VITE_PUBLIC_SEASON=true npm --prefix "$project" run build -- --base=/encircle/ --outDir "$root/dist/shared-assets/encircle" --emptyOutDir
