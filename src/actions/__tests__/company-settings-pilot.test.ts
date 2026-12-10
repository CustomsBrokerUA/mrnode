import { beforeEach, describe, expect, it, vi } from 'vitest';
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
                autoSyncEnabled:true,showEeDeclarations:false,requestDelay:3,chunkSize:14}},
        });
    });
    it('does not read or update if the user moved to another company', async () => {
        v.access.mockResolvedValue({success:true,companyId:'other-company',role:'OWNER'});
        expect(await getSyncSettings('approved-fop')).toMatchObject({success:false});
        expect(await updateSyncSettings(data(),'approved-fop')).toMatchObject({success:false});
        expect(v.read).not.toHaveBeenCalled();
        expect(v.write).not.toHaveBeenCalled();
    });
    it('keeps the former payload and behavior for ordinary settings', async () => {
        expect(await updateSyncSettings(data())).toMatchObject({success:true});
        expect(v.write).toHaveBeenCalledWith(expect.objectContaining({
            where:{id:'approved-fop'},
            data:{syncSettings:expect.objectContaining({browserNotifications:false,
                emailNotifications:{onSyncComplete:false,onSyncError:false,onCriticalError:false}})},
        }));
    });
});
