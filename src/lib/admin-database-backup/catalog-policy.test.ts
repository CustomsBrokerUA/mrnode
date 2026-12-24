import { describe, expect, it } from 'vitest';
import { decideDatabaseDeletion, decideDatabaseSwitch, isBackupOwner, type DatabaseCatalog, type DeleteIntent } from './catalog-policy';

const config={enabled:true,ownerId:'owner-1',ownerEmail:'owner@example.invalid'};
const owner={id:'owner-1',email:config.ownerEmail,sessionVersion:4};
const catalog:DatabaseCatalog={revision:13,activeDatabaseId:'live-db',entries:[
    {id:'live-db',label:'Однакова назва',revision:3,state:'active',managed:true,retentionHold:false},
    {id:'restored-db',label:'Однакова назва',revision:2,state:'restored',managed:true,retentionHold:false}
]};
const intent:DeleteIntent={databaseId:'restored-db',databaseRevision:2,catalogRevision:13,confirmation:'restored-db'};
const decide=(opts:Partial<Parameters<typeof decideDatabaseDeletion>[0]>={})=>decideDatabaseDeletion({authorizedOwner:true,reauthenticated:true,catalog,intent,...opts});

describe('database backup owner',()=>{
    it('binds access to the exact immutable identity and current account',()=>expect(isBackupOwner(config,owner)).toBe(true));
    it.each([null,{...owner,id:'other-admin'},{...owner,email:'other@example.invalid'},{...owner,sessionVersion:-1}])('denies unknown or changed owner %j',(actor)=>expect(isBackupOwner(config,actor)).toBe(false));
    it('fails closed when disabled',()=>expect(isBackupOwner({...config,enabled:false},owner)).toBe(false));
});
describe('separate database catalog',()=>{
    it('allows only the exact confirmed inactive managed database',()=>expect(decide()).toBe('allowed'));
    it('never deletes the active database',()=>expect(decide({intent:{...intent,databaseId:'live-db',databaseRevision:3,confirmation:'live-db'}})).toBe('active'));
    it('rejects stale catalog and target revisions',()=>{
        expect(decide({intent:{...intent,catalogRevision:12}})).toBe('stale');
        expect(decide({intent:{...intent,databaseRevision:1}})).toBe('stale');
    });
    it('denies unauthenticated, revoked, or non-owner requests',()=>{
        expect(decide({authorizedOwner:false})).toBe('unavailable');
        expect(decide({reauthenticated:false})).toBe('unavailable');
    });
    it('does not accept display names as confirmation',()=>expect(decide({intent:{...intent,confirmation:'Однакова назва'}})).toBe('confirm'));
    it.each([{managed:false},{retentionHold:true},{state:'restoring' as const},{state:'deleting' as const}])('protects non-deletable state %j',(change)=>{
        expect(decide({catalog:{...catalog,entries:[catalog.entries[0],{...catalog.entries[1],...change}]}})).toBe('protected');
    });
    it('fails closed if provider evidence conflicts or IDs are duplicated',()=>{
        expect(decide({catalog:{...catalog,activeDatabaseId:'other'}})).toBe('unavailable');
        expect(decide({catalog:{...catalog,entries:[...catalog.entries,catalog.entries[1]]}})).toBe('unavailable');
    });
});

describe('database switch preflight',()=>{
    const nowMs=123456;
    const input:Parameters<typeof decideDatabaseSwitch>[0]={
        authorizedOwner:true,reauthenticated:true,deploymentSupported:true,operationInProgress:false,
        catalog,intent:{fromId:'live-db',toId:'restored-db',toRevision:2,catalogRevision:13,confirmation:'restored-db'},nowMs,freshnessMs:5000,
        currentRecovery:{databaseId:'live-db',databaseRevision:3,checkedAtMs:nowMs-500,downloadable:true,testedRestoration:true},
        targetVerification:{databaseId:'restored-db',databaseRevision:2,checkedAtMs:nowMs-500,isolated:true,schemaCompatible:true,backgroundSyncDisabled:true}
    };
    const decide=(o:Partial<typeof input>={})=>decideDatabaseSwitch({...input,...o});
    it('allows proposing a change only for a separately verified restored database',()=>expect(decide()).toBe('ready'));
    it('also permits rollback to a verified retired database',()=>expect(decide({catalog:{...catalog,entries:[catalog.entries[0],{...catalog.entries[1],state:'retired'}]}})).toBe('ready'));
    it('rejects an unverified imported file or a restore in progress',()=>{
        expect(decide({targetVerification:null})).toBe('needs-verified-restore');
        expect(decide({catalog:{...catalog,entries:[catalog.entries[0],{...catalog.entries[1],state:'restoring'}]}})).toBe('target');
    });
    it('requires a recent restorable copy of the exact active database',()=>{
        expect(decide({currentRecovery:null})).toBe('needs-recovery-point');
        expect(decide({currentRecovery:{...input.currentRecovery!,checkedAtMs:nowMs-6000}})).toBe('needs-recovery-point');
        expect(decide({currentRecovery:{...input.currentRecovery!,databaseId:'other'}})).toBe('needs-recovery-point');
    });
    it('rejects wrong confirmation, stale state, and more than one switch',()=>{
        expect(decide({intent:{...input.intent,confirmation:'Однакова назва'}})).toBe('confirm');
        expect(decide({intent:{...input.intent,toRevision:1}})).toBe('stale');
        expect(decide({operationInProgress:true})).toBe('unavailable');
    });
    it('forbids switching without recent owner confirmation and tested deployment adapter',()=>{
        expect(decide({authorizedOwner:false})).toBe('unavailable');
        expect(decide({reauthenticated:false})).toBe('unavailable');
        expect(decide({deploymentSupported:false})).toBe('unavailable');
    });
    it('requires the copied instance not to run a second sync scheduler',()=>expect(decide({targetVerification:{...input.targetVerification!,backgroundSyncDisabled:false}})).toBe('needs-verified-restore'));
});
