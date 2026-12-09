// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { buildRecoveryLink, makeResetToken, recoveryDigest, RESET_LINK_LIFETIME_MS } from '../password-recovery-policy';
import { sessionVersionMatches } from '../session-version';

vi.mock('server-only', () => ({}));
const dsn = new URL(process.env.DATABASE_URL ?? 'postgresql://127.0.0.1:1/off');
const enabled = process.env.MRNODE_PASSWORD_RECOVERY_TEST_DB === '1' &&
    dsn.hostname === '127.0.0.1' && dsn.pathname === '/mrnode_recovery_test';
const config = { origin: 'https://app.example.test', pilotEmail: 'pilot-recovery@example.test' };
const peer = 'peer-recovery@example.test';
const admin = 'admin-recovery@example.test';
const publicPeers = Array.from({ length: 5 }, (_, i) => `public-recovery-${i}@example.test`);
const oldPassword = 'Old test password';
const newPassword = 'New test password';

describe.runIf(enabled)('password recovery on isolated PostgreSQL', () => {
    let db: PrismaClient;
    let service: typeof import('../password-recovery');
    let hash: string;
    let pilotId: string;
    let peerId: string;
    const tokenFrom = (link: string) => new URLSearchParams(new URL(link).hash.slice(1)).get('token')!;
    beforeAll(async () => {
        service = await import('../password-recovery');
        db = new PrismaClient();
        hash = await bcrypt.hash(oldPassword, 4);
        const users = await Promise.all([config.pilotEmail, peer, admin, ...publicPeers].map((email, i) =>
            db.user.create({ data: { email, passwordHash: hash, role: i === 2 ? 'ADMIN' : 'BROKER' } })));
        [pilotId, peerId] = users.map(u => u.id);
    });
    beforeEach(async () => {
        await db.passwordReset.deleteMany({ where: { userId: pilotId } });
        await db.user.update({ where: { id: pilotId }, data: { passwordHash: hash, sessionVersion: 0 } });
    });
    afterAll(async () => {
        if (!db) return;
        await db.user.deleteMany({ where: { email: { in: [config.pilotEmail, peer, admin, ...publicPeers] } } });
        await db.registrationMailBudget.deleteMany({ where: { windowKey: { startsWith: 'password-recovery:' } } });
        await db.$disconnect();
    });

    it('delivers one message even with simultaneous requests; disabled accounts have no mail or reservation', async () => {
        const mail = vi.fn(async (_email: string, _link: string) => {});
        const now = new Date();
        const result = await Promise.all(Array.from({ length: 5 }, () => service.issueRecoveryLink(db, config, config.pilotEmail, mail, now)));
        expect(result.filter(Boolean)).toHaveLength(1);
        expect(mail).toHaveBeenCalledTimes(1);
        expect(mail.mock.calls[0][0]).toBe(config.pilotEmail);
        const secret = tokenFrom(mail.mock.calls[0][1]);
        const record = await db.passwordReset.findUniqueOrThrow({ where: { userId: pilotId } });
        expect(record.expiresAt.getTime() - now.getTime()).toBe(RESET_LINK_LIFETIME_MS);
        expect(record.tokenDigest).toBe(recoveryDigest('token', secret));
        expect(JSON.stringify(record)).not.toContain(secret);
        expect(await service.issueRecoveryLink(db, config, peer, mail)).toBe(false);
        expect(await service.issueRecoveryLink(db, { ...config, pilotEmail: admin }, admin, mail)).toBe(false);
        expect(mail).toHaveBeenCalledTimes(1);
    });

    it('changes the password once and revokes only the target sessions, even with simultaneous confirmations', async () => {
        let link = '';
        await service.issueRecoveryLink(db, config, config.pilotEmail, async (_email, value) => { link = value; });
        const secret = tokenFrom(link);
        const results = await Promise.all(Array.from({ length: 2 }, () =>
            service.consumeRecoveryLink(db, config, secret, newPassword, newPassword)));
        expect(results.filter(r => r.ok)).toHaveLength(1);
        expect((await service.consumeRecoveryLink(db, config, secret, newPassword, newPassword)).ok).toBe(false);
        const pilot = await db.user.findUniqueOrThrow({ where: { id: pilotId } });
        const other = await db.user.findUniqueOrThrow({ where: { id: peerId } });
        if (!pilot.passwordHash) throw new Error("Expected password after recovery");
        expect(await bcrypt.compare(newPassword, pilot.passwordHash)).toBe(true);
        expect(await bcrypt.compare(oldPassword, pilot.passwordHash)).toBe(false);
        expect(sessionVersionMatches(pilot.sessionVersion, undefined)).toBe(false);
        expect(sessionVersionMatches(pilot.sessionVersion, 0)).toBe(false);
        expect(sessionVersionMatches(pilot.sessionVersion, 1)).toBe(true);
        expect(other.passwordHash).toBe(hash);
        expect(sessionVersionMatches(other.sessionVersion, undefined)).toBe(true);
    });

    it('leaves the account unchanged on expired links, invalid confirmation, and after a separate password change', async () => {
        let link = '';
        const now = new Date();
        await service.issueRecoveryLink(db, config, config.pilotEmail, async (_email, value) => { link = value; }, now);
        const secret = tokenFrom(link);
        expect((await service.consumeRecoveryLink(db, config, secret, newPassword, 'mismatch')).ok).toBe(false);
        expect((await service.consumeRecoveryLink(db, config, secret, newPassword, newPassword,
            () => new Date(now.getTime() + RESET_LINK_LIFETIME_MS))).ok).toBe(false);
        expect((await service.consumeRecoveryLink(db, config, tokenFrom(buildRecoveryLink(config.origin, makeResetToken())), newPassword, newPassword)).ok).toBe(false);
        const changedHash = await bcrypt.hash('Changed in settings', 4);
        await db.user.update({ where: { id: pilotId }, data: { passwordHash: changedHash } });
        expect((await service.consumeRecoveryLink(db, config, secret, newPassword, newPassword)).ok).toBe(false);
        expect((await db.user.findUniqueOrThrow({ where: { id: pilotId } })).passwordHash).toBe(changedHash);
    });

    it('allows the old password after a public reset and retains the hourly sending budget atomically', async () => {
        const now = new Date('2026-02-27T12:24:00Z');
        const publicConfig = { origin: config.origin, publicPasswords: true };
        await db.registrationMailBudget.deleteMany({ where: { windowKey: { startsWith: 'password-recovery:' } } });
        const messages = new Map<string, string>();
        const mail = async (email: string, link: string) => { messages.set(email, link); };
        const outcomes = await Promise.all(publicPeers.map(email => service.issueRecoveryLink(db, publicConfig, email, mail, now)));
        expect(outcomes.filter(Boolean)).toHaveLength(4);
        expect(messages.size).toBe(4);
        const rows = await db.passwordReset.findMany({ where: { destination: { in: publicPeers } } });
        expect(rows).toHaveLength(4);
        const chosen = [...messages.entries()][0];
        expect((await service.consumeRecoveryLink(db, publicConfig, tokenFrom(chosen[1]), oldPassword, oldPassword, () => now)).ok).toBe(true);
        const user = await db.user.findUniqueOrThrow({ where: { email: chosen[0] } });
        expect(user.sessionVersion).toBe(1);
        expect(await bcrypt.compare(oldPassword, user.passwordHash!)).toBe(true);
    });

    it('allows a retry after a mail failure without permitting an immediate burst', async () => {
        const reject = vi.fn(async () => { throw new Error('fake mail outage'); });
        const sent = vi.fn(async () => {});
        expect(await service.issueRecoveryLink(db, config, config.pilotEmail, reject)).toBe(false);
        const row = await db.passwordReset.findUniqueOrThrow({ where: { userId: pilotId } });
        expect(row.consumedAt).not.toBeNull();
        expect(await service.issueRecoveryLink(db, config, config.pilotEmail, sent)).toBe(false);
        expect(await service.issueRecoveryLink(db, config, config.pilotEmail, sent, row.expiresAt)).toBe(true);
        expect(sent).toHaveBeenCalledTimes(1);
    });
});
