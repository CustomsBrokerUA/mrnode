// @vitest-environment node
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {parseRuntimeManagementConfig,parseRuntimeSwitchConfig,parseRuntimeRestoreVerifyConfig,parseRuntimePrepareConfig,parseRuntimeUploadConfig,parseRuntimeDownloadConfig} from './runtime-download-config';

function fixture():NodeJS.ProcessEnv{
    const signer=generateKeyPairSync('ed25519'),operator=generateKeyPairSync('ed25519');
    return {NODE_ENV:'test',MRNODE_DATABASE_BACKUP_UI_ENABLED:'1',MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED:'1',MRNODE_DATABASE_BACKUP_OWNER_ID:'synthetic',
        MRNODE_DATABASE_CONTROL_INSTALLATION_ID:randomUUID(),
        DATABASE_URL:'postgresql://runtime:fake@source.invalid/application?sslmode=require&sslaccept=strict',
        MRNODE_DATABASE_CONTROL_READ_URL:'postgresql://reader:fake@control.invalid/control?sslmode=require&sslaccept=strict',
        MRNODE_DATABASE_CONTROL_DOWNLOAD_URL:'postgresql://lease:fake@control.invalid/control?sslmode=require&sslaccept=strict',
        MRNODE_DATABASE_CONTROL_REAUTH_URL:'postgresql://limiter:fake@control.invalid/control?sslmode=require&sslaccept=strict',
        MRNODE_DATABASE_BACKUP_EXPORT_URL:'postgresql://backup_reader:fake@source.invalid/application?sslmode=verify-full',
        MRNODE_DATABASE_BACKUP_ENTRY_ID:'source',MRNODE_DATABASE_BACKUP_ENTRY_REVISION:'0',MRNODE_DATABASE_BACKUP_PROVIDER_RESOURCE:'dpg-fixture',
        MRNODE_DATABASE_BACKUP_AGE_RECIPIENT:'age1'+'q'.repeat(58),
        MRNODE_DATABASE_BACKUP_SIGNER_PRIVATE_KEY:signer.privateKey.export({type:'pkcs8',format:'pem'}).toString(),
        MRNODE_DATABASE_BACKUP_PROOF_PUBLIC_KEY:operator.publicKey.export({type:'spki',format:'pem'}).toString(),
        MRNODE_DATABASE_BACKUP_ORIGIN:'https://app.fixture.invalid',MRNODE_DATABASE_BACKUP_PROOF_ORIGIN:'https://operator.fixture.invalid',
        MRNODE_DATABASE_BACKUP_PROOF_CALLER_TOKEN:'fictional-scoped-token-0123456789abcdef'};
}
it('fails closed by default and when the independent proof or keys are missing',()=>{
    const env=fixture();expect(parseRuntimeDownloadConfig(env)?.target.destination.database).toBe('application');
    for(const patch of [{MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED:undefined},{MRNODE_DATABASE_BACKUP_UI_ENABLED:'0'},
        {MRNODE_DATABASE_BACKUP_PROOF_PUBLIC_KEY:undefined},{MRNODE_DATABASE_BACKUP_PROOF_CALLER_TOKEN:'short'},
        {MRNODE_DATABASE_BACKUP_ORIGIN:'http://app.fixture.invalid'},{MRNODE_DATABASE_BACKUP_ENTRY_REVISION:'-1'}]){
        expect(parseRuntimeDownloadConfig({...env,...patch})).toBeNull();
    }
});
it('rejects a different direct resource or ambiguous control privilege/TLS configuration',()=>{
    const env=fixture();
    for(const patch of [
        {MRNODE_DATABASE_BACKUP_EXPORT_URL:env.MRNODE_DATABASE_BACKUP_EXPORT_URL!.replace('source.invalid','other.invalid')},
        {MRNODE_DATABASE_BACKUP_EXPORT_URL:env.MRNODE_DATABASE_BACKUP_EXPORT_URL!.replace('backup_reader','runtime')},
        {MRNODE_DATABASE_BACKUP_EXPORT_URL:env.MRNODE_DATABASE_BACKUP_EXPORT_URL!.replace('verify-full','require')},
        {MRNODE_DATABASE_CONTROL_DOWNLOAD_URL:env.MRNODE_DATABASE_CONTROL_DOWNLOAD_URL!.replace('control.invalid','source.invalid')},
        {MRNODE_DATABASE_CONTROL_REAUTH_URL:env.MRNODE_DATABASE_CONTROL_DOWNLOAD_URL},
        {MRNODE_DATABASE_CONTROL_READ_URL:env.MRNODE_DATABASE_CONTROL_READ_URL!.replace('control.invalid','other.invalid')},
        {MRNODE_DATABASE_CONTROL_REAUTH_URL:env.MRNODE_DATABASE_CONTROL_REAUTH_URL!.replace('strict','accept_invalid_certs')},
        {MRNODE_DATABASE_CONTROL_REAUTH_URL:env.MRNODE_DATABASE_CONTROL_REAUTH_URL+'&host=other.invalid'},
        {MRNODE_DATABASE_BACKUP_PROOF_ORIGIN:env.MRNODE_DATABASE_BACKUP_ORIGIN},
    ])expect(parseRuntimeDownloadConfig({...env,...patch})).toBeNull();
});

it('requires a separate upload-role credential and independent scoped stage token only for explicit opt-in',()=>{
    const env=fixture();
    expect(parseRuntimeUploadConfig(env)).toBeNull();
    const staged={...env,MRNODE_DATABASE_BACKUP_RESTORE_STAGE_ENABLED:'1',MRNODE_DATABASE_CONTROL_UPLOAD_URL:'postgresql://stage:fake@control.invalid/control?sslmode=require&sslaccept=strict',
        MRNODE_DATABASE_BACKUP_STAGE_ORIGIN:'https://operator.fixture.invalid',MRNODE_DATABASE_BACKUP_STAGE_CALLER_TOKEN:'fictional-stage-token-0123456789abcdef'};
    expect(parseRuntimeUploadConfig(staged)?.target.entryId).toBe('source');
    expect(parseRuntimeUploadConfig({...staged,MRNODE_DATABASE_CONTROL_UPLOAD_URL:env.MRNODE_DATABASE_CONTROL_DOWNLOAD_URL})).toBeNull();
    expect(parseRuntimeUploadConfig({...staged,MRNODE_DATABASE_BACKUP_STAGE_CALLER_TOKEN:env.MRNODE_DATABASE_BACKUP_PROOF_CALLER_TOKEN})).toBeNull();
});

it('requires separate prepare role, token and HTTPS origin; default off',()=>{
    const base=fixture();
    const env={...base,MRNODE_DATABASE_BACKUP_RESTORE_STAGE_ENABLED:'1',MRNODE_DATABASE_CONTROL_UPLOAD_URL:'postgresql://stage:fake@control.invalid/control?sslmode=require&sslaccept=strict',
        MRNODE_DATABASE_BACKUP_STAGE_ORIGIN:'https://operator.fixture.invalid',MRNODE_DATABASE_BACKUP_STAGE_CALLER_TOKEN:'fictional-stage-token-0123456789abcdef',
        MRNODE_DATABASE_CONTROL_RESTORE_REQUEST_URL:'postgresql://restore_request:fake@control.invalid/control?sslmode=require&sslaccept=strict',
        MRNODE_DATABASE_BACKUP_RESTORE_OPERATOR_ORIGIN:'https://operator.fixture.invalid',MRNODE_DATABASE_BACKUP_RESTORE_CALLER_TOKEN:'fictional-restore-token-0123456789abcdef'};
    expect(parseRuntimePrepareConfig(env)).toBeNull();
    const enabled={...env,MRNODE_DATABASE_BACKUP_RESTORE_PREPARE_ENABLED:'1'};
    expect(parseRuntimePrepareConfig(enabled)?.requestUrl).toContain('restore_request');
    expect(parseRuntimeRestoreVerifyConfig(enabled)).toBeNull();
    const verify={...enabled,MRNODE_DATABASE_BACKUP_RESTORE_VERIFY_ENABLED:'1',MRNODE_DATABASE_BACKUP_RESTORE_VERIFY_CALLER_TOKEN:'fictional-verify-token-0123456789abcdef'};
    expect(parseRuntimeRestoreVerifyConfig(verify)?.verifyToken).toBe(verify.MRNODE_DATABASE_BACKUP_RESTORE_VERIFY_CALLER_TOKEN);
    expect(parseRuntimeSwitchConfig(verify)).toBeNull();
    const sw={...verify,MRNODE_DATABASE_BACKUP_SWITCH_ENABLED:'1',MRNODE_DATABASE_BACKUP_SWITCH_CALLER_TOKEN:'fictional-switch-token-0123456789abcdef'};
    expect(parseRuntimeSwitchConfig(sw)?.switchToken).toBe(sw.MRNODE_DATABASE_BACKUP_SWITCH_CALLER_TOKEN);
    expect(parseRuntimeManagementConfig(sw)).toBeNull();
    const management={...sw,MRNODE_DATABASE_BACKUP_MANAGEMENT_ENABLED:'1',MRNODE_DATABASE_BACKUP_MANAGEMENT_CALLER_TOKEN:'fictional-management-token-0123456789abcdef'};
    expect(parseRuntimeManagementConfig(management)?.managementToken).toBe(management.MRNODE_DATABASE_BACKUP_MANAGEMENT_CALLER_TOKEN);
    expect(parseRuntimeManagementConfig({...management,MRNODE_DATABASE_BACKUP_MANAGEMENT_CALLER_TOKEN:sw.MRNODE_DATABASE_BACKUP_SWITCH_CALLER_TOKEN})).toBeNull();
    expect(parseRuntimeSwitchConfig({...sw,MRNODE_DATABASE_BACKUP_SWITCH_CALLER_TOKEN:verify.MRNODE_DATABASE_BACKUP_RESTORE_VERIFY_CALLER_TOKEN})).toBeNull();
    expect(parseRuntimeRestoreVerifyConfig({...verify,MRNODE_DATABASE_BACKUP_RESTORE_VERIFY_CALLER_TOKEN:enabled.MRNODE_DATABASE_BACKUP_RESTORE_CALLER_TOKEN})).toBeNull();
    for(const patch of [{MRNODE_DATABASE_CONTROL_RESTORE_REQUEST_URL:env.MRNODE_DATABASE_CONTROL_UPLOAD_URL},
        {MRNODE_DATABASE_BACKUP_RESTORE_CALLER_TOKEN:env.MRNODE_DATABASE_BACKUP_STAGE_CALLER_TOKEN},
        {MRNODE_DATABASE_BACKUP_RESTORE_OPERATOR_ORIGIN:'http://operator.fixture.invalid'},
        {MRNODE_DATABASE_BACKUP_RESTORE_STAGE_ENABLED:'0'}])expect(parseRuntimePrepareConfig({...enabled,...patch})).toBeNull();
});
