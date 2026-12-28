// @vitest-environment node
import {describe,it,expect} from 'vitest';
import {resolve} from 'node:path';
import {createPgCommandFactory} from '../../../scripts/database-manager/pg-client-command.mjs';

const windows={platform:'win32',systemRoot:'C:\\Windows'} as const;
const wsl={distribution:'MRNode-Postgres-Client',user:'mrnodeclient'};
const config={wsl};
const env={PGHOST:'test.aivencloud.com',PGPORT:'12345',PGDATABASE:'synthetic',PGUSER:'qa',PGPASSWORD:'fictional & password with spaces',PGSSLMODE:'verify-full',PGSSLROOTCERT:'C:\\QA CA\\ca.pem',PGCONNECT_TIMEOUT:'8',PGAPPNAME:'mrnode-owner-local',PGOPTIONS:'-c lock_timeout=5000 -c statement_timeout=60000',WSLENV:'BAD/u',PGSERVICE:'wrong',AWS_SECRET_ACCESS_KEY:'fictional not for child'};
describe('owner-local PostgreSQL client command',()=>{
    it('uses the native tools unchanged for native local recovery',()=>{
        const c={localOnly:true,psql:resolve('psql'),pgRestore:resolve('pg_restore')};
        const factory=createPgCommandFactory(c);
        const e={PGSSLMODE:'disable'};
        expect(factory('psql',['-X'],e)).toEqual({executable:c.psql,args:['-X'],env:e});
        expect(factory('pgRestore',[],e).executable).toBe(c.pgRestore);
    });
    it('requires an explicitly selected non-root Windows WSL distribution',()=>{
        for(const c of [{wsl:null},{wsl:{distribution:'--bad',user:'mrnodeclient'}},{wsl:{...wsl,user:'root'}},{wsl:{...wsl,extra:'x'}},{localOnly:true,wsl}]){
            expect(()=>createPgCommandFactory(c,windows)).toThrow('wsl_client_invalid');
        }
        expect(()=>createPgCommandFactory(config,{platform:'linux',systemRoot:'/tmp'})).toThrow('wsl_client_invalid');
    });
    it('pins the executable, distribution, user, no shell and exact pg client',()=>{
        const command=createPgCommandFactory(config,windows)('psql',['-X','--no-password'],env);
        expect(command.executable).toBe('C:\\Windows\\System32\\wsl.exe');
        expect(command.args.slice(0,12)).toEqual(['--distribution',wsl.distribution,'--user',wsl.user,'--cd','/','--exec','/usr/bin/python3','-I','-S','-c',expect.any(String)]);
        expect(command.args.slice(12)).toEqual(['psql','-X','--no-password']);
        expect(command.args[11]).toContain('/usr/lib/postgresql/18/bin/psql');
        expect(command.args[11]).toContain('/usr/bin/timeout');
        expect(command.args[11]).toContain('os.execve');
        expect(command.args.join(' ')).not.toContain(env.PGPASSWORD);
    });
    it('only forwards required environment variables and translates the CA path',()=>{
        const e=createPgCommandFactory(config,windows)('pgRestore',[],env).env;
        expect(e.PGPASSWORD).toBe(env.PGPASSWORD);
        expect(e.PGSSLMODE).toBe('verify-full');
        expect(e.PGSSLROOTCERT).toBe(env.PGSSLROOTCERT);
        expect(e.WSLENV.split(':')).toContain('PGSSLROOTCERT/pu');
        expect(e.WSLENV.split(':')).toContain('PGPASSWORD/u');
        expect(e.WSLENV).not.toContain('BAD');
        expect(e).not.toHaveProperty('PGSERVICE');
        expect(e).not.toHaveProperty('AWS_SECRET_ACCESS_KEY');
    });
    it('rejects a weaker TLS mode, wrong host, relative/UNC CA and missing password',()=>{
        const create=createPgCommandFactory(config,windows);
        for(const patch of [{PGSSLMODE:'require'},{PGSSLMODE:'verify-ca'},{PGSSLMODE:'disable'},{PGHOST:'example.invalid'},{PGSSLROOTCERT:'ca.pem'},{PGSSLROOTCERT:'\\\\server\\share\\ca.pem'},{PGPASSWORD:''}]){
            expect(()=>create('psql',[],{...env,...patch})).toThrow('strict_tls_required');
        }
    });
    it('rejects missing/NUL env and has no fallback tool',()=>{
        const create=createPgCommandFactory(config,windows);
        expect(()=>create('psql',[],{...env,PGPASSWORD:'bad\0value'})).toThrow('wsl_client_invalid');
        expect(()=>create('psql',[],{...env,PGOPTIONS:undefined})).toThrow('wsl_client_invalid');
        expect(()=>create('age',[],env)).toThrow('unsupported_pg_client');
    });
    it('preserves streaming pg_restore flags without putting secrets in args',()=>{
        const args=['--single-transaction','--exit-on-error','--no-owner','--no-privileges','--no-password','--dbname','mrnode_restore_qa'];
        const command=createPgCommandFactory(config,windows)('pgRestore',args,env);
        expect(command.args.slice(12)).toEqual(['pgRestore',...args]);
        expect(command.args[11]).toContain('/usr/lib/postgresql/18/bin/pg_restore');
        expect(command.args[11]).toContain('590s');
        expect(command.args.join(' ')).not.toContain(env.PGPASSWORD);
    });
});
