// Rendering-only scales. Declaration counts and amounts continue to come from
// the overview model unchanged; this only chooses labeled, equally spaced ticks.
export type OverviewChartMetric = 'count' | 'customs' | 'payments';

export function overviewChartScale(values: readonly number[], metric: OverviewChartMetric) {
    const finite = values.filter(Number.isFinite);
    const maxAbs = Math.max(1, ...finite.map(value => Math.abs(value)));
    const withNegative = finite.some(value => value < 0);
    const slots = withNegative ? 2 : 4;
    let step: number;
    if (metric === 'count') {
        // Counts are whole declarations: retain headroom for the value labels,
        // and round larger axes to at most two significant digits.
        const raw = (maxAbs + Math.max(1, maxAbs * .08)) / slots;
        const magnitude = 10 ** Math.max(0, Math.floor(Math.log10(raw)) - 1);
        step = Math.max(1, Math.ceil(raw / magnitude) * magnitude);
    } else {
        const raw = maxAbs / slots;
        const magnitude = 10 ** Math.floor(Math.log10(raw));
        const factor = [1, 2, 2.5, 5, 10].find(n => n * magnitude >= raw) ?? 10;
        step = factor * magnitude;
    }
    const maximum = step * slots;
    const axis = withNegative ? [maximum, step, 0, -step, -maximum] : [maximum, 3 * step, 2 * step, step, 0];
    return { maximum, axis, withNegative };
}

export function overviewBarGeometry(value: number, maximum: number, withNegative: boolean) {
    const ratio = Math.abs(value) / maximum * (withNegative ? 50 : 100);
    const bottom = withNegative ? (value >= 0 ? 50 : 50 - ratio) : 0;
    return { ratio, bottom, baseline: withNegative ? 50 : 0 };
}
