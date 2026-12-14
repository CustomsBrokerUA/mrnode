import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DemoButton } from './demo-button';

const login = vi.hoisted(() => vi.fn());
vi.mock('@/actions/login', () => ({ loginAsDemo: login }));

describe('demo entry point', () => {
    it.each(['primary', 'ghost'] as const)('shows an accessible retry message for %s', async (variant) => {
        login.mockReset();
        login.mockResolvedValueOnce({ error: 'Демо-доступ тимчасово недоступний.' }).mockResolvedValueOnce(undefined);
        render(<DemoButton variant={variant} />);
        const button = screen.getByRole('button', { name: 'Спробувати Демо' });
        fireEvent.click(button);
        expect(await screen.findByRole('alert')).toHaveTextContent('Спробуйте ще раз.');
        await waitFor(() => expect(button).toBeEnabled());
        fireEvent.click(button);
        await waitFor(() => expect(login).toHaveBeenCalledTimes(2));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});
