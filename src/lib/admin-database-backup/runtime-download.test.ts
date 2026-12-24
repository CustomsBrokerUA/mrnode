// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest';
const f=vi.hoisted(()=>({owner:vi.fn(),config:vi.fn()}));
vi.mock('./owner-access',()=>({currentDatabaseBackupOwner:f.owner}));
vi.mock('./runtime-download-config',()=>({parseRuntimeDownloadConfig:f.config}));
vi.mock('./backup-reauth',()=>({submitProtectedBackupCommand:vi.fn()}));
import {handleRuntimeBackupDownload} from './runtime-download';
import {runtimeDownloadIntent} from './runtime-download-intent';
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
const request=()=>new Request('https://app.invalid/api/admin/backups/download',{method:'POST'});
it('keeps the real route disabled by default, no session or configuration read',async()=>{
    vi.stubEnv('MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED',undefined);
    expect((await handleRuntimeBackupDownload(request())).status).toBe(404);
    expect(f.owner).not.toHaveBeenCalled();expect(f.config).not.toHaveBeenCalled();
});
it('does not instantiate runtime configuration for a non-owner; exact owner without verified configuration gets no file',async()=>{
    vi.stubEnv('MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED','1');vi.stubEnv('MRNODE_DATABASE_BACKUP_UI_ENABLED','1');
    f.owner.mockResolvedValueOnce(null);
    expect((await handleRuntimeBackupDownload(request())).status).toBe(403);
    expect(f.config).not.toHaveBeenCalled();
    f.owner.mockResolvedValueOnce({id:'synthetic',email:'owner.invalid',sessionVersion:1});f.config.mockReturnValueOnce(null);
    const result=await handleRuntimeBackupDownload(request());
    expect(result.status).toBe(503);expect(result.headers.has('Content-Disposition')).toBe(false);
});
it('only exposes intent for exact managed active revision, not any configuration or provider secrets',()=>{
    f.config.mockReturnValue({target:{entryId:'source',entryRevision:2,secret:'never-return'}});
    const inventory={revision:5,operation:null,catalog:{revision:5,activeDatabaseId:'source',entries:[{id:'source',state:'active' as const,revision:2,managed:true,label:'Fictional',retentionHold:false}]}};
    expect(runtimeDownloadIntent(inventory)).toEqual({kind:'download',activeDatabaseId:'source',catalogRevision:5});
    expect(runtimeDownloadIntent({...inventory,revision:6})).toBeNull();
});
