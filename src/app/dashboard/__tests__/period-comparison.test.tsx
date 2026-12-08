import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import PeriodComparison from '../period-comparison';

afterEach(cleanup);

it('labels both periods and distinguishes a genuine 0% from an unavailable comparison', () => {
    render(<PeriodComparison comparison={{
        thisPeriodCount: 5, lastPeriodCount: 5, countChange: 0,
        thisPeriodValue: 6000, lastPeriodValue: 0, valueChange: null,
        periods: {
            current: { from: '2026-11-20T00:00:00.000Z', to: '2026-11-20T23:59:59.999Z' },
            previous: { from: '2026-11-19T00:00:00.000Z', to: '2026-11-19T23:59:59.999Z' },
            dateOnly: true,
        },
    }} />);
    expect(screen.getByText('Поточний: 20.11.2026')).toBeVisible();
    expect(screen.getByText('Попередній: 19.11.2026')).toBeVisible();
    expect(screen.getByText('Немає бази для порівняння')).toBeVisible();
    expect(screen.getAllByText('↑ 0%')).toHaveLength(1);
});
