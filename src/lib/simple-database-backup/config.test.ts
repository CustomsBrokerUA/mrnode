import { generateKeyPairSync } from 'node:crypto';
import { describe,it,expect } from 'vitest';
import { staticBackupConfig } from './config';
const { privateKey }=generateKeyPairSync('ed25519');
const source='postgresql://fake_user:fake_password@postgres.example.invalid:5432/mrnode?sslmode=require&sslaccept=strict&schema=public&connection_limit=2';
const env:NodeJS.ProcessEnv={NODE_ENV:'test',DATABASE_URL:source,MRNODE_SIMPLE_BACKUP_ENABLED:'1',MRNODE_SIMPLE_BACKUP_ORIGIN:'https://example.invalid',
    MRNODE_SIMPLE_BACKUP_OWNER_ID:'fake-owner',MRNODE_SIMPLE_BACKUP_AGE_RECIPIENT:'age1'+'q'.repeat(58),MRNODE_SIMPLE_BACKUP_SIGNER_PRIVATE_KEY:privateKey.export({type:'pkcs8',format:'pem'}).toString()};
describe('fixed-source backup configuration',()=>{
    it('uses the exact app source identity and stricter TLS',()=>{const c=staticBackupConfig(env,source)!;expect(c.database).toBe('mrnode');expect(c.sourceRole).toBe('fake_user');expect(c.exportConfig.databaseUrl).toBe('postgresql://fake_user:fake_password@postgres.example.invalid:5432/mrnode?sslmode=verify-full');});
    it('adds strict TLS to an app URL without an explicit mode',()=>{const u=new URL(source);u.searchParams.delete('sslmode');expect(staticBackupConfig({...env,DATABASE_URL:u.toString()},u.toString())?.exportConfig.databaseUrl).toContain('sslmode=verify-full');});
    it('uses exactly the verified Render address derived from the app service ID',()=>{
        const u='postgresql://fake_user:fake_password@dpg-synthetic1-a/mrnode';
        const host='dpg-synthetic1-a.virginia-postgres.render.com';
        const c=staticBackupConfig({...env,DATABASE_URL:u,MRNODE_SIMPLE_BACKUP_RENDER_TLS_HOST:host},u)!;
        expect(c.renderTlsHost).toBe(host);
        expect(c.exportConfig.databaseUrl).toBe('postgresql://fake_user:fake_password@'+host+'/mrnode?sslmode=verify-full');
        for(const bad of ['dpg-other-a.virginia-postgres.render.com',host+'.example.invalid','evil.example.invalid',host+':5432'])
            expect(staticBackupConfig({...env,DATABASE_URL:u,MRNODE_SIMPLE_BACKUP_RENDER_TLS_HOST:bad},u)).toBeNull();
        expect(staticBackupConfig({...env,MRNODE_SIMPLE_BACKUP_RENDER_TLS_HOST:host},source)).toBeNull();
    });
    it('is off unless explicitly enabled',()=>expect(staticBackupConfig({...env,MRNODE_SIMPLE_BACKUP_ENABLED:'0'},source)).toBeNull());
    it('refuses a changed app URL',()=>expect(staticBackupConfig({...env,DATABASE_URL:source.replace('mrnode','other')},source)).toBeNull());
    it.each([source.replace('require','disable'),source.replace('require','prefer'),source.replace('strict','accept_invalid_certs'),source+'&options=evil',source+'&sslmode=require',source.replace('postgres.example','postgres-pooler.example'),source.replace('/mrnode','/mrnode/other')])('rejects unsafe or ambiguous direct source',url=>expect(staticBackupConfig({...env,DATABASE_URL:url},url)).toBeNull());
    it('rejects missing owner and recipient',()=>{expect(staticBackupConfig({...env,MRNODE_SIMPLE_BACKUP_OWNER_ID:''},source)).toBeNull();expect(staticBackupConfig({...env,MRNODE_SIMPLE_BACKUP_AGE_RECIPIENT:''},source)).toBeNull();});
    it('rejects untrusted origin and broken signer',()=>{expect(staticBackupConfig({...env,MRNODE_SIMPLE_BACKUP_ORIGIN:'http://example.invalid'},source)).toBeNull();expect(staticBackupConfig({...env,MRNODE_SIMPLE_BACKUP_SIGNER_PRIVATE_KEY:'not a key'},source)).toBeNull();});

    it('allows the strict direct external database source with a mounted CA, never the old Render override', () => {
        const ca='/etc/secrets/aiven-ca.pem';
        const destination=new URL(source.replace('postgres.example.invalid','synthetic.aivencloud.invalid'));
        destination.port='12350';
        destination.searchParams.set('sslcert',ca);
        const uri=destination.toString();
        const external=staticBackupConfig({...env,DATABASE_URL:uri,MRNODE_SIMPLE_BACKUP_CA_FILE:ca},uri);
        expect(external?.exportConfig.databaseUrl).toBe('postgresql://fake_user:fake_password@synthetic.aivencloud.invalid:12350/mrnode?sslmode=verify-full');
        expect(external?.exportConfig.databaseCaFile).toBe(ca);
        expect(staticBackupConfig({...env,DATABASE_URL:uri,MRNODE_SIMPLE_BACKUP_CA_FILE:ca,MRNODE_SIMPLE_BACKUP_RENDER_TLS_HOST:'dpg-synthetic-a.virginia-postgres.render.com'},uri)).toBeNull();
        expect(staticBackupConfig({...env,DATABASE_URL:uri,MRNODE_SIMPLE_BACKUP_CA_FILE:'/tmp/wrong.pem'},uri)).toBeNull();
    });
});
