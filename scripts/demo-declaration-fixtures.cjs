// Offline fixture generator. No database, network calls, or real declaration data.
const { createHash } = require('node:crypto');

const COMPANY = 'ДЕМО: ТОВ "ТрансЛогістик Плюс"';
const BROKER = 'ДЕМО: ТОВ "Навчальне оформлення"';
const routes = [
    { country: 'PL', city: 'Варшава', name: 'Demo Mazovia Supply', office: 'UA100070', delivery: 'Київ', currency: 'PLN', rate: 11.25 },
    { country: 'DE', city: 'Берлін', name: 'Demo Spree Trading', office: 'UA209150', delivery: 'Львів', currency: 'EUR', rate: 49.15 },
];
const catalog = [
    { description: 'Ноутбуки портативні 14″, навчальна модель N14', code: '8471300000', origin: 'CN', grams: 1600, euroPrice: 660 },
    { description: 'Смартфони з сенсорним екраном, навчальна модель S6', code: '8517130000', origin: 'VN', grams: 180, euroPrice: 238 },
];
const escape = (value) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const tag = (name, value) => `<${name}>${escape(value)}</${name}>`;
const tags = (obj) => Object.entries(obj).map(([k,v]) => tag(k,v)).join('');
const block = (name, obj) => `<${name}>${tags(obj)}</${name}>`;
const stamp = (date) => date.toISOString().slice(0, 19).replace(/[-:]/g, '');
const money = (cents) => (cents / 100).toFixed(2);
const sum = (rows, key) => rows.reduce((a, row) => a + row[key], 0);

function demoDeclarationFixtures(asOf) {
    if (!(asOf instanceof Date) || !Number.isFinite(+asOf) || asOf.getUTCFullYear() < 2025)
        throw new Error('A valid fixture reference date (2025+) is required');
    return Array.from({ length: 30 }, (_, i) => {
        const route = routes[i % routes.length];
        const registered = new Date(+asOf - (92 - i * 3) * 86400000);
        registered.setUTCHours(7 + i % 7, 10 + i % 20, 0, 0);
        const completed = new Date(+registered + (25 + i * 4) * 60000);
        const year = String(registered.getUTCFullYear());
        const seq = String(990001 + i);
        // 18 characters in the API field, with a deliberately synthetic suffix.
        // The printed registration number is a separate field, not reconstructed from MRN.
        const mrn = `${year.slice(-2)}${route.office}${seq}D0`;
        const hash = createHash('sha256').update('mrnode-training:' + mrn).digest('hex');
        const guid = [hash.slice(0,8),hash.slice(8,12),'8'+hash.slice(13,16),'a'+hash.slice(17,20),hash.slice(20,32)].join('-');
        const externalId = `DEMO-INV-${year}-${seq}`;
        const items = Array.from({ length: i % 3 ? 2 : 1 }, (_, j) => {
            const item = catalog[(j + i) % catalog.length];
            const qty = 12 + (i * 7 + j * 11) % 40;
            const packs = Math.ceil(qty / 8);
            const price = item.euroPrice * qty * (route.currency === 'PLN' ? 430 : 100);
            const invoiceUah = Math.round(price * route.rate);
            const customsValue = invoiceUah + 120000 + packs * 9000;
            // Demonstration scenario: zero duty, simulated 20% VAT on customs value.
            const vat = Math.round(customsValue / 5);
            const netGrams = qty * item.grams;
            return { ...item, qty, packs, price, invoiceUah, customsValue, vat, netGrams, grossGrams: netGrams + packs * 450 };
        });
        const ref = { ccd_07_01: route.office, ccd_07_02: year, ccd_07_03: seq };
        const invoiceTotal = sum(items, 'price');
        const invoiceUahTotal = sum(items, 'invoiceUah');
        const totalCustoms = sum(items, 'customsValue');
        const docDate = stamp(new Date(+registered - 86400000)).slice(0,8);
        const list = { guid, MRN: mrn, ...ref, ccd_registered: stamp(registered), ccd_status: 'R',
            ccd_type: 'ІМ 40 ДЕ', consignor_name: route.name, consignee_name: COMPANY };
        const parties = [
            { ccd_cl_gr: 2, ccd_cl_name: route.name, ccd_cl_adr: route.city, ccd_cl_cnt: route.country },
            ...[8,9].map(ccd_cl_gr => ({ ccd_cl_gr, ccd_cl_name: COMPANY, ccd_cl_code: '00000000', ccd_cl_cnt: 'UA' })),
            { ccd_cl_gr: 14, ccd_cl_name: BROKER, ccd_cl_code: '00000000', ccd_cl_cnt: 'UA' },
        ];
        const documents = [['0380', externalId],['0730', `DEMO-CMR-${seq}`]];
        const transport = `DEMO-TRUCK-${String(i + 1).padStart(2,'0')}`;
        const xml = '<ccd><!-- MRNODE_DEMO_FIXTURE -->' + tags({
            guid, MRN: mrn, ccd_status: 'R', ccd_registered: stamp(registered), version_start: stamp(registered),
            ccd_01_01: 'ІМ', ccd_01_02: 40, ccd_01_03: 'ДЕ',
            ccd_03_01: 1, ccd_03_02: items.length > 1 ? 2 : 1, ...ref, ccd_07_04: `DEMO-${year}-${i + 1}`, ccd_05_01: items.length, ccd_06_01: sum(items,'packs'),
            ccd_11_01: route.country, ccd_15_01: route.country, ccd_17_01: 'UA',
            ccd_12_01: money(totalCustoms), ccd_19_01: 0,
            ccd_20_01: 'FCA', ccd_20_02: route.city, ccd_20_cnt: route.country,
            ccd_22_cur: route.currency, ccd_22_01: route.currency, ccd_22_02: money(invoiceTotal),
            ccd_22_03: money(invoiceUahTotal), ccd_23_01: route.rate, ccd_25_01: 30, ccd_26_01: 30,
            ccd_29_01: 'UA209030', ccd_54_01: route.delivery, ccd_54_02: 'Демонстраційний декларант',
        }) + parties.map(p => block('ccd_clients',p)).join('')
            + [18,21].map(ccd_trn_gr => block('ccd_transport', {ccd_trn_gr, ccd_trn_name:transport, ccd_trn_cnt:'UA'})).join('')
            + items.map((g,j) => '<ccd_goods>' + tags({
                ccd_31_01: `${g.description}. Кількість: ${g.qty} шт.`, ccd_31_03: g.packs, ccd_31_03p: 'CT',
                ccd_32_01: j+1, ccd_33_01: g.code, ccd_34_01: g.origin, ccd_35_01: (g.grossGrams/1000).toFixed(3),
                ccd_36_02: '000', ccd_36_03: '000', ccd_36_04: '000', ccd_37_01: 40, ccd_37_02: '00',
                ccd_38_01: (g.netGrams/1000).toFixed(3), ccd_42_01: money(g.price), ccd_42_02: money(g.invoiceUah),
                ccd_43_01: 1, ccd_45_01: money(g.customsValue),
            }) + block('ccd_goods_pay', { ccd_47_code:'028', ccd_47_base:money(g.customsValue), ccd_47_tax:20,
                ccd_47_sum:money(g.vat), ccd_47_sp:'01', ccd_47_cur:'UAH' }) + '</ccd_goods>').join('')
            + documents.map(([code,number]) => block('ccd_cmn_docs', {ccd_doc_part:44, ccd_doc_code:code,
                ccd_doc_name:number, ccd_doc_date_beg:docDate})).join('')
            + block('ccd_payments', {ccd_pay_code:'028', ccd_pay_sp:'01', ccd_pay_sum:money(sum(items,'vat')),
                ccd_pay_cur:'UAH', ccd_payer:'00000000'})
            + block('ccd_proc', {proc_name:'Завершення митного оформлення', pr_date:stamp(completed),
                pr_user:'DEMO', pr_pib:'Демонстраційний запис'}) + '</ccd>';
        return { mrn, customsId: guid, status: 'CLEARED', date: registered,
            xmlData: JSON.stringify({data60_1:list, data61_1:xml}), senderName: route.name, recipientName: COMPANY,
            declarantName: BROKER, summary: {
                registeredDate: registered, customsCompletedAt: completed, declarationType: 'ІМ / 40 / ДЕ',
                customsOffice: route.office, customsValue: totalCustoms / 100, currency: 'UAH',
                totalItems: items.length, senderName: route.name, recipientName: COMPANY, declarantName: BROKER,
                invoiceValue: invoiceTotal / 100, invoiceCurrency: route.currency, invoiceValueUah: invoiceUahTotal / 100,
                exchangeRate: route.rate, transportDetails: transport,
            },
        };
    });
}
module.exports = { demoDeclarationFixtures };
