#!/usr/bin/env bash
# Standalone local PostgreSQL opt-in, never reuses an existing database.
set -euo pipefail
umask 077
[[ ${MRNODE_SYNTHETIC_HANDOFF:-} == 1 ]] || exit 2
[[ -z ${DATABASE_URL:-}${PGHOST:-}${PGSERVICE:-} ]] || exit 2
repo=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo"
pg=${MRNODE_TEST_POSTGRES_BIN:-/usr/lib/postgresql/16/bin}
for port in 38531 38532 38533 38535; do
    if timeout 1 bash -c "echo >/dev/tcp/127.0.0.1/$port" 2>/dev/null; then
        printf 'Synthetic test port %s already occupied; nothing started.\n' "$port" >&2
        exit 2
    fi
done
root=$(mktemp -d /tmp/mrnode-lease-db.XXXXXX)
started=''
cleanup(){ for inst in $started; do "$pg/pg_ctl" -D "$root/$inst" -m fast stop >/dev/null 2>&1 || true; done; rm -rf -- "$root"; }
trap cleanup EXIT
printf 'fixture-local-only\n' >"$root/pw"
for inst in control source other backup; do
  "$pg/initdb" -D "$root/$inst" -U qaprovision --pwfile="$root/pw" --auth-local=trust --auth-host=scram-sha-256 --no-locale >"$root/$inst-init.log"
done
rm "$root/pw"
run(){ inst=$1; shift; { cat; printf "\n"; } | "$pg/postgres" --single -j -D "$root/$inst" "$1" >"$root/$inst-sql.log" 2>&1; ! grep -Ei '(ERROR|FATAL|PANIC):' "$root/$inst-sql.log"; }
printf 'CREATE DATABASE qa_control;\n' | run control postgres
for inst in source other; do
  printf "CREATE DATABASE qa_physical;\n\nCREATE ROLE qa_identity LOGIN PASSWORD 'fixture-local-only';\n" | run "$inst" postgres
  printf 'GRANT EXECUTE ON FUNCTION pg_control_system() TO qa_identity;\n' | run "$inst" qa_physical
done
sed '/^[[:space:]]*$/d' ops/database-control/001_registry.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/006_switch_step_claims.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/007_runtime_launch_claims.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/012_runtime_traffic_claims.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/008_restore_upload_tickets.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/009_restore_requests.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/010_restore_status.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/019_restore_abandonment.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/020_ordinary_rollback_approval.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/003_permanent_promotion_audit.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/004_recovery_authority.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/011_switch_preflight.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/015_switch_access_artifact.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/016_runtime_bootstrap.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/013_database_deletion.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/014_owner_recovery_challenges.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/017_emergency_reapproval.sql | run control qa_control
sed '/^[[:space:]]*$/d' ops/database-control/018_emergency_release.sql | run control qa_control
run control qa_control <<'SQL'
CREATE ROLE qa_download LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_reader LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_switch LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_upload LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_restore_request LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_restore_abandon LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_rollback_approver LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_emergency_operator LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_emergency_reapproval LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_emergency_release LOGIN PASSWORD 'fixture-local-only';
CREATE ROLE qa_offline_owner LOGIN PASSWORD 'fixture-local-only';
GRANT USAGE ON SCHEMA mrnode_control TO qa_emergency_operator;
GRANT SELECT ON mrnode_control.registry,mrnode_control.owner_recovery_identity,mrnode_control.owner_recovery_challenge,mrnode_control.restore_request TO qa_emergency_operator;
GRANT UPDATE(revision) ON mrnode_control.registry TO qa_emergency_operator;
GRANT UPDATE(emergency_claim_id,emergency_challenge_id,emergency_started_at,emergency_verified_at,emergency_evidence) ON mrnode_control.restore_request TO qa_emergency_operator;
GRANT USAGE ON SCHEMA mrnode_control TO qa_emergency_reapproval;
GRANT SELECT ON mrnode_control.registry,mrnode_control.owner_recovery_identity,mrnode_control.restore_request,mrnode_control.emergency_reapproval,mrnode_control.emergency_release TO qa_emergency_reapproval;
GRANT UPDATE(revision) ON mrnode_control.registry TO qa_emergency_reapproval;
GRANT INSERT ON mrnode_control.emergency_reapproval TO qa_emergency_reapproval;
GRANT UPDATE(verified_at,target_evidence_digest) ON mrnode_control.emergency_reapproval TO qa_emergency_reapproval;
GRANT USAGE ON SCHEMA mrnode_control TO qa_emergency_release;
GRANT SELECT ON mrnode_control.registry,mrnode_control.owner_recovery_identity,mrnode_control.restore_request,mrnode_control.emergency_reapproval,mrnode_control.emergency_release TO qa_emergency_release;
GRANT UPDATE(revision) ON mrnode_control.registry TO qa_emergency_release;
GRANT INSERT ON mrnode_control.emergency_release TO qa_emergency_release;
GRANT USAGE ON SCHEMA mrnode_control TO qa_offline_owner;
GRANT SELECT ON mrnode_control.registry,mrnode_control.owner_recovery_identity,mrnode_control.owner_recovery_challenge TO qa_offline_owner;
GRANT UPDATE(revision) ON mrnode_control.registry TO qa_offline_owner;
GRANT INSERT ON mrnode_control.owner_recovery_challenge TO qa_offline_owner;
GRANT UPDATE(consumed_at) ON mrnode_control.owner_recovery_challenge TO qa_offline_owner;
GRANT USAGE ON SCHEMA mrnode_control TO qa_download,qa_reader,qa_switch;
GRANT SELECT ON mrnode_control.registry TO qa_download,qa_reader,qa_switch;
GRANT SELECT ON mrnode_control.ordinary_rollback_approval TO qa_switch;
GRANT USAGE ON SCHEMA mrnode_control TO qa_rollback_approver;
GRANT SELECT ON mrnode_control.registry,mrnode_control.switch_step_claim TO qa_rollback_approver;
GRANT UPDATE(revision) ON mrnode_control.registry TO qa_rollback_approver;
GRANT INSERT ON mrnode_control.ordinary_rollback_approval TO qa_rollback_approver;
GRANT SELECT ON mrnode_control.restore_request,mrnode_control.recovery_authority,mrnode_control.switch_preflight,mrnode_control.switch_access_artifact,mrnode_control.database_deletion_observation TO qa_switch;
GRANT SELECT,INSERT ON mrnode_control.database_deletion_claim TO qa_switch;
GRANT UPDATE(started_at,completed_at) ON mrnode_control.database_deletion_claim TO qa_switch;
GRANT UPDATE (revision) ON mrnode_control.registry TO qa_download;
GRANT UPDATE (revision,catalog,operation_id,operation) ON mrnode_control.registry TO qa_switch;
GRANT INSERT ON mrnode_control.switch_audit,mrnode_control.permanent_promotion_audit TO qa_switch;
GRANT SELECT ON mrnode_control.recovery_observation TO qa_switch;
GRANT SELECT ON mrnode_control.emergency_release,mrnode_control.emergency_release_open_observation,mrnode_control.emergency_reapproval,mrnode_control.owner_recovery_identity TO qa_switch;
GRANT UPDATE(started_at,completed_at) ON mrnode_control.emergency_release TO qa_switch;
GRANT UPDATE(emergency_promoted_at) ON mrnode_control.restore_request TO qa_switch;
GRANT UPDATE(complete,coverage_mask,coverage_version) ON mrnode_control.recovery_authority TO qa_switch;
GRANT SELECT ON mrnode_control.emergency_release_open_observation,mrnode_control.switch_step_claim TO qa_emergency_release;
GRANT INSERT ON mrnode_control.emergency_release_open_observation TO qa_emergency_release;
GRANT UPDATE(provider_receipt_digest,checked_at) ON mrnode_control.emergency_release_open_observation TO qa_emergency_release;

GRANT SELECT,INSERT ON mrnode_control.switch_step_claim TO qa_switch;
GRANT UPDATE(completed_at,deployment_id) ON mrnode_control.switch_step_claim TO qa_switch;
GRANT SELECT,INSERT ON mrnode_control.runtime_launch_claim,mrnode_control.runtime_traffic_claim,mrnode_control.runtime_bootstrap TO qa_switch;
GRANT UPDATE(deployment_id,instance_id,nonce,bound_at) ON mrnode_control.runtime_bootstrap TO qa_switch;
GRANT USAGE ON SCHEMA mrnode_control TO qa_upload;
GRANT SELECT ON mrnode_control.registry TO qa_upload;
GRANT UPDATE(revision) ON mrnode_control.registry TO qa_upload;
GRANT SELECT,INSERT ON mrnode_control.restore_upload_ticket TO qa_upload;
GRANT UPDATE(claimed_at,verified_at,ciphertext_sha256,archive_bytes) ON mrnode_control.restore_upload_ticket TO qa_upload;
GRANT USAGE ON SCHEMA mrnode_control TO qa_restore_request,qa_restore_abandon;
GRANT SELECT ON mrnode_control.registry,mrnode_control.restore_request TO qa_restore_abandon;
GRANT UPDATE(revision) ON mrnode_control.registry TO qa_restore_abandon;
GRANT UPDATE(abandoned_at,abandoned_by,abandonment_session_version,abandonment_kind,abandonment_reason,abandonment_observation_id,abandonment_checked_at,abandonment_digest,abandonment_target_resource) ON mrnode_control.restore_request TO qa_restore_abandon;
GRANT SELECT ON mrnode_control.registry,mrnode_control.restore_upload_ticket TO qa_restore_request;
GRANT UPDATE(revision,catalog) ON mrnode_control.registry TO qa_restore_request;
GRANT SELECT ON mrnode_control.recovery_authority TO qa_restore_request;
GRANT SELECT,INSERT ON mrnode_control.restore_request TO qa_restore_request;
GRANT UPDATE(provision_started_at,target_resource,target_database,plan_expires_at,plan_issued_at,completed_at,candidate_revision,verification_epoch,verified_at,candidate_snapshot) ON mrnode_control.restore_request TO qa_restore_request;
INSERT INTO mrnode_control.registry(installation_id,revision,catalog) VALUES ('1ff4eff6-e926-46c8-a967-5f6901de50b9',4,'{"revision":4,"activeDatabaseId":"source","entries":[{"id":"source","label":"Synthetic source","revision":4,"state":"active","managed":true,"retentionHold":false},{"id":"restored","label":"Synthetic target","revision":4,"state":"restored","managed":true,"retentionHold":false}]}');
SQL
for spec in control:38531 source:38532 other:38533 backup:38535; do
    inst=${spec%:*}; port=${spec#*:}
    "$pg/pg_ctl" -D "$root/$inst" -o "-h 127.0.0.1 -p $port -c unix_socket_directories=" -l "$root/$inst-server.log" -w start
    started="$inst $started"
done
# Run each lease fixture serially: each opens independent Prisma engines and PG sessions.
# Do not suppress worker errors or skip the required archive roundtrip.
env -i PATH="$PATH" HOME="$root" MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE=1 MRNODE_TEST_PG_DUMP="$pg/pg_dump" MRNODE_TEST_PG_RESTORE="$pg/pg_restore" MRNODE_REQUIRE_PG_ARCHIVE_TEST="${MRNODE_REQUIRE_PG_ARCHIVE_TEST:-0}" MRNODE_EMERGENCY_NEXT_APP_DIR="${MRNODE_EMERGENCY_NEXT_APP_DIR:-}" timeout 100 node_modules/.bin/vitest run --maxWorkers=1 src/lib/admin-database-backup/download-lease.local.integration.test.ts src/lib/admin-database-backup/switch-operator.local.integration.test.ts src/lib/admin-database-backup/restore-upload-ticket.local.integration.test.ts src/lib/admin-database-backup/restore-abandonment.local.integration.test.ts src/lib/admin-database-backup/switch-admission.local.integration.test.ts src/lib/admin-database-backup/database-delete.local.integration.test.ts src/lib/admin-database-backup/offline-owner-recovery.local.integration.test.ts src/lib/admin-database-backup/runtime-bootstrap.local.integration.test.ts src/lib/admin-database-backup/runtime-rollback.local.integration.test.ts src/lib/admin-database-backup/emergency-quarantine.local.integration.test.ts src/lib/admin-database-backup/emergency-role-open.local.integration.test.ts
