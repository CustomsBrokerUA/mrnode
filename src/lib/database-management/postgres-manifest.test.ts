// @vitest-environment node
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {resolve} from 'node:path';

const mocks=vi.hoisted(()=>({spawnSync:vi.fn()}));
vi.mock('node:child_process',async importOriginal=>{
    const actual=await importOriginal<typeof import('node:child_process')>();
    return {...actual,spawnSync:(...args:unknown[])=>/[\\/]fixture-psql$/.test(String(args[0]))
        ?mocks.spawnSync(...args):Reflect.apply(actual.spawnSync,actual,args)};
});
import {createPostgresOperator} from '../../../scripts/database-manager/postgres-operator.mjs';

const entry={name:'mrnode_qa_crlf',oid:'20701'};
const tables=['Company','CompanyInvitation','GoogleIdentity','PasswordReset','RegistrationChallenge','User','UserCompany','_prisma_migrations'];
const migrations=['20260101000000_initial:'+ 'a'.repeat(64),'20260102000000_second:'+ 'b'.repeat(64)];
const shape='c'.repeat(64);
function operatorWithOutput(eol:string, observedTables=tables, observedMigrations=migrations){
    mocks.spawnSync.mockImplementation((_executable,_args,options:{input:string})=>{
        const query=options.input;
        let values:string[];
        if(query.includes('FROM pg_database')&&query.includes('datallowconn'))values=[`${entry.oid}|${entry.name}|true`];
        else if(query.includes('FROM pg_tables'))values=observedTables;
        else if(query.includes('FROM "_prisma_migrations"'))values=observedMigrations;
        else if(query.includes('pg_constraint')&&query.includes('pg_index'))values=['0'];
        else if(query.includes('information_schema.columns'))values=[shape];
        else throw Error('Unexpected synthetic SQL');
        return {status:0,stdout:Buffer.from(values.join(eol)+eol)};
    });
    return createPostgresOperator({localOnly:true,host:'127.0.0.1',port:54321,controlDatabase:'postgres',adminUser:'fixture',adminPassword:'synthetic',psql:resolve('fixture-psql'),pgRestore:resolve('fixture-pg-restore'),age:resolve('fixture-age')});
}

describe('PostgreSQL manifest line endings',()=>{
    beforeEach(()=>{mocks.spawnSync.mockReset();});
    it.each(['\n','\r\n'])('keeps table names and the complete migration manifest for line ending %j',eol=>{
        expect(operatorWithOutput(eol).manifest(entry)).toEqual({tables,migrations,shape});
    });
    it('still refuses a required table missing in native Windows output',()=>{
        expect(()=>operatorWithOutput('\r\n',tables.filter(t=>t!=='UserCompany')).manifest(entry)).toThrow('unexpected_schema');
    });
    it('still refuses duplicate migration evidence with native Windows output',()=>{
        expect(()=>operatorWithOutput('\r\n',tables,[migrations[0],migrations[0]]).manifest(entry)).toThrow('invalid_schema');
    });
});

describe('independent exact owner check',()=>{
    const ownerId='synthetic-owner',email='owner@example.invalid',version=4;
    function fixture(count='1'){
        const op=operatorWithOutput('\n');
        mocks.spawnSync.mockImplementation((_exe,_args,options:{input:string;env:Record<string,string>})=>{
            const q=options.input;
            if(q.includes('FROM pg_database')&&q.includes('datallowconn'))return {status:0,stdout:Buffer.from(`${entry.oid}|${entry.name}|true\n`)};
            if(q.includes('FROM "User"')){
                expect(q).toContain("id='synthetic-owner'");
                expect(q).toContain("email='owner@example.invalid'");
                expect(q).toContain('"sessionVersion"=4');
                expect(q).toContain('"passwordHash" IS NOT NULL');
                expect(q).not.toMatch(/role\s*=\s*'ADMIN'/);
                expect(options.env.PGOPTIONS).toContain('default_transaction_read_only=on');
                return {status:0,stdout:Buffer.from(count+'\n')};
            }
            throw Error('unexpected owner query');
        });
        return op;
    }
    it('accepts the exact configured owner without relying on a global account role',()=>{
        expect(()=>fixture().assertCurrentOwner(entry,ownerId,email,version)).not.toThrow();
    });
    it('refuses a missing or ambiguous exact identity',()=>{
        for(const n of ['0','2'])expect(()=>fixture(n).assertCurrentOwner(entry,ownerId,email,version)).toThrow('owner_mismatch');
    });
    it('refuses invalid empty identity or negative session version',()=>{
        const op=fixture();
        for(const [id,mail,v] of [['',email,version],[ownerId,'',version],[ownerId,email,-1]] as const){
            expect(()=>op.assertCurrentOwner(entry,id,mail,v)).toThrow('owner_mismatch');
        }
    });
});
