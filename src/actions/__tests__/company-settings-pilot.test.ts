import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSyncSettings, updateSyncSettings } from '../company-settings';

const v = vi.hoisted(() => ({ auth: vi.fn(), access: vi.fn(), read: vi.fn(), write: vi.fn() }));
vi.mock('@/auth', () => ({ auth: v.auth }));
vi.mock('@/lib/db', () => ({ db: { company: { findUnique: v.read, update: v.write } } }));
vi.mock('@/lib/company-access', () => ({ getActiveCompanyWithAccess: v.access }));
vi.mock('@/lib/statistics-cache', () => ({ clearAllStatisticsCache: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

beforeEach(() => {
    vi.resetAllMocks();
    v.auth.mockResolvedValue({user:{id:'pilot-user',email:'fixture@example.invalid'}});
    v.access.mockResolvedValue({success:true,companyId:'approved-fop',role:'OWNER'});
    v.read.mockResolvedValue({syncSettings:{emailNotifications:{onSyncComplete:true},browserNotifications:true, retainedField:'keep'}});
    v.write.mockResolvedValue({id:'approved-fop'});
});
afterEach(() => vi.unstubAllEnvs());
const data = () => {
    const f = new FormData();
    f.set('autoSyncEnabled','on');
    f.set('requestDelay','3');
    f.set('chunkSize','14');
    return f;
};

describe('company settings writes during the settings pilot', () => {
    it('preserves hidden notification preferences and rechecks owner membership as part of the write', async () => {
        expect(await updateSyncSettings(data(),'approved-fop')).toMatchObject({success:true});
        expect(v.write).toHaveBeenCalledWith({
            where:{id:'approved-fop',isActive:true,deletedAt:null,userCompanies:{some:{
                userId:'pilot-user',isActive:true,role:'OWNER',user:{activeCompanyId:'approved-fop'},
            }}},
            data:{syncSettings:{emailNotifications:{onSyncComplete:true},browserNotifications:true,retainedField:'keep',
                autoSyncEnabled:true,requestDelay:3,chunkSize:14}},
        });
    });
    it('does not read or update if the user moved to another company', async () => {
        v.access.mockResolvedValue({success:true,companyId:'other-company',role:'OWNER'});
        expect(await getSyncSettings('approved-fop')).toMatchObject({success:false});
        expect(await updateSyncSettings(data(),'approved-fop')).toMatchObject({success:false});
        expect(v.read).not.toHaveBeenCalled();
        expect(v.write).not.toHaveBeenCalled();
    });
    it('ignores retired EE inputs and keeps the old stored value in token mode', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
        v.read.mockResolvedValue({ syncSettings: { autoSyncEnabled: false, retainedField: 'keep', showEeDeclarations: false } });
        const f = data();
        f.set('showEeDeclarations', 'on');
        expect(await updateSyncSettings(f, 'approved-fop')).toMatchObject({ success: true });
        expect(v.write).toHaveBeenCalledWith(expect.objectContaining({
            data: { syncSettings: { autoSyncEnabled: false, retainedField: 'keep', showEeDeclarations: false,
                requestDelay: 3, chunkSize: 14 } },
        }));
    });
    it('keeps hidden settings for ordinary saves too', async () => {
        expect(await updateSyncSettings(data())).toMatchObject({success:true});
        expect(v.write).toHaveBeenCalledWith(expect.objectContaining({
            where:{id:'approved-fop'},
            data:{syncSettings:expect.objectContaining({browserNotifications:true,
                emailNotifications:{onSyncComplete:true}})},
        }));
    });
});
