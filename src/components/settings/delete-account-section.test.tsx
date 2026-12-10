import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteAccount, getAccountDeletionImpact } from '@/actions/user';
import { logout } from '@/actions/logout';
import { DeleteAccountSection } from './delete-account-section';

vi.mock('@/actions/user', () => ({ deleteAccount: vi.fn(), getAccountDeletionImpact: vi.fn() }));
vi.mock('@/actions/logout', () => ({ logout: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(deleteAccount).mockResolvedValue({ error: 'Невірний пароль' });
});

function open() {
    render(<DeleteAccountSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Видалити акаунт' }));
}

function enterPassword() {
    fireEvent.change(screen.getByLabelText('Введіть пароль для підтвердження'), { target: { value: 'fixture-password' } });
}

describe('deletion confirmation in settings', () => {
    it('defaults to profile only and warns about retained companies losing their owner', async () => {
        vi.mocked(getAccountDeletionImpact).mockResolvedValue({ ok: true, soleOwnerCount: 2 });
        open();
        expect(await screen.findByText(/вони залишаться без власника/)).toBeVisible();
        expect(screen.getByRole('checkbox')).not.toBeChecked();
        expect(screen.getByText(/Компанії з іншим власником не видаляються/)).toBeVisible();
        expect(deleteAccount).not.toHaveBeenCalled();
        enterPassword();
        fireEvent.click(screen.getByRole('button', { name: 'Видалити лише акаунт' }));
        expect(await screen.findByText('Невірний пароль')).toBeVisible();
        expect(vi.mocked(deleteAccount).mock.calls[0][0].get('deleteData')).toBe('false');
    });

    it('shows the impact on other members and resets consent and password on cancellation', async () => {
        vi.mocked(getAccountDeletionImpact).mockResolvedValue({ ok: true, soleOwnerCount: 1 });
        open();
        fireEvent.click(await screen.findByRole('checkbox'));
        expect(screen.getByText(/стануть недоступними й іншим учасникам/)).toBeVisible();
        expect(screen.getByText(/перевірить власників ще раз/)).toBeVisible();
        expect(screen.getByText(/Компанії з іншим власником не видаляються/)).toBeVisible();
        enterPassword();
        fireEvent.click(screen.getByRole('button', { name: 'Видалити акаунт і компанії' }));
        await screen.findByText('Невірний пароль');
        expect(vi.mocked(deleteAccount).mock.calls[0][0].get('deleteData')).toBe('true');
        await waitFor(() => expect(screen.getByRole('button', { name: 'Скасувати' })).toBeEnabled());
        fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }));
        fireEvent.click(screen.getByRole('button', { name: 'Видалити акаунт' }));
        expect(await screen.findByRole('checkbox')).not.toBeChecked();
        expect(screen.getByLabelText('Введіть пароль для підтвердження')).toHaveValue('');
    });

    it('does not sign out or report a successful deletion when the result is unknown', async () => {
        vi.mocked(getAccountDeletionImpact).mockResolvedValue({ ok: true, soleOwnerCount: 0 });
        vi.mocked(deleteAccount).mockRejectedValue(new Error('synthetic transport failure'));
        open();
        expect(await screen.findByText(/Жодна компанія або декларація не буде видалена/)).toBeVisible();
        enterPassword();
        fireEvent.click(screen.getByRole('button', { name: 'Видалити лише акаунт' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося підтвердити результат видалення.');
        expect(logout).not.toHaveBeenCalled();
    });

    it('requires a preview and retries after failure without treating it as no companies', async () => {
        vi.mocked(getAccountDeletionImpact)
            .mockRejectedValueOnce(new Error('network unavailable'))
            .mockResolvedValueOnce({ ok: true, soleOwnerCount: 0 });
        open();
        const submit = screen.getByRole('button', { name: 'Видалити лише акаунт' });
        expect(submit).toBeDisabled();
        expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося перевірити наслідки видалення.');
        fireEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
        expect(await screen.findByText(/Жодна компанія або декларація не буде видалена/)).toBeVisible();
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        expect(submit).toBeDisabled();
        expect(deleteAccount).not.toHaveBeenCalled();
    });
});
