import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PublicHomeContent } from './public-home';
vi.mock('./demo-button', () => ({ DemoButton: ({ text }: { text?: string }) => <button type="button">{text ?? 'Демо'}</button> }));
describe('public MRNode home', () => {
    it('shows the real public entry routes and identifies the invented preview', () => {
        render(<PublicHomeContent signedIn={false} />);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Митні декларації');
        expect(screen.getByRole('link', { name: 'Розпочати безкоштовно' })).toHaveAttribute('href', '/register');
        expect(screen.getByRole('button', { name: 'Переглянути демо' })).toBeInTheDocument();
        expect(screen.getByRole('figure', { name: 'Демонстраційний вигляд кабінету MRNode' })).toHaveTextContent('Синтетичні дані');
        expect(screen.getByRole('link', { name: 'Усі можливості' })).toHaveAttribute('href', '/features');
        expect(document.querySelector('#how-it-works')).toBeInTheDocument();
    });
    it('takes signed-in users to their cabinet rather than to demo or registration', () => {
        render(<PublicHomeContent signedIn />);
        expect(screen.getAllByRole('link', { name: 'Перейти до кабінету' })).toHaveLength(2);
        expect(screen.queryByRole('button', { name: 'Переглянути демо' })).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Розпочати безкоштовно' })).not.toBeInTheDocument();
        expect(within(screen.getByRole('main')).queryByRole('link', { name: 'Перейти до реєстрації' })).not.toBeInTheDocument();
    });
});
