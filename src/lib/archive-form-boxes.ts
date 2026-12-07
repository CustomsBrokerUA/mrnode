import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { customsInspectionPlace } from './customs-inspection-place';
import { regionalCustomsOfficeName } from './customs-regional-offices';
import { boxBPayment, formatPaymentCode, graph31Lines, graph31Parts, compareDocumentCode, fixedCode, procedureParts, printAmount, preferenceParts, printablePaymentRate } from './customs-print-fields';

export type ArchiveFormBoxes = Partial<Record<string, string | readonly string[]>>;
const parser = new XMLParser({
    parseTagValue: false,
    removeNSPrefix: true,
    processEntities: false,
    trimValues: true,
});
type Fields = Record<string, unknown>;
const asObject = (v: unknown): Fields | null =>
    v && typeof v === 'object' && !Array.isArray(v) ? v as Fields : null;
const rows = (v: unknown): Fields[] => (Array.isArray(v) ? v : [v]).flatMap(x => {
    const row = asObject(x);
    return row ? [row] : [];
});
const val = (o: Fields | null | undefined, k: string) => {
    const v = o?.[k];
    return typeof v === 'string' ? v.trim() : '';
};
const join = (...values: string[]) => values.filter(Boolean).join(' · ');
const partyLines = (r: Fields) => [
    val(r, 'ccd_cl_name'), val(r, 'ccd_cl_adr'),
    [val(r, 'ccd_cl_cnt'), val(r, 'ccd_cl_code')].filter(Boolean).join('/'),
].filter(Boolean);

// The official first sheet shows the declaration header and the first goods item.
// Keep source text (including zeros and classification-code leading zeros).
// Per-item charges in 47 are not declaration-level totals in box B.
export function createArchiveFormProjection(stored: string | null | undefined) {
    if (!stored?.trim()) return null;
    let xml = stored.trim();
    try {
        if (xml.startsWith('{') || xml.startsWith('[')) {
            const embedded: unknown = asObject(JSON.parse(xml))?.data61_1;
            if (typeof embedded !== 'string') return null;
            xml = embedded.trim();
        }
        if (xml.length > 8_000_000 || !xml.startsWith('<') || /<!DOCTYPE|<!ENTITY/i.test(xml) ||
            XMLValidator.validate(xml) !== true) return null;
        const c = asObject(asObject(parser.parse(xml))?.ccd);
        if (!c) return null;
        const goods = rows(c.ccd_goods);
        const defaultGoods = goods.find(x => val(x, 'ccd_32_01') === '1') ??
            (goods.every(x => !val(x, 'ccd_32_01')) ? goods[0] : undefined);
        return (index?: number): ArchiveFormBoxes | null => {
            const g = index === undefined ? defaultGoods : goods[index];
            const boxes: ArchiveFormBoxes = {};
            const add = (box: string, content: string | string[]) => {
                const input = typeof content === 'string' ? [content] : content;
                // Keep the full description in the details view; the paper clips it visually.
                const cleaned = input.filter(x => !!x.trim()).slice(0, 40)
                    .map(x => index !== undefined && box === '31' ? x : x.slice(0, 3500));
                if (cleaned.length) boxes[box] = cleaned;
            };
            const headFields: Record<string, string[]> = {
                '1': ['ccd_01_01', 'ccd_01_02', 'ccd_01_03'], '3': ['ccd_03_01', 'ccd_03_02'], '4': ['ccd_04_02'],
                '5': ['ccd_05_01'], '6': ['ccd_06_01'], '7': ['ccd_07_04'], '11': ['ccd_11_01'], '12': ['ccd_12_01'],
                '15а': ['ccd_15_01'], '17а': ['ccd_17_01'],
                '19': ['ccd_19_01'], '20': ['ccd_20_01', 'ccd_20_cnt', 'ccd_20_02'], '22': ['ccd_22_01', 'ccd_22_02'],
                '23': ['ccd_23_01'], '24': ['ccd_24_01', 'ccd_24_02'], '25': ['ccd_25_01'], '26': ['ccd_26_01'],
                '27': ['ccd_27_01'], '48': ['ccd_48_01'], '53': ['ccd_53_01'],
            };
            for (const [box, keys] of Object.entries(headFields)) add(box, join(...keys.map(k => val(c, k))));
            const borderCode=val(c,'ccd_29_01');
            if(borderCode) add('29',[borderCode,regionalCustomsOfficeName(borderCode)]);
            if(val(c,'ccd_24_01')) boxes['24']=[join(fixedCode(val(c,'ccd_24_01'),3),val(c,'ccd_24_02'))];
            if(val(c,'ccd_22_02')) boxes['22']=[join(val(c,'ccd_22_01'),printAmount(val(c,'ccd_22_02')))];
            add('30',customsInspectionPlace(val(c,'ccd_30_01'),val(c,'ccd_cust_dest')));
            add('A', val(c, 'MRN') || [val(c, 'ccd_07_01'), val(c, 'ccd_07_02'), val(c, 'ccd_07_03')].filter(Boolean).join('/'));
            const party = rows(c.ccd_clients ?? c.ccd_client);
            for (const box of ['2', '8', '9', '14', '50']) {
                add(box, party.filter(x => val(x, 'ccd_cl_gr') === box).flatMap(partyLines));
            }
            const transport = rows(c.ccd_transport);
            for (const box of ['18', '21']) {
                add(box, transport.filter(x => val(x, 'ccd_trn_gr') === box).map(x => join(val(x,'ccd_trn_name'), val(x,'ccd_trn_cnt'))));
            }
            add('28', rows(c.ccd_banks ?? c.ccd_bank).filter(x => val(x,'ccd_bn_gr') === '28')
                .map(x => join(val(x,'ccd_bn_name'), fixedCode(val(x,'ccd_bn_code'),8), val(x,'ccd_bn_mfo'))));
            const goodsFields: Record<string, string[]> = {
                '32': ['ccd_32_01'], '33': ['ccd_33_01', 'ccd_33_02', 'ccd_33_03'],
                '34': ['ccd_34_01'], '35': ['ccd_35_01'],
                '37': ['ccd_37_01', 'ccd_37_02', 'ccd_37_03', 'ccd_37_04'], '38': ['ccd_38_01'], '39': ['ccd_39_01'],
                '41': ['ccd_41_01'], '42': ['ccd_42_01'], '43': ['ccd_43_01'], '45': ['ccd_45_01'], '46': ['ccd_46_01'],
            };
            if (g) for (const [box, keys] of Object.entries(goodsFields)) add(box, join(...keys.map(k => val(g, k))));
            if(g){
                add('31',graph31Lines(graph31Parts(c,g,val)));
                add('37',procedureParts(val(g,'ccd_37_01'),val(g,'ccd_37_02'),val(g,'ccd_37_03'),val(g,'ccd_37_04')).join('  ').trim());
                for (const [box,scale] of [['42',4],['45',2],['46',5]] as const) {
                    const raw=val(g,'ccd_'+box+'_01');
                    if(raw) boxes[box]=[printAmount(raw,scale)];
                }
                add('36',preferenceParts(val(c,'ccd_01_01'),val(g,'ccd_36_02'),val(g,'ccd_36_03'),val(g,'ccd_36_04')).join(''));
            }
            add('40', rows(g?.ccd_goods_prv).map(x => join(val(x, 'ccd_doc_code'), val(x, 'ccd_doc_name'), val(x, 'ccd_doc_date_beg'))));
            const documentLines = rows(c.ccd_cmn_docs ?? c.ccd_docs ?? c.ccd_doc).concat(rows(g?.ccd_goods_docs))
                .sort((a,b)=>compareDocumentCode(val(a,'ccd_doc_code'),val(b,'ccd_doc_code'))).map(x =>
                join(val(x, 'ccd_doc_code'), val(x, 'ccd_doc_nom') || val(x, 'ccd_doc_name'), val(x, 'ccd_doc_dat') || val(x, 'ccd_doc_date_beg')));
            add('44', [...new Set(documentLines)]);
            add('47', rows(g?.ccd_goods_pay).filter(x => !['1','true'].includes(val(x,'ccd_47_hidden').toLowerCase())).map(x => {
                const code = formatPaymentCode(val(x, 'ccd_47_code')), base = val(x, 'ccd_47_base'), rate = printablePaymentRate(val(x,'ccd_47_tax'),val(x,'ccd_47_tax_type'));
                const amount = val(x, 'ccd_47_sum'), method = val(x, 'ccd_47_sp');
                return join(code, base && 'База: '+base, rate && 'Ставка: '+rate,
                    amount && 'Сума: '+[amount,val(x,'ccd_47_cur')].filter(Boolean).join(' '), method && 'СП: '+method);
            }));
            add('B', rows(c.ccd_payments??c.ccd_payment).map(x => join(...boxBPayment(x))));
            add('54', ['ccd_54_01','ccd_54_03','ccd_54_05','ccd_54_02'].map(k => val(c,k)));
            return Object.keys(boxes).length ? boxes : null;
        };
    } catch {
        return null;
    }
}

export function extractArchiveFormBoxes(stored: string | null | undefined): ArchiveFormBoxes | null {
    return createArchiveFormProjection(stored)?.() ?? null;
}
