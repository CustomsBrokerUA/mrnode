import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InviteClient } from './invite-client';

const mocks = vi.hoisted(() => ({ accept: vi.fn(), reject: vi.fn(), send: vi.fn(), replace: vi.fn() }));
vi.mock('@/actions/companies', () => ({
    acceptInvitation: mocks.accept, rejectInvitation: mocks.reject, sendInvitationEmailCode: mocks.send,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }) }));

const recipient = { companyName: 'Тестовий ФОП', role: 'VIEWER', needsEmailCode: true, mode: 'recipient' as const,
    verifiedDuringRegistration: false, legacyCodeInFlight: false };

describe('company invitation screen', () => {
    beforeEach(() => vi.resetAllMocks());

    it('asks separately for acceptance but does not send a second code after invited registration', async () => {
        mocks.accept.mockResolvedValue({ success: true, archiveHref: '/dashboard/archive?company=invited-company' });
        render(<InviteClient token="test-invite" data={{ ...recipient, verifiedDuringRegistration: true }} />);
        expect(screen.queryByLabelText('Код із листа')).not.toBeInTheDocument();
        expect(screen.getByText(/Пошту вже підтверджено/)).toBeInTheDocument();
        expect(mocks.accept).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Прийняти запрошення' }));
        await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/dashboard/archive?company=invited-company'));
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it('uses a numeric, paste-friendly field for a standalone invitation', async () => {
        mocks.accept.mockResolvedValue({ success: true, archiveHref: '/dashboard/archive?company=invited-company' });
        render(<InviteClient token="test-invite" data={recipient} />);
        const field = screen.getByLabelText('Код із листа');
        expect(field).toHaveAttribute('inputmode', 'numeric');
        expect(field).toHaveAttribute('autocomplete', 'one-time-code');
        fireEvent.change(field, { target: { value: '012345' } });
        fireEvent.click(screen.getByRole('button', { name: 'Прийняти запрошення' }));
        await waitFor(() => expect(mocks.accept).toHaveBeenCalledWith('test-invite', '012345', true));
    });
});

it('gives a signed-out colleague both paths with the invitation preserved', () => {
    render(<InviteClient token="ordinary-invite" data={{ ...recipient, mode: 'guest', needsEmailCode: false }} />);
    expect(screen.getByRole('link', { name: 'Створити акаунт' })).toHaveAttribute('href', '/register?invite=ordinary-invite');
    expect(screen.getByRole('link', { name: 'Увійти' })).toHaveAttribute('href', '/login?invite=ordinary-invite');
    expect(screen.queryByRole('button', { name: /Прийняти/ })).not.toBeInTheDocument();
});

it('lets a different signed-in account change login without losing the invitation', () => {
    render(<InviteClient token="ordinary-invite" data={{ ...recipient, mode: 'other', needsEmailCode: false }} />);
    expect(screen.getByRole('link', { name: 'Змінити акаунт' })).toHaveAttribute('href',
        '/api/auth/signout?callbackUrl=' + encodeURIComponent('/login?invite=ordinary-invite'));
});


it('keeps a rejected or expired invitation on the same page', async () => {
    mocks.replace.mockClear();
    mocks.accept.mockResolvedValue({ error: 'Запрошення більше не активне.' });
    render(<InviteClient token="expired-invite" data={{ ...recipient, needsEmailCode: false }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Прийняти запрошення' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Запрошення більше не активне.');
    expect(mocks.replace).not.toHaveBeenCalled();
});
