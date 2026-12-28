// @vitest-environment node
import {beforeEach,describe,expect,it,vi} from 'vitest';

const f=vi.hoisted(()=>({auth:vi.fn(),access:vi.fn(),members:vi.fn(),auditLogs:vi.fn(),operationLogs:vi.fn(),invitations:vi.fn(),target:vi.fn(),update:vi.fn(),updateMany:vi.fn(),deleteMany:vi.fn(),invitationFind:vi.fn(),invitationUpdate:vi.fn(),inviteCreate:vi.fn(),companyFind:vi.fn(),companyScopedFind:vi.fn(),companyUpdate:vi.fn(),userFindFirst:vi.fn(),audit:vi.fn(),user:vi.fn(),tx:vi.fn()}));
vi.mock('@/auth',()=>({auth:f.auth}));
vi.mock('@/lib/company-access',()=>({checkCompanyAccess:f.access}));
vi.mock('next/cache',()=>({revalidatePath:vi.fn()}));
vi.mock('@/lib/db',()=>({db:{userCompany:{findMany:f.members,findUnique:f.target,update:f.update,updateMany:f.updateMany},companyAuditLog:{findMany:f.auditLogs,create:f.audit},operationLog:{findMany:f.operationLogs},companyInvitation:{findMany:f.invitations,findUnique:f.invitationFind},company:{findUnique:f.companyFind,update:f.companyUpdate},user:{findUnique:f.user,findFirst:f.userFindFirst},$transaction:f.tx}}));

import {getCompanyMembers,getCompanyAuditLog,getCompanyOperationLogs,getInvitations,updateMemberRole,removeCompanyMember,cancelInvitation,inviteUser,deleteCompany,restoreCompany} from '../companies';

const companyId='synthetic-company-a', actor='synthetic-actor', target='synthetic-target';
const user={id:actor,email:'actor@example.invalid',name:'Fictional actor'};
const now=new Date('2026-12-28T12:00:00Z');
const member={id:'membership-target',companyId,userId:target,role:'MEMBER',isActive:true,user:{email:'target@example.invalid',fullName:'Fictional member'},createdAt:now};
const audit={id:'synthetic-audit',userId:actor,userName:'Fictional actor',action:'CHANGE_ROLE',targetUserId:target,targetUserName:'Fictional target',oldValue:'VIEWER',newValue:'MEMBER',details:'synthetic audit',createdAt:now};
const operation={id:'synthetic-operation',operation:'SYNC',status:'success',details:'synthetic operation',meta:{fixture:true},startedAt:now,finishedAt:now,durationMs:1,createdAt:now};
const invitation={id:'synthetic-invite',email:'invite@example.invalid',role:'VIEWER',status:'PENDING',expiresAt:new Date('2099-12-31T00:00:00Z'),createdAt:now,acceptedAt:null};
const allowed=(role:'OWNER'|'MEMBER'|'VIEWER')=>({success:true,companyId,role});
const denied={success:false,error:'Доступ до компанії заборонено'};
const roles=['OWNER','MEMBER','VIEWER'] as const;

beforeEach(()=>{
    vi.resetAllMocks();f.auth.mockResolvedValue({user});f.access.mockResolvedValue(allowed('OWNER'));
    f.members.mockResolvedValue([member]);f.auditLogs.mockResolvedValue([audit]);f.operationLogs.mockResolvedValue([operation]);f.invitations.mockResolvedValue([invitation]);
    f.target.mockResolvedValue(member);f.update.mockResolvedValue(member);f.updateMany.mockResolvedValue({count:1});f.deleteMany.mockResolvedValue({count:1});f.invitationFind.mockResolvedValue({...invitation,companyId});f.invitationUpdate.mockResolvedValue({count:1});f.inviteCreate.mockResolvedValue({id:"synthetic-created-invite"});f.companyFind.mockResolvedValue({id:companyId,name:"Fictional company",deletedAt:null});f.companyScopedFind.mockResolvedValue({id:companyId,name:"Fictional company"});f.companyUpdate.mockResolvedValue({id:companyId});f.userFindFirst.mockResolvedValue(null);f.user.mockResolvedValue(member.user);f.audit.mockResolvedValue({});
    f.tx.mockImplementation(async (callback)=>callback({userCompany:{update:f.update,updateMany:f.updateMany,findUnique:f.target,deleteMany:f.deleteMany},companyInvitation:{updateMany:f.invitationUpdate,create:f.inviteCreate},company:{findFirst:f.companyScopedFind},companyAuditLog:{create:f.audit},user:{findUnique:f.user}}));
});

describe('explicit company role contracts',()=>{
    it.each(roles)('allows read-only members and company history for active %s',async role=>{
        f.access.mockResolvedValue(allowed(role));
        expect(await getCompanyMembers(companyId)).toMatchObject({success:true,members:[{userId:target}]});
        expect(await getCompanyAuditLog(companyId)).toMatchObject({success:true,logs:[{id:audit.id}]});
    });
    it.each(roles)('restricts operation logs and invitations by %s role',async role=>{
        f.access.mockResolvedValue(allowed(role));
        const operations=await getCompanyOperationLogs(companyId),invites=await getInvitations(companyId);
        if(role==='VIEWER')expect(operations).toHaveProperty('error');else expect(operations).toHaveProperty('success',true);
        if(role==='OWNER')expect(invites).toHaveProperty('success',true);else expect(invites).toHaveProperty('error');
    });
    it.each(['MEMBER','VIEWER'] as const)('denies role mutation to %s',async role=>{
        f.access.mockResolvedValue(allowed(role));expect(await updateMemberRole(companyId,target,'VIEWER')).toHaveProperty('error');
        expect(f.update).not.toHaveBeenCalled();expect(f.updateMany).not.toHaveBeenCalled();
    });
    it.each(['OWNER','ADMIN','UNKNOWN'])('rejects malformed runtime target role %s even for owner',async role=>{
        expect(await updateMemberRole(companyId,target,role as 'MEMBER')).toHaveProperty('error');
        expect(f.update).not.toHaveBeenCalled();expect(f.updateMany).not.toHaveBeenCalled();expect(f.audit).not.toHaveBeenCalled();
    });
    it('preserves ordinary owner role changes',async()=>{
        expect(await updateMemberRole(companyId,target,'VIEWER')).toMatchObject({success:true});
        expect(f.update.mock.calls.length+f.updateMany.mock.calls.length).toBe(1);
    });
    it('denies an already-revoked membership for every explicit read and role change',async()=>{
        f.access.mockResolvedValue(denied);
        for(const read of [getCompanyMembers,getCompanyAuditLog,getCompanyOperationLogs,getInvitations])expect(await read(companyId)).toHaveProperty('error');
        expect(await updateMemberRole(companyId,target,'VIEWER')).toHaveProperty('error');
        expect(f.members).not.toHaveBeenCalled();expect(f.auditLogs).not.toHaveBeenCalled();expect(f.operationLogs).not.toHaveBeenCalled();expect(f.invitations).not.toHaveBeenCalled();expect(f.update).not.toHaveBeenCalled();
    });
    it.each([
        ['members',getCompanyMembers],['audit log',getCompanyAuditLog],['operation log',getCompanyOperationLogs],['invitations',getInvitations],
    ] as const)('withholds %s if membership is revoked after initial check',async(_name,read)=>{
        f.access.mockResolvedValueOnce(allowed('OWNER')).mockResolvedValue(denied);
        const result=await read(companyId);
        expect(result).toHaveProperty('error');expect(result).not.toHaveProperty('success',true);
    });
    it.each([getCompanyOperationLogs,getInvitations])('does not return restricted data if the owner becomes a viewer while reading',async read=>{
        f.access.mockResolvedValueOnce(allowed('OWNER')).mockResolvedValue(allowed('VIEWER'));
        expect(await read(companyId)).toHaveProperty('error');
    });
    it('binds all sensitive reads to a current exact-company membership in SQL',async()=>{
        await getCompanyMembers(companyId);await getCompanyAuditLog(companyId);await getCompanyOperationLogs(companyId);await getInvitations(companyId);
        const scope=(roles:string[])=>({deletedAt:null,userCompanies:{some:{userId:actor,isActive:true,role:{in:roles}}}});
        expect(f.members).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({companyId,company:scope(['OWNER','MEMBER','VIEWER'])})}));
        expect(f.auditLogs).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({companyId,company:scope(['OWNER','MEMBER','VIEWER'])})}));
        expect(f.operationLogs).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({companyId,company:scope(['OWNER','MEMBER'])})}));
        for(const args of f.invitations.mock.calls)expect(args[0].where).toMatchObject({companyId,company:scope(['OWNER'])});
    });
    it('binds member removal to a current owner in the actual mutation',async()=>{
        f.deleteMany.mockImplementation(async ({where})=>({count:where.company?.userCompanies?.some?.userId===actor?0:1}));
        expect(await removeCompanyMember(companyId,target)).toHaveProperty('error');
        expect(f.audit).not.toHaveBeenCalled();expect(f.invitationUpdate).not.toHaveBeenCalled();
    });
    it('binds invitation cancellation to a current owner in the actual mutation',async()=>{
        f.invitationUpdate.mockImplementation(async ({where})=>({count:where.company?.userCompanies?.some?.userId===actor?0:1}));
        expect(await cancelInvitation(companyId,invitation.id)).toHaveProperty('error');expect(f.audit).not.toHaveBeenCalled();
    });
    it('does not create an invitation if current owner membership vanished in the transaction',async()=>{
        f.companyScopedFind.mockResolvedValue(null);
        expect(await inviteUser(companyId,'fixture-invited@example.invalid','MEMBER')).toHaveProperty('error');
        expect(f.inviteCreate).not.toHaveBeenCalled();expect(f.audit).not.toHaveBeenCalled();
    });
    it('permits ordinary owner invitation creation in an authorized scoped transaction',async()=>{
        expect(await inviteUser(companyId,'fixture-invited@example.invalid','VIEWER')).toHaveProperty('success',true);
        expect(f.inviteCreate).toHaveBeenCalledOnce();
    });
    it.each(['delete','restore'] as const)('refuses company %s when current owner predicate cannot match',async action=>{
        if(action==='restore')f.companyFind.mockResolvedValue({id:companyId,deletedAt:new Date(Date.now()-86400000)});
        f.companyUpdate.mockImplementation(async ({where})=>{
            if(where.userCompanies?.some?.userId===actor)throw Object.assign(Error('synthetic stale actor'),{code:'P2025'});
            return {id:companyId};
        });
        expect(await (action==='delete'?deleteCompany(companyId):restoreCompany(companyId))).toHaveProperty('error');
        expect(f.audit).not.toHaveBeenCalled();
    });
    it('preserves ordinary owner removal and cancellation for valid targets',async()=>{
        expect(await removeCompanyMember(companyId,target)).toMatchObject({success:true});
        expect(await cancelInvitation(companyId,invitation.id)).toMatchObject({success:true});
    });
    it('does not write role after owner authority disappears during target lookup',async()=>{
        f.access.mockResolvedValueOnce(allowed('OWNER')).mockResolvedValue(denied);
        f.updateMany.mockResolvedValue({count:0});
        expect(await updateMemberRole(companyId,target,'VIEWER')).toHaveProperty('error');
        expect(f.update).not.toHaveBeenCalled();expect(f.audit).not.toHaveBeenCalled();
    });
});
