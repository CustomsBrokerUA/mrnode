import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import AdminPageClient from './page-client';

const actions = vi.hoisted(() => ({ list: vi.fn(), attach: vi.fn(), active: vi.fn(), access: vi.fn() }));
vi.mock('@/actions/admin', () => ({
    listUsersWithCompanies: actions.list, attachCompanyToUser: actions.attach,
    adminSetUserActiveCompany: actions.active, adminSetUserCompanyAccess: actions.access,
}));
vi.mock('./_components/admin-delete-dialog', () => ({ AdminDeleteDialog: () => null }));

describe('admin register workspace', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        actions.list.mockResolvedValue({ success: true, page: 1, pageSize: 50, total: 0, totalPages: 1, users: [] });
    });
    afterEach(cleanup);
    it('makes modern admin navigation explicit without granting access or exposing the owner backup link', async () => {
        render(<AdminPageClient mobileCabinetRollout canViewBackups={false} />);
        const workspace = within(screen.getByRole('region', { name: 'Адміністрування MRNode' }));
        expect(workspace.getByRole('heading', { name: 'Адміністрування', level: 1 })).toBeVisible();
        const nav = within(workspace.getByRole('navigation', { name: 'Розділи адміністрування' }));
        expect(nav.getByRole('link', { name: 'Синхронізація' })).toHaveAttribute('href', '/dashboard/admin/sync');
        expect(nav.queryByRole('link', { name: 'Резервні копії та бази' })).not.toBeInTheDocument();
        expect(workspace.getByRole('button', { name: 'Надати доступ' })).toBeDisabled();
        expect(actions.attach).not.toHaveBeenCalled();
    });
    it('renders the approved owner backup link only when permitted', () => {
        render(<AdminPageClient mobileCabinetRollout canViewBackups />);
        expect(screen.getByRole('link', { name: 'Резервні копії та бази' })).toHaveAttribute('href', '/dashboard/admin/backups');
        expect(actions.attach).not.toHaveBeenCalled();
    });
});
