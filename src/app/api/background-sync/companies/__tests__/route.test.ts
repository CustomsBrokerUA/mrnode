import {beforeEach,describe,expect,it,vi} from 'vitest';
const {auth,findMany,scope,online,tokenMode}=vi.hoisted(()=>({auth:vi.fn(),findMany:vi.fn(),scope:vi.fn(),online:vi.fn(),tokenMode:vi.fn()}));
vi.mock('@/auth',()=>({auth}));
vi.mock('@/lib/db',()=>({db:{userCompany:{findMany}}}));
vi.mock('@/lib/background-sync-config',()=>({getBackgroundSyncCompanyWhere:scope}));
vi.mock('@/lib/background-sync-mode',()=>({isOnlineOnlyBackgroundSync:online,isTokenBasedBackgroundSync:tokenMode}));
import {GET} from '../route';
describe('account-wide driver company discovery',()=>{
 beforeEach(()=>{vi.resetAllMocks();auth.mockResolvedValue({user:{id:'user-a',email:'a@example.test'}});scope.mockReturnValue({isActive:true,deletedAt:null,customsToken:{not:null,notIn:['']}});online.mockReturnValue(true);tokenMode.mockReturnValue(true);findMany.mockResolvedValue([{companyId:'allowed-1'},{companyId:'allowed-2'}]);});
 it('lists only currently active OWNER/MEMBER companies with token in the existing approved scope; returns IDs only',async()=>{
  const response=await GET();expect(response.status).toBe(200);
  expect(await response.json()).toEqual({enabled:true,companyIds:['allowed-1','allowed-2']});
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(findMany).toHaveBeenCalledWith({where:{userId:'user-a',isActive:true,role:{in:['OWNER','MEMBER']},company:scope()},select:{companyId:true},orderBy:{companyId:'asc'}});
 });
 it('returns no companies for unauthenticated access',async()=>{
  auth.mockResolvedValue(null);const response=await GET();expect(response.status).toBe(401);expect(findMany).not.toHaveBeenCalled();
 });
 it('returns disabled without touching the company database for demo or disabled modes',async()=>{
  auth.mockResolvedValue({user:{id:'demo',email:'TEST@gmail.com'}});expect(await (await GET()).json()).toEqual({enabled:false,companyIds:[]});
  auth.mockResolvedValue({user:{id:'u',email:'u@example.test'}});online.mockReturnValue(false);expect(await (await GET()).json()).toEqual({enabled:false,companyIds:[]});
  expect(findMany).not.toHaveBeenCalled();
 });
 it('fails closed on database error',async()=>{
  findMany.mockRejectedValue(new Error('database unavailable'));const response=await GET();expect(response.status).toBe(503);expect(await response.json()).toEqual({enabled:false,companyIds:[]});
 });
});
