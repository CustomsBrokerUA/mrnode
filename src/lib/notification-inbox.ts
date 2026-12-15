export type NotificationStatus =
    'notice' | 'pending' | 'verification' | 'reissue' | 'expired' | 'cancelled' | 'accepted' | 'rejected' | 'unavailable';

export type InboxNotification = {
    id: string;
    title: string;
    message: string;
    read: boolean;
    createdAt: string;
    dismissedAt: string | null;
    status: NotificationStatus;
    archiveHref?: string;
};

export type NotificationInbox = {
    notifications: InboxNotification[];
    unreadCount: number;
    hasMore: boolean;
};

export type NotificationView = 'inbox' | 'history';
