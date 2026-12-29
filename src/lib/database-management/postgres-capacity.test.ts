// @vitest-environment node
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {resolve,join} from 'node:path';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {generateKeyPairSync} from 'node:crypto';
import {Readable} from 'node:stream';

const mocks=vi.hoisted(()=>({spawnSync:vi.fn(),stage:vi.fn(),privateFile:vi.fn()}));
vi.mock('node:child_process',async importOriginal=>{
    const actual=await importOriginal<typeof import('node:child_process')>();
    return {...actual,spawnSync:(...args:unknown[])=>/[\\/]fixture-psql$/.test(String(args[0]))
        ?mocks.spawnSync(...args):Reflect.apply(actual.spawnSync,actual,args)};
});
vi.mock('../../../scripts/database-manager/owner-private-storage.mjs',()=>({assertOwnerPrivateFile:mocks.privateFile}));
vi.mock('../simple-database-backup/envelope-validator.mjs',()=>({stageVerifiedDatabaseBackup:mocks.stage,DATABASE_BACKUP_ENVELOPE_HEADER_BYTES:72}));
import {createPostgresOperator} from '../../../scripts/database-manager/postgres-operator.mjs';

const fixture={host:'synthetic-postgres.aivencloud.com',port:54321,controlDatabase:'defaultdb',adminUser:'qa_admin',adminPassword:'fictional scoped password',storageBudgetBytes:1_000_000_000,psql:resolve('fixture-psql'),pgRestore:resolve('fixture-pg-restore'),age:resolve('fixture-age'),caFile:resolve('fixture-ca')};
const capacityCredentials={user:'avnadmin',password:'fictional owner capacity password'};
const source={name:'mrnode_qa_source',oid:'12345'};
const archiveBytes=10_000_000;
const validSnapshot={database:'defaultdb',user:'avnadmin',tls:true,readOnly:true,count:6,observed:6,totalBytes:'343369850'};
const output=(s:string)=>({status:0,stdout:Buffer.from(s+'\n')});
const refused=()=>({status:1,stdout:Buffer.alloc(0)});
const queryCalls=()=>mocks.spawnSync.mock.calls.map(([_exe,args,opts])=>({args,env:opts.env,sql:opts.input}));
let temp:string|undefined;
function stub(snapshot:unknown=validSnapshot,sourceSize='10000000'){
    mocks.spawnSync.mockImplementation((_exe,_args,opts:{env:Record<string,string>;input:string})=>{
        const q=opts.input;
        if(q.includes('WITH db_sizes AS MATERIALIZED')){
            if(opts.env.PGUSER!=='avnadmin'||opts.env.PGPASSWORD!==capacityCredentials.password)return refused();
            return output(JSON.stringify(snapshot));
        }
        // The old aggregate cannot read all databases under the scoped QA role.
        if(q.includes('sum(pg_database_size'))return refused();
        if(q.includes('FROM pg_database')&&q.includes('datallowconn'))return output(`${source.oid}|${source.name}|true`);
        if(q.includes('pg_database_size('))return output(sourceSize);
        throw Error('unexpected synthetic SQL');
    });
}
beforeEach(()=>{vi.resetAllMocks();mocks.privateFile.mockImplementation(async path=>path);stub();});
afterEach(async()=>{if(temp){await rm(temp,{recursive:true,force:true});temp=undefined;}});

describe('owner-local storage capacity channel',()=>{
    it('reads the aggregate only with the separate owner credential and strict read-only TLS',()=>{
        const op=createPostgresOperator(fixture,{capacityCredentials});
        expect(()=>op.checkRestoreHeadroom(source,archiveBytes)).not.toThrow();
        const calls=queryCalls(),capacity=calls.find(c=>c.sql.includes('WITH db_sizes AS MATERIALIZED'))!;
        expect(capacity.env).toMatchObject({PGHOST:fixture.host,PGPORT:String(fixture.port),PGDATABASE:'defaultdb',PGUSER:'avnadmin',PGPASSWORD:capacityCredentials.password,PGSSLMODE:'verify-full',PGSSLROOTCERT:fixture.caFile});
        expect(capacity.env.PGOPTIONS).toContain('default_transaction_read_only=on');
        expect(capacity.args.join(' ')).not.toContain(capacityCredentials.password);
        expect(capacity.sql).not.toContain(capacityCredentials.password);
        expect(capacity.sql).toContain('FROM pg_database WHERE NOT datistemplate');
        expect(calls.filter(c=>!c.sql.includes('WITH db_sizes AS MATERIALIZED')).every(c=>c.env.PGUSER===fixture.adminUser&&c.env.PGPASSWORD===fixture.adminPassword)).toBe(true);
    });
    it('uses the existing owner operator credential by default without a second credential',()=>{
        const op=createPostgresOperator({...fixture,adminUser:'avnadmin',adminPassword:capacityCredentials.password});
        expect(()=>op.checkRestoreHeadroom(null,archiveBytes)).not.toThrow();
    });
    it('fails closed when the scoped role cannot read the whole aggregate',()=>{
        const op=createPostgresOperator(fixture);
        expect(()=>op.checkRestoreHeadroom(source,archiveBytes)).toThrow('capacity_query_unavailable');
    });
    it.each([
        {...validSnapshot,tls:false}, {...validSnapshot,readOnly:false}, {...validSnapshot,database:'foreign_database'},
        {...validSnapshot,user:'qa_admin'}, {...validSnapshot,observed:5}, {...validSnapshot,count:0,observed:0},
        {...validSnapshot,totalBytes:'garbage'}, {...validSnapshot,totalBytes:'9007199254740992'}, {...validSnapshot,totalBytes:'0'},
    ])('refuses a malformed or incomplete capacity snapshot %#',snapshot=>{
        stub(snapshot);const op=createPostgresOperator(fixture,{capacityCredentials});
        expect(()=>op.checkRestoreHeadroom(source,archiveBytes)).toThrow('capacity_snapshot_unconfirmed');
    });
    it('preserves the conservative 75 percent limit including transient copy overhead',()=>{
        stub({...validSnapshot,totalBytes:'690000000'});const op=createPostgresOperator(fixture,{capacityCredentials});
        expect(()=>op.checkRestoreHeadroom(source,archiveBytes)).toThrow('insufficient_restore_headroom');
        expect(()=>op.checkRestoreHeadroom(null,archiveBytes)).toThrow('insufficient_restore_headroom');
    });
    it('rejects a source size incompatible with its aggregate snapshot',()=>{
        stub({...validSnapshot,totalBytes:'100'},'1000');const op=createPostgresOperator(fixture,{capacityCredentials});
        expect(()=>op.checkRestoreHeadroom(source,archiveBytes)).toThrow('capacity_snapshot_unconfirmed');
    });
    it.each([
        {user:'qa_admin',password:'fake'}, {user:'avnadmin',password:''}, {user:'avnadmin',password:'fake',host:'different.aivencloud.com'},
    ])('rejects an unexpected reader credential shape %#',credentials=>{
        expect(()=>createPostgresOperator(fixture,{capacityCredentials:credentials})).toThrow('capacity_reader_invalid');
    });
    it('does not allow a provider capacity reader on an independent local recovery',()=>{
        expect(()=>createPostgresOperator({...fixture,host:'127.0.0.1',localOnly:true,controlDatabase:'postgres'},{capacityCredentials})).toThrow('capacity_reader_invalid');
    });
    it('rechecks capacity after staging but before allocation or any provider mutation',async()=>{
        const op=createPostgresOperator(fixture,{capacityCredentials});
        expect(()=>op.checkRestoreHeadroom(null,archiveBytes)).not.toThrow();
        temp=await mkdtemp(join(tmpdir(),'mrnode-capacity-fixture-'));
        const ageIdentityFile=join(temp,'fictional.agekey');await writeFile(ageIdentityFile,'AGE-SECRET-KEY-1'+'Q'.repeat(58)+'\n',{mode:0o600});
        const release=vi.fn(async()=>{}),expectedHash='b'.repeat(64);
        mocks.stage.mockResolvedValue({ciphertextSha256:expectedHash,bytes:archiveBytes,path:join(temp,'fictional.mrnode'),release});
        const allocated=vi.fn(),prepared=vi.fn();stub({...validSnapshot,totalBytes:'700000000'});
        const signer=generateKeyPairSync('ed25519').publicKey;
        await expect(op.restore({archiveStream:Readable.from('fictional'),signer,ageIdentityFile,expectedHash,expectedBytes:archiveBytes,expectedManifest:{tables:[]},capacitySource:null,allocated,prepared})).rejects.toMatchObject({code:'insufficient_restore_headroom'});
        expect(allocated).not.toHaveBeenCalled();expect(prepared).not.toHaveBeenCalled();expect(release).toHaveBeenCalledOnce();
        expect(queryCalls().every(c=>!/^\s*(CREATE|ALTER|DROP|GRANT)\s/i.test(c.sql))).toBe(true);
    });
    it.each([undefined,false,0,[],{name:'fixture',oid:'invalid'}])('rejects a malformed remote capacity source %# before querying anything',source=>{
        const op=createPostgresOperator(fixture,{capacityCredentials});
        expect(()=>op.checkRestoreHeadroom(source,archiveBytes)).toThrow('restore_capacity_scope_required');
        expect(mocks.spawnSync).not.toHaveBeenCalled();
    });
    it('requires verified capacity scope for remote restore before allocation',async()=>{
        const op=createPostgresOperator(fixture,{capacityCredentials});const allocated=vi.fn();
        const signer=generateKeyPairSync('ed25519').publicKey;
        await expect(op.restore({archiveStream:Readable.from('fixture'),signer,ageIdentityFile:resolve('unread-fixture'),expectedHash:'b'.repeat(64),expectedBytes:archiveBytes,expectedManifest:{tables:[]},capacitySource:undefined,allocated,prepared:vi.fn()})).rejects.toMatchObject({code:'restore_capacity_scope_required'});
        expect(allocated).not.toHaveBeenCalled();expect(mocks.stage).not.toHaveBeenCalled();
    });
});
