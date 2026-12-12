// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/auth', () => ({ auth }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const url = new URL(process.env.DATABASE_URL || 'postgresql://127.0.0.1:1/disabled');
const enabled = process.env.MRNODE_MODERATION_TEST_DB === '1' && url.hostname === '127.0.0.1' && url.pathname === '/mrnode_moderation_test';
const adminEmail = 'andrii@brokerua.com';
const password = 'isolated-fixture-password-991';
const account = {kind:'user', id:'mod-owner'} as const;
const company = {kind:'company', id:'mod-archived'} as const;
const otherCompany = {kind:'company', id:'mod-other'} as const;
let db: typeof import('@/lib/db').db;
let actions: typeof import('@/actions/admin-moderation');
const signIn = () => auth.mockResolvedValue({user:{id:'mod-admin', email:adminEmail}});
async function checkedPreview(target: typeof account | typeof company | typeof otherCompany) {
    const preview = await actions.previewAdminDeletion(target);
    if (!preview.impact) throw new Error(preview.error);
    return { ...preview, confirmation:preview.impact.confirmation, password };
}

describe.runIf(enabled)('guarded admin deletion on isolated PostgreSQL', () => {
    beforeAll(async () => {
        vi.stubEnv('AUTH_SECRET', 'local-moderation-fixtures-secret-over-32-bytes');
        ({db} = await import('@/lib/db'));
        actions = await import('@/actions/admin-moderation');
        await db.company.createMany({ data: [
            {id:company.id, name:'Synthetic archived', edrpou:'91651030', deletedAt:new Date(), isActive:false},
            {id:otherCompany.id, name:'Synthetic retained', edrpou:'91651031'},
        ] });
        await db.user.createMany({ data:[
            {id:'mod-admin',email:adminEmail,passwordHash:await bcrypt.hash(password,4),role:'ADMIN'},
            {id:account.id,email:'owner@moderation.test'},
            {id:'mod-other-owner',email:'other-owner@moderation.test'},
            {id:'mod-participant',email:'participant@moderation.test',activeCompanyId:company.id,companyId:company.id},
        ] });
        await db.userCompany.createMany({data:[
            {userId:account.id,companyId:company.id,role:'OWNER'},
            {userId:'mod-participant',companyId:company.id,role:'MEMBER'},
            {userId:account.id,companyId:otherCompany.id,role:'OWNER'},
            {userId:'mod-other-owner',companyId:otherCompany.id,role:'OWNER'},
        ]});
        await db.declaration.createMany({data:[
            {id:'mod-removed-declaration',companyId:company.id},
            {id:'mod-kept-declaration',companyId:otherCompany.id},
        ]});
        await db.declarationComment.create({data:{declarationId:'mod-kept-declaration',userId:account.id,text:'synthetic retained comment'}});
        await db.notification.createMany({data:[
            {id:'mod-removed-notification',userId:'mod-participant',type:'COMPANY_INVITE',title:'Test',message:'Test',data:{companyId:company.id}},
            {id:'mod-kept-notification',userId:'mod-participant',type:'COMPANY_INVITE',title:'Test',message:'Test',data:{companyId:otherCompany.id}},
        ]});
    });
    afterAll(async()=>{vi.unstubAllEnvs();if(db) await db.$disconnect();});

    it('rejects a non-admin and protects the admin account', async () => {
        signIn();
        const preview = await checkedPreview(company);
        auth.mockResolvedValue({user:{id:'mod-participant',email:'participant@moderation.test'}});
        expect(await actions.previewAdminDeletion(company)).toHaveProperty('error');
        expect(await actions.executeAdminDeletion(company,preview)).toHaveProperty('error');
        auth.mockResolvedValue({user:{id:'mod-participant',email:adminEmail}});
        expect(await actions.previewAdminDeletion(company)).toHaveProperty('error');
        signIn();
        expect(await actions.previewAdminDeletion({kind:'user',id:'mod-admin'})).toMatchObject({impact:{blocked:expect.any(String)}});
    });

    it('blocks an active company and a last owner, even with a valid preview', async () => {
        signIn();
        for (const target of [otherCompany, account] as const) {
            const preview = await checkedPreview(target);
            expect(preview.impact.blocked).toBeTruthy();
            expect(await actions.executeAdminDeletion(target,preview)).toHaveProperty('error');
        }
    });

    it('rejects wrong password, mismatched declaration scope and expired or stale proof', async () => {
        signIn();
        const preview = await checkedPreview(company);
        expect(await actions.executeAdminDeletion(company,{...preview,password:'wrong'})).toHaveProperty('error');
        expect(await actions.executeAdminDeletion(company,{...preview,confirmation:'other'})).toHaveProperty('error');
        expect(await actions.executeAdminDeletion(otherCompany,preview)).toHaveProperty('error');
        expect(await actions.executeAdminDeletion(company,{...preview,expires:Date.now()-1})).toHaveProperty('error');
        await db.declaration.create({data:{id:'mod-second-declaration',companyId:company.id}});
        expect(await actions.executeAdminDeletion(company,preview)).toHaveProperty('error');
        expect(await db.declaration.count({where:{companyId:company.id}})).toBe(2);
    });

    it('rolls back declarations and notifications if the final audit record cannot be written', async () => {
        signIn();
        const preview = await checkedPreview(company);
        await db.$executeRaw`ALTER TABLE "OperationLog" ADD CONSTRAINT "mod_test_fail_audit" CHECK ("operation" <> 'ADMIN_PURGE_COMPANY')`;
        try {
            expect(await actions.executeAdminDeletion(company,preview)).toHaveProperty('error');
            expect(await db.company.count({where:{id:company.id}})).toBe(1);
            expect(await db.declaration.count({where:{companyId:company.id}})).toBe(2);
            expect(await db.notification.findUnique({where:{id:'mod-removed-notification'}})).not.toBeNull();
        } finally {
            await db.$executeRaw`ALTER TABLE "OperationLog" DROP CONSTRAINT "mod_test_fail_audit"`;
        }
    });

    it('finds an ordinary or archived company by its own code without broadening search via anomaly filters', async () => {
        signIn();
        const {listCompanyAnomalies} = await import('@/actions/admin-companies');
        expect(await listCompanyAnomalies({query:'91651030'})).toMatchObject({total:0});
        expect(await listCompanyAnomalies({query:'91651030',includeDeleted:true})).toMatchObject({
            total:1, companies:[{id:company.id}],
        });
        expect(await listCompanyAnomalies({query:'91651030',includeDeleted:true,onlyMultiOwner:true})).toMatchObject({total:0});
    });

    it('purges only the selected archived company, then removes its former owner without deleting the co-owned archive', async () => {
        signIn();
        const companyPreview = await checkedPreview(company);
        expect(companyPreview.impact.counts.declarations).toBe(2);
        expect(await actions.executeAdminDeletion(company,companyPreview)).toEqual({success:true});
        expect(await db.company.count({where:{id:company.id}})).toBe(0);
        expect(await db.declaration.count({where:{companyId:company.id}})).toBe(0);
        expect(await db.user.findUnique({where:{id:'mod-participant'},select:{activeCompanyId:true,companyId:true}})).toEqual({activeCompanyId:null,companyId:null});
        expect(await db.notification.findUnique({where:{id:'mod-removed-notification'}})).toBeNull();
        expect(await db.notification.findUnique({where:{id:'mod-kept-notification'}})).not.toBeNull();
        expect(await actions.executeAdminDeletion(company,companyPreview)).toHaveProperty('error');
        const userPreview = await checkedPreview(account);
        expect(userPreview.impact.blocked).toBeNull();
        expect(await actions.executeAdminDeletion(account,userPreview)).toEqual({success:true});
        expect(await db.user.count({where:{id:account.id}})).toBe(0);
        expect(await db.declaration.count({where:{companyId:otherCompany.id}})).toBe(1);
        expect(await db.declarationComment.count({where:{declarationId:'mod-kept-declaration'}})).toBe(1);
        expect(await db.operationLog.findMany({orderBy:{createdAt:'asc'},select:{operation:true,companyId:true,userId:true,meta:true}}))
            .toMatchObject([
                {operation:'ADMIN_PURGE_COMPANY',companyId:null,userId:'mod-admin',meta:{targetId:company.id,declarations:2}},
                {operation:'ADMIN_DELETE_USER',companyId:null,userId:'mod-admin',meta:{targetId:account.id}},
            ]);
    });
});
