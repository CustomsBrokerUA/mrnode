// @vitest-environment node
import {beforeEach,describe,expect,it,vi} from 'vitest';
const f=vi.hoisted(()=>({auth:vi.fn(),user:vi.fn(),findFirst:vi.fn(),findUnique:vi.fn(),update:vi.fn()}));
vi.mock('@/auth',()=>({auth:f.auth}));
vi.mock('@/lib/db',()=>({ db:{user:{findUnique:f.user,update:f.update},userCompany:{findFirst:f.findFirst,findUnique:f.findUnique}}}));
import {getActiveCompanyWithAccess,checkCompanyAccess} from '../company-access';
const userId='navigation-fixture-user',healthy='fictional-healthy',removed='fictional-removed';
const live={companyId:healthy,role:'VIEWER',isActive:true,company:{deletedAt:null}};
const deleted={companyId:removed,role:'OWNER',isActive:true,company:{deletedAt:new Date('2026-12-01')}};
beforeEach(()=>{
    vi.resetAllMocks();f.auth.mockResolvedValue({user:{id:userId}});f.user.mockResolvedValue({activeCompanyId:null});
    f.findFirst.mockImplementation(async ({where})=>where.company?.deletedAt===null?live:deleted);
    f.findUnique.mockImplementation(async ({where})=>where.userId_companyId.companyId===healthy?live:deleted);
    f.update.mockResolvedValue({});
});
describe('legacy company navigation with deleted companies',()=>{
    it('selects the still-visible company when the oldest membership is deleted',async()=>{
        expect(await getActiveCompanyWithAccess()).toMatchObject({success:true,companyId:healthy,role:'VIEWER'});
        expect(f.update).toHaveBeenCalledWith({where:{id:userId},data:{activeCompanyId:healthy}});
    });
    it('recovers the legacy header after its selected company is deleted',async()=>{
        f.user.mockResolvedValue({activeCompanyId:removed});
        expect(await getActiveCompanyWithAccess()).toMatchObject({success:true,companyId:healthy,role:'VIEWER'});
        expect(f.update).toHaveBeenCalledWith({where:{id:userId},data:{activeCompanyId:healthy}});
    });
    it('rejects explicit links to a deleted company instead of substituting another company',async()=>{
        expect(await checkCompanyAccess(removed)).toMatchObject({success:false});expect(f.update).not.toHaveBeenCalled();
    });
    it('refuses explicit company with inactive membership',async()=>{
        f.findUnique.mockResolvedValue({...live,isActive:false});expect(await checkCompanyAccess(healthy)).toMatchObject({success:false});
    });
});
