import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui';

type DateRange = { from: string; to: string };

export type PeriodComparisonData = {
    thisPeriodCount: number;
    lastPeriodCount: number;
    countChange: number | null;
    thisPeriodValue: number;
    lastPeriodValue: number;
    valueChange: number | null;
    periods?: { current: DateRange; previous: DateRange; dateOnly: boolean };
};

function dateLabel(range: DateRange, dateOnly: boolean) {
    const format = new Intl.DateTimeFormat('uk-UA', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        ...(dateOnly ? { timeZone: 'UTC' } : {}),
    });
    const from = format.format(new Date(range.from));
    const to = format.format(new Date(range.to));
    return from === to ? from : `${from} – ${to}`;
}

function Metric({ label, current, previous, change }: {
    label: string;
    current: string | number;
    previous: string | number;
    change: number | null;
}) {
    return (
        <div>
            <div className="mb-2 flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
                <span className="text-sm font-medium text-slate-600 dark:text-slate-400">{label}</span>
                {change === null ? (
                    <span className="text-sm text-slate-500">Немає бази для порівняння</span>
                ) : (
                    <span className={`text-sm font-bold ${change < 0 ? 'text-red-600' : 'text-green-600'}`}>
                        {change >= 0 ? '↑' : '↓'} {Math.abs(change)}%
                    </span>
                )}
            </div>
            <div className="text-2xl font-bold">{current}</div>
            <div className="mt-1 text-xs text-slate-500">Попередньо: {previous}</div>
        </div>
    );
}

export default function PeriodComparison({ comparison }: { comparison: PeriodComparisonData }) {
    const { periods } = comparison;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-lg">{periods ? 'Порівняння періодів' : 'Темпи росту'}</CardTitle>
                {periods ? (
                    <div className="space-y-1 text-sm text-slate-500">
                        <p>Поточний: {dateLabel(periods.current, periods.dateOnly)}</p>
                        <p>Попередній: {dateLabel(periods.previous, periods.dateOnly)}</p>
                    </div>
                ) : <p className="text-sm text-slate-500">Порівняно з минулим періодом</p>}
            </CardHeader>
            <CardContent className="space-y-6">
                <Metric label="Декларації (шт)" current={comparison.thisPeriodCount}
                    previous={comparison.lastPeriodCount} change={comparison.countChange} />
                <div className="border-t border-slate-100 pt-4 dark:border-slate-800">
                    <Metric label="Митна вартість (грн)" current={`${(comparison.thisPeriodValue / 1000000).toFixed(2)}М`}
                        previous={`${(comparison.lastPeriodValue / 1000000).toFixed(2)}М`} change={comparison.valueChange} />
                </div>
            </CardContent>
        </Card>
    );
}
