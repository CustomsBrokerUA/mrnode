#!/usr/bin/env bash
# Deliberately no connections, no provider access, and no configured database.
set -euo pipefail
umask 077
[[ ${MRNODE_SYNTHETIC_HANDOFF:-} == 1 ]] || exit 2
[[ -z ${DATABASE_URL:-}${PGHOST:-}${PGSERVICE:-} ]] || exit 2
pg=${MRNODE_TEST_POSTGRES_BIN:-/usr/lib/postgresql/17/bin}
root=$(cd "$(dirname "$0")/../.." && pwd)
w=$(mktemp -d /tmp/mrnode-synthetic-handoff.XXXXXX)
trap 'rm -rf -- "$w"' EXIT
for name in source target control; do "$pg/initdb" -D "$w/$name" -A trust --no-locale > /dev/null; done
run() {
  local name=$1; shift
  {
    for sql in "$@"; do sed '/^[[:space:]]*$/d' "$sql"; printf '\n'; done
  } | "$pg/postgres" --single -j -D "$w/$name" -c shared_memory_type=mmap -c dynamic_shared_memory_type=mmap postgres >"$w/$name.out" 2>&1
  if grep -E 'ERROR:|FATAL:|PANIC:' "$w/$name.out" >&2; then exit 1; fi
}
read_snapshot() {
  printf "SELECT mrnode_synthetic_access.read_frozen_snapshot(%s)::text AS access_result;\n" "$2" > "$w/read.sql"
  run "$1" "$w/read.sql"
  sed -n 's/.*access_result = "\(.*\)"[[:space:]]*(typeid.*/\1/p' "$w/$1.out"
}
cat >"$w/fixture.sql" <<'SQL'
CREATE TABLE public."User" (
 id text PRIMARY KEY, enabled boolean NOT NULL, administrator boolean NOT NULL,
 session_version int NOT NULL CHECK(session_version>=0),
 credential_epoch int NOT NULL CHECK(credential_epoch>=0));
CREATE TABLE public."Company" (id text PRIMARY KEY, active boolean NOT NULL);
CREATE TABLE public."UserCompany" (
 user_id text REFERENCES public."User", company_id text REFERENCES public."Company",
 role text NOT NULL CHECK(role IN ('OWNER','MEMBER','VIEWER')), active boolean NOT NULL,
 PRIMARY KEY(user_id,company_id));
CREATE TABLE public."GoogleIdentity"(id int);
CREATE TABLE public."CompanyInvitation"(id int);
CREATE TABLE public."PasswordReset"(id int);
CREATE TABLE public."RegistrationChallenge"(id int);
CREATE TABLE public."RegistrationMailBudget"(id int);
CREATE TABLE public."OperationLock"(id int);
INSERT INTO public."User" VALUES ('qa-owner',true,true,1,1),('qa-revoked',true,false,1,1);
INSERT INTO public."Company" VALUES ('qa-company',true);
INSERT INTO public."UserCompany" VALUES ('qa-owner','qa-company','OWNER',true),('qa-revoked','qa-company','MEMBER',true);
SQL
for db in source target; do
  run "$db" "$w/fixture.sql" "$root/ops/recovery-fence/001_access_write_fence.sql" "$root/test-support/backup-private/synthetic-frozen-snapshot.sql"
done
cat >"$w/source-change.sql" <<'SQL'
UPDATE public."User" SET enabled=false,session_version=2,credential_epoch=2 WHERE id='qa-revoked';
SELECT mrnode_source_guard.freeze_access(1);
SQL
cat >"$w/target-freeze.sql" <<'SQL'
SELECT mrnode_source_guard.freeze_access(0);
SQL
run source "$w/source-change.sql"
run target "$w/target-freeze.sql"
read_snapshot source 1 > "$w/source.json"
read_snapshot target 0 > "$w/target.json"
node --input-type=module - "$w/source.json" "$w/target.json" <<'JS'
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const [source,target]=process.argv.slice(2).map(file=>JSON.parse(readFileSync(file,'utf8')));
assert.equal(source.grants.length,1);
assert.equal(target.grants.length,2);
assert.equal(source.accounts.find(a=>a.subject==='qa-revoked').enabled,false);
assert.equal(target.accounts.find(a=>a.subject==='qa-revoked').enabled,true);
JS
cat >"$w/control-seed.sql" <<'SQL'
INSERT INTO mrnode_control.registry (installation_id,revision,catalog)
VALUES ('00000000-0000-4000-8000-000000000001',8,'{"activeDatabaseId":"source","entries":[{"id":"target","state":"restored"}]}');
DO $$
BEGIN
 IF NOT mrnode_control.set_recovery_handoff('00000000-0000-4000-8000-000000000001','source','target',8,1,true)
 THEN RAISE EXCEPTION 'Could not register the exact source freeze'; END IF;
END $$;
SQL
run control "$root/ops/database-control/001_registry.sql" "$root/ops/database-control/004_recovery_authority.sql" "$root/ops/database-control/005_recovery_handoff.sql" "$w/control-seed.sql"
# Prove direct reads at the wrong epoch do not disclose a snapshot.
printf 'SELECT mrnode_synthetic_access.read_frozen_snapshot(0) IS NULL AS safe_result;\n' > "$w/stale.sql"
run source "$w/stale.sql"
grep -q 'safe_result = "t"' "$w/source.out"
# Simulate independently approved reconciliation on the isolated, non-serving
# target, never on the source. Freeze target again and compare another snapshot.
cat >"$w/reconcile.sql" <<'SQL'
SELECT mrnode_source_guard.resume_access(0);
UPDATE public."User" SET enabled=false,session_version=2,credential_epoch=2 WHERE id='qa-revoked';
SELECT mrnode_source_guard.freeze_access(2);
SQL
run target "$w/reconcile.sql"
read_snapshot target 2 > "$w/reconciled.json"
cmp "$w/source.json" "$w/reconciled.json"
# Exercise the application's state machine with the independently reconciled
# fixture. These are simulated deployment observations, not provider operations.
node --disable-warning=ExperimentalWarning --experimental-strip-types --input-type=module - "$root" <<'JS'
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {advanceSwitch}=await import(pathToFileURL(process.argv[2]+'/src/lib/admin-database-backup/switch-state.ts'));
const initial={phase:'freeze',originalId:'source',targetId:'target',revision:8,activeId:'source',expectedWorkerCount:1};
const moved=(s,type,observedDatabaseId,workerCount)=>{
 const next=advanceSwitch(s,{revision:s.revision,type,observedDatabaseId,workerCount});
 assert.ok(next);
 return next;
};
assert.equal(advanceSwitch(initial,{revision:8,type:'writes-frozen',observedDatabaseId:'source',workerCount:1}),null);
const frozen=moved(initial,'writes-frozen','source',0);
assert.equal(advanceSwitch(frozen,{revision:8,type:'deployment-started'}),null);
const pending=moved(frozen,'deployment-started');
assert.equal(advanceSwitch(pending,{revision:pending.revision,type:'healthy',observedDatabaseId:'source',workerCount:0}),null);
const opened=moved(pending,'healthy','target',0);
const done=moved(opened,'writes-enabled','target',1);
assert.equal(done.phase,'done');
assert.equal(done.activeId,'target');
const rollback=moved(moved(moved(pending,'failure'),'deployment-started'),'healthy','source',0);
const returned=moved(rollback,'writes-enabled','source',1);
assert.equal(returned.phase,'rolled-back');
assert.equal(returned.activeId,'source');
assert.equal(moved(opened,'failure').phase,'needs-recovery');
JS
# Fixture state stays incomplete: this rehearsal does not claim coverage of
# credentials, all workers, or restore/health evidence for production.
node --input-type=module - "$w/source.json" > "$w/record.sql" <<'JS'
import {readFileSync} from 'node:fs';
const snapshot=JSON.stringify(JSON.parse(readFileSync(process.argv[2],'utf8')));
if(snapshot.includes('$qa$')) throw new Error('Invalid fixture snapshot');
console.log(`INSERT INTO mrnode_control.recovery_authority
 (installation_id,access_epoch,complete,coverage_mask,snapshot)
 SELECT installation_id, source_epoch::int, false, 0, $qa$${snapshot}$qa$::jsonb
 FROM mrnode_control.recovery_handoff WHERE active AND source_epoch=1;`);
console.log(`DO $$ BEGIN IF NOT EXISTS (
 SELECT FROM mrnode_control.recovery_authority WHERE NOT complete AND snapshot->'grants'->0->>'subject'='qa-owner'
 ) THEN RAISE EXCEPTION 'Expected incomplete operator evidence'; END IF; END $$;`);
JS
run control "$w/record.sql"
cat >"$w/invalidate.sql" <<'SQL'
DO $$BEGIN
 IF NOT mrnode_control.set_recovery_handoff('00000000-0000-4000-8000-000000000001','source','target',8,1,false)
    THEN RAISE EXCEPTION 'Control invalidation was rejected'; END IF;
 IF EXISTS (SELECT 1 FROM mrnode_control.recovery_handoff WHERE active) THEN
    RAISE EXCEPTION 'Cannot safely resume source'; END IF;
END$$;
SQL
run control "$w/invalidate.sql"
printf 'SELECT mrnode_source_guard.resume_access(1);\n' > "$w/resume.sql"
run source "$w/resume.sql"
printf 'SELECT mrnode_synthetic_access.read_frozen_snapshot(1) IS NULL AS safe_result;\n' > "$w/stale.sql"
run source "$w/stale.sql"
grep -q 'safe_result = "t"' "$w/source.out"
echo 'PASS: three isolated fixtures; stale access rejected, target reconciled, source resumed only after control invalidation'
