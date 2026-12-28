// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_EMAIL } from '@/lib/google-auth-policy';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/auth', () => ({ auth }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/crypto', () => ({ encrypt: async () => 'encrypted-fake-token-B' }));
const url = new URL(process.env.DATABASE_URL || 'postgresql://127.0.0.1:1/disabled');
const enabled = process.env.MRNODE_ADMIN_ACCESS_TEST_DB === '1' &&
  url.hostname === '127.0.0.1' && url.pathname === '/mrnode_admin_access_test';
const admin = { id: 'access-admin', email: 'andrii@brokerua.com' };
const member = { id: 'access-member', email: 'member@example.test' };
const owner = { id: 'access-owner', email: 'owner@example.test' };
const demo = { id: 'access-demo', email: DEMO_EMAIL };
const first = { id: 'access-first', name: 'Перша тестова компанія', edrpou: '90001230' };
const second = { id: 'access-second', name: 'Друга тестова компанія', edrpou: '90001231' };
const archived = { id: 'access-archived', name: 'Видалена тестова компанія', edrpou: '90001232' };
const demoCompany = { id: 'access-demo-company', name: 'Тестове публічне демо', edrpou: '90001233' };
let db: typeof import('@/lib/db').db;
let actions: typeof import('@/actions/admin');
let companies: typeof import('@/actions/admin-companies');
const membership = (userId: string, companyId: string) => db.userCompany.findUnique({ where: { userId_companyId: { userId, companyId } } });
const active = (id: string) => db.user.findUnique({ where: { id }, select: { activeCompanyId: true, companyId: true } });

describe.runIf(enabled)('admin access and company selection on isolated PostgreSQL', () => {
  beforeAll(async () => {
    ({ db } = await import('@/lib/db'));
    actions = await import('@/actions/admin');
    companies = await import('@/actions/admin-companies');
    await db.company.createMany({ data: [first, second, { ...archived, deletedAt: new Date(), isActive: false }, demoCompany] });
    await db.user.createMany({ data: [admin, member, owner, demo] });
  });
  beforeEach(async () => {
    auth.mockResolvedValue({ user: admin });
    await db.operationLog.deleteMany();
    await db.userCompany.deleteMany();
    await db.user.update({ where: { id: member.id }, data: { activeCompanyId: first.id, companyId: first.id } });
    await db.user.update({ where: { id: demo.id }, data: { activeCompanyId: demoCompany.id, companyId: demoCompany.id } });
    await db.userCompany.createMany({ data: [
      { userId: member.id, companyId: first.id, role: 'VIEWER' },
      { userId: owner.id, companyId: first.id, role: 'OWNER' },
      { userId: demo.id, companyId: demoCompany.id, role: 'OWNER' },
    ] });
  });
  afterAll(async () => { if (db) await db.$disconnect(); });

  it('updates only the explicitly selected company with current role and no active-company mutation', async () => {
    const { getCompanyInfo, updateCustomsToken } = await import('@/actions/company');
    const { getSyncSettings, updateSyncSettings } = await import('@/actions/company-settings');
    await db.company.update({where:{id:first.id},data:{customsToken:'encrypted-fake-token-A',syncSettings:{requestDelay:2}}});
    await db.company.update({where:{id:second.id},data:{customsToken:null,syncSettings:{requestDelay:4}}});
    await db.userCompany.create({data:{userId:member.id,companyId:second.id,role:'OWNER'}});
    auth.mockResolvedValue({user:member});
    const form=new FormData();form.set('customsToken','never-a-real-token');form.set('requestDelay','7');
    try {
      expect(await getCompanyInfo(second.id)).toMatchObject({id:second.id,role:'OWNER',hasToken:false});
      expect(await getSyncSettings(second.id,'selected')).toMatchObject({success:true,settings:{requestDelay:4}});
      expect(await updateCustomsToken(form,second.id,false,'selected')).toMatchObject({success:true});
      expect(await updateSyncSettings(form,second.id,'selected')).toMatchObject({success:true});
      expect(await active(member.id)).toMatchObject({activeCompanyId:first.id});
      expect(await db.company.findUniqueOrThrow({where:{id:first.id}})).toMatchObject({
        customsToken:'encrypted-fake-token-A',syncSettings:{requestDelay:2},
      });
      const saved=await db.company.findUniqueOrThrow({where:{id:second.id}});
      expect(saved).toMatchObject({customsToken:'encrypted-fake-token-B',syncSettings:{requestDelay:7}});
      expect(await getCompanyInfo(second.id)).not.toHaveProperty('customsToken');
      await db.userCompany.update({where:{userId_companyId:{userId:member.id,companyId:second.id}},data:{role:'VIEWER'}});
      expect(await updateCustomsToken(form,second.id,false,'selected')).toHaveProperty('error');
      expect(await updateSyncSettings(form,second.id,'selected')).toMatchObject({success:false});
      await db.userCompany.update({where:{userId_companyId:{userId:member.id,companyId:second.id}},data:{isActive:false}});
      expect(await getCompanyInfo(second.id)).toBeNull();
      expect(await getSyncSettings(second.id,'selected')).toMatchObject({success:false});
      expect(await updateCustomsToken(form,second.id,false,'selected')).toHaveProperty('error');
      expect(await updateSyncSettings(form,second.id,'selected')).toMatchObject({success:false});
      expect(await db.company.findUniqueOrThrow({where:{id:second.id}})).toEqual(saved);
    } finally {
      await db.company.updateMany({where:{id:{in:[first.id,second.id]}},data:{customsToken:null,syncSettings:{}}});
    }
  });

  it('grants and logs access without changing the selected company or downgrading an existing role', async () => {
    const request = { userEmail: member.email, companyEdrpou: second.edrpou };
    expect(await actions.attachCompanyToUser(request)).toMatchObject({ success: true, company: { name: second.name } });
    expect(await actions.attachCompanyToUser(request)).toHaveProperty('success', true);
    expect(await actions.attachCompanyToUser({ ...request, companyEdrpou: first.edrpou })).toHaveProperty('success', true);
    expect(await active(member.id)).toEqual({ activeCompanyId: first.id, companyId: first.id });
    expect(await membership(member.id, first.id)).toHaveProperty('role', 'VIEWER');
    expect(await membership(member.id, second.id)).toMatchObject({ role: 'MEMBER', isActive: true });
    expect(await db.operationLog.count({ where: { operation: 'ADMIN_SET_USER_COMPANY_ACCESS' } })).toBe(1);
  });

  it('selects only a company with active access and falls back when that access is revoked', async () => {
    const target = { userId: member.id, companyId: second.id };
    expect(await actions.adminSetUserActiveCompany(target)).toHaveProperty('error');
    expect(await membership(member.id, second.id)).toBeNull();
    expect(await companies.adminAttachUserToCompany({ companyId: second.id, userEmail: member.email, role: 'VIEWER' })).toHaveProperty('success', true);
    expect(await active(member.id)).toHaveProperty('activeCompanyId', first.id);
    expect(await actions.adminSetUserActiveCompany(target)).toHaveProperty('success', true);
    expect(await active(member.id)).toEqual({ activeCompanyId: second.id, companyId: second.id });
    expect(await actions.adminSetUserCompanyAccess({ ...target, isActive: false })).toHaveProperty('success', true);
    expect(await active(member.id)).toEqual({ activeCompanyId: first.id, companyId: first.id });
    expect(await membership(member.id, second.id)).toHaveProperty('isActive', false);
  });

  it('keeps the public demo isolated across all admin grant paths and permits revoking non-demo links', async () => {
    const target = { userId: demo.id, companyId: second.id };
    // Model an inactive legacy link without giving the fixture access to this company.
    await db.userCompany.create({ data: { ...target, role: 'MEMBER', isActive: false } });
    expect(await actions.attachCompanyToUser({ userEmail: demo.email.toUpperCase(), companyEdrpou: second.edrpou })).toHaveProperty('error');
    expect(await actions.adminSetUserCompanyAccess({ ...target, isActive: true })).toHaveProperty('error');
    expect(await companies.adminAttachUserToCompany({ companyId: second.id, userEmail: demo.email, role: 'OWNER', replaceOwner: true })).toHaveProperty('error');
    expect(await membership(demo.id, second.id)).toHaveProperty('isActive', false);
    expect(await actions.adminSetUserCompanyAccess({ ...target, isActive: false })).toHaveProperty('success', true);
    expect(await active(demo.id)).toHaveProperty('activeCompanyId', demoCompany.id);
    expect(await db.operationLog.count()).toBe(0);
    expect(await actions.listUsersWithCompanies({ query: demo.email })).toMatchObject({ users: [{ isDemoAccount: true, canDeleteAccount: false }] });
    expect(await actions.listUsersWithCompanies({ query: admin.email })).toMatchObject({ users: [{ isDemoAccount: false, canDeleteAccount: false }] });
  });

  it('keeps company member, audit, operation and invitation reads scoped to current roles in PostgreSQL', async () => {
    const scoped = await import('@/actions/companies');
    const ownerLog='scope-owner-audit', foreignLog='scope-foreign-audit';
    const firstInvite='scope-first-invite', foreignInvite='scope-foreign-invite';
    await db.companyAuditLog.createMany({data:[
      {id:ownerLog,companyId:first.id,userId:owner.id,action:'FIXTURE',details:'fictional only'},
      {id:foreignLog,companyId:second.id,userId:owner.id,action:'FIXTURE',details:'fictional foreign'},
    ]});
    await db.operationLog.createMany({data:[
      {id:'scope-first-operation',companyId:first.id,operation:'FIXTURE',status:'success'},
      {id:'scope-foreign-operation',companyId:second.id,operation:'FIXTURE',status:'success'},
    ]});
    await db.companyInvitation.createMany({data:[
      {id:firstInvite,companyId:first.id,email:'first-invite@example.invalid',role:'VIEWER',token:'fixture-first-token',invitedBy:owner.id,expiresAt:new Date('2099-12-31')},
      {id:foreignInvite,companyId:second.id,email:'foreign-invite@example.invalid',role:'VIEWER',token:'fixture-foreign-token',invitedBy:owner.id,expiresAt:new Date('2099-12-31')},
    ]});
    try {
      auth.mockResolvedValue({user:owner});
      expect(await scoped.getCompanyMembers(first.id)).toMatchObject({success:true,members:expect.arrayContaining([expect.objectContaining({userId:member.id,role:'VIEWER'})])});
      const log=await scoped.getCompanyAuditLog(first.id);
      expect(log).toMatchObject({success:true,logs:expect.arrayContaining([expect.objectContaining({id:ownerLog})])});
      expect(log.logs).not.toEqual(expect.arrayContaining([expect.objectContaining({id:foreignLog})]));
      expect(await scoped.getCompanyOperationLogs(first.id)).toMatchObject({success:true,logs:[expect.objectContaining({id:'scope-first-operation'})]});
      expect(await scoped.getInvitations(first.id)).toMatchObject({success:true,invitations:[expect.objectContaining({id:firstInvite})]});
      for(const read of [scoped.getCompanyMembers,scoped.getCompanyAuditLog,scoped.getCompanyOperationLogs,scoped.getInvitations])expect(await read(second.id)).toHaveProperty('error');
      expect(await scoped.updateMemberRole(first.id,member.id,'OWNER' as 'MEMBER')).toHaveProperty('error');
      expect(await membership(member.id,first.id)).toHaveProperty('role','VIEWER');
      expect(await scoped.updateMemberRole(first.id,member.id,'MEMBER')).toMatchObject({success:true});
      expect(await membership(member.id,first.id)).toHaveProperty('role','MEMBER');
      auth.mockResolvedValue({user:member});
      expect(await scoped.getCompanyOperationLogs(first.id)).toHaveProperty('success',true);
      expect(await scoped.getInvitations(first.id)).toHaveProperty('error');
      expect(await scoped.updateMemberRole(first.id,owner.id,'VIEWER')).toHaveProperty('error');
      await db.userCompany.update({where:{userId_companyId:{userId:member.id,companyId:first.id}},data:{role:'VIEWER'}});
      expect(await scoped.getCompanyMembers(first.id)).toHaveProperty('success',true);
      expect(await scoped.getCompanyAuditLog(first.id)).toHaveProperty('success',true);
      expect(await scoped.getCompanyOperationLogs(first.id)).toHaveProperty('error');
      await db.userCompany.update({where:{userId_companyId:{userId:member.id,companyId:first.id}},data:{isActive:false}});
      for(const read of [scoped.getCompanyMembers,scoped.getCompanyAuditLog,scoped.getCompanyOperationLogs,scoped.getInvitations])expect(await read(first.id)).toHaveProperty('error');
    } finally {
      await db.companyInvitation.deleteMany({where:{id:{in:[firstInvite,foreignInvite]}}});
      await db.companyAuditLog.deleteMany({where:{OR:[{id:{in:[ownerLog,foreignLog]}},{companyId:first.id,userId:owner.id,action:'CHANGE_ROLE',targetUserId:member.id}]}});
    }
  });

  it('checks actual PostgreSQL membership again when another session revokes it between permission check and query', async () => {
    const scoped=await import('@/actions/companies');
    const helper=await import('@/lib/company-access'),original=helper.checkCompanyAccess;
    const id='scope-race-fixture-audit';
    await db.companyAuditLog.create({data:{id,companyId:first.id,userId:owner.id,action:'FIXTURE',details:'fictional only'}});
    const spy=vi.spyOn(helper,'checkCompanyAccess');
    try {
      auth.mockResolvedValue({user:member});
      spy.mockImplementationOnce(async (...args)=>{
        const result=await original(...args);
        expect(result).toMatchObject({success:true,role:'VIEWER'});
        await db.userCompany.update({where:{userId_companyId:{userId:member.id,companyId:first.id}},data:{isActive:false}});
        return result;
      });
      expect(await scoped.getCompanyAuditLog(first.id)).toHaveProperty('error');
      await db.userCompany.update({where:{userId_companyId:{userId:member.id,companyId:first.id}},data:{isActive:true}});
      auth.mockResolvedValue({user:owner});
      spy.mockImplementationOnce(async (...args)=>{
        const result=await original(...args);
        expect(result).toMatchObject({success:true,role:'OWNER'});
        await db.userCompany.update({where:{userId_companyId:{userId:owner.id,companyId:first.id}},data:{role:'VIEWER'}});
        return result;
      });
      expect(await scoped.updateMemberRole(first.id,member.id,'MEMBER')).toHaveProperty('error');
      expect(await membership(member.id,first.id)).toHaveProperty('role','VIEWER');
    } finally {
      spy.mockRestore();
      await db.companyAuditLog.deleteMany({where:{id}});
    }
  });

  it('allows an authorized owner to create/cancel a fictional invite and delete/restore only the explicit test company', async () => {
    const scoped=await import('@/actions/companies');
    const fictionalEmail='role-lifecycle-invite@example.invalid';
    await db.userCompany.create({data:{userId:owner.id,companyId:second.id,role:'OWNER'}});
    auth.mockResolvedValue({user:owner});
    try {
      const created=await scoped.inviteUser(second.id,fictionalEmail,'VIEWER');
      expect(created).toMatchObject({success:true,method:'LINK'});
      const row=await db.companyInvitation.findFirstOrThrow({where:{companyId:second.id,email:fictionalEmail}});
      expect(row).toMatchObject({role:'VIEWER',invitedBy:owner.id,status:'PENDING'});
      expect(await scoped.cancelInvitation(second.id,row.id)).toMatchObject({success:true});
      expect(await db.companyInvitation.findUniqueOrThrow({where:{id:row.id}})).toHaveProperty('status','CANCELLED');
      expect(await scoped.deleteCompany(second.id)).toMatchObject({success:true});
      expect(await db.company.findUniqueOrThrow({where:{id:second.id}})).toMatchObject({isActive:false,deletedAt:expect.any(Date)});
      expect(await db.company.findUniqueOrThrow({where:{id:first.id}})).toHaveProperty('deletedAt',null);
      expect(await scoped.restoreCompany(second.id)).toMatchObject({success:true});
      expect(await db.company.findUniqueOrThrow({where:{id:second.id}})).toMatchObject({isActive:true,deletedAt:null});
    } finally {
      await db.company.update({where:{id:second.id},data:{isActive:true,deletedAt:null}});
      await db.companyInvitation.deleteMany({where:{companyId:second.id,email:fictionalEmail}});
      await db.companyAuditLog.deleteMany({where:{companyId:second.id,userId:owner.id,action:{in:['INVITE_USER','CANCEL_INVITATION','DELETE_COMPANY','RESTORE_COMPANY']}}});
    }
  });

  it('recovers legacy navigation past an older deleted membership without altering explicit link semantics', async () => {
    const {getActiveCompanyWithAccess,checkCompanyAccess}=await import('@/lib/company-access');
    await db.userCompany.create({data:{userId:member.id,companyId:archived.id,role:'OWNER',createdAt:new Date('2000-01-01')}});
    await db.user.update({where:{id:member.id},data:{activeCompanyId:null}});
    auth.mockResolvedValue({user:member});
    expect(await getActiveCompanyWithAccess()).toMatchObject({success:true,companyId:first.id,role:'VIEWER'});
    expect(await checkCompanyAccess(archived.id)).toMatchObject({success:false});
    await db.user.update({where:{id:member.id},data:{activeCompanyId:archived.id}});
    expect(await getActiveCompanyWithAccess()).toMatchObject({success:true,companyId:first.id,role:'VIEWER'});
    expect(await active(member.id)).toHaveProperty('activeCompanyId',first.id);
  });

  it('rejects a non-admin, a deleted company, and changing the last owner', async () => {
    auth.mockResolvedValue({ user: { id: member.id, email: admin.email } });
    expect(await actions.adminSetUserCompanyAccess({ userId: member.id, companyId: second.id, isActive: true })).toHaveProperty('error');
    expect(await companies.adminAttachUserToCompany({ userEmail: member.email, companyId: second.id, role: 'VIEWER' })).toHaveProperty('error');
    auth.mockResolvedValue({ user: admin });
    expect(await actions.attachCompanyToUser({ userEmail: member.email, companyEdrpou: archived.edrpou })).toHaveProperty('error');
    expect(await actions.adminSetUserCompanyAccess({ userId: owner.id, companyId: first.id, isActive: false })).toHaveProperty('error');
    expect(await companies.adminAttachUserToCompany({ companyId: first.id, userEmail: owner.email, role: 'MEMBER' })).toHaveProperty('error');
    expect(await membership(owner.id, first.id)).toMatchObject({ role: 'OWNER', isActive: true });
  });
});
