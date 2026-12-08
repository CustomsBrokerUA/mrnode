import { XMLParser } from 'fast-xml-parser';

const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false, removeNSPrefix: true, processEntities: false,
    updateTag: (name) => name === 'ccd_goods' || name === 'ccd_proc' || name === 'ccd_cmn_docs' ? false : name,
});
function obj(x: unknown): x is Record<string, unknown> {
    return !!x && typeof x === 'object' && !Array.isArray(x);
}
function unwrap(raw: string): string | null {
    const data = raw.trim();
    if (data.startsWith('<')) return data;
    try { const value: unknown = JSON.parse(data); return obj(value) && typeof value.data61_1 === 'string' ? value.data61_1.trim() : null; }
    catch { return null; }
}
const scalar = (x: unknown) => typeof x === 'string' || typeof x === 'number' ? String(x).trim() : '';
function toCents(x: unknown): number | null {
    const s = scalar(x).replace(/\s/g,'').replace(',','.');
    if (!/^-?\d+(?:\.\d+)?$/.test(s)) return null;
    const cents = Math.sign(Number(s)) * Math.round(Math.abs(Number(s)) * 100);
    return Number.isSafeInteger(cents) ? cents : null;
}

/** Sums declaration-level records only. A missing or malformed detail is not treated as a zero-payment declaration. */
export function readOverviewPayments(raw: string | null): { values: Record<string, number>; incomplete: boolean } | null {
    if (!raw) return null;
    const xml = unwrap(raw);
    if (!xml?.startsWith('<') || !/<\/(?:[\w.-]+:)?[\w.-]+>\s*$/.test(xml)) return null;
    try {
        const doc: unknown = parser.parse(xml);
        if (!obj(doc)) return null;
        const root = Object.entries(doc).find(([k]) => !k.startsWith('?'))?.[1];
        if (!obj(root) || !['MRN','ccd_status','ccd_registered','ccd_01_01','ccd_07_01'].some(k => k in root)) return null;
        const field = root.ccd_payments ?? root.ccd_payment;
        const list = Array.isArray(field) ? field : field === undefined || field === '' ? [] : [field];
        const values: Record<string, number> = {};
        let incomplete = false;
        for (const row of list) {
            if (!obj(row)) { incomplete = true; continue; }
            const method = scalar(row.ccd_pay_sp);
            if (!method) { incomplete = true; continue; }
            if (!/^0?1$/.test(method)) continue;
            const code = scalar(row.ccd_pay_code);
            const currency = scalar(row.ccd_pay_cur).toUpperCase();
            const cents = toCents(row.ccd_pay_sum);
            if (!/^\d{2,3}$/.test(code) || cents === null || (currency !== '' && currency !== 'UAH' && currency !== '980')) {
                incomplete = true; continue;
            }
            const normalized = code.padStart(3,'0');
            values[normalized] = (values[normalized] ?? 0) + cents;
        }
        return { values, incomplete };
    } catch { return null; }
}
