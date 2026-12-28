// Owner-local: native PostgreSQL or an explicitly selected Linux client in WSL.
// Never fall back after a WSL or TLS error. No database passwords in argv.
import {isAbsolute,win32} from 'node:path';
const fail=code=>Object.assign(Error(code),{code});
const pgKeys=['PGHOST','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGSSLMODE','PGSSLROOTCERT','PGCONNECT_TIMEOUT','PGAPPNAME','PGOPTIONS'];
const bridgeCode=`import os,sys
tools={"psql":("/usr/lib/postgresql/18/bin/psql","62s"),"pgRestore":("/usr/lib/postgresql/18/bin/pg_restore","590s")}
keys=("PGHOST","PGPORT","PGDATABASE","PGUSER","PGPASSWORD","PGSSLMODE","PGSSLROOTCERT","PGCONNECT_TIMEOUT","PGAPPNAME","PGOPTIONS")
if len(sys.argv)<2 or sys.argv[1] not in tools or os.geteuid()==0:
    sys.exit(78)
if any(k not in os.environ for k in keys):
    sys.exit(78)
env={k:os.environ[k] for k in keys}
if env["PGSSLMODE"]!="verify-full" or not env["PGHOST"].endswith(".aivencloud.com") or not os.path.isabs(env["PGSSLROOTCERT"]) or not os.path.isfile(env["PGSSLROOTCERT"]) or not env["PGPASSWORD"]:
    sys.exit(78)
env.update({"PATH":"/usr/bin:/bin","HOME":"/nonexistent","LANG":"C","LC_ALL":"C","PGPASSFILE":"/dev/null"})
tool,limit=tools[sys.argv[1]]
os.execve("/usr/bin/timeout",["timeout","--signal=TERM","--kill-after=2s",limit,tool,*sys.argv[2:]],env)
`;
export function createPgCommandFactory(c,{platform=process.platform,systemRoot=process.env.SystemRoot}={}){
    // Local synthetic recovery continues using native clients, as before.
    if(c.wsl===undefined){
        if(!['psql','pgRestore'].every(k=>isAbsolute(c[k]??'')))throw fail('local_tools_missing');
        return (kind,args,env)=>{
            if(kind!=='psql'&&kind!=='pgRestore')throw fail('unsupported_pg_client');
            return {executable:c[kind],args,env};
        };
    }
    const w=c.wsl;
    if(c.localOnly===true||platform!=='win32'||typeof systemRoot!=='string'||!win32.isAbsolute(systemRoot)||!w||typeof w!=='object'||Array.isArray(w))throw fail('wsl_client_invalid');
    if(Object.keys(w).sort().join(',')!=='distribution,user'||typeof w.distribution!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(w.distribution)||typeof w.user!=='string'||!/^[a-z_][a-z0-9_-]{0,31}$/.test(w.user)||w.user==='root')throw fail('wsl_client_invalid');
    const executable=win32.join(systemRoot,'System32','wsl.exe');
    return (kind,args,env)=>{
        if(kind!=='psql'&&kind!=='pgRestore')throw fail('unsupported_pg_client');
        if(!env||env.PGSSLMODE!=='verify-full'||!env.PGHOST?.endsWith('.aivencloud.com')||!env.PGPASSWORD||typeof env.PGSSLROOTCERT!=='string'||!(/^[A-Za-z]:/.test(env.PGSSLROOTCERT))||env.PGSSLROOTCERT.charCodeAt(2)!==92||!win32.isAbsolute(env.PGSSLROOTCERT))throw fail('strict_tls_required');
        const out={SystemRoot:systemRoot,WINDIR:systemRoot,WSLENV:pgKeys.map(k=>k+(k==='PGSSLROOTCERT'?'/pu':'/u')).join(':')};
        for(const k of pgKeys){if(typeof env[k]!=='string'||env[k].includes('\0'))throw fail('wsl_client_invalid');out[k]=env[k];}
        return {executable,args:['--distribution',w.distribution,'--user',w.user,'--cd','/','--exec','/usr/bin/python3','-I','-S','-c',bridgeCode,kind,...args],env:out};
    };
}
