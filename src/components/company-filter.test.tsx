// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CompanyFilter from './company-filter';

const fixture = vi.hoisted(() => ({ count: 2 }));
vi.mock('@/actions/companies', () => ({
    getUserCompanies: async () => ({
        success: true,
        companies: [
            { id: 'a', name: 'Довга назва активної компанії', edrpou: '00001111' },
            { id: 'b', name: 'Друга компанія', edrpou: '00002222' },
        ].slice(0, fixture.count),
    }),
}));
beforeEach(() => {
    localStorage.clear();
    fixture.count = 2;
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('opens a viewport dialog and keeps multi-company selection and shortcuts', async () => {
    const change = vi.fn();
    render(<main><CompanyFilter activeCompanyId="a" onFilterChange={change} enableMobileSheet /></main>);
    const trigger = await screen.findByRole('button', { name: /Фільтр компаній:/ });
    trigger.focus();
    fireEvent.click(trigger);
    const dlg = within(screen.getByRole('dialog', { name: 'Фільтр компаній' }));
    expect(dlg.getByRole('button', { name: /Довга назва/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('main')).toHaveStyle({ overflow: 'hidden' });
    fireEvent.click(dlg.getByRole('button', { name: /Друга компанія/ }));
    expect(change).toHaveBeenLastCalledWith(['a', 'b']);
    fireEvent.click(dlg.getByRole('button', { name: 'Тільки активна' }));
    expect(change).toHaveBeenLastCalledWith(['a']);
    fireEvent.click(dlg.getByRole('button', { name: 'Всі' }));
    expect(change).toHaveBeenLastCalledWith(['a', 'b']);
    fireEvent.click(dlg.getByRole('button', { name: 'Готово' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('main').style.overflow).toBe('');
    expect(trigger).toHaveFocus();
});

it('does not emit an unavailable company from saved selections', async () => {
    localStorage.setItem('companyFilter', JSON.stringify({ mode: 'selected', selectedCompanyIds: ['stale-id', 'b'] }));
    const change = vi.fn();
    render(<CompanyFilter activeCompanyId="a" onFilterChange={change} enableMobileSheet />);
    await screen.findByRole('button', { name: /Вибрано: 1/ });
    // The label can render before the effect reports the restored selection.
    await waitFor(() => expect(change).toHaveBeenLastCalledWith(['b']));
    expect(change.mock.calls.flat(2)).not.toContain('stale-id');
});

it('starts from the notification company without replacing the saved selection', async () => {
    const stored = JSON.stringify({ mode: 'all' });
    localStorage.setItem('companyFilter', stored);
    const change = vi.fn();
    render(<CompanyFilter activeCompanyId="a" initialCompanyIds={["b"]} onFilterChange={change} waitForCompanyList />);
    await waitFor(() => expect(change).toHaveBeenCalledExactlyOnceWith(['b']));
    expect(localStorage.getItem('companyFilter')).toBe(stored);
});

it('selects the sole permitted company automatically without a chooser or stale ID', async () => {
    fixture.count = 1;
    const change = vi.fn();
    localStorage.setItem('companyFilter', JSON.stringify({ mode: 'selected', selectedCompanyIds: ['stale-b'] }));
    render(<CompanyFilter activeCompanyId="stale-a" onFilterChange={change} waitForCompanyList enableMobileSheet />);
    await waitFor(() => expect(change).toHaveBeenCalledExactlyOnceWith(['a']));
    expect(screen.queryByRole('button', { name: /Фільтр компаній:/ })).not.toBeInTheDocument();
});

it('restores the exact multi-company link without overwriting the archive preference', async () => {
    const stored = JSON.stringify({ mode: 'selected', selectedCompanyIds: ['a'] });
    localStorage.setItem('companyFilter', stored);
    const change = vi.fn();
    render(<CompanyFilter activeCompanyId="a" initialCompanyIds={['b','a']} onFilterChange={change} />);
    await waitFor(() => expect(change).toHaveBeenCalledExactlyOnceWith(['b','a']));
    expect(localStorage.getItem('companyFilter')).toBe(stored);
});

it('does not substitute the active or sole company when a shared selection lost access', async () => {
    fixture.count = 1;
    const change = vi.fn();
    render(<CompanyFilter activeCompanyId="a" initialCompanyIds={['a','b']} onFilterChange={change} />);
    await waitFor(() => expect(change).toHaveBeenCalledExactlyOnceWith([]));
    expect(screen.queryByRole('button', { name: /Фільтр компаній:/ })).not.toBeInTheDocument();
});
