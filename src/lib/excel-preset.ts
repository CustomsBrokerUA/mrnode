import { DEFAULT_EXPORT_COLUMNS } from '@/app/dashboard/archive/constants';

const supported = Object.keys(DEFAULT_EXPORT_COLUMNS);
const allowed = new Set(supported);

export type ExcelPreset = { columns: string[]; order: string[] };

function completeOrder(order: string[]): string[] {
    const unique = [...new Set(order.filter(key => allowed.has(key)))];
    return [...unique, ...supported.filter(key => !unique.includes(key))];
}

export function validateExcelPreset(input: unknown): ExcelPreset | null {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const { columns, order } = input as Partial<ExcelPreset>;
    const isValid = (value: unknown): value is string[] => Array.isArray(value)
        && value.length <= supported.length
        && value.every(key => typeof key === 'string' && allowed.has(key))
        && new Set(value).size === value.length;
    if (!isValid(columns) || columns.length === 0 || !isValid(order)) return null;
    const ordered = completeOrder(order);
    return { columns: ordered.filter(key => columns.includes(key)), order: ordered };
}

export function defaultExcelPreset(): ExcelPreset {
    return { columns: [...supported], order: [...supported] };
}

export function excelColumnSelection(preset: ExcelPreset): Record<string, boolean> {
    return Object.fromEntries(supported.map(key => [key, preset.columns.includes(key)]));
}

/** Preserve a user's current browser choices until they explicitly save account preferences. */
export function readBrowserExcelPreset(storage?: Pick<Storage, 'getItem'>): ExcelPreset {
    const defaults = defaultExcelPreset();
    try {
        const source = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
        const rawSelection: unknown = JSON.parse(source?.getItem('exportColumns') ?? 'null');
        const rawOrder: unknown = JSON.parse(source?.getItem('exportColumnOrder') ?? 'null');
        const selection = rawSelection && typeof rawSelection === 'object' && !Array.isArray(rawSelection)
            ? rawSelection as Record<string, unknown> : {};
        const order = completeOrder(Array.isArray(rawOrder) ? rawOrder.filter((key): key is string => typeof key === 'string') : []);
        const selected = order.filter(key => selection[key] !== false);
        // The old exporter treated an empty selection as all columns.
        return { columns: selected.length ? selected : order, order };
    } catch {
        return defaults;
    }
}

export function applyExcelPreset(query: URLSearchParams, preset: ExcelPreset) {
    query.set('columns', preset.columns.join(','));
    query.set('columnOrder', preset.order.join(','));
}
