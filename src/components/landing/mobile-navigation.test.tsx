import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LandingMobileNavigation } from './mobile-navigation';

vi.mock('./demo-button', () => ({ DemoButton: ({ text }: { text: string }) => <button type="button">{text}</button> }));

describe('public mobile navigation', () => {
    it('offers the same public routes, demo and sign-in, and closes on Escape or a route selection', () => {
        const { container } = render(<LandingMobileNavigation signedIn={false} />);
        const details = container.querySelector('details')!;
        const summary = container.querySelector('summary')!;
        expect(details.open).toBe(false);
        fireEvent.click(summary);
        const menu = screen.getByRole('navigation', { name: 'Мобільна навігація' });
        expect(within(menu).getByRole('link', { name: 'Можливості' })).toHaveAttribute('href', '/features');
        expect(within(menu).getByRole('button', { name: 'Спробувати демо' })).toBeInTheDocument();
        expect(within(menu).getByRole('link', { name: 'Увійти' })).toHaveAttribute('href', '/login');
        fireEvent.keyDown(summary, { key: 'Escape' });
        expect(details.open).toBe(false);
        expect(summary).toHaveFocus();
        fireEvent.click(summary);
        fireEvent.click(within(menu).getByRole('link', { name: 'Як це працює' }), { ctrlKey: true });
        expect(details.open).toBe(false);
    });

    it('uses one short cabinet action for a signed-in user and does not show the demo button', () => {
        const { container } = render(<LandingMobileNavigation signedIn />);
        expect(screen.getByRole('link', { name: 'Кабінет' })).toHaveAttribute('href', '/dashboard');
        fireEvent.click(container.querySelector('summary')!);
        expect(screen.queryByRole('button', { name: 'Спробувати демо' })).not.toBeInTheDocument();
    });
});
