#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
root="$PWD"
dir="$root/test-support/backup-private/runtime-proof"
out="$(mktemp -d "$root/.runtime-proof-smoke.XXXXXX")"
trap 'rm -rf -- "$out"' EXIT
for name in two-phase-gate runtime-proof runtime-proof-observer runtime-proof-route supervisor coordinator-confirm atomic-confirm supervisor-coordinator; do
 args=(--bundle --platform=node --format=cjs --packages=external "--alias:server-only=$dir/server-only.cjs")
 if [[ "$name" == runtime-proof-route ]]; then args+=("--alias:@/lib/db=$dir/fake-runtime-db.ts" "--alias:@/lib=$root/src/lib"); fi
 node_modules/.bin/esbuild "$dir/$name.smoke.ts" "${args[@]}" "--outfile=$out/$name.smoke.cjs"
done
node --test "$out"/*.smoke.cjs
