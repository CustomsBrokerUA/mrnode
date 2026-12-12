// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
const preview = vi.hoisted(() => vi.fn());
vi.mock('@/lib/owner-duplicate-preview', () => ({ getOwnerDuplicatePreview: preview }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('hidden route'); } }));
import Page from '../page';

it('renders the modeled counts as a separate read-only page, not a mutation form', async () => {
    preview.mockResolvedValue({
        kind: 'ready', company: 'Тестова компанія', until: Date.parse('2026-12-13T18:00:00Z'),
        candidates: 47, eligible: 32, excluded: 15, archiveBefore: 99, archiveAfter: 67,
        customsSame: true, invoiceSame: true,
    });
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain('Попередній перегляд дублів');
    expect(html).toContain('99 → 67');
    expect(html).toContain('Колеги працюють як завжди');
    expect(html).toContain('Митна вартість: без змін');
    expect(html).toContain('href="/dashboard/archive"');
    expect(html).not.toMatch(/<form|<button/);
});

it('does not reveal whether data exists when the route is hidden', async () => {
    preview.mockResolvedValue({ kind: 'hidden' });
    await expect(Page()).rejects.toThrow('hidden route');
});
