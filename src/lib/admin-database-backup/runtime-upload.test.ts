// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest';
const f=vi.hoisted(()=>({owner:vi.fn(),config:vi.fn()}));
vi.mock('./owner-access',()=>({currentDatabaseBackupOwner:f.owner}));
vi.mock('./runtime-download-config',()=>({parseRuntimeUploadConfig:f.config}));
vi.mock('./backup-reauth',()=>({submitProtectedBackupCommand:vi.fn()}));
import {handleRuntimeRestoreStage} from './runtime-upload';
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
const request=()=>new Request('https://app.invalid/api/admin/backups/restore/stage',{method:'POST'});
it('does not access DB or configuration when disabled',async()=>{
    vi.stubEnv('MRNODE_DATABASE_BACKUP_RESTORE_STAGE_ENABLED',undefined);
    expect((await handleRuntimeRestoreStage(request(),'stage')).status).toBe(404);
    expect((await handleRuntimeRestoreStage(request(),'authorize')).status).toBe(404);
    expect(f.owner).not.toHaveBeenCalled();expect(f.config).not.toHaveBeenCalled();
});
it('denies non-owner and missing independent operator configuration',async()=>{
    vi.stubEnv('MRNODE_DATABASE_BACKUP_RESTORE_STAGE_ENABLED','1');
    vi.stubEnv('MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED','1');vi.stubEnv('MRNODE_DATABASE_BACKUP_UI_ENABLED','1');
    f.owner.mockResolvedValueOnce(null);
    expect((await handleRuntimeRestoreStage(request(),'stage')).status).toBe(403);expect(f.config).not.toHaveBeenCalled();
    f.owner.mockResolvedValueOnce({id:'fixture',email:'owner.invalid',sessionVersion:1});f.config.mockReturnValueOnce(null);
    expect((await handleRuntimeRestoreStage(request(),'authorize')).status).toBe(503);
});
