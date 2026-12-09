import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { CompanyInvitations } from './company-invitations';

const m = vi.hoisted(() => ({ load: vi.fn(), cancel: vi.fn() }));
vi.mock('@/actions/companies', () => ({ getInvitations: m.load, cancelInvitation: m.cancel }));
const data = { success: true, invitations: [{
    id: 'invite', email: 'viewer@example.invalid', role: 'VIEWER', status: 'PENDING',
    expiresAt: new Date('2099-01-01'), createdAt: new Date(), acceptedAt: null,
}, {
    id: 'done', email: 'member@example.invalid', role: 'MEMBER', status: 'ACCEPTED',
    expiresAt: new Date('2099-01-01'), createdAt: new Date(), acceptedAt: new Date(),
}] };
beforeEach(() => { vi.resetAllMocks(); m.load.mockResolvedValue(data); });

it('keeps history visible and requires explicit confirmation before cancelling a pending link', async () => {
    m.cancel.mockResolvedValue({ success: true });
    render(<CompanyInvitations companyId="synthetic" revision={0} />);
    expect(await screen.findByText('Учасник · Прийнято')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати запрошення' }));
    expect(m.cancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Залишити' }));
    expect(m.cancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати запрошення' }));
    fireEvent.click(screen.getByRole('button', { name: 'Підтвердити скасування' }));
    expect(await screen.findByText('Переглядач · Скасовано')).toBeVisible();
    expect(m.cancel).toHaveBeenCalledExactlyOnceWith('synthetic', 'invite');
    expect(screen.queryByRole('button', { name: 'Скасувати запрошення' })).not.toBeInTheDocument();
});
