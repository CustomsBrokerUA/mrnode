// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock('@/auth', () => ({ auth }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const url = new URL(process.env.DATABASE_URL ?? 'postgresql://localhost:1/disabled');
const enabled = process.env.MRNODE_ADMIN_JOURNAL_TEST_DB === '1'
    && ['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/mrnode_admin_journal_test';

describe.runIf(enabled)('admin journal on isolated PostgreSQL', () => {
    let db: typeof import('@/lib/db').db;
    let journal: typeof import('./journal-data');
    const at = new Date('2026-12-14T09:10:00.000Z');

    beforeAll(async () => {
        ({ db } = await import('@/lib/db'));
        journal = await import('./journal-data');
        await db.user.createMany({ data: [
            { id: 'journal-actor', fullName: 'Тестовий адміністратор', email: 'andrii@brokerua.com' },
            { id: 'journal-target', fullName: 'Тестовий учасник', email: 'target@example.test' },
        ] });
        await db.company.create({ data: { id: 'journal-company', name: 'Тестова компанія', edrpou: '00009431' } });
        const status = 'success';
        await db.operationLog.createMany({ data: [
            ...Array.from({ length: 31 }, (_, i) => ({
                id: `journal-${String(i).padStart(2,'0')}`, createdAt: at,
                operation: 'ADMIN_SET_USER_COMPANY_ACCESS', status, userId: 'journal-actor',
                details: 'sensitive detail fixture',
                meta: { companyId: 'journal-company', targetUserId: 'journal-target', isActive: false, token: 'sensitive meta fixture' },
            })),
            { id: 'journal-purged', operation: 'ADMIN_PURGE_COMPANY', status, createdAt: new Date(at.getTime() - 1) },
            { id: 'journal-ignore', operation: 'SYNC', status, createdAt: at },
        ] });
    });

    afterAll(async () => {
        if (!db) return;
        await db.syncJob.deleteMany({ where: { companyId: 'journal-company' } });
        await db.operationLog.deleteMany({ where: { id: { startsWith: 'journal-' } } });
        await db.company.deleteMany({ where: { id: 'journal-company' } });
        await db.user.deleteMany({ where: { id: { in: ['journal-actor', 'journal-target'] } } });
        await db.$disconnect();
    });

    it('shows allowlisted actions with current names and excludes raw metadata and details', async () => {
        const { rows } = await journal.readAdminJournal(null);
        expect(rows).toHaveLength(30);
        expect(rows[0]).toMatchObject({ id: 'journal-30', actorName: 'Тестовий адміністратор', accessEnabled: false });
        expect(journal.journalAction(rows[0])).toBe('Вимкнено доступ до компанії');
        expect(journal.journalTarget(rows[0])).toBe('Тестовий учасник · Тестова компанія');
        expect(JSON.stringify(rows)).not.toMatch(/sensitive|@example\.test|journal-ignore|00009431/);
    });

    it('pages through timestamp ties without repeats and handles an old deletion without names', async () => {
        const first = await journal.readAdminJournal(null);
        const next = journal.parseJournalCursor(first.older);
        expect(next).not.toBeNull();
        const second = await journal.readAdminJournal(next);
        expect(second.rows.map(row => row.id)).toEqual(['journal-00','journal-purged']);
        expect(second.older).toBeNull();
        expect(journal.journalTarget(second.rows[1])).toBe('Компанія: назву не збережено');
        expect(second.rows[1].actorName).toBeNull();
    });
    it('denies legacy company and sync actions without the stored admin identity', async () => {
        auth.mockResolvedValue({ user: { id: 'journal-target', email: 'andrii@brokerua.com' } });
        const { listSyncJobs, getSyncJobErrors, cancelSyncJobById } = await import('@/actions/admin-sync');
        const { listCompanyAnomalies, adminSoftDeleteCompany } = await import('@/actions/admin-companies');
        const responses = await Promise.all([
            listSyncJobs(), getSyncJobErrors({ jobId: 'synthetic' }), cancelSyncJobById({ jobId: 'synthetic' }),
            listCompanyAnomalies(), adminSoftDeleteCompany({ companyId: 'journal-company' }),
        ]);
        expect(responses).toEqual(Array(5).fill({ error: 'Дія недоступна.' }));
    });

    it('records only one successful cancellation and shows it in the journal', async () => {
        auth.mockResolvedValue({ user: { id: 'journal-actor', email: 'andrii@brokerua.com' } });
        const { cancelSyncJobById } = await import('@/actions/admin-sync');
        await db.syncJob.create({ data: { id: 'journal-demo-job', companyId: 'journal-company', status: 'processing',
            dateFrom: at, dateTo: at } });
        const outcomes = await Promise.all([
            cancelSyncJobById({ jobId: 'journal-demo-job' }), cancelSyncJobById({ jobId: 'journal-demo-job' }),
        ]);
        expect(outcomes.filter(result => 'success' in result)).toHaveLength(1);
        expect((await db.syncJob.findUnique({ where: { id: 'journal-demo-job' } }))?.status).toBe('cancelled');
        const first = await journal.readAdminJournal(null);
        const rest = first.older ? (await journal.readAdminJournal(journal.parseJournalCursor(first.older))).rows : [];
        const recorded = [...first.rows, ...rest].filter(x => x.operation === 'ADMIN_CANCEL_SYNC_JOB');
        expect(recorded).toHaveLength(1);
        expect(journal.journalAction(recorded[0])).toBe('Скасовано завдання синхронізації');
        expect(journal.journalTarget(recorded[0])).toBe('Тестова компанія');
    });

});
