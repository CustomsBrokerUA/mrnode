// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

const { admin, read } = vi.hoisted(() => ({ admin: vi.fn(), read: vi.fn() }));
vi.mock('@/lib/admin-company-access', () => ({ currentAccessAdmin: admin }));
vi.mock('@/lib/db', () => ({ db: { $queryRaw: read } }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('not found'); } }));

import Page from './page';
import { parseJournalCursor } from './journal-data';

it('rejects a non-admin before reading logs', async () => {
    admin.mockResolvedValueOnce(null);
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow('not found');
    expect(read).not.toHaveBeenCalled();
});

it('renders plain labels, a Kyiv timestamp and an honest missing-name fallback', async () => {
    admin.mockResolvedValueOnce({ id: 'test-admin' });
    read.mockResolvedValueOnce([{
        id: 'test-deletion',
        operation: 'ADMIN_DELETE_USER',
        status: 'success',
        at: new Date('2026-12-14T09:10:00Z'),
        actorName: '<em>Тестовий адміністратор</em>',
        companyName: null,
        accountName: null,
        accessEnabled: null,
    }]);
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('Акаунт видалено');
    expect(html).toContain('ім’я не збережено');
    expect(html).toContain('11:10');
    expect(html).toContain('&lt;em&gt;');
    expect(html).not.toContain('ADMIN_DELETE_USER');
});

it('offers a way back from an empty older page', async () => {
    admin.mockResolvedValueOnce({ id: 'test-admin' });
    read.mockResolvedValueOnce([]);
    const before = Buffer.from('2026-12-14T09:10:00.000Z|test-deletion').toString('base64url');
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ before }) }));
    expect(html).toContain('Немає записів');
    expect(html).toContain('До найновіших');
    expect(html).not.toContain('Старіші записи');
});

it('rejects oversized and malformed cursors without throwing', () => {
    const encode = (s: string) => Buffer.from(s).toString('base64url');
    for (const value of ['%$#', 'a'.repeat(151), ['1'], encode('tomorrow|id'),
        encode('2026-12-14T09:10:00.000Z|another|segment')]) {
        expect(parseJournalCursor(value)).toBeNull();
    }
});
