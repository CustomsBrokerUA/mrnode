#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
./node_modules/.bin/tsc src/lib/customs-completion.ts --outDir "$tmp" --module commonjs \
  --target es2022 --esModuleInterop --skipLibCheck --strict
NODE_PATH="$root/node_modules${NODE_PATH:+:$NODE_PATH}" MRNODE_COMPLETION_PARSER="$tmp/customs-completion.js" \
  node scripts/alias-ledger-prototype/guarded-activation-cli.cjs "$@"
