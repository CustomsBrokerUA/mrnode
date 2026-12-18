// @vitest-environment node
import bcrypt from 'bcryptjs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const deps = vi.hoisted(() => ({ owner: vi.fn(), findFirst: vi.fn() }));
vi.mock('./owner-access', () => ({ currentDatabaseBackupOwner: deps.owner }));
vi.mock('@/lib/db', () => ({ db: { user: { findFirst: deps.findFirst } } }));
import { submitProtectedBackupCommand } from './backup-reauth';

const owner = { id: 'fictional-owner', email: 'owner@example.invalid', sessionVersion: 21 };
const password = 'synthetic-passphrase-only';
const request = { password, command: { kind: 'switch', fromId: 'original', toId: 'restore', toRevision: 6, confirmation: 'restore', catalogRevision: 8 } };
const claim = vi.fn(), dispatch = vi.fn();
const run = (value: unknown = request) => submitProtectedBackupCommand(value, { claim }, dispatch);
let passwordHash: string;
beforeAll(async () => { passwordHash = await bcrypt.hash(password, 4); });
beforeEach(() => {
    vi.resetAllMocks();
    claim.mockResolvedValue(true);
    deps.owner.mockResolvedValue(owner);
    deps.findFirst.mockResolvedValue({ passwordHash, sessionVersion: owner.sessionVersion });
    dispatch.mockResolvedValue('test-adapter-receipt');
});

describe('owner reauthentication for one database command', () => {
    it('verifies a real fixture hash and submits the exact command without the password', async () => {
        expect(await run()).toEqual({ status: 'submitted', result: 'test-adapter-receipt' });
        expect(deps.owner).toHaveBeenCalledTimes(2);
        expect(deps.findFirst).toHaveBeenNthCalledWith(2, {
            where: { id: owner.id, email: owner.email, sessionVersion: owner.sessionVersion },
            select: { passwordHash: true, sessionVersion: true },
        });
        expect(dispatch).toHaveBeenCalledExactlyOnceWith(request.command, owner);
    });
    it('does not take a password attempt for an unrelated or expired account', async () => {
        deps.owner.mockResolvedValue(null);
        expect(await run()).toEqual({ status: 'unavailable' });
        expect(claim).not.toHaveBeenCalled();
        expect(deps.findFirst).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
    });
    it('does not attempt bcrypt or call the adapter after exhausting the shared limit', async () => {
        claim.mockResolvedValue(false);
        expect(await run()).toEqual({ status: 'throttled' });
        expect(deps.findFirst).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
    });
    it('refuses an incorrect password or an account without a local password', async () => {
        expect(await run({ ...request, password: 'wrong' })).toEqual({ status: 'verification-failed' });
        deps.findFirst.mockResolvedValue({ passwordHash: null, sessionVersion: owner.sessionVersion });
        expect(await run()).toEqual({ status: 'verification-failed' });
        expect(claim).toHaveBeenCalledTimes(2);
        expect(dispatch).not.toHaveBeenCalled();
    });
    it('refuses a changed session after the password has been checked', async () => {
        deps.owner.mockResolvedValueOnce(owner).mockResolvedValueOnce({ ...owner, sessionVersion: owner.sessionVersion + 1 });
        expect(await run()).toEqual({ status: 'access-changed' });
        expect(dispatch).not.toHaveBeenCalled();
    });
    it('refuses a changed credential even if an account version did not change', async () => {
        deps.findFirst.mockResolvedValueOnce({ passwordHash, sessionVersion: owner.sessionVersion })
            .mockResolvedValueOnce({ passwordHash: 'changed', sessionVersion: owner.sessionVersion });
        expect(await run()).toEqual({ status: 'access-changed' });
        expect(dispatch).not.toHaveBeenCalled();
    });
    it('rejects extra connection parameters and passwords above the bcrypt byte limit', async () => {
        expect(await run({ ...request, command: { ...request.command, databaseUrl: 'synthetic' } })).toEqual({ status: 'invalid-request' });
        expect(await run({ ...request, password: 'ї'.repeat(40) })).toEqual({ status: 'invalid-request' });
        expect(deps.owner).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
    });
    it('rejects the wrong typed target and same-source switches', async () => {
        expect(await run({ ...request, command: { ...request.command, confirmation: 'original' } })).toEqual({ status: 'confirmation-required' });
        expect(await run({ ...request, command: { ...request.command, fromId: 'restore' } })).toEqual({ status: 'confirmation-required' });
        expect(claim).not.toHaveBeenCalled();
    });
    it('does not retry a dispatcher with an uncertain result', async () => {
        dispatch.mockRejectedValue(new Error('fixture failure'));
        await expect(run()).rejects.toThrow('fixture failure');
        expect(dispatch).toHaveBeenCalledTimes(1);
    });
    it('fails closed when the independent attempt store is unavailable', async () => {
        claim.mockRejectedValue(new Error('fixture store offline'));
        expect(await run()).toEqual({ status: 'unavailable' });
        expect(deps.findFirst).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
    });
});
