// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { localAliasMutationGuardEnabled } from '@/lib/local-alias-mutation-guard';

vi.mock('server-only',()=>({}));
const {run}=createRequire(import.meta.url)('../../../scripts/alias-ledger-prototype/guarded-activation.cjs');

describe.runIf(localAliasMutationGuardEnabled())('owner-scoped activation with separate review and stop',()=>{
    const companyId='pilot-guard-synth',operatorId='pilot-guard-operator',ownerId='pilot-guard-owner';
    const scope={companyId,operatorId,ownerId,expectedPairs:1};
    const key=randomBytes(32);
    const mrn='00UA000000000000XY',guid='fixture-guard-guid';
    const original='<ccd><MRN>'+mrn+'</MRN><ccd_proc><proc_name>Завершення митного оформлення</proc_name><pr_date>20261110T120000</pr_date></ccd_proc><ccd_status>R</ccd_status></ccd>';
    const sampleDate=new Date('2026-11-10T12:00:00Z');
    const env={...process.env,MRNODE_HISTORICAL_ALIAS_COMPANY_CODE:'00912322',MRNODE_HISTORICAL_ALIAS_PILOT:'1',
        MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL:new Date(Math.floor(Date.now()/1000)*1000+3_600_000).toISOString().replace('.000Z','Z')};
    let db:typeof import('@/lib/db').db;
    let inspect:typeof import('@/lib/customs-completion').inspectStoredCompletion;
    const execute=(mode:string,review?:unknown,override?:Partial<typeof scope>,withEnv=env)=>run(db,inspect,{...scope,...override},mode,{key,env:withEnv,review});
    const counts=async()=>{
        const [x]=await db.$queryRaw<{links:number;control:number;events:number}[]>`
            SELECT (SELECT count(*)::int FROM "DeclarationAliasLedger") AS links,
                   (SELECT count(*)::int FROM "HistoricalAliasPilotControl") AS control,
                   (SELECT count(*)::int FROM "OperationLog" WHERE "operation" LIKE 'HISTORICAL_ALIAS_PILOT_%') AS events
        `;
        return x;
    };
    beforeAll(async()=>{
        ({db}=await import('@/lib/db'));
        ({inspectStoredCompletion:inspect}=await import('@/lib/customs-completion'));
        const ddl=readFileSync('prisma/migrations/20261212114000_historical_alias_pilot_empty/migration.sql','utf8')
            .replace(/^--.*$/gm,'').split(';').map(s=>s.trim()).filter(s=>s&&s!=='BEGIN'&&s!=='COMMIT');
        await db.$transaction(async tx=>{for(const stmt of ddl)await tx.$executeRawUnsafe(stmt);});
        await db.company.create({data:{id:companyId,name:'Synthetic company',edrpou:'00912322'}});
        await db.user.createMany({data:[
            {id:operatorId,email:'andrii@brokerua.com',role:'BROKER'},
            {id:'pilot-other-admin',email:'pilot-other-admin@example.test',role:'ADMIN'},
            {id:ownerId,email:'pilot-owner@example.test'},
        ]});
        await db.userCompany.create({data:{userId:ownerId,companyId,role:'OWNER'}});
        await db.declaration.create({data:{id:'pilot-full',companyId,mrn,customsId:guid,date:sampleDate,status:'CLEARED',xmlData:original,
            summary:{create:{declarationType:'ІМ / 40 / ДЕ',customsCompletedAt:sampleDate}}}});
        await db.declaration.create({data:{id:'pilot-short',companyId,mrn,customsId:' FIXTURE-GUARD-GUID ',date:sampleDate,status:'CLEARED',
            xmlData:JSON.stringify({data60_1:{guid,MRN:mrn}}),summary:{create:{declarationType:'ІМ 40 ДЕ'}}}});
    });
    afterAll(async()=>{
        if(!db)return;
        await db.$executeRaw`DROP TABLE IF EXISTS "HistoricalAliasPilotControl"`;
        await db.$executeRaw`DROP TABLE IF EXISTS "DeclarationAliasLedger"`;
        await db.$executeRaw`DROP INDEX IF EXISTS "Declaration_companyId_id_alias_scope_key"`;
        await db.$disconnect();
    });
    it('fails closed for the wrong company, non-admin, bad window or changed count',async()=>{
        expect(await execute('preview',undefined,{operatorId:ownerId})).toEqual({ok:false,reason:'scope-or-role-denied'});
        expect(await execute('preview',undefined,{operatorId:'pilot-other-admin'})).toEqual({ok:false,reason:'scope-or-role-denied'});
        expect(await execute('preview',undefined,{expectedPairs:2})).toEqual({ok:false,reason:'candidate-count-changed'});
        expect(await execute('preview',undefined,undefined,{...env,MRNODE_HISTORICAL_ALIAS_COMPANY_CODE:'00912323'})).toEqual({ok:false,reason:'scope-or-role-denied'});
        expect(await execute('preview',undefined,undefined,{...env,MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL:'2032-12-10T12:00:00Z'})).toEqual({ok:false,reason:'not-armed-or-invalid-window'});
        expect(await counts()).toEqual({links:0,control:0,events:0});
    });
    it('runs the real operator shell in preview mode without writing or leaking records',()=>{
        const output=execFileSync('bash',[
            'scripts/alias-ledger-prototype/guarded-activation.sh','--action=preview',
            '--company-id='+companyId,'--owner-id='+ownerId,'--operator-id='+operatorId,'--expected-pairs=1',
        ],{env:{...env,MRNODE_HISTORICAL_ALIAS_OPERATOR_SECRET:key.toString('hex')},encoding:'utf8',timeout:20_000}).trim();
        expect(JSON.parse(output)).toMatchObject({ok:true,digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
        expect(output).not.toContain(key.toString('hex'));
        expect(output).not.toMatch(/pilot-full|pilot-short|00UA00|pilot-guard-owner/);
    },30_000);
    it('binds approval to exact evidence and freshly rechecks owner permission',async()=>{
        const preview=await execute('preview');
        expect(preview).toMatchObject({ok:true,expiresMs:expect.any(Number),digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
        expect(JSON.stringify(preview)).not.toMatch(/pilot-full|pilot-short|FIXTURE-GUARD-GUID|00UA0|pilot-guard-owner/);
        expect(await execute('activate',{...preview,expiresMs:Date.now()-1})).toEqual({ok:false,reason:'invalid-review'});
        await db.user.update({where:{id:operatorId},data:{email:'pilot-former-admin@example.test',role:'ADMIN'}});
        try {expect(await execute('activate',preview)).toEqual({ok:false,reason:'scope-or-role-denied'});}
        finally{await db.user.update({where:{id:operatorId},data:{email:'andrii@brokerua.com',role:'BROKER'}});}
        await db.userCompany.updateMany({where:{companyId,userId:ownerId},data:{role:'MEMBER'}});
        try {expect(await execute('activate',preview)).toEqual({ok:false,reason:'scope-or-role-denied'});}
        finally{await db.userCompany.updateMany({where:{companyId,userId:ownerId},data:{role:'OWNER'}});}
        await db.declaration.update({where:{id:'pilot-full'},data:{xmlData:original.replace('</ccd>','<ccd_54_01>Інший вміст</ccd_54_01></ccd>')}});
        expect(await execute('activate',preview)).toEqual({ok:false,reason:'preview-drift'});
        expect(await counts()).toEqual({links:0,control:0,events:0});
    });
    it('rolls back on audit failure; can stop without removing links or altering the two declarations',async()=>{
        const preview=await execute('preview');
        await db.$executeRaw`ALTER TABLE "OperationLog" ADD CONSTRAINT "guard_synth_refuse_start" CHECK ("operation" <> 'HISTORICAL_ALIAS_PILOT_START')`;
        try{
            await expect(execute('activate',preview)).rejects.toThrow();
            expect(await counts()).toEqual({links:0,control:0,events:0});
        } finally { await db.$executeRaw`ALTER TABLE "OperationLog" DROP CONSTRAINT "guard_synth_refuse_start"`; }
        expect(await execute('activate',preview)).toEqual({ok:true,activated:true,pairs:1});
        expect(await counts()).toEqual({links:2,control:1,events:1});
        expect(await execute('activate',preview)).toEqual({ok:false,reason:'control-exists'});
        expect(await execute('stop',undefined,undefined,{...env,MRNODE_HISTORICAL_ALIAS_PILOT:'0'})).toEqual({ok:true,stopped:true,pairs:1});
        expect(await counts()).toEqual({links:2,control:1,events:2});
        expect(await db.declaration.count({where:{companyId}})).toBe(2);
        expect(await execute('stop')).toEqual({ok:false,reason:'not-active'});
    });
});
