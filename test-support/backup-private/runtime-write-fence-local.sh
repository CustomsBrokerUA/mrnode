#!/usr/bin/env bash
# Disposable cluster only; never use a provider/database URL or a running cluster.
set -euo pipefail
umask 077
[[ ${MRNODE_SYNTHETIC_HANDOFF:-} == 1 ]] || exit 2
[[ -z ${DATABASE_URL:-}${PGHOST:-}${PGSERVICE:-} ]] || exit 2
repo=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo"
pg=${MRNODE_TEST_POSTGRES_BIN:-/usr/lib/postgresql/16/bin}
port=38534
if timeout 1 bash -c "echo >/dev/tcp/127.0.0.1/$port" 2>/dev/null; then
    printf 'Fixture port occupied; nothing started.\n' >&2; exit 2
fi
root=$(mktemp -d /tmp/mrnode-runtime-fence.XXXXXX)
started=0
cleanup(){ if [[ "$started" == 1 ]]; then "$pg/pg_ctl" -D "$root/pg" -m fast stop >/dev/null 2>&1 || true; fi; rm -rf -- "$root"; }
trap cleanup EXIT
printf 'fixture-local-only\n' >"$root/pw"
"$pg/initdb" -D "$root/pg" -U qaprovision --pwfile="$root/pw" --auth-local=trust --auth-host=scram-sha-256 --no-locale > "$root/init.log"
rm "$root/pw"
openssl req -new -newkey rsa:2048 -x509 -nodes -sha256 -days 1 \
    -subj /CN=localhost -addext subjectAltName=DNS:localhost \
    -keyout "$root/pg/fixture.key" -out "$root/pg/fixture.crt" 2>/dev/null
chmod 600 "$root/pg/fixture.key"
"$pg/pg_ctl" -D "$root/pg" -o "-h 127.0.0.1 -p $port -c unix_socket_directories= -c max_prepared_transactions=0 -c ssl=on -c ssl_cert_file=fixture.crt -c ssl_key_file=fixture.key" -l "$root/server.log" -w start
started=1
env -i PATH="$PATH" HOME="$root" MRNODE_LOCAL_RUNTIME_FENCE_FIXTURE=1 MRNODE_TLS_FIXTURE_CA="$root/pg/fixture.crt" timeout 40 node_modules/.bin/vitest run --no-file-parallelism src/lib/admin-database-backup/postgres-runtime-fence.local.integration.test.ts src/lib/admin-database-backup/runtime-write-fence.local.integration.test.ts src/lib/admin-database-backup/prisma-runtime-tls.local.integration.test.ts
