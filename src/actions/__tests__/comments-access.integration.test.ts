// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/auth', () => ({ auth }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const dsn = new URL(process.env.DATABASE_URL ?? 'postgresql://127.0.0.1:1/disabled');
const enabled = process.env.MRNODE_COMMENT_ACCESS_TEST_DB === '1' && dsn.hostname === '127.0.0.1'
    && dsn.pathname === '/mrnode_comment_test';
const company = 'comment-test-company';
const other = 'comment-test-other';
const declarationId = 'comment-test-declaration';
const roles = ['OWNER','MEMBER','VIEWER','REVOKED','UNRELATED'] as const;
type Role = typeof roles[number];
const actorId = (role:Role) => 'comment-test-'+role;
const email = (role:Role) => role.toLowerCase()+'@comments.example.test';
const signIn = (role:Role) => auth.mockResolvedValue({user:{id: actorId(role),email:email(role)}});
let db: typeof import('@/lib/db').db;
let comments: typeof import('@/actions/comments');
const unavailable = {success:false,error:'Коментарі недоступні.'};

describe.runIf(enabled)('declaration comments with isolated PostgreSQL', () => {
    beforeAll(async()=>{
        ({db}=await import('@/lib/db'));
        comments=await import('@/actions/comments');
        await db.company.createMany({data:[
            {id:company,edrpou:'02677880',name:'Synthetic company'},
            {id:other,edrpou:'02677881',name:'Synthetic other'},
        ]});
        await db.declaration.create({data:{id:declarationId,companyId:company}});
        for(const role of roles) await db.user.create({data:{
            id:actorId(role),email:email(role),passwordHash:'unused',
            // MEMBER can work on a declaration from an authorized, non-active company.
            activeCompanyId:role==='MEMBER'||role==='UNRELATED'?other:company,
            companies:{create:{
                companyId:role==='UNRELATED'?other:company,
                role:role==='UNRELATED'||role==='REVOKED'?'MEMBER':role, isActive:role!=='REVOKED',
            }},
        }});
    });

    afterAll(async()=>{
        if(!db) return;
        await db.declaration.deleteMany({where:{companyId:company}});
        await db.userCompany.deleteMany({where:{companyId:{in:[company,other]}}});
        await db.user.deleteMany({where:{id:{in:roles.map(actorId)}}});
        await db.company.deleteMany({where:{id:{in:[company,other]}}});
        await db.$disconnect();
    });

    it('allows active OWNER and MEMBER to manage shared comments on an authorized declaration',async()=>{
        signIn('OWNER');
        expect(await comments.getCommentsByDeclarationId(declarationId)).toEqual({success:true,canWrite:true,data:[]});
        const created=await comments.createComment(declarationId,' Synthetic one ');
        expect(created).toMatchObject({success:true,data:{text:'Synthetic one'}});
        if(!created.success) throw new Error('comment not created');
        expect(Object.keys(created.data).sort()).toEqual(['createdAt','id','text','updatedAt']);
        signIn('MEMBER');
        expect(await comments.getCommentsByDeclarationId(declarationId)).toMatchObject({success:true,canWrite:true,data:[{id:created.data.id}]});
        expect(await comments.updateComment(created.data.id,'Synthetic edit')).toMatchObject({success:true,data:{text:'Synthetic edit'}});
        expect(await comments.deleteComment(created.data.id)).toEqual({success:true});
    });

    it('allows read-only access for VIEWER, with no mutations',async()=>{
        signIn('OWNER');
        const created=await comments.createComment(declarationId,'Synthetic original');
        if(!created.success) throw new Error('comment not created');
        signIn('VIEWER');
        expect(await comments.getCommentsByDeclarationId(declarationId)).toMatchObject({success:true,canWrite:false,data:[{text:'Synthetic original'}]});
        expect(await comments.createComment(declarationId,'Not added')).toEqual(unavailable);
        expect(await comments.updateComment(created.data.id,'Not changed')).toEqual(unavailable);
        expect(await comments.deleteComment(created.data.id)).toEqual(unavailable);
        expect(await db.declarationComment.findUnique({where:{id:created.data.id}})).toMatchObject({text:'Synthetic original'});
    });

    it('denies missing access and inactive companies without disclosing whether the record exists',async()=>{
        signIn('OWNER');
        const created=await comments.createComment(declarationId,'Synthetic access check');
        if(!created.success) throw new Error('comment not created');
        const assertDenied=async()=>{
            expect(await comments.getCommentsByDeclarationId(declarationId)).toEqual(unavailable);
            expect(await comments.getCommentsByDeclarationId('comment-test-absent')).toEqual(unavailable);
            expect(await comments.createComment(declarationId,'Not added')).toEqual(unavailable);
            expect(await comments.updateComment(created.data.id,'Not changed')).toEqual(unavailable);
            expect(await comments.deleteComment(created.data.id)).toEqual(unavailable);
        };
        for(const role of ['REVOKED','UNRELATED'] as const){ signIn(role); await assertDenied(); }
        auth.mockResolvedValue(null); await assertDenied();
        signIn('OWNER');
        await db.company.update({where:{id:company},data:{isActive:false}});
        try { await assertDenied(); }
        finally { await db.company.update({where:{id:company},data:{isActive:true}}); }
    });
});
