'use client';

import { formatQuickSyncMessage } from "@/lib/sync-display-labels";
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
import GlobalSyncProgress from "@/components/global-sync-progress";
import BackgroundSyncIndicator, { BACKGROUND_SYNC_UPDATED_EVENT } from "@/components/background-sync-indicator";
import { ScopedBackgroundSync } from "@/components/company-background-sync";
import CompanySelector from "@/components/company-selector";
import CompanySwitchingLoader from "@/components/company-switching-loader";
import NotificationsPopover from "@/components/notifications-popover";
import { syncFromLastSync, triggerAutoSyncOnLogin } from "@/actions/sync-incremental";
import { getExchangeRatesForDate } from "@/actions/exchange-rates";
import { MobileWorkspaceSheet } from "./mobile/workspace-sheet";
import { MOBILE_CABINET_MEDIA_QUERY } from "./mobile/workspace-breakpoint";
import mobileStyles from "./mobile/workspace-mobile.module.css";

const sidebarItems = [
    { icon: LayoutDashboard, label: "Дашборд", href: "/dashboard" },
    { icon: FileText, label: "Архів МД", href: "/dashboard/archive" },
    { icon: RefreshCw, label: "Синхронізація", href: "/dashboard/sync" },
    { icon: Settings, label: "Налаштування", href: "/dashboard/settings" },
    { icon: Building2, label: "Мої компанії", href: "/dashboard/companies" },
];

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
}: {
    children: React.ReactNode;
    userProfile: UserProfile;
    mobilePilotCompanyId?: string;
    mobileCabinetRollout?: boolean;
    automaticSyncOnly?: boolean;
}) {
    const [isSidebarOpen, setIsSidebarOpen] = useState(true);
    const [isMobileNav, setIsMobileNav] = useState(false);
    const [isCabinetViewport, setIsCabinetViewport] = useState(false);
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const [resolvedCompany, setResolvedCompany] = useState<{ serverCompanyId: string | null; companyId: string | null } | null>(null);
    const serverCompanyId = userProfile?.activeCompanyId ?? null;
    const selectedCompanyId = resolvedCompany?.serverCompanyId === serverCompanyId ? resolvedCompany.companyId : serverCompanyId;
    const pilotMobile = isCabinetViewport && !!mobilePilotCompanyId && mobilePilotCompanyId === selectedCompanyId;
    const mobileCabinet = isCabinetViewport && (mobileCabinetRollout || pilotMobile);
    // The temporary pilot was status-only. A UI rollout must not remove manual
    // controls from a deployment still using the legacy sync mode.
    const showManualSync = !automaticSyncOnly && (!mobileCabinet || mobileCabinetRollout);
    const observeCompany = useCallback((companyId: string | null) => {
        setResolvedCompany({ serverCompanyId, companyId });
    }, [serverCompanyId]);
    const [isExchangeRatesModalOpen, setIsExchangeRatesModalOpen] = useState(false);
    const [isSyncButtonLoading, setIsSyncButtonLoading] = useState(false);
    const [usdRateToday, setUsdRateToday] = useState<number | null>(null);
    const [eurRateToday, setEurRateToday] = useState<number | null>(null);
    const [ratesTodayLoading, setRatesTodayLoading] = useState(false);
    const [isCompanySwitching, setIsCompanySwitching] = useState(false);
    const [isIdleLoggingOut, setIsIdleLoggingOut] = useState(false);
    const pathname = usePathname();
    const router = useRouter();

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
        if (!mobilePilotCompanyId && !mobileCabinetRollout) return;
        const mq = window.matchMedia(MOBILE_CABINET_MEDIA_QUERY);
        const update = () => setIsCabinetViewport(mq.matches);
        update();
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
    }, [mobilePilotCompanyId, mobileCabinetRollout]);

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

    // Preserve the existing login behavior only while the server explicitly disables the new feature.
    const handleBackgroundSyncDisabled = useCallback(() => {
        if (!automaticSyncOnly) void triggerAutoSyncOnLogin().catch(() => {});
    }, [automaticSyncOnly]);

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

    const handleQuickSync = async () => {
        setIsSyncButtonLoading(true);
        try {
            const result = await syncFromLastSync();
            if (result.error) {
                alert(result.error);
            } else if (result.success) {
                // @ts-ignore
                alert(formatQuickSyncMessage(result.message || 'Синхронізація запущена'));
                router.refresh();
            }
        } catch (error: any) {
            console.error("Error starting quick sync:", error);
            alert("Помилка запуску синхронізації");
        } finally {
            setIsSyncButtonLoading(false);
        }
    };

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
        <div className={`${mobileCabinet ? 'h-dvh' : 'h-screen'} overflow-hidden bg-slate-50 dark:bg-slate-950 flex`}
            data-theme-test="container" data-mobile-workspace={mobileCabinet || undefined} data-mobile-workspace-pilot={pilotMobile || undefined}>
            {/* Mobile Overlay */}
            {!mobileCabinet && isMobileNav && isSidebarOpen && (
                <div
                    className="fixed inset-0 bg-black/20 z-40 lg:hidden"
                    onClick={() => setIsSidebarOpen(false)}
                />
            )}

            {/* Sidebar */}
            {!mobileCabinet && <aside
                className={`fixed inset-y-0 left-0 z-50 w-64 bg-white dark:bg-slate-900 text-slate-800 dark:text-white border-r border-slate-200 dark:border-slate-800 transition-transform duration-300 ease-in-out ${isMobileNav
                    ? (isSidebarOpen ? 'translate-x-0' : '-translate-x-full')
                    : (!isSidebarOpen ? '-translate-x-full lg:translate-x-0 lg:w-20' : 'translate-x-0')
                    }`}
            >
                <div className="h-screen flex flex-col overflow-hidden">
                    {/* Logo Area */}
                    <div className={`h-16 flex items-center ${isSidebarOpen ? 'px-6' : 'justify-center px-0'} border-b border-slate-200 dark:border-slate-800 transition-all duration-300 flex-shrink-0`}>
                        <button
                            onClick={() => setIsSidebarOpen(false)}
                            className="lg:hidden mr-3 p-2 -ml-3 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
                            aria-label="Закрити меню"
                        >
                            <Menu className="w-5 h-5" />
                        </button>
                        {isSidebarOpen ? (
                            userProfile?.email === 'test@gmail.com' ? (
                                <button
                                    onClick={() => handleLogout()}
                                    className="text-xl font-bold bg-gradient-to-r from-brand-teal to-cyan-400 bg-clip-text text-transparent"
                                    title="Вийти з демо"
                                >
                                    MRNode
                                </button>
                            ) : (
                                <Link
                                    href="/"
                                    className="text-xl font-bold bg-gradient-to-r from-brand-teal to-cyan-400 bg-clip-text text-transparent"
                                >
                                    MRNode
                                </Link>
                            )
                        ) : (
                            userProfile?.email === 'test@gmail.com' ? (
                                <button
                                    onClick={() => handleLogout()}
                                    className="text-xl font-bold text-brand-teal"
                                    title="Вийти з демо"
                                >
                                    M
                                </button>
                            ) : (
                                <Link
                                    href="/"
                                    className="text-xl font-bold text-brand-teal"
                                >
                                    M
                                </Link>
                            )
                        )}
                    </div>

                    {/* Navigation */}
                    <nav className="flex-1 py-6 px-3 space-y-1 overflow-y-auto">
                        {effectiveSidebarItems.map((item) => {
                            const isActive = pathname === item.href || item.href === '/dashboard/companies' && pathname.startsWith(item.href + '/');
                            return (
                                <Link
                                    key={item.href}
                                    href={item.href}
                                    className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group ${isActive
                                        ? 'bg-brand-teal text-white shadow-lg shadow-brand-teal/20'
                                        : 'text-slate-600 dark:text-slate-400 hover:text-brand-blue dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5'
                                        }`}
                                    title={!isSidebarOpen ? item.label : undefined}
                                >
                                    <item.icon className={`w-5 h-5 ${isActive ? 'text-white' : 'text-slate-500 dark:text-slate-400 group-hover:text-brand-blue dark:group-hover:text-white'}`} />
                                    {isSidebarOpen && <span className="font-medium whitespace-nowrap">{automaticSyncOnly && item.href === '/dashboard/sync' ? 'Стан синхронізації' : item.label}</span>}
                                </Link>
                            )
                        })}
                    </nav>

                    {/* User Profile Snippet (Bottom) */}
                    <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex-shrink-0">
                        <div className={`flex items-center gap-3 ${!isSidebarOpen ? 'justify-center' : ''}`}>
                            <div
                                className={`w-9 h-9 rounded-full bg-brand-blue flex items-center justify-center text-white font-medium border border-slate-300 dark:border-slate-700 cursor-pointer hover:bg-brand-teal transition-colors`}
                                onClick={() => !isSidebarOpen && handleLogout()}
                                title={!isSidebarOpen ? "Вийти" : undefined}
                            >
                                {getInitials()}
                            </div>
                            {isSidebarOpen && (
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm font-medium text-slate-900 dark:text-white truncate">{userProfile?.fullName || userProfile?.email || 'Користувач'}</p>
                                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{userProfile?.company?.name || 'Компанія'}</p>
                                </div>
                            )}
                        </div>

                        {isSidebarOpen && (
                            <Button
                                variant="outline"
                                onClick={() => handleLogout()}
                                className="mt-3 w-full justify-center gap-2 border-red-200 text-red-600 hover:text-red-700 hover:bg-red-50"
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
                {/* Global Sync Progress Bar */}
                {(!mobileCabinet || showManualSync) && <GlobalSyncProgress />}
                {!automaticSyncOnly && userProfile && userProfile.email !== 'test@gmail.com' && (
                    <BackgroundSyncIndicator
                        key={userProfile.email}
                        onDataReady={handleBackgroundSyncDataReady}
                        onDisabled={handleBackgroundSyncDisabled}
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
                {mobileCabinet ? <header className={mobileStyles.header} aria-label="Панель кабінету">
                    <div className={mobileStyles.brand}><span className={mobileStyles.logo} aria-hidden="true">M</span> MRNode</div>
                    <div className={mobileStyles.actions}>
                        <button type="button" aria-label="Меню кабінету" aria-haspopup="dialog" aria-expanded={mobileMenuOpen}
                            className={mobileStyles.control} onClick={() => setMobileMenuOpen(true)}>
                            <Menu size={22} aria-hidden="true" />
                        </button>
                        <CompanySelector mobileSheet onActiveCompanyResolved={observeCompany} />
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
                                        aria-current={pathname === item.href || pathname.startsWith(item.href + '/') && item.href !== '/dashboard' ? 'page' : undefined}
                                        onClick={() => setMobileMenuOpen(false)}>
                                        <item.icon size={19} aria-hidden="true" />
                                        {!showManualSync && item.href === '/dashboard/sync' ? 'Стан синхронізації' : item.label}
                                    </Link>
                                </li>)}
                                {showManualSync && <li><button type="button" className={mobileStyles.sheetRow}
                                    disabled={isSyncButtonLoading} onClick={() => { setMobileMenuOpen(false); void handleQuickSync(); }}>
                                    <RefreshCw size={19} aria-hidden="true" /> Синхронізувати з останнього завантаження
                                </button></li>}
                                <li><button type="button" className={mobileStyles.sheetRow}
                                    onClick={() => { setMobileMenuOpen(false); setIsExchangeRatesModalOpen(true); }}>
                                    <TrendingUp size={19} aria-hidden="true" /> Курси валют
                                </button></li>
                            </ul>
                        </nav>
                    </MobileWorkspaceSheet>
                </header> : <header className="sticky top-0 z-30 h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between px-4 lg:px-8 shadow-sm">
                    <div className="flex items-center gap-4">
                        <button
                            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
                            className="p-2 -ml-2 text-slate-500 dark:text-slate-400 hover:text-brand-blue dark:hover:text-brand-teal hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
                        >
                            <Menu className="w-6 h-6" />
                        </button>
                        <h1 className="text-lg font-semibold text-slate-800 dark:text-slate-200 hidden sm:block">
                            Панель керування
                        </h1>
                    </div>

                    <div className="flex items-center gap-2">
                        <CompanySelector onActiveCompanyResolved={mobilePilotCompanyId ? observeCompany : undefined} />
                        <button
                            onClick={() => setIsExchangeRatesModalOpen(true)}
                            className="px-3 py-2 text-slate-700 dark:text-slate-200 hover:text-brand-blue dark:hover:text-brand-teal hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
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
                        {!automaticSyncOnly && <button
                            onClick={handleQuickSync}
                            disabled={isSyncButtonLoading}
                            className="p-2 text-slate-500 dark:text-slate-400 hover:text-brand-blue dark:hover:text-brand-teal hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            title="Синхронізувати з останнього завантаження"
                        >
                            <RefreshCw className={`w-5 h-5 ${isSyncButtonLoading ? 'animate-spin' : ''}`} />
                        </button>}
                        <NotificationsPopover />
                    </div>
                </header>}

                {/* Scrollable Page Content */}
                <main className={`flex-1 overflow-auto bg-slate-50 dark:bg-slate-950 lg:p-8 ${mobileCabinet ? 'min-h-0 min-w-0 p-3' : 'p-4'}`}>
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
                        <ScopedBackgroundSync.Provider value={automaticSyncOnly && userProfile && userProfile.email !== 'test@gmail.com'
                            ? selectedCompanyId : undefined}>{children}</ScopedBackgroundSync.Provider>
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
