import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ContactsPage from '@/app/contacts/page';
import PricingPage from '@/app/pricing/page';
import PrivacyPage from '@/app/privacy/page';
vi.mock('./header', () => ({ LandingHeader: () => null }));
vi.mock('./footer', () => ({ LandingFooter: () => null }));
describe('public secondary pages', () => {
    it('identifies the actual separate hosting and database providers without altering the policy structure', () => {
        render(<PrivacyPage />);
        expect(screen.getByText(/Дані профілю зберігаються в базі даних PostgreSQL на Aiven/)).toBeInTheDocument();
        expect(screen.getByText(/Render \(вебхостинг\), Aiven \(база даних PostgreSQL\) та Resend/)).toBeInTheDocument();
        expect(screen.queryByText(/Render \(хостинг і база даних\)/)).not.toBeInTheDocument();
    });
    it('provides a real contact route, without a submit button that silently does nothing', () => {
        const { container } = render(<ContactsPage />);
        expect(screen.getByRole('link', { name: 'Відкрити пошту' })).toHaveAttribute('href', 'mailto:info@brokerua.com');
        expect(screen.getByText(/не надсилатиме його автоматично/)).toBeInTheDocument();
        expect(container.querySelector('form')).toBeNull();
    });
    it('preserves the existing beta price and terms', () => {
        render(<PricingPage />);
        expect(screen.getByText('0 грн', { exact: true })).toBeInTheDocument();
        expect(screen.getByText(/Назавжди для тих, хто приєднався зараз/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Почати зараз' })).toHaveAttribute('href','/register');
    });
});
