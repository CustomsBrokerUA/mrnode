import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InboxNotification } from '@/lib/notification-inbox';
import NotificationsPopover from './notifications-popover';

const mock = vi.hoisted(() => ({ fetch: vi.fn(), dismiss: vi.fn(), read: vi.fn(), respond: vi.fn(), refresh: vi.fn(), push: vi.fn(),
    toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/actions/notifications', () => ({ getUserNotifications: mock.fetch, dismissNotification: mock.dismiss,
    markNotificationAsRead: mock.read, respondToNotificationInvitation: mock.respond }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mock.refresh, push: mock.push }), usePathname: () => '/dashboard' }));
vi.mock('sonner', () => ({ toast: mock.toast }));

const invite: InboxNotification = {
    id: 'invite', title: 'Запрошення ФОП', message: 'Роль: Переглядач', createdAt: '2025-09-01T10:00:00Z',
    dismissedAt: null, read: false, status: 'pending',
};
const old: InboxNotification = { ...invite, id: 'old', title: 'Давнє запрошення', status: 'expired' };

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

it.each([false, true])('hides via the named cross on mobile=%s without rejecting and preserves history', async (mobileSheet) => {
    let dismissed = false;
    mock.fetch.mockImplementation(async (view: string) => ({
        notifications: view === 'history' ? [{ ...invite, dismissedAt: invite.createdAt }, old] : dismissed ? [] : [invite],
        unreadCount: dismissed ? 0 : 21, hasMore: false,
    }));
    mock.dismiss.mockImplementation(async () => { dismissed = true; return { success: true }; });
    render(<NotificationsPopover mobileSheet={mobileSheet} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Сповіщення: непрочитаних 21' }));
    const panel = await screen.findByRole('dialog', { name: 'Сповіщення' });
    expect(within(panel).queryByText(old.title)).not.toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: 'Приховати сповіщення: Запрошення ФОП' }));
    expect(mock.dismiss).toHaveBeenCalledWith(invite.id);
    expect(mock.respond).not.toHaveBeenCalled();
    expect(await within(panel).findByText('Немає сповіщень у вхідних.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Сповіщення' })).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: 'Історія' }));
    await within(panel).findByText('Строк дії минув');
    const cards = within(panel).getAllByRole('article');
    expect(within(cards[0]).getByText('Приховано зі списку вхідних')).toBeVisible();
    expect(within(cards[0]).getByRole('button', { name: 'Прийняти' })).toBeVisible();
    expect(within(cards[1]).queryByRole('button', { name: 'Прийняти' })).not.toBeInTheDocument();
    expect(within(cards[1]).queryByRole('button', { name: 'Відхилити' })).not.toBeInTheDocument();
});

it('marks read without dismissing and pages with the same badge total', async () => {
    let read = false;
    mock.fetch.mockImplementation(async (_view: string, page: number) => ({
        notifications: page === 2 ? [{ ...invite, title: 'Друга сторінка' }] : [{ ...invite, read }],
        unreadCount: read ? 20 : 21, hasMore: page === 1,
    }));
    mock.read.mockImplementation(async () => { read = true; return { success: true }; });
    render(<NotificationsPopover />);
    fireEvent.click(await screen.findByRole('button', { name: 'Сповіщення: непрочитаних 21' }));
    fireEvent.click(screen.getByRole('button', { name: 'Позначити прочитаним' }));
    await screen.findByRole('button', { name: 'Сповіщення: непрочитаних 20' });
    expect(screen.getByText(invite.title)).toBeVisible();
    expect(mock.dismiss).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Прийняти' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Далі' }));
    expect(await screen.findByText('Друга сторінка')).toBeVisible();
    expect(screen.getByText('Сторінка 2')).toBeVisible();
});

it.each([false, true])('shows a grouped declaration card with a scoped archive link on mobile=%s', async (mobileSheet) => {
    const archiveHref = '/dashboard/archive?notice=md-' + 'a'.repeat(64);
    mock.fetch.mockResolvedValue({ notifications: [{...invite, id:'digest', title:'Нових оформлених МД: 5',
        message:'Компанія Альфа', status:'notice', archiveHref}], unreadCount:1, hasMore:false });
    render(<NotificationsPopover mobileSheet={mobileSheet} />);
    fireEvent.click(await screen.findByRole('button',{ name:'Сповіщення: непрочитаних 1' }));
    expect(await screen.findByText('Нових оформлених МД: 5')).toBeVisible();
    expect(screen.getByText('Компанія Альфа')).toBeVisible();
    expect(screen.getByRole('link',{name:'Відкрити архів'})).toHaveAttribute('href',archiveHref);
    expect(screen.queryByRole('button',{name:'Прийняти'})).not.toBeInTheDocument();
});


it.each([false, true])('opens the accepted company archive from the bell on mobile=%s', async (mobileSheet) => {
    // The accepted company is the server's result, not data from the notification card or header.
    const archiveHref = '/dashboard/archive?company=new-company';
    mock.fetch.mockResolvedValue({ notifications: [invite], unreadCount: 1, hasMore: false });
    mock.respond.mockResolvedValue({ success: true, archiveHref });
    render(<NotificationsPopover mobileSheet={mobileSheet} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Сповіщення: непрочитаних 1' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Прийняти' }));
    expect(await screen.findByRole('button', { name: 'Сповіщення: непрочитаних 1', expanded: false })).toBeVisible();
    expect(mock.respond).toHaveBeenCalledExactlyOnceWith(invite.id, 'accept');
    expect(mock.push).toHaveBeenCalledExactlyOnceWith(archiveHref);
    expect(mock.refresh).not.toHaveBeenCalled();
});
