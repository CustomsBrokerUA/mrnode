// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { createCoordinator } from '../../../scripts/database-manager/coordinator.mjs';
import { issueTicket } from './tickets.mjs';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const now = 100_000_000;
const owner = { id: 'synthetic-owner', sessionVersion: 1 };
const source = { id: 'source', name: 'mrnode_qa_source', oid: '123', role: 'runtime', label: 'Source', state: 'active', revision: 0, managed: true, retentionHold: false };
const target = { id: 'target', name: 'mrnode_qa_target', oid: '124', role: null, label: 'Target', state: 'restored', revision: 0, managed: true, retentionHold: false };

function setup(mode: 'normal' | 'resume-error' | 'proof-error' | 'changed-target' | 'wrong-binding') {
    const fresh = { id: source.id, revision: 0, checkedAt: now, hash: 'a'.repeat(64), data: 'data', access: 'access' };
    const state = {
        version: 1, revision: 0, activeDatabaseId: source.id, primaryDatabaseId: source.id,
        entries: [structuredClone(source), structuredClone(target)], pending: null,
        recovery: fresh, usedNonces: [],
    };
    let saved = structuredClone(state);
    let stopped = false, resumed = false;
    const writes = {
        fence: vi.fn(), unfence: vi.fn(), provisionRuntime: vi.fn(), activate: vi.fn(),
    };
    const remote = {
        exact: vi.fn((e) => ({ enabled: e.id === source.id || (stopped && mode === 'changed-target') })),
        sessions: vi.fn((e) => e.id === source.id && stopped ? 1 : 0),
        assertCurrentOwner: vi.fn(),
        ...writes,
    };
    const provider = {
        assertActive: vi.fn(async () => { if (stopped || (resumed && mode === 'proof-error')) throw Error('binding unknown'); }),
        stop: vi.fn(async () => { stopped = true; }),
        assertStopped: vi.fn(async () => { if (!stopped || mode === 'wrong-binding') throw Error('binding unknown'); }),
        resumeUnchanged: vi.fn(async () => {
            if (mode === 'resume-error') throw Error('resume not confirmed');
            stopped = false; resumed = true;
        }),
        activate: writes.activate,
    };
    const registry = {
        read: async () => structuredClone(saved),
        exclusive: async <T,>(fn: (current: typeof state, save: (next: typeof state) => Promise<void>) => Promise<T>) => fn(structuredClone(saved), async (next: typeof state) => { saved = structuredClone(next); }),
    };
    const coordinator = createCoordinator({
        registry, provider, remote, signer: publicKey, ownerId: owner.id, ownerEmail: 'example@example.invalid',
        now: () => now, archiveStore: { verifyExisting: async () => {} }, confirmLocal: async () => true,
        withRecoveryLocal: undefined, ageIdentityFile: undefined,
    });
    const ticket = issueTicket({
        intent: { kind: 'switch', activeDatabaseId: source.id, activeRevision: 0, catalogRevision: 0,
            targetId: target.id, targetRevision: 0, confirmation: target.id },
        owner, source: { name: source.name, oid: source.oid, role: source.role }, key: privateKey, now,
    });
    return { coordinator, ticket, provider, writes, registry };
}

describe('local database manager held source session safety', () => {
    it('proves the unchanged original is live before clearing the reserved operation', async () => {
        const f = setup('normal');
        await expect(f.coordinator.execute(f.ticket)).rejects.toMatchObject({ code: 'source_has_sessions' });
        expect(f.provider.assertStopped).toHaveBeenCalledWith(expect.objectContaining({ id: source.id }));
        expect(f.provider.resumeUnchanged).toHaveBeenCalledWith(expect.objectContaining({ id: source.id }));
        expect(f.provider.assertActive).toHaveBeenCalledTimes(3);
        for (const fn of Object.values(f.writes)) expect(fn).not.toHaveBeenCalled();
        const saved = await f.registry.read();
        expect(saved).toMatchObject({ activeDatabaseId: source.id, primaryDatabaseId: source.id, revision: 0, pending: null });
        expect(saved.usedNonces).toHaveLength(1);
        await expect(f.coordinator.execute(f.ticket)).rejects.toMatchObject({ code: 'operation_pending_or_replayed' });
    });
    it.each(['resume-error','proof-error','changed-target','wrong-binding'] as const)('keeps the safety lock on %s', async (mode) => {
        const f = setup(mode);
        await expect(f.coordinator.execute(f.ticket)).rejects.toThrow();
        expect((await f.registry.read()).pending).not.toBeNull();
        expect((await f.registry.read()).activeDatabaseId).toBe(source.id);
        for (const fn of Object.values(f.writes)) expect(fn).not.toHaveBeenCalled();
        if (mode === 'changed-target' || mode === 'wrong-binding') expect(f.provider.resumeUnchanged).not.toHaveBeenCalled();
        await expect(f.coordinator.execute(f.ticket)).rejects.toMatchObject({ code: 'operation_pending_or_replayed' });
    });
});

describe('remote restore capacity source binding',()=>{
    it('passes the verified active database to the allocation-time capacity recheck',async()=>{
        const initial={version:1,revision:0,activeDatabaseId:source.id,primaryDatabaseId:source.id,entries:[structuredClone(source)],pending:null,recovery:null,usedNonces:[]};
        let saved=structuredClone(initial);
        const registry={read:async()=>structuredClone(saved),exclusive:async <T,>(fn:(r:typeof initial,save:(next:typeof initial)=>Promise<void>)=>Promise<T>)=>fn(structuredClone(saved),async next=>{saved=structuredClone(next);})};
        const backup={fileHash:'b'.repeat(64),fileBytes:1000};
        const remote={exact:vi.fn(()=>({enabled:true})),assertCurrentOwner:vi.fn(),checkRestoreHeadroom:vi.fn(),manifest:vi.fn(()=>({tables:['fixture']})),accessFingerprint:vi.fn(()=> 'fixture-access'),dataFingerprint:vi.fn(()=> 'fixture-data'),restore:vi.fn(async()=>{throw Error('insufficient_restore_headroom');})};
        const coordinator=createCoordinator({registry,remote,provider:{},signer:publicKey,ownerId:owner.id,ownerEmail:'example@example.invalid',ageIdentityFile:'fixture',confirmLocal:async()=>true,now:()=>now,archiveStore:{},withRecoveryLocal:undefined});
        const ticket=issueTicket({intent:{kind:'restore',activeDatabaseId:source.id,activeRevision:0,catalogRevision:0,...backup},owner,source:{name:source.name,oid:source.oid,role:source.role},key:privateKey,now});
        const stream={} as NodeJS.ReadableStream;
        await expect(coordinator.execute(ticket,stream)).rejects.toThrow();
        expect(remote.checkRestoreHeadroom).toHaveBeenCalledWith(expect.objectContaining({name:source.name,oid:source.oid}),backup.fileBytes);
        expect(remote.restore).toHaveBeenCalledWith(expect.objectContaining({capacitySource:expect.objectContaining({name:source.name,oid:source.oid}),expectedBytes:backup.fileBytes}));
        // Uncertain operations stay locked; never auto-retry a write.
        expect((await registry.read()).pending).not.toBeNull();
        expect((await registry.read()).entries).toHaveLength(1);
    });
});

it('refuses a validly signed ticket for a different owner before provider or registry effects',async()=>{
    const f=setup('normal');
    const wrong=issueTicket({intent:{kind:'switch',activeDatabaseId:source.id,activeRevision:0,catalogRevision:0,targetId:target.id,targetRevision:0,confirmation:target.id},
        owner:{id:'different-synthetic-owner',sessionVersion:owner.sessionVersion},source:{name:source.name,oid:source.oid,role:source.role},key:privateKey,now});
    await expect(f.coordinator.execute(wrong)).rejects.toMatchObject({code:'owner_mismatch'});
    expect(f.provider.assertActive).not.toHaveBeenCalled();
    for(const fn of Object.values(f.writes))expect(fn).not.toHaveBeenCalled();
    expect(await f.registry.read()).toMatchObject({revision:0,pending:null,usedNonces:[]});
});
