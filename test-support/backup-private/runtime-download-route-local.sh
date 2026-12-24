#!/usr/bin/env bash
# Real TLS/pg_dump/age and owner-route tests, THREE disposable PostgreSQL
# clusters and a loopback HTTPS proof operator. No external or existing DB.
set -euo pipefail
umask 077
[[ ${MRNODE_SYNTHETIC_HANDOFF:-} == 1 ]] || exit 2
[[ -z ${DATABASE_URL:-}${PGHOST:-}${PGSERVICE:-} ]] || exit 2
repo=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo"
pg=${MRNODE_TEST_POSTGRES_BIN:-/usr/lib/postgresql/16/bin}
for path in /usr/bin/pg_dump /usr/bin/pg_restore /usr/bin/age /usr/bin/age-keygen; do
    [[ -x "$path" ]] || { printf 'Required fixture binary not present: %s\n' "$path" >&2; exit 2; }
done
for port in 38543 38544 38545 38546 38547; do
    if timeout 1 bash -c "echo >/dev/tcp/127.0.0.1/$port" 2>/dev/null; then exit 2; fi
done
root=$(mktemp -d /tmp/mrnode-download-route.XXXXXX)
started=''
cleanup(){ for inst in $started; do "$pg/pg_ctl" -D "$root/$inst" -m fast stop >/dev/null 2>&1 || true; done; rm -rf -- "$root"; }
trap cleanup EXIT
printf 'fixture-local-only\n' > "$root/pw"
openssl req -new -newkey rsa:2048 -x509 -nodes -sha256 -days 1 \
    -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1 \
    -keyout "$root/fixture.key" -out "$root/fixture.crt" 2>/dev/null
for inst in source control target; do
    "$pg/initdb" -D "$root/$inst" -U qaprovision --pwfile="$root/pw" --auth-local=trust --auth-host=scram-sha-256 --no-locale > "$root/$inst-init.log"
    cp "$root/fixture.crt" "$root/$inst/fixture.crt"
    cp "$root/fixture.key" "$root/$inst/fixture.key"; chmod 600 "$root/$inst/fixture.key"
done
rm "$root/pw"
run(){ inst=$1; shift; { cat; printf '\n'; } | "$pg/postgres" --single -j -D "$root/$inst" "$1" >"$root/$inst-sql.log" 2>&1; ! grep -Ei '(ERROR|FATAL|PANIC):' "$root/$inst-sql.log"; }
printf 'CREATE DATABASE qa_application;\n' | run source postgres
printf 'CREATE DATABASE qa_control;\n' | run control postgres
run source qa_application <<'SQL'
CREATE ROLE qa_download_app LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_download_reader LOGIN PASSWORD 'fixture-local-only';
GRANT USAGE ON SCHEMA public TO qa_download_app,qa_download_reader;
SQL
sed '/^[[:space:]]*$/d' ops/database-control/001_registry.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/002_reauth_window.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/008_restore_upload_tickets.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/009_restore_requests.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/010_restore_status.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/019_restore_abandonment.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/020_ordinary_rollback_approval.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/004_recovery_authority.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/011_switch_preflight.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/015_switch_access_artifact.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/014_owner_recovery_challenges.sql | run control qa_control
run control qa_control <<'SQL'
CREATE ROLE qa_download_control_read LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_download_control_lease LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_download_control_reauth LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_upload_control_stage LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_restore_request LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_restore_request_app LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_switch_admission LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_offline_owner LOGIN PASSWORD 'fixture-local-only';
GRANT USAGE ON SCHEMA mrnode_control TO qa_offline_owner;
GRANT SELECT ON mrnode_control.registry,mrnode_control.owner_recovery_identity,mrnode_control.owner_recovery_challenge TO qa_offline_owner;
GRANT UPDATE(revision) ON mrnode_control.registry TO qa_offline_owner;
GRANT INSERT ON mrnode_control.owner_recovery_challenge TO qa_offline_owner;
GRANT UPDATE(consumed_at) ON mrnode_control.owner_recovery_challenge TO qa_offline_owner;
GRANT USAGE ON SCHEMA mrnode_control TO qa_download_control_read,qa_download_control_lease,qa_download_control_reauth;
GRANT SELECT ON mrnode_control.registry TO qa_download_control_read,qa_download_control_lease;
GRANT UPDATE(revision) ON mrnode_control.registry TO qa_download_control_lease;
GRANT SELECT,INSERT,UPDATE ON mrnode_control.reauth_window TO qa_download_control_reauth;
GRANT USAGE ON SCHEMA mrnode_control TO qa_upload_control_stage;
GRANT SELECT ON mrnode_control.registry TO qa_upload_control_stage;
GRANT UPDATE(revision) ON mrnode_control.registry TO qa_upload_control_stage;
GRANT SELECT ON mrnode_control.restore_upload_ticket,mrnode_control.restore_pending_status TO qa_download_control_read;
GRANT SELECT,INSERT ON mrnode_control.restore_upload_ticket TO qa_upload_control_stage;
GRANT UPDATE(claimed_at,verified_at,ciphertext_sha256,archive_bytes) ON mrnode_control.restore_upload_ticket TO qa_upload_control_stage;
GRANT USAGE ON SCHEMA mrnode_control TO qa_restore_request,qa_restore_request_app;
GRANT SELECT ON mrnode_control.registry,mrnode_control.restore_upload_ticket,mrnode_control.restore_request TO qa_restore_request_app;
GRANT UPDATE(revision) ON mrnode_control.registry TO qa_restore_request_app;
GRANT INSERT ON mrnode_control.restore_request TO qa_restore_request_app;
GRANT SELECT ON mrnode_control.registry,mrnode_control.restore_upload_ticket TO qa_restore_request;
GRANT UPDATE(revision,catalog) ON mrnode_control.registry TO qa_restore_request;
GRANT SELECT ON mrnode_control.recovery_authority TO qa_restore_request;
GRANT SELECT,INSERT ON mrnode_control.restore_request TO qa_restore_request;
GRANT UPDATE(provision_started_at,target_resource,target_database,plan_expires_at,plan_issued_at,completed_at,candidate_revision,verification_epoch,verified_at,candidate_snapshot) ON mrnode_control.restore_request TO qa_restore_request;
GRANT USAGE ON SCHEMA mrnode_control TO qa_switch_admission;
GRANT SELECT ON mrnode_control.registry,mrnode_control.restore_request,mrnode_control.recovery_authority,mrnode_control.switch_preflight,mrnode_control.switch_access_artifact TO qa_switch_admission;
GRANT UPDATE(revision,catalog,operation_id,operation) ON mrnode_control.registry TO qa_switch_admission;
GRANT INSERT ON mrnode_control.switch_audit TO qa_switch_admission;
INSERT INTO mrnode_control.registry(installation_id,revision,catalog) VALUES ('1ff4eff6-e926-46c8-a967-5f6901de50b9',2,'{"revision":2,"activeDatabaseId":"source","entries":[{"id":"source","label":"Fictional source","revision":2,"state":"active","managed":true,"retentionHold":false}]}');
SQL
for spec in source:38543 control:38544 target:38546; do
    inst=${spec%:*};port=${spec#*:}
    "$pg/pg_ctl" -D "$root/$inst" -o "-h 127.0.0.1 -p $port -c unix_socket_directories= -c ssl=on -c ssl_cert_file=fixture.crt -c ssl_key_file=fixture.key" -l "$root/$inst-server.log" -w start
    started="$inst $started"
done
# Build the full actual MRNode schema from its checked-in migrations, not a
# hand-written approximation. All credentials are fixture-only.
env -i PATH="$PATH" HOME="$root" DATABASE_URL="postgresql://qaprovision:fixture-local-only@localhost:38543/qa_application?sslmode=require&sslaccept=strict&sslcert=$root/fixture.crt" \
    node_modules/.bin/prisma migrate deploy >"$root/migrations.log"
env -i PATH="$PATH" HOME="$root" PGHOST=localhost PGPORT=38543 PGDATABASE=qa_application PGUSER=qaprovision PGPASSWORD=fixture-local-only \
    PGSSLMODE=verify-full PGSSLROOTCERT="$root/fixture.crt" /usr/bin/psql -X -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE TABLE fictional_records (id int PRIMARY KEY,note text);
INSERT INTO fictional_records VALUES(1,'fictional-secret-marker');
GRANT SELECT ON "User" TO qa_download_app;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO qa_download_reader;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO qa_download_reader;
SQL
env -i PATH="$PATH" HOME="$root" NODE_EXTRA_CA_CERTS="$root/fixture.crt" MRNODE_ROUTE_FIXTURE_ROOT="$root" \
    MRNODE_RUNTIME_DOWNLOAD_ROUTE_FIXTURE=1 \
    DATABASE_URL="postgresql://qa_download_app:fixture-local-only@localhost:38543/qa_application?sslmode=require&sslaccept=strict&sslcert=$root/fixture.crt" \
    timeout 85 node_modules/.bin/vitest run src/lib/admin-database-backup/runtime-download-route.local.integration.test.ts
