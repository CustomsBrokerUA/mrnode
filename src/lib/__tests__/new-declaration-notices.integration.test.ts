// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const ctx = vi.hoisted(() => ({ auth: vi.fn(), list: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({ auth: ctx.auth }));
vi.mock('@/lib/customs-api', () => ({ CustomsService: class { getDeclarationsList = ctx.list; } }));
vi.mock('@/lib/crypto', () => ({ decrypt: async () => 'synthetic-token' }));

const testDb = new URL(process.env.DATABASE_URL ?? 'postgresql://localhost:1/disabled');
const enabled = process.env.MRNODE_BACKGROUND_SYNC_TEST_DB === '1'
    && ['127.0.0.1','localhost'].includes(testDb.hostname) && testDb.pathname === '/mrnode_bg_test';
const companyId = 'digest-test-company';
const otherCompanyId = 'digest-test-other';
const ownerId = 'digest-test-owner';
const memberId = 'digest-test-member';
const outsiderId = 'digest-test-outsider';
const day = '2026-12-15';
let db: typeof import('../db').db;

describe.runIf(enabled)('declaration notifications with isolated PostgreSQL', () => {
    beforeAll(async () => {
        ({db} = await import('../db'));
        await db.declaration.deleteMany({where:{companyId:{in:[companyId,otherCompanyId]}}});
        await db.company.deleteMany({where:{id:{in:[companyId,otherCompanyId]}}});
        await db.user.deleteMany({where:{id:{in:[ownerId,memberId,outsiderId]}}});
        await db.user.createMany({data:[ownerId,memberId,outsiderId].map(id => ({id,email:id+'@example.net'}))});
        await db.company.createMany({data:[
            {id:companyId,name:'Компанія Альфа',edrpou:'90929901',customsToken:'encrypted-fixture'},
            {id:otherCompanyId,name:'Компанія Бета',edrpou:'90929902',customsToken:'encrypted-fixture'},
        ]});
        await db.userCompany.createMany({data:[
            {userId:ownerId,companyId,role:'OWNER'}, {userId:memberId,companyId,role:'MEMBER'},
            {userId:outsiderId,companyId:otherCompanyId,role:'OWNER'},
        ]});
    });
    afterAll(async () => {
        await db.declaration.deleteMany({where:{companyId:{in:[companyId,otherCompanyId]}}});
        await db.company.deleteMany({where:{id:{in:[companyId,otherCompanyId]}}});
        await db.user.deleteMany({where:{id:{in:[ownerId,memberId,outsiderId]}}});
        await db.$disconnect();
    });
    const row = (n:number, date='20261215', type='ІМ 40 ДЕ', status='R') =>
        ({guid:'digest-guid-'+n,MRN:'26UA99999999900'+n,ccd_status:status,ccd_type:type,ccd_submitted:date+'T120000'});
    function gateway(...rows:ReturnType<typeof row>[]) {
        ctx.list.mockResolvedValueOnce({ success:true, data:{md:rows} });
    }

    it('groups only new cleared inserts; archive scope and badge follow current membership', async () => {
        const {loadBackgroundSyncList} = await import('../background-sync-customs');
        const {getUserNotifications,getNoticeArchiveCompany,dismissNotification,markNotificationAsRead} = await import('@/actions/notifications');
        vi.useFakeTimers({toFake:['Date']});
        vi.setSystemTime(new Date('2026-12-15T21:45:00Z'));
        try {
            gateway(row(1)); // first import has no notice days
            expect(await loadBackgroundSyncList(companyId,day,day)).toMatchObject({ok:true,counts:{added:1}});
            expect(await db.notification.count({where:{userId:ownerId}})).toBe(0);
            gateway(row(1),row(2),row(2),row(3),row(4,'20261214'),row(5,'20261215','ІМ 40 ЕЕ'),row(6,'20261215','ІМ 40 ДЕ','N'));
            expect(await loadBackgroundSyncList(companyId,'2026-12-14',day,[day])).toMatchObject({ok:true,counts:{added:5,updated:1}});
            ctx.auth.mockResolvedValue({user:{id:ownerId,email:ownerId+'@example.net'}});
            const first = await getUserNotifications();
            expect(first).toMatchObject({unreadCount:1,notifications:[{title:'Нових оформлених МД: 2',message:'Компанія Альфа',
                archiveHref:expect.stringMatching(/^\/dashboard\/archive\?notice=md-[a-f0-9]{64}$/)}]});
            if ('error' in first) throw Error(first.error);
            const id = first.notifications[0].id;
            expect(await getNoticeArchiveCompany(id)).toBe(companyId);
            expect(await markNotificationAsRead(id)).toEqual({success:true});
            gateway(row(3));
            expect(await loadBackgroundSyncList(companyId,day,day,[day])).toMatchObject({ok:true,counts:{added:0,updated:1}});
            expect(await getUserNotifications()).toMatchObject({unreadCount:0,notifications:[{title:'Нових оформлених МД: 2'}]});
            expect(await dismissNotification(id)).toEqual({success:true});
            gateway(row(7));
            expect(await loadBackgroundSyncList(companyId,day,day,[day])).toMatchObject({ok:true,counts:{added:1}});
            expect(await getUserNotifications()).toMatchObject({unreadCount:0,notifications:[]});
            expect(await getUserNotifications('history')).toMatchObject({notifications:[{title:'Нових оформлених МД: 3'}]});

            ctx.auth.mockResolvedValue({user:{id:outsiderId,email:outsiderId+'@example.net'}});
            expect(await getUserNotifications()).toMatchObject({unreadCount:0,notifications:[]});
            expect(await getNoticeArchiveCompany(id)).toBeNull();

            ctx.auth.mockResolvedValue({user:{id:memberId,email:memberId+'@example.net'}});
            const member = await getUserNotifications();
            if ('error' in member) throw Error(member.error);
            expect(member.notifications).toHaveLength(1);
            const memberNotice = member.notifications[0].id;
            expect(await getNoticeArchiveCompany(memberNotice)).toBe(companyId);
            await db.userCompany.update({where:{userId_companyId:{userId:memberId,companyId}},data:{isActive:false}});
            expect(await getUserNotifications()).toMatchObject({unreadCount:0,notifications:[]});
            expect(await getUserNotifications('history')).toMatchObject({notifications:[]});
            expect(await getNoticeArchiveCompany(memberNotice)).toBeNull();
        } finally { vi.useRealTimers(); }
    });
});
