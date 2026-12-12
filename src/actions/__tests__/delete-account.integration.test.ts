// @vitest-environment node
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/auth', () => ({ auth }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const dsn = new URL(process.env.DATABASE_URL ?? 'postgresql://127.0.0.1:1/disabled');
const enabled = process.env.MRNODE_ATOMIC_ACCOUNT_TEST_DB === '1' && dsn.hostname === '127.0.0.1'
    && dsn.pathname === '/mrnode_account_atomic_test';
const actor = 'atomic-account-actor';
const coOwner = 'atomic-account-co-owner';
const email = 'atomic-account@example.test';
const companyIds = ['atomic-company-a', 'atomic-company-b', 'atomic-company-c'];
const password = 'synthetic-test-password';
let db: typeof import('@/lib/db').db;
let deleteAccount: typeof import('@/actions/user').deleteAccount;

function form(deleteData = true) {
    const data = new FormData();
    data.set('password', password);
    data.set('deleteData', String(deleteData));
    return data;
}

async function clear() {
    await db.declaration.deleteMany({ where: { companyId: { in: companyIds } } });
    await db.company.deleteMany({ where: { id: { in: companyIds } } });
    await db.user.deleteMany({ where: { id: { in: [actor, coOwner] } } });
}

describe.runIf(enabled)('self-service account deletion with isolated PostgreSQL', () => {
    beforeAll(async () => {
        ({ db } = await import('@/lib/db'));
        ({ deleteAccount } = await import('@/actions/user'));
    });

    beforeEach(async () => {
        await clear();
        auth.mockResolvedValue({ user: { id: actor, email } });
        await db.user.createMany({ data: [
            { id: actor, email, passwordHash: await bcrypt.hash(password, 4) },
            { id: coOwner, email: 'atomic-co-owner@example.test' },
        ] });
        for (const [i, companyId] of companyIds.entries()) {
            await db.company.create({ data: { id: companyId, edrpou: String(99001000 + i), name: 'Synthetic company',
                userCompanies: { create: [
                    { userId: actor, role: 'OWNER' },
                    ...(i === 2 ? [{ userId: coOwner, role: 'OWNER', isActive: false }] : []),
                ] },
                declarations: { create: { id: companyId + '-declaration' } },
            } });
        }
    });

    afterAll(async () => {
        if (!db) return;
        await clear();
        await db.$disconnect();
    });

    it('removes both sole-owned companies and the account while preserving a co-owner and their company', async () => {
        expect(await deleteAccount(form())).toEqual({ success: true });
        expect(await db.user.findUnique({ where: { id: actor } })).toBeNull();
        expect(await db.company.findMany({ where: { id: { in: companyIds } }, select: { id: true } })).toEqual([{ id: companyIds[2] }]);
        expect(await db.declaration.count({ where: { companyId: companyIds[2] } })).toBe(1);
        expect(await db.userCompany.count({ where: { companyId: companyIds[2], userId: coOwner, role: 'OWNER' } })).toBe(1);
        expect(await db.user.findUnique({ where: { id: coOwner } })).not.toBeNull();
    });

    it('rolls back the first company, both archives, and account when deletion of the second company fails', async () => {
        // PostgreSQL fault injection: the error distinguishes whether the first
        // company was actually deleted before the attempted second delete.
        await db.$executeRawUnsafe(`CREATE FUNCTION account_test_fail_second_company() RETURNS trigger
            LANGUAGE plpgsql AS $body$ BEGIN
                IF OLD.id = 'atomic-company-b' THEN
                    IF EXISTS (SELECT 1 FROM "Company" WHERE id = 'atomic-company-a') THEN
                        RAISE EXCEPTION 'first company still visible at injected failure';
                    END IF;
                    RAISE EXCEPTION 'second company intentionally failed after first delete';
                END IF;
                RETURN OLD;
            END $body$`);
        await db.$executeRawUnsafe(`CREATE TRIGGER account_test_fail_second_company BEFORE DELETE ON "Company"
            FOR EACH ROW EXECUTE FUNCTION account_test_fail_second_company()`);
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            expect(await deleteAccount(form())).toMatchObject({ error: expect.any(String) });
            expect(String(error.mock.calls[0]?.[1])).toContain('second company intentionally failed after first delete');
            expect(await db.user.count({ where: { id: { in: [actor, coOwner] } } })).toBe(2);
            expect(await db.company.count({ where: { id: { in: companyIds } } })).toBe(3);
            expect(await db.declaration.count({ where: { companyId: { in: companyIds } } })).toBe(3);
            expect(await db.userCompany.count({ where: { companyId: { in: companyIds } } })).toBe(4);
        } finally {
            error.mockRestore();
            await db.$executeRawUnsafe('DROP TRIGGER account_test_fail_second_company ON "Company"');
            await db.$executeRawUnsafe('DROP FUNCTION account_test_fail_second_company()');
        }
    });

    it('waits for concurrent declaration work and then preserves a company that gained a co-owner', async () => {
        const { lockDeclarationChanges } = await import('@/lib/deleted-declarations');
        let release!: () => void;
        let locked!: () => void;
        const releaseWork = new Promise<void>(resolve => { release = resolve; });
        const lockAcquired = new Promise<void>(resolve => { locked = resolve; });
        const concurrent = db.$transaction(async tx => {
            await lockDeclarationChanges(tx, companyIds[0]);
            await tx.declaration.create({ data: { id: 'atomic-concurrent-declaration', companyId: companyIds[0] } });
            await tx.userCompany.create({ data: { userId: coOwner, companyId: companyIds[0], role: 'OWNER' } });
            locked();
            await releaseWork;
        }, { timeout: 8_000 });

        await Promise.race([lockAcquired, concurrent]);
        const deletion = deleteAccount(form());
        let observedWait = false;
        try {
            for (let attempt = 0; attempt < 60; attempt++) {
                const [state] = await db.$queryRaw<Array<{ waiting: boolean }>>`
                    SELECT EXISTS (
                        SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
                        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
                    ) AS waiting
                `;
                if (state.waiting) {
                    observedWait = true;
                    break;
                }
                await new Promise(resolve => setTimeout(resolve, 20));
            }
        } finally {
            release();
            await concurrent;
        }

        expect(await deletion).toEqual({ success: true });
        expect(observedWait).toBe(true);
        expect(await db.company.findUnique({ where: { id: companyIds[0] } })).not.toBeNull();
        expect(await db.declaration.count({ where: { companyId: companyIds[0] } })).toBe(2);
        expect(await db.userCompany.count({ where: { userId: coOwner, companyId: companyIds[0], role: 'OWNER' } })).toBe(1);
        expect(await db.company.findUnique({ where: { id: companyIds[1] } })).toBeNull();
    });

    it('account-only deletion does not touch either archive or co-owned company', async () => {
        expect(await deleteAccount(form(false))).toEqual({ success: true });
        expect(await db.user.findUnique({ where: { id: actor } })).toBeNull();
        expect(await db.declaration.count({ where: { companyId: { in: companyIds } } })).toBe(3);
        expect(await db.company.count({ where: { id: { in: companyIds } } })).toBe(3);
        expect(await db.user.findUnique({ where: { id: coOwner } })).not.toBeNull();
    });
});
