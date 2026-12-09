import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RegisterForm from './register-form';

const mocks = vi.hoisted(() => ({ begin: vi.fn(), confirm: vi.fn(), resend: vi.fn(), replace: vi.fn() }));
vi.mock('@/actions/register', () => ({
    beginRegistration: mocks.begin, confirmRegistration: mocks.confirm, resendRegistrationCode: mocks.resend,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }) }));

describe('registration screen', () => {
    beforeEach(() => vi.resetAllMocks());

    it('switches to a mobile-friendly single field and keeps the invitation for login', async () => {
        mocks.begin.mockResolvedValue({ challengeId: 'test-challenge' });
        mocks.confirm.mockResolvedValue({ success: true, invite: 'test-invite' });
        render(<RegisterForm invite="test-invite" />);
        fireEvent.change(screen.getByLabelText('Електронна пошта'), { target: { value: 'new@example.invalid' } });
        fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'temporary-pass' } });
        fireEvent.click(screen.getByRole('button', { name: 'Створити акаунт' }));
        const code = await screen.findByLabelText('Код із листа');
        expect(code).toHaveAttribute('inputmode', 'numeric');
        expect(code).toHaveAttribute('autocomplete', 'one-time-code');
        expect(code).toHaveAttribute('maxlength', '6');
        expect(mocks.begin).toHaveBeenCalledWith('new@example.invalid', 'test-invite', 'temporary-pass');
        fireEvent.change(code, { target: { value: '012345' } });
        fireEvent.click(screen.getByRole('button', { name: 'Підтвердити й створити акаунт' }));
        await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith('test-challenge', '012345', 'temporary-pass'));
        await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/login?invite=test-invite'));
    });

    it('goes directly to login for an ordinary account outside the pilot', async () => {
        mocks.begin.mockResolvedValue({ registered: true });
        render(<RegisterForm />);
        fireEvent.change(screen.getByLabelText('Електронна пошта'), { target: { value: 'outside@example.invalid' } });
        fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'temporary-pass' } });
        fireEvent.click(screen.getByRole('button', { name: 'Створити акаунт' }));
        await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/login'));
        expect(screen.queryByLabelText('Код із листа')).not.toBeInTheDocument();
    });

});
