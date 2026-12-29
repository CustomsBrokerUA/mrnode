'use client';

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { logout } from "@/actions/logout";
import {
    LayoutDashboard,
    FileText,
    RefreshCw,
    Settings,
    LogOut,
    Menu,
    Bell,
    TrendingUp,
    Shield,
    Building2
} from "lucide-react";
import { Button } from "@/components/ui";
import ExchangeRatesModal from "@/components/exchange-rates-modal";
import BackgroundSyncIndicator, { BACKGROUND_SYNC_UPDATED_EVENT } from "@/components/background-sync-indicator";
import { AccountSyncDriver, OnlineOnlyBackgroundSync, ScopedBackgroundSync } from "@/components/company-background-sync";
import AccountOnlineSync from "@/components/account-online-sync";
import CompanySelector from "@/components/company-selector";
import CompanySwitchingLoader from "@/components/company-switching-loader";
import NotificationsPopover from "@/components/notifications-popover";
import { getExchangeRatesForDate } from "@/actions/exchange-rates";
import { MobileWorkspaceSheet } from "./mobile/workspace-sheet";
import { MOBILE_CABINET_MEDIA_QUERY } from "./mobile/workspace-breakpoint";
import mobileStyles from "./mobile/workspace-mobile.module.css";
import styles from "./register-shell.module.css";

const sidebarItems = [
    { icon: LayoutDashboard, label: "Дашборд", href: "/dashboard" },
    { icon: FileText, label: "Архів МД", href: "/dashboard/archive" },
    { icon: RefreshCw, label: "Синхронізація", href: "/dashboard/sync" },
    { icon: Settings, label: "Налаштування", href: "/dashboard/settings" },
    { icon: Building2, label: "Мої компанії", href: "/dashboard/companies" },
];

// A parent section stays current on its details routes but never matches an unrelated prefix.
function isCurrentSection(pathname: string, href: string) {
    return pathname === href || (href !== '/dashboard' && pathname.startsWith(href + '/'));
}

type UserProfile = {
    fullName: string | null;
    email: string;
    activeCompanyId?: string | null;
    company: {
        name: string;
    } | null;
} | null;

export default function DashboardLayoutClient({
    children,
    userProfile,
    mobilePilotCompanyId,
    mobileCabinetRollout = false,
    automaticSyncOnly = false,
    onlineOnlySync = false,
    showHeaderCompanyPicker = true,
}: {
    children: React.ReactNode;
    userProfile: UserProfile;
    mobilePilotCompanyId?: string;
    mobileCabinetRollout?: boolean;
    automaticSyncOnly?: boolean;
    onlineOnlySync?: boolean;
    showHeaderCompanyPicker?: boolean;
}) {
    const [isSidebarOpen, setIsSidebarOpen] = useState(true);
    const [isMobileNav, setIsMobileNav] = useState(false);
    const [isCabinetViewport, setIsCabinetViewport] = useState(false);
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const [resolvedCompany, setResolvedCompany] = useState<{ serverCompanyId: string | null; companyId: string | null } | null>(null);
    const serverCompanyId = userProfile?.activeCompanyId ?? null;
    const selectedCompanyId = resolvedCompany?.serverCompanyId === serverCompanyId ? resolvedCompany.companyId : serverCompanyId;
    const legacyMobilePilot = !mobileCabinetRollout && !!mobilePilotCompanyId;
    const pilotMobile = isCabinetViewport && legacyMobilePilot && mobilePilotCompanyId === selectedCompanyId;
    const mobileCabinet = isCabinetViewport && (mobileCabinetRollout || pilotMobile);
    // Legacy sync consumers still need the verified header company.
    // Released mobile presentation must not depend on it.
    const observeCompany = useCallback((companyId: string | null) => {
        setResolvedCompany({ serverCompanyId, companyId });
    }, [serverCompanyId]);
    const [isExchangeRatesModalOpen, setIsExchangeRatesModalOpen] = useState(false);
    const [usdRateToday, setUsdRateToday] = useState<number | null>(null);
    const [eurRateToday, setEurRateToday] = useState<number | null>(null);
    const [ratesTodayLoading, setRatesTodayLoading] = useState(false);
    const [isCompanySwitching, setIsCompanySwitching] = useState(false);
    const [isIdleLoggingOut, setIsIdleLoggingOut] = useState(false);
    const pathname = usePathname();
    const router = useRouter();
    // Preserve explicitly read-only admin/backups screens, even with a visible owner session.
    const accountDriverConfigured = !!userProfile && userProfile.email.toLowerCase() !== 'test@gmail.com'
        && automaticSyncOnly && onlineOnlySync;
    const accountSyncEnabled = accountDriverConfigured && !isIdleLoggingOut
        && !!pathname && !/^\/dashboard\/admin(?:\/|$)/.test(pathname);

    const clearAccountScopedClientStorage = useCallback(() => {
        if (typeof window === 'undefined') return;

        const keysToClear = [
            'companyFilter',
            'dashboardSettings',
            'archiveActiveTab',
            'archiveViewMode',
            'archiveItemsPerPage',
            'statsSettings',
            'exportColumns',
            'exportColumnOrder',
            'mrnode_last_activity_at',
        ];

        try {
            keysToClear.forEach((k) => {
                try { localStorage.removeItem(k); } catch { }
                try { sessionStorage.removeItem(k); } catch { }
            });
        } catch {
            // ignore
        }
    }, []);

    const handleLogout = useCallback(async () => {
        clearAccountScopedClientStorage();
        await logout();
    }, [clearAccountScopedClientStorage]);

    const effectiveSidebarItems = userProfile?.email === 'andrii@brokerua.com'
        ? [...sidebarItems, { icon: Shield, label: 'Адмін', href: '/dashboard/admin' }]
        : sidebarItems;

    useEffect(() => {
        const mq = window.matchMedia('(max-width: 1023px)');
        const update = () => {
            setIsMobileNav(mq.matches);
            setIsSidebarOpen(!mq.matches);
        };
        update();
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
    }, []);

    useEffect(() => {
        if (!legacyMobilePilot && !mobileCabinetRollout) return;
        const mq = window.matchMedia(MOBILE_CABINET_MEDIA_QUERY);
        const update = () => setIsCabinetViewport(mq.matches);
        update();
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
    }, [legacyMobilePilot, mobileCabinetRollout]);

    useEffect(() => {
        if (!mobileCabinet) setMobileMenuOpen(false);
    }, [mobileCabinet]);

    useEffect(() => {
        if (isIdleLoggingOut) return;

        const IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000;
        const STORAGE_KEY = 'mrnode_last_activity_at';

        const now = Date.now();
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            const last = raw ? Number(raw) : now;
            if (Number.isFinite(last) && now - last > IDLE_TIMEOUT_MS) {
                setIsIdleLoggingOut(true);
                handleLogout();
                return;
            }
        } catch {
            // ignore
        }

        const updateActivity = () => {
            try {
                localStorage.setItem(STORAGE_KEY, String(Date.now()));
            } catch {
                // ignore
            }
        };

        const events: Array<keyof WindowEventMap> = [
            'mousemove',
            'mousedown',
            'keydown',
            'scroll',
            'touchstart',
            'pointerdown',
        ];

        events.forEach((e) => window.addEventListener(e, updateActivity, { passive: true } as any));
        updateActivity();

        const interval = window.setInterval(() => {
            if (isIdleLoggingOut) return;
            try {
                const raw = localStorage.getItem(STORAGE_KEY);
                const last = raw ? Number(raw) : Date.now();
                if (Number.isFinite(last) && Date.now() - last > IDLE_TIMEOUT_MS) {
                    setIsIdleLoggingOut(true);
                    handleLogout();
                }
            } catch {
                // ignore
            }
        }, 60 * 1000);

        return () => {
            events.forEach((e) => window.removeEventListener(e, updateActivity as any));
            window.clearInterval(interval);
        };
    }, [isIdleLoggingOut, handleLogout]);

    // Listen for company switch events
    useEffect(() => {
        const handleSwitchStart = () => setIsCompanySwitching(true);
        const handleSwitchEnd = () => setIsCompanySwitching(false);

        window.addEventListener('companySwitchStart', handleSwitchStart);
        window.addEventListener('companySwitchEnd', handleSwitchEnd);

        return () => {
            window.removeEventListener('companySwitchStart', handleSwitchStart);
            window.removeEventListener('companySwitchEnd', handleSwitchEnd);
        };
    }, []);
    const handleBackgroundSyncDataReady = useCallback(() => {
        window.dispatchEvent(new Event(BACKGROUND_SYNC_UPDATED_EVENT));
        router.refresh();
    }, [router]);

    useEffect(() => {
        setRatesTodayLoading(true);
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        getExchangeRatesForDate(today)
            .then((rates) => {
                const usd = rates.find(r => r.currencyCode === 'USD')?.rate ?? null;
                const eur = rates.find(r => r.currencyCode === 'EUR')?.rate ?? null;
                setUsdRateToday(usd);
                setEurRateToday(eur);
            })
            .catch(() => {
                setUsdRateToday(null);
                setEurRateToday(null);
            })
            .finally(() => setRatesTodayLoading(false));
    }, []);

    // Get initials for avatar
    const getInitials = () => {
        if (userProfile?.fullName) {
            return userProfile.fullName.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
        }
        if (userProfile?.email) {
            return userProfile.email.substring(0, 2).toUpperCase();
        }
        return 'U';
    };

    return (
        <div className={`${styles.workspace} ${mobileCabinet ? 'h-dvh' : 'h-screen'} overflow-hidden flex`}
            data-theme-test="container" data-mobile-workspace={mobileCabinet || undefined} data-mobile-workspace-pilot={pilotMobile || undefined}>
            {/* Mobile Overlay */}
            {!mobileCabinet && isMobileNav && isSidebarOpen && (
                <div
                    className={`${styles.overlay} fixed inset-0 z-40 lg:hidden`} aria-hidden="true"
                    onClick={() => setIsSidebarOpen(false)}
                />
            )}

            {/* Sidebar */}
            {!mobileCabinet && <aside
                id="mrnode-sidebar" inert={isMobileNav && !isSidebarOpen}
                className={`${styles.sidebar} fixed inset-y-0 left-0 z-50 w-64 transition-transform duration-200 ease-in-out ${isMobileNav
                    ? (isSidebarOpen ? 'translate-x-0' : '-translate-x-full')
                    : (!isSidebarOpen ? '-translate-x-full lg:translate-x-0 lg:w-20' : 'translate-x-0')
                    }`}
            >
                <div className="h-screen flex flex-col overflow-hidden">
                    {/* Logo Area */}
                    <div className={`${styles.brandArea} h-16 flex items-center ${isSidebarOpen ? 'px-5' : 'justify-center px-0'} flex-shrink-0`}>
                        <button
                            onClick={() => setIsSidebarOpen(false)}
                            className={`${styles.iconButton} ${styles.mobileClose} mr-2 -ml-2`}
                            aria-label="Закрити меню"
                        >
                            <Menu className="w-5 h-5" />
                        </button>
                        {userProfile?.email === 'test@gmail.com' ? (
                            <button type="button" onClick={() => handleLogout()} className={styles.brandLink}
                                title="Вийти з демо" aria-label="MRNode — вийти з демо">
                                <span className={styles.mark} aria-hidden="true" />
                                {isSidebarOpen && <span><strong>MRNode</strong><small>Митний реєстр</small></span>}
                            </button>
                        ) : (
                            <Link href="/" className={styles.brandLink} aria-label="MRNode — головна">
                                <span className={styles.mark} aria-hidden="true" />
                                {isSidebarOpen && <span><strong>MRNode</strong><small>Митний реєстр</small></span>}
                            </Link>
                        )}
                    </div>

                    {/* Navigation */}
                    <nav aria-label="Розділи кабінету" className={`${styles.nav} flex-1 py-5 px-3 space-y-1 overflow-y-auto`}>
                        {isSidebarOpen && <p className={styles.navLabel}>Робочий простір</p>}
                        {effectiveSidebarItems.map((item) => {
                            const isActive = isCurrentSection(pathname, item.href);
                            const label = automaticSyncOnly && item.href === '/dashboard/sync' ? 'Стан синхронізації' : item.label;
                            return (
                                <Link
                                    key={item.href}
                                    href={item.href}
                                    className={`${styles.navLink} ${isSidebarOpen ? '' : styles.navCompact}`}
                                    aria-label={label}
                                    aria-current={isActive ? 'page' : undefined}
                                    title={!isSidebarOpen ? label : undefined}
                                    onClick={() => { if (isMobileNav) setIsSidebarOpen(false); }}
                                >
                                    <item.icon className={styles.navIcon} aria-hidden="true" />
                                    {isSidebarOpen && <span>{label}</span>}
                                </Link>
                            )
                        })}
                    </nav>

                    {/* User Profile Snippet (Bottom) */}
                    <div className={`${styles.profile} p-4 flex-shrink-0`}>
                        <div className={`flex items-center gap-3 ${!isSidebarOpen ? 'justify-center' : ''}`}>
                            {isSidebarOpen ? (
                                <div className={styles.avatar} aria-hidden="true">{getInitials()}</div>
                            ) : (
                                <button type="button" className={styles.avatarButton} onClick={() => handleLogout()} title="Вийти" aria-label="Вийти">
                                    {getInitials()}
                                </button>
                            )}
                            {isSidebarOpen && (
                                <div className="flex-1 min-w-0">
                                    <p className={`${styles.profileName} text-sm font-medium truncate`}>{userProfile?.fullName || userProfile?.email || 'Користувач'}</p>
                                    <p className={`${styles.muted} text-xs truncate`}>{showHeaderCompanyPicker ? userProfile?.company?.name || 'Компанія' : 'Робочий простір'}</p>
                                </div>
                            )}
                        </div>

                        {isSidebarOpen && (
                            <Button
                                variant="outline"
                                onClick={() => handleLogout()}
                                className={`${styles.logout} mt-3 w-full justify-center gap-2`}
                                title="Вийти з акаунту"
                            >
                                <LogOut className="w-4 h-4" />
                                Вийти
                            </Button>
                        )}
                    </div>
                </div>
            </aside>}

            {/* Main Content Area */}
            <div
                className={`flex-1 flex flex-col min-w-0 overflow-hidden ml-0 ${isSidebarOpen ? 'lg:ml-64' : 'lg:ml-20'}`}
            >
                {accountSyncEnabled && <AccountOnlineSync key={userProfile.email} onDataReady={handleBackgroundSyncDataReady} />}
                {!automaticSyncOnly && userProfile && userProfile.email !== 'test@gmail.com' && (
                    <BackgroundSyncIndicator
                        key={userProfile.email}
                        onDataReady={handleBackgroundSyncDataReady}
                    />
                )}

                {/* Demo Mode Banner */}
                {userProfile?.email === 'test@gmail.com' && (
                    <div className="bg-amber-50 border-b border-amber-200 py-2 px-4 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm font-medium text-amber-700">
                        <div className="flex items-center gap-2">
                            <span className="w-2 h-2 shrink-0 rounded-full bg-amber-500" />
                            Демо MRNode: тут лише навчальні дані.
                        </div>
                        <Link
                            href="/register"
                            className="bg-amber-100 hover:bg-amber-200 text-amber-800 px-3 py-1 rounded-md transition-colors"
                        >
                            Створити свій акаунт
                        </Link>
                    </div>
                )}

                {/* Top Header */}
                {mobileCabinet ? <header className={`${mobileStyles.header} ${!showHeaderCompanyPicker ? mobileStyles.headerWithoutCompany : ''}`} aria-label="Панель кабінету">
                    <div className={mobileStyles.brand}><span className={styles.mark} aria-hidden="true" /> MRNode</div>
                    <div className={showHeaderCompanyPicker ? mobileStyles.actions : `${mobileStyles.actions} ${mobileStyles.actionsWithoutCompany}`}>
                        <button type="button" aria-label="Меню кабінету" aria-haspopup="dialog" aria-expanded={mobileMenuOpen}
                            className={mobileStyles.control} onClick={() => setMobileMenuOpen(true)}>
                            <Menu size={22} aria-hidden="true" />
                        </button>
                        {showHeaderCompanyPicker && <CompanySelector mobileSheet onActiveCompanyResolved={observeCompany} />}
                        <NotificationsPopover mobileSheet />
                    </div>
                    <MobileWorkspaceSheet open={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)} title="Меню кабінету"
                        footer={<button type="button" className={mobileStyles.sheetRow} onClick={() => { setMobileMenuOpen(false); void handleLogout(); }}>
                            <LogOut size={18} aria-hidden="true" /> Вийти
                        </button>}>
                        <nav aria-label="Розділи кабінету">
                            <ul className="space-y-2">
                                {effectiveSidebarItems.map(item => <li key={item.href}>
                                    <Link href={item.href} className={mobileStyles.sheetRow}
                                        aria-current={isCurrentSection(pathname, item.href) ? 'page' : undefined}
                                        onClick={() => setMobileMenuOpen(false)}>
                                        <item.icon size={19} aria-hidden="true" />
                                        {(automaticSyncOnly || !mobileCabinetRollout) && item.href === '/dashboard/sync' ? 'Стан синхронізації' : item.label}
                                    </Link>
                                </li>)}
                                <li><button type="button" className={mobileStyles.sheetRow}
                                    onClick={() => { setMobileMenuOpen(false); setIsExchangeRatesModalOpen(true); }}>
                                    <TrendingUp size={19} aria-hidden="true" /> Курси валют
                                </button></li>
                            </ul>
                        </nav>
                    </MobileWorkspaceSheet>
                </header> : <header className={`${styles.header} sticky top-0 z-30 h-16 flex items-center justify-between px-4 lg:px-7`}>
                    <div className="flex items-center gap-4">
                        <button
                            onClick={() => setIsSidebarOpen(open => !open)}
                            type="button" aria-label={isSidebarOpen ? 'Згорнути меню' : 'Розгорнути меню'}
                            aria-expanded={isSidebarOpen} aria-controls="mrnode-sidebar"
                            className={`${styles.iconButton} -ml-2`}
                        >
                            <Menu className="w-6 h-6" />
                        </button>
                        <h1 className={`${styles.headerTitle} hidden sm:block`}>
                            Панель керування
                        </h1>
                    </div>

                    <div className="flex items-center gap-2">
                        {showHeaderCompanyPicker && <CompanySelector onActiveCompanyResolved={legacyMobilePilot ? observeCompany : undefined} />}
                        <button
                            onClick={() => setIsExchangeRatesModalOpen(true)}
                            className={styles.headerAction}
                            title="Курси валют"
                        >
                            <div className="flex items-center gap-2">
                                <TrendingUp className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                                <span className="text-xs font-medium text-slate-600 dark:text-slate-300 sm:hidden">Курси</span>
                                <div className="hidden sm:flex items-center gap-2 text-xs font-mono">
                                    <span className="text-slate-500 dark:text-slate-400">USD</span>
                                    <span className="text-slate-900 dark:text-slate-100">
                                        {ratesTodayLoading ? '...' : (usdRateToday !== null ? usdRateToday.toFixed(4) : '—')}
                                    </span>
                                    <span className="text-slate-400">/</span>
                                    <span className="text-slate-500 dark:text-slate-400">EUR</span>
                                    <span className="text-slate-900 dark:text-slate-100">
                                        {ratesTodayLoading ? '...' : (eurRateToday !== null ? eurRateToday.toFixed(4) : '—')}
                                    </span>
                                </div>
                            </div>
                        </button>
                        {!automaticSyncOnly && <Link
                            href="/dashboard/sync"
                            className={styles.iconButton}
                            aria-label="Відкрити синхронізацію"
                            title="Відкрити синхронізацію"
                        >
                            <RefreshCw className="h-5 w-5" aria-hidden="true" />
                        </Link>}
                        <NotificationsPopover />
                    </div>
                </header>}

                {/* Scrollable Page Content */}
                <main className={`${styles.main} flex-1 overflow-auto lg:p-8 ${mobileCabinet ? 'min-h-0 min-w-0 p-3' : 'p-4'}`}>
                    {isCompanySwitching ? (
                        <div className="max-w-7xl mx-auto space-y-6">
                            <CompanySwitchingLoader />
                            {/* Skeleton for content below loader to mimic page structure */}
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 opacity-50">
                                {[...Array(4)].map((_, i) => (
                                    <div key={i} className="bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 p-6 h-32 animate-pulse"></div>
                                ))}
                            </div>
                            <div className="bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 p-6 h-64 animate-pulse opacity-50"></div>
                        </div>
                    ) : (
                        <AccountSyncDriver.Provider value={accountDriverConfigured}><OnlineOnlyBackgroundSync.Provider value={onlineOnlySync}><ScopedBackgroundSync.Provider value={automaticSyncOnly && userProfile && userProfile.email !== 'test@gmail.com'
                            ? (showHeaderCompanyPicker ? selectedCompanyId : null) : undefined}>{children}</ScopedBackgroundSync.Provider></OnlineOnlyBackgroundSync.Provider></AccountSyncDriver.Provider>
                    )}
                </main>
            </div>

            {/* Exchange Rates Modal */}
            <ExchangeRatesModal
                mobilePilot={mobileCabinet}
                isOpen={isExchangeRatesModalOpen}
                onClose={() => setIsExchangeRatesModalOpen(false)}
            />
        </div>
    );
}
