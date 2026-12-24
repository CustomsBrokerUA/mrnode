#!/usr/bin/env bash
# Opt-in actual prebuilt MRNode, disposable loopback PostgreSQL ONLY.
# Does not build, install, deploy or reuse any existing database.
set -euo pipefail
umask 077
[[ ${MRNODE_SYNTHETIC_HANDOFF:-} == 1 ]] || exit 2
[[ -z ${DATABASE_URL:-}${PGHOST:-}${PGSERVICE:-} ]] || exit 2
repo=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo"
[[ -f .next/BUILD_ID ]] || { echo 'A separately verified local build is required.' >&2; exit 2; }
pg=${MRNODE_TEST_POSTGRES_BIN:-/usr/lib/postgresql/16/bin}
for port in 38537 38538 38539; do
    if timeout 1 bash -c "echo >/dev/tcp/127.0.0.1/$port" 2>/dev/null; then
        printf 'Local fixture port %s occupied; nothing started.\n' "$port" >&2; exit 2
    fi
done
root=$(mktemp -d /tmp/mrnode-full-smoke.XXXXXX)
started=0
cleanup(){ if [[ "$started" == 1 ]]; then "$pg/pg_ctl" -D "$root/pg" -m fast stop >/dev/null 2>&1 || true; fi; rm -rf -- "$root"; }
trap cleanup EXIT
printf 'fixture-local-only\n' > "$root/pw"
"$pg/initdb" -D "$root/pg" -U qaprovision --pwfile="$root/pw" --auth-local=trust --auth-host=scram-sha-256 --no-locale > "$root/init.log"
rm "$root/pw"
printf "CREATE DATABASE mrnode_synthetic;\n\nCREATE ROLE qa_real_runtime LOGIN PASSWORD 'fixture-local-only';\n\n" |
    "$pg/postgres" --single -j -D "$root/pg" postgres > "$root/sql.log" 2>&1
! grep -Ei '(ERROR|FATAL|PANIC):' "$root/sql.log"
"$pg/pg_ctl" -D "$root/pg" -o "-h 127.0.0.1 -p 38537 -c unix_socket_directories=" -l "$root/server.log" -w start
started=1
url=postgresql://qaprovision:fixture-local-only@127.0.0.1:38537/mrnode_synthetic?sslmode=disable
env -i PATH="$PATH" HOME="$root" DATABASE_URL="$url" node_modules/.bin/prisma migrate deploy > "$root/migrations.log"
env -i PATH="$PATH" HOME="$root" DATABASE_URL="$url" node - <<'JS'
const {PrismaClient}=require('@prisma/client');const bcrypt=require('bcryptjs');const db=new PrismaClient();
(async()=>{
 await db.$executeRawUnsafe('GRANT USAGE ON SCHEMA public TO qa_real_runtime');
 await db.$executeRawUnsafe('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO qa_real_runtime');
 await db.$executeRawUnsafe('GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO qa_real_runtime');
 const c=await db.company.create({data:{name:'Вигадана QA-компанія',edrpou:'00000001',customsToken:null}});
 const u=await db.user.create({data:{email:'test@gmail.com',passwordHash:await bcrypt.hash('123456',10),fullName:'QA demonstration',role:'BROKER',companyId:c.id,activeCompanyId:c.id}});
 await db.userCompany.create({data:{userId:u.id,companyId:c.id,role:'OWNER'}});
 const date=new Date('2026-12-10T11:15:00Z');
 await db.declaration.create({data:{companyId:c.id,mrn:'26UA000000000001U1',customsId:'fixture-001',status:'CLEARED',date,senderName:'Fictional Exporter',recipientName:'Fictional Importer',summary:{create:{registeredDate:date,customsCompletedAt:date,declarationType:'ІМ / 40 / ДЕ',invoiceValue:1200,invoiceCurrency:'EUR',customsValue:56000,totalItems:1}}}});
 const other=await db.company.create({data:{name:'Вигадана компанія без доступу',edrpou:'00000002',customsToken:null}});
 await db.declaration.create({data:{companyId:other.id,mrn:'26UA000000000002U2',customsId:'fixture-002',status:'CLEARED',date,summary:{create:{registeredDate:date,customsCompletedAt:date,declarationType:'ІМ / 40 / ДЕ'}}}});
 const rates=[];for(let i=-4;i<=35;i++){const d=new Date();d.setUTCHours(0,0,0,0);d.setUTCDate(d.getUTCDate()-i);for(const [currencyCode,rate] of [['USD',42],['EUR',47]])rates.push({date:d,currencyCode,rate,currencyName:currencyCode});}
 await db.exchangeRate.createMany({data:rates});
 await db.$executeRawUnsafe('ALTER ROLE qa_real_runtime NOLOGIN');
 console.log('Synthetic declarations and cached rates prepared; no Customs token.');
})().finally(()=>db.$disconnect()).catch(e=>{console.error(e.code||e.name);process.exit(1)});
JS
env -i PATH="$PATH" HOME="$root" MRNODE_FULL_RECOVERY_QA=1 timeout 80 node_modules/.bin/vitest run src/lib/admin-database-backup/full-mrnode-local-smoke.test.ts
