'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui";
import { FileText, CheckCircle2, Clock, XCircle, DollarSign, Package, TrendingUp, BarChart3 } from "lucide-react";
import { LineChart, Line, BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, AreaChart, Area } from 'recharts';

type Analytics = {
    total: number;
    totalCustomsValue?: number;
    totalInvoiceValueUah?: number;
    avgCustomsValue?: number;
    customsAveragePilot?: boolean;
    totalItems?: number;
    trendScope?: "selected" | "recent30";
    trendCadence?: "day" | "month";
    trends?: Array<{
        date: string;
        count: number;
        customsValue: number;
    }>;
    topConsignors?: Array<{ name: string; count: number; totalValue: number }>;
    topConsignees?: Array<{ name: string; count: number; totalValue: number }>;
    topCustomsOffices?: Array<{ office: string; count: number; totalValue: number }>;
    topDeclarationTypes?: Array<{ type: string; count: number; totalValue: number }>;
    comparison?: PeriodComparisonData | null;
} | null;

import PeriodComparison, { type PeriodComparisonData } from './period-comparison';
import CompanyFilter from '@/components/company-filter';
import { getDashboardAnalytics } from "@/actions/analytics";
import { isReportPreset } from "@/lib/report-periods";

export default function DashboardPageClient({
    analytics: initialAnalytics,
    activeCompanyId = '',
    companyFilterPilot = false
}: {
    analytics: Analytics,
    activeCompanyId?: string;
    companyFilterPilot?: boolean;
}) {
    const [analytics, setAnalytics] = useState<Analytics>(initialAnalytics);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [unavailable, setUnavailable] = useState(false);
    const [validatedSelection, setValidatedSelection] = useState<string | null>('[]');
    const [selectedCompanyIds, setSelectedCompanyIds] = useState<string[]>([]);
    const selectionKey = JSON.stringify(selectedCompanyIds);
    const currentSelection = useRef(selectionKey);

    // Date range state
    const [dateRange, setDateRange] = useState<string>('all');
    const [customDates, setCustomDates] = useState<{ from?: string; to?: string }>({});

    const didSkipInitialAutoRefresh = useRef(false);
    const lastRefresh = useRef(0);

    // Sync state with props when server-side data changes
    useEffect(() => {
        if (initialAnalytics && lastRefresh.current === 0) {
            setAnalytics(initialAnalytics);
        }
    }, [initialAnalytics]);

    const [dashboardSettings, setDashboardSettings] = useState({
        statsGrid: true,
        trendsChart: true,
        comparisonCard: true,
        financialSummary: true,
        topCustomsOffices: true,
        topDeclarationTypes: true,
    });

    const refreshAnalytics = useCallback(async (companyIds?: string[], range?: string, custom?: { from?: string; to?: string }) => {
        const request = ++lastRefresh.current;
        setIsRefreshing(true);
        try {
            const targetRange = range || dateRange;
            const targetCustom = custom || customDates;
            const targetCompanyIds = companyIds !== undefined ? companyIds : selectedCompanyIds;

            let dateFrom: string | undefined;
            let dateTo: string | undefined;

            const startOfDayIso = (d: Date) => {
                const x = new Date(d);
                x.setHours(0, 0, 0, 0);
                return x.toISOString();
            };

            const endOfDayIso = (d: Date) => {
                const x = new Date(d);
                x.setHours(23, 59, 59, 999);
                return x.toISOString();
            };

            if (targetRange === '7d') {
                const now = new Date();
                dateFrom = startOfDayIso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7));
                dateTo = endOfDayIso(now);
            } else if (targetRange === '30d') {
                const now = new Date();
                dateFrom = startOfDayIso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30));
                dateTo = endOfDayIso(now);
            } else if (targetRange === 'month') {
                const now = new Date();
                dateFrom = startOfDayIso(new Date(now.getFullYear(), now.getMonth(), 1));
                dateTo = endOfDayIso(now);
            } else if (targetRange === 'lastMonth') {
                const now = new Date();
                dateFrom = startOfDayIso(new Date(now.getFullYear(), now.getMonth() - 1, 1));
                dateTo = endOfDayIso(new Date(now.getFullYear(), now.getMonth(), 0));
            } else if (targetRange === 'year') {
                const now = new Date();
                dateFrom = startOfDayIso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 365));
                dateTo = endOfDayIso(now);
            } else if (targetRange === 'custom') {
                dateFrom = targetCustom.from;
                dateTo = targetCustom.to;
            } else if (targetRange === 'all') {
                dateFrom = undefined;
                dateTo = undefined;
            }

            const newAnalytics = await getDashboardAnalytics({
                companyIds: targetCompanyIds,
                dateFrom,
                dateTo,
                ...(isReportPreset(targetRange) ? { preset: targetRange } : {}),
            });
            if (request !== lastRefresh.current) return;
            setAnalytics(newAnalytics);
            setUnavailable(newAnalytics === null);
            setValidatedSelection(JSON.stringify(targetCompanyIds));
        } catch (error) {
            console.error("Error refreshing analytics:", error);
            if (request === lastRefresh.current) {
                setAnalytics(null);
                setUnavailable(true);
            }
        } finally {
            if (request === lastRefresh.current) setIsRefreshing(false);
        }
    }, [customDates, dateRange, selectedCompanyIds]);

    const handleFilterChange = (companyIds: string[]) => {
        const next = JSON.stringify(companyIds);
        if (next === currentSelection.current) return;
        currentSelection.current = next;
        ++lastRefresh.current;
        setUnavailable(false);
        setValidatedSelection(null);
        setIsRefreshing(true);
        setSelectedCompanyIds(companyIds);
    };

    const handleDateRangeChange = (range: string) => {
        setDateRange(range);
    };

    useEffect(() => {
        // Avoid overriding SSR analytics immediately after hydration.
        // This prevents a brief "has data" -> "0" transition on new accounts or when local storage has stale filters.
        if (!didSkipInitialAutoRefresh.current && initialAnalytics && selectedCompanyIds.length === 0) {
            didSkipInitialAutoRefresh.current = true;
            return;
        }
        didSkipInitialAutoRefresh.current = true;
        if (dateRange === 'custom') {
            if (customDates.from && customDates.to) {
                refreshAnalytics(undefined, 'custom', customDates);
            }
            return;
        }
        refreshAnalytics(undefined, dateRange);
    }, [dateRange, customDates.from, customDates.to, selectedCompanyIds, refreshAnalytics]);

    useEffect(() => {
        const readDashboardSettings = () => {
            const defaults = {
                statsGrid: true, trendsChart: true, comparisonCard: true, financialSummary: true,
                topCustomsOffices: true, topDeclarationTypes: true,
            };
            try {
                const saved: unknown = JSON.parse(localStorage.getItem('dashboardSettings') ?? 'null');
                for (const key of Object.keys(defaults) as Array<keyof typeof defaults>) {
                    const value = saved && typeof saved === 'object' && key in saved ? (saved as Record<string, unknown>)[key] : undefined;
                    if (typeof value === 'boolean') defaults[key] = value;
                }
            } catch { /* Keep defaults if storage is unavailable or invalid. */ }
            setDashboardSettings(defaults);
        };
        readDashboardSettings();
        window.addEventListener('storage', readDashboardSettings);
        window.addEventListener('dashboardSettingsUpdated', readDashboardSettings);
        return () => {
            window.removeEventListener('storage', readDashboardSettings);
            window.removeEventListener('dashboardSettingsUpdated', readDashboardSettings);
        };
    }, []);

    return (
        <div className="space-y-8 max-w-7xl mx-auto">
            {/* Header Section */}
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
                <div className="space-y-1">
                    <h2 className="text-3xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
                        Аналітика декларацій 📊
                    </h2>
                    <p className="text-slate-500 dark:text-slate-400 text-lg">
                        {isRefreshing ? "Оновлення статистичних даних..." : "Огляд вашої митної діяльності"}
                    </p>
                </div>

                <div className="flex flex-col sm:flex-row items-center gap-3">
                    {/* Date Range Selector */}
                    <div className={`flex bg-white dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm ${companyFilterPilot ? "min-w-0 max-w-full flex-wrap justify-center" : ""}`}>
                        {[
                            { id: '7d', label: '7 днів' },
                            { id: '30d', label: '30 днів' },
                            { id: 'month', label: 'Цей місяць' },
                            { id: 'year', label: analytics?.trendScope ? '365 днів' : 'Рік' },
                            { id: 'all', label: 'Все' }
                        ].map((range) => (
                            <button
                                key={range.id}
                                onClick={() => handleDateRangeChange(range.id)}
                                aria-pressed={dateRange === range.id}
                                className={`px-4 py-2 text-sm font-medium rounded-lg transition-all ${dateRange === range.id
                                    ? 'bg-slate-800 text-white shadow-md'
                                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700'
                                    }`}
                            >
                                {range.label}
                            </button>
                        ))}
                    </div>

                    <CompanyFilter
                        enableMobileSheet={companyFilterPilot}
                        onFilterChange={handleFilterChange}
                        activeCompanyId={activeCompanyId}
                    />
                </div>
            </div>

            {unavailable && <p role="alert">Не вдалося показати дані для всіх вибраних компаній. Перевірте доступ або змініть вибір.</p>}
            {!unavailable && (!analytics || validatedSelection !== selectionKey) && <p role="status">Завантаження даних...</p>}
            {analytics && !unavailable && validatedSelection === selectionKey && <>
            {/* Stats Grid */}
            {dashboardSettings.statsGrid && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <StatsCard
                        title="Всього МД"
                        value={analytics.total.toString()}
                        subtitle="Кількість оформлених декларацій"
                        icon={FileText}
                        color="blue"
                    />
                    {analytics.totalCustomsValue !== undefined && (
                        <StatsCard
                            title="Митна вартість"
                            value={`${(analytics.totalCustomsValue / 1000000).toFixed(2)}М`}
                            subtitle={
                                <>
                                    {`${analytics.totalCustomsValue.toLocaleString('uk-UA')} грн`}
                                    {analytics.customsAveragePilot && analytics.total > 0 && analytics.avgCustomsValue !== undefined && (
                                        <span className="mt-1 block">
                                            Середня митна вартість на МД: {Math.round(analytics.avgCustomsValue).toLocaleString('uk-UA')} грн
                                        </span>
                                    )}
                                </>
                            }
                            icon={DollarSign}
                            color="green"
                        />
                    )}
                    {analytics.totalItems !== undefined && (
                        <StatsCard
                            title={analytics.trendScope ? "Товарні позиції" : "Товари"}
                            value={analytics.totalItems.toLocaleString('uk-UA')}
                            subtitle={analytics.trendScope ? "Кількість товарних позицій у МД" : "Всього одиниць товарів"}
                            icon={Package}
                            color="orange"
                        />
                    )}
                </div>
            )}

            {/* Main Content Area */}
            <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
                {/* Trends Chart */}
                <div className="xl:col-span-2">
                    {dashboardSettings.trendsChart && analytics.trends && (
                        <Card className="h-full">
                            <CardHeader className="flex flex-row items-center justify-between">
                                <div>
                                    <CardTitle className="text-xl flex items-center gap-2">
                                        <TrendingUp className="w-5 h-5 text-blue-600" />
                                        Динаміка активності
                                    </CardTitle>
                                    <p className="text-sm text-slate-500 mt-1">
                                        {analytics.trendScope === "recent30"
                                            ? "Графік за останні 30 днів. Підсумки за весь період."
                                            : "Кількість МД за обраний період"}
                                    </p>
                                </div>
                            </CardHeader>
                            <CardContent className="pt-4">
                                <div className="h-[350px] w-full">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <LineChart data={analytics.trends}>
                                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                                            <XAxis
                                                dataKey="date"
                                                axisLine={false}
                                                tickLine={false}
                                                tick={{ fill: '#64748b', fontSize: 12 }}
                                                dy={10}
                                                tickFormatter={(value) => {
                                                    const date = new Date(value);
                                                    if (analytics.trendCadence) {
                                                        return new Intl.DateTimeFormat('uk-UA', {
                                                            ...(analytics.trendCadence === 'month' ? { month: 'short' } : { day: 'numeric', month: 'numeric' }),
                                                            timeZone: 'UTC',
                                                        }).format(date);
                                                    }
                                                    if (dateRange === 'year') {
                                                        const months = ['Січ', 'Лют', 'Бер', 'Квіт', 'Трав', 'Черв', 'Лип', 'Серп', 'Вер', 'Жовт', 'Лист', 'Груд'];
                                                        return `${months[date.getMonth()]}`;
                                                    }
                                                    return `${date.getDate()}.${date.getMonth() + 1}`;
                                                }}
                                            />
                                            <YAxis
                                                yAxisId="left"
                                                axisLine={false}
                                                tickLine={false}
                                                tick={{ fill: '#64748b', fontSize: 12 }}
                                                allowDecimals={false}
                                            />
                                            <YAxis
                                                yAxisId="right"
                                                hide={true}
                                            />
                                            <Tooltip
                                                contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.1)' }}
                                                labelFormatter={(value) => new Date(value).toLocaleDateString('uk-UA',
                                                    analytics.trendCadence ? { timeZone: 'UTC' } : undefined)}
                                                itemSorter={(item) => (item.name === "Декларації" ? -1 : 1)}
                                                formatter={(value: any, name: any) => {
                                                    if (name === "Вартість") return [`${Number(value).toLocaleString('uk-UA')} грн`, name];
                                                    return [value, name];
                                                }}
                                            />
                                            <Area
                                                yAxisId="right"
                                                type="monotone"
                                                dataKey="customsValue"
                                                fill="#10b981"
                                                stroke="none"
                                                fillOpacity={0.1}
                                                name="Вартість"
                                            />
                                            <Line
                                                yAxisId="left"
                                                type="monotone"
                                                dataKey="count"
                                                stroke="#3b82f6"
                                                strokeWidth={3}
                                                dot={{ r: 4, fill: '#3b82f6', strokeWidth: 2, stroke: '#fff' }}
                                                activeDot={{ r: 6, strokeWidth: 0 }}
                                                name="Декларації"
                                            />
                                        </LineChart>
                                    </ResponsiveContainer>
                                </div>
                            </CardContent>
                        </Card>
                    )}
                </div>

                {/* Comparison & Financial Hub */}
                <div className="space-y-6">
                    {dashboardSettings.comparisonCard && analytics.comparison && (
                        <PeriodComparison comparison={analytics.comparison} />
                    )}

                    {dashboardSettings.financialSummary && analytics.totalInvoiceValueUah !== undefined && (
                        <StatsCard
                            title="Фактурна вартість (UAH)"
                            value={analytics.totalInvoiceValueUah.toLocaleString('uk-UA')}
                            subtitle={!analytics.customsAveragePilot ? `Середній чек: ${Math.round(analytics.avgCustomsValue || 0).toLocaleString('uk-UA')} грн` : undefined}
                            icon={DollarSign}
                            color="purple"
                        />
                    )}
                </div>
            </div>

            {/* Top Lists */}
            {(dashboardSettings.topCustomsOffices || dashboardSettings.topDeclarationTypes) && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {dashboardSettings.topCustomsOffices && <TopListCard
                        title="Топ митниць"
                        data={analytics.topCustomsOffices || []}
                        labelKey="office"
                        icon={BarChart3}
                    />}
                    {dashboardSettings.topDeclarationTypes && <TopListCard
                        title="Типи декларацій"
                        data={analytics.topDeclarationTypes || []}
                        labelKey="type"
                        icon={FileText}
                    />}
                </div>
            )}
            </>}
        </div>
    );
}

function StatsCard({ title, value, subtitle, icon: Icon, color }: any) {
    const colorStyles: any = {
        blue: "bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400",
        green: "bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-400",
        orange: "bg-orange-50 text-orange-600 dark:bg-orange-900/20 dark:text-orange-400",
        purple: "bg-purple-50 text-purple-600 dark:bg-purple-900/20 dark:text-purple-400",
    };

    return (
        <Card className="border-none shadow-sm hover:shadow-md transition-all duration-200">
            <CardContent className="p-6">
                <div className="flex items-start justify-between">
                    <div className="space-y-3">
                        <p className="text-sm font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">{title}</p>
                        <div>
                            <h3 className="text-4xl font-extrabold text-slate-900 dark:text-white">{value}</h3>
                            {subtitle && <p className="text-xs text-slate-400 dark:text-slate-500 mt-1 font-medium">{subtitle}</p>}
                        </div>
                    </div>
                    <div className={`p-3 rounded-2xl ${colorStyles[color]}`}>
                        <Icon className="w-7 h-7" />
                    </div>
                </div>
            </CardContent>
        </Card>
    );
}

function TopListCard({ title, data, labelKey, icon: Icon }: any) {
    if (!data.length) return null;
    return (
        <Card>
            <CardHeader className="pb-3">
                <CardTitle className="text-lg flex items-center gap-2">
                    <Icon className="w-5 h-5 text-blue-600" />
                    {title}
                </CardTitle>
            </CardHeader>
            <CardContent>
                <div className="space-y-1">
                    {data.slice(0, 5).map((item: any, idx: number) => (
                        <div key={idx} className="flex items-center justify-between p-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 rounded-xl transition-colors group">
                            <div className="flex-1 min-w-0">
                                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate group-hover:text-blue-600 transition-colors">
                                    {item[labelKey]}
                                </p>
                                <p className="text-xs text-slate-500">{item.count} МД</p>
                            </div>
                            <div className="text-right ml-4">
                                <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
                                    {Math.round(item.totalValue / 1000).toLocaleString('uk-UA')} тис.
                                </p>
                            </div>
                        </div>
                    ))}
                </div>
            </CardContent>
        </Card>
    );
}
