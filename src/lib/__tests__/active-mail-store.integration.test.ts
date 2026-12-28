// @vitest-environment node
import {afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
const enabled=process.env.MRNODE_ACTIVE_MAIL_TEST_ISOLATED==='1';
if(enabled&&!/^postgresql:\/\/mailqa:[a-f0-9]{32}@127\.0\.0\.1:\d+\/postgres$/.test(process.env.DATABASE_URL||''))
    throw Error('Use only the isolated loopback mailqa database');
describe.skipIf(!enabled)('durable active mail state with isolated PostgreSQL',()=>{
    let store:typeof import('../invitation-mail-health-store');
    let db:typeof import('../db').db;
    const id='invite-mail-automatic';
    const started=new Date('2026-12-27T11:30:00.000Z'),subject='[MRNode automatic delivery check] 2026-12-27T10Z';
    beforeAll(async()=>{({db}=await import('../db'));store=await import('../invitation-mail-health-store');});
    beforeEach(async()=>{await db.inviteMailHealth.deleteMany({where:{id}});vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(started);});
    afterEach(()=>vi.useRealTimers());
    afterAll(async()=>{await db?.$disconnect();});
    it('permits exactly one durable claim across concurrent requests and process-equivalent retries',async()=>{
        const claims=await Promise.all(Array.from({length:6},()=>store.claimActiveMailProbe(subject,started)));
        expect(claims.filter(Boolean)).toHaveLength(1);
        expect(await store.claimActiveMailProbe(subject,started)).toBe(false);
        const row=await store.readAutomaticMailHealth();
        expect(row).toMatchObject({subject,status:'sending',probeAcceptedAt:null,probeStartedAt:started});
    });
    it('durably preserves a legacy same-bucket observer row and admits a later bucket',async()=>{
        const bucket=new Date('2026-12-27T10:00:00Z'),received=new Date('2026-12-27T10:02:00Z');
        expect(await store.recordAutomaticMailHealth({started:bucket,mailbox:'inbox',received},started)).toMatchObject({saved:true});
        expect(await store.claimActiveMailProbe(subject,started)).toBe(false);
        expect(await store.readAutomaticMailHealth()).toMatchObject({subject:null,probeAcceptedAt:null,probeStartedAt:bucket,status:'delivered',lastDeliveredAt:received});
        const later=new Date('2026-12-27T12:10:00Z');
        expect(await store.claimActiveMailProbe('[MRNode automatic delivery check] 2026-12-27T12Z',later)).toBe(true);
    });
    it('clears old active acceptance when a later legacy observation is durably written',async()=>{
        expect(await store.claimActiveMailProbe(subject,started)).toBe(true);
        vi.setSystemTime(new Date('2026-12-27T11:30:02Z'));
        await store.finishActiveMailProbe(subject,started,{accepted:true,subject});
        const bucket=new Date('2026-12-27T12:00:00Z'),received=new Date('2026-12-27T12:02:00Z');
        const observed=new Date('2026-12-27T12:20:00Z');
        expect(await store.recordAutomaticMailHealth({started:bucket,mailbox:'inbox',received},observed)).toMatchObject({saved:true});
        expect(await store.readAutomaticMailHealth()).toMatchObject({subject:null,probeAcceptedAt:null,probeStartedAt:bucket,status:'delivered',incident:null,lastDeliveredAt:received});
        expect(await store.claimActiveMailProbe('[MRNode automatic delivery check] 2026-12-27T12Z',observed)).toBe(false);
    });
    it('records acceptance but never delivery until a bound fresh mailbox observation',async()=>{
        expect(await store.claimActiveMailProbe(subject,started)).toBe(true);
        vi.setSystemTime(new Date('2026-12-27T11:30:02Z'));
        await store.finishActiveMailProbe(subject,started,{accepted:true,subject});
        const before=await store.readAutomaticMailHealth();
        expect(before).toMatchObject({status:'waiting',probeAcceptedAt:new Date('2026-12-27T11:30:02Z'),lastDeliveredAt:null});
        await store.saveActiveMailObservation(before!,{mailbox:'missing'});
        expect((await store.readAutomaticMailHealth())?.status).toBe('waiting');
        vi.setSystemTime(new Date('2026-12-27T11:51:00Z'));
        await store.saveActiveMailObservation(before!,{mailbox:'inbox',receivedAt:new Date('2026-12-27T11:30:03Z')});
        expect(await store.readAutomaticMailHealth()).toMatchObject({status:'delivered',incident:null,lastDeliveredAt:new Date('2026-12-27T11:30:03Z')});
        await store.saveActiveMailObservation(before!,{mailbox:'missing'});
        expect((await store.readAutomaticMailHealth())?.status).toBe('delivered');
    });
    it('never declares missing for a submission that was not confirmed',async()=>{
        await store.claimActiveMailProbe(subject,started);
        await store.finishActiveMailProbe(subject,started,{kind:'unavailable'});
        const row=await store.readAutomaticMailHealth();
        expect(row).toMatchObject({status:'check-unavailable',probeAcceptedAt:null});
        vi.setSystemTime(new Date('2026-12-27T11:51:00Z'));
        await store.saveActiveMailObservation(row!,{mailbox:'missing'});
        expect((await store.readAutomaticMailHealth())?.status).toBe('check-unavailable');
    });
});
