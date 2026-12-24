import { describe, expect, it } from 'vitest';
import { decideDatabaseDeletion, planPermanentPromotion, type DatabaseCatalog } from './catalog-policy';

const now = 1_000_000_000;
const catalog: DatabaseCatalog = { revision:9, activeDatabaseId:'new',entries:[
    {id:'new',label:'Відновлена',managed:true,retentionHold:true,state:'active',revision:9},
    {id:'old',label:'Архівна',managed:true,retentionHold:true,state:'retired',revision:9},
    {id:'other',label:'Архівна',managed:true,retentionHold:true,state:'retired',revision:8},
]};
const intent = {activeDatabaseId:'new',activeRevision:9,retiredDatabaseId:'old',retiredRevision:9,catalogRevision:9,confirmation:'old'};
const recovery = {databaseId:'new',databaseRevision:9,checkedAtMs:now-1000,
    outsideDatabaseInstance:true,separateRestoreVerified:true,activeConnectionHealthy:true};
const input = {authorizedOwner:true,reauthenticated:true,operationInProgress:false,catalog,intent,recovery,nowMs:now};
const deletion = (db: DatabaseCatalog, id: string, databaseRevision: number) => decideDatabaseDeletion({
    authorizedOwner:true,reauthenticated:true,catalog:db,
    intent:{databaseId:id,databaseRevision,catalogRevision:db.revision,confirmation:id},
});

describe('permanent replacement with an independent recovery point', () => {
    it('only releases protection, preserving the active DB and every entry', () => {
        expect(deletion(catalog,'old',9)).toBe('protected');
        const response = planPermanentPromotion(input);
        if (response.decision!=='ready') throw new Error(response.decision);
        expect(response.catalog.activeDatabaseId).toBe('new');
        expect(response.catalog.entries.map(e=>e.id)).toEqual(['new','old','other']);
        expect(response.catalog.revision).toBe(10);
        expect(deletion(response.catalog,'old',10)).toBe('allowed');
        expect(deletion(response.catalog,'other',8)).toBe('protected');
        expect(deletion(response.catalog,'new',9)).toBe('active');
        expect(planPermanentPromotion({...input,catalog:response.catalog}).decision).toBe('stale');
    });
    it('never accepts old, stale, future, untested, unhealthy or same-instance recovery evidence', () => {
        for (const proof of [null, {...recovery,databaseId:'old'}, {...recovery,databaseRevision:8},
            {...recovery,checkedAtMs:now-30*60*1000-1}, {...recovery,checkedAtMs:now+1},
            {...recovery,activeConnectionHealthy:false}, {...recovery,outsideDatabaseInstance:false}, {...recovery,separateRestoreVerified:false}]) {
            expect(planPermanentPromotion({...input,recovery:proof}).decision).toBe('needs-recovery-point');
        }
    });
    it('refuses the existing active database and only accepts an exact current confirmation', () => {
        expect(planPermanentPromotion({...input,intent:{...intent,retiredDatabaseId:'new',confirmation:'new'}}).decision).toBe('protected');
        expect(planPermanentPromotion({...input,intent:{...intent,confirmation:'Архівна'}}).decision).toBe('confirm');
        expect(planPermanentPromotion({...input,intent:{...intent,retiredRevision:8}}).decision).toBe('stale');
    });
    it('requires the current owner, password challenge and idle inventory', () => {
        for(const flags of [{authorizedOwner:false},{reauthenticated:false},{operationInProgress:true}]) {
            expect(planPermanentPromotion({...input,...flags}).decision).toBe('unavailable');
        }
        expect(planPermanentPromotion({...input,catalog:{...catalog,entries:[...catalog.entries,catalog.entries[0]]}}).decision).toBe('unavailable');
        expect(planPermanentPromotion({...input,catalog:{...catalog,entries:[...catalog.entries,
            {id:'pending',label:'pending',state:'restoring',managed:true,retentionHold:false,revision:9}]}}).decision).toBe('unavailable');
    });
});
