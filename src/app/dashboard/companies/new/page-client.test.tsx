import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { createCompany } = vi.hoisted(() => ({ createCompany: vi.fn() }));
vi.mock('@/actions/companies', () => ({ createCompany }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/components/customs-token-instruction-modal', () => ({ default: () => null }));
import NewCompanyPageClient from './page-client';

beforeEach(() => createCompany.mockReset().mockResolvedValue({ error: 'Тестова відповідь' }));
afterEach(cleanup);

function fillForm(code: string) {
    render(<NewCompanyPageClient />);
    const input = screen.getByLabelText(/ЄДРПОУ \/ РНОКПП/);
    fireEvent.change(screen.getByLabelText(/Назва компанії/), { target: { value: 'Тест' } });
    fireEvent.change(input, { target: { value: code } });
    fireEvent.change(screen.getByLabelText(/Токен митниці/), { target: { value: 'test-token' } });
    fireEvent.submit(input.closest('form')!);
    return input;
}

it.each(['00123456', '0012345678'])('submits %s as text without dropping its leading zeros', async (code) => {
    const input = fillForm(code);
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).not.toHaveAttribute('maxlength');
    await waitFor(() => expect(createCompany).toHaveBeenCalledExactlyOnceWith({
        name: 'Тест', edrpou: code, customsToken: 'test-token',
    }));
});

it.each(['', '001234567', '00123456789', '00123456AB'])('rejects %s with a visible, linked error', (code) => {
    const input = fillForm(code);
    expect(screen.getByRole('alert')).toHaveTextContent(/8 цифр.*10 цифр/);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(createCompany).not.toHaveBeenCalled();
});
