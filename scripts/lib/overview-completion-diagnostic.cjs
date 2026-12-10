const { XMLParser } = require('fast-xml-parser');
const { TextDecoder } = require('node:util');
const iconv = require('iconv-lite');

const canonicalLabel = 'завершення митного оформлення';
const canonical = s => s.trim().replace(/\s+/gu, ' ').toLocaleLowerCase('uk-UA');
const local = key => key.split(':').at(-1);
const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
const scalar = x => typeof x === 'string' ? x : record(x) && typeof x['#text'] === 'string' ? x['#text'] : '';
const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: false, processEntities: false });
const utf8 = new TextDecoder('utf-8', { fatal: true });
const fields = ['ccd_registered','ccd_submitted','ccd_modified','ccd_cancelled','version_start','version_end','ccd_22_date','ccd_54_03'];
const maxProtocolNodes = 4096;

const byteString = x => [...x].every(c => c.codePointAt(0) <= 255);
function recoversExactLabel(s) {
    if (!s || s.length > 192 || s.includes('\ufffd')) return false;
    if (byteString(s)) {
        const bytes = Buffer.from(s, 'latin1');
        const decoded = iconv.decode(bytes, 'win1251');
        if (canonical(decoded) === canonicalLabel && iconv.encode(decoded, 'win1251').equals(bytes)) return true;
        try {
            const decodedUtf8 = utf8.decode(bytes);
            if (canonical(decodedUtf8) === canonicalLabel && Buffer.from(decodedUtf8, 'utf8').equals(bytes)) return true;
        } catch { /* Not lossless UTF-8. */ }
    }
    const encoded = iconv.encode(s, 'win1251');
    if (iconv.decode(encoded, 'win1251') !== s) return false;
    try {
        const decoded = utf8.decode(encoded);
        return canonical(decoded) === canonicalLabel && Buffer.from(decoded, 'utf8').equals(encoded);
    } catch { return false; }
}

function clockShape(raw) {
    const s = raw.trim();
    if (!s) return 'missing';
    const compact = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(s);
    const display = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
    if (compact || display) {
        const [,y,m,d,h,min,sec] = compact || ['',display[3],display[2],display[1],display[4],display[5],display[6]];
        const iso = y+'-'+m+'-'+d+'T'+h+':'+min+':'+sec;
        const date = new Date(iso+'Z');
        return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? 'valid-full' : 'invalid-calendar';
    }
    if (/^(?:\d{8}|\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4})$/.test(s)) return 'day-only-shape';
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) return 'iso-clock-shape';
    return 'other-shape';
}

function unpack(raw) {
    const value = raw?.trim();
    if (!value) return { shape:'no-detail' };
    if (value.startsWith('<')) return { shape:'legacy-xml', xml:value };
    try {
        const parsed = JSON.parse(value);
        const xml = parsed?.data61_1;
        if (typeof xml === 'string' && xml.trimStart().startsWith('<')) return { shape:'61.1-envelope', xml };
        return { shape: xml ? 'unknown-envelope' : 'no-detail' };
    } catch { return { shape:'unreadable' }; }
}
const add = (map, value) => { map[value] = (map[value] ?? 0) + 1; };
const own = (o, name) => Object.entries(o).filter(([k]) => local(k) === name);
const explorable = new Set(['ccd','ccd_main','ccd_proc','ccd_procs','protocol','item','md','UA.SFS.RSP.61.1','Envelope','Body']);

function classify(raw, inspectStoredCompletion) {
    const reference = inspectStoredCompletion(raw).state;
    const { shape, xml } = unpack(raw);
    const signals = new Set();
    const shapes = {};
    if (!xml) return { reference, shape, signals:[...signals], exactClockShapes:shapes };
    try {
        const tree = parser.parse(xml);
        const stack = [{ value:tree, path:[], depth:0 }];
        let remaining = maxProtocolNodes;
        while (stack.length && remaining-- > 0) {
            const { value, path, depth } = stack.pop();
            if (Array.isArray(value)) {
                // Don't allocate more diagnostic nodes than the cap.
                for (const row of value.slice(0, maxProtocolNodes - stack.length)) stack.push({ value:row, path, depth });
                if (value.length > maxProtocolNodes) signals.add('walk-capped');
            } else if (record(value)) {
                const parent = local(path.at(-1) ?? '');
                if (parent === 'ccd' || parent === 'ccd_main') {
                    for (const tag of fields) if (own(value,tag).some(([,tagValue])=>!!scalar(tagValue).trim())) signals.add('field-present:'+tag);
                }
                const labels = own(value,'proc_name');
                if (labels.length && path.some(k => ['ccd_proc','ccd_procs','protocol'].includes(local(k)))) {
                    signals.add('protocol-event-present');
                    const rawLabel = scalar(labels[0][1]);
                    const normalized = canonical(rawLabel);
                    const dateFields = own(value,'pr_date');
                    const rawClock = scalar(dateFields[0]?.[1]);
                    const clock = clockShape(rawClock);
                    const namespaced = [...path, ...labels.map(x=>x[0]), ...dateFields.map(x=>x[0])].some(k=>k.includes(':'));
                    const wrapped = path.length !== 2 || local(path[1] ?? '') !== 'ccd_proc';
                    if (own(value,'pr_srv_date').some(([,v])=>!!scalar(v).trim())) signals.add('field-present:pr_srv_date');
                    if (normalized === canonicalLabel) {
                        signals.add('exact-completion-label');
                        add(shapes, clock);
                        if (clock === 'valid-full' && namespaced) signals.add('exact-valid-clock-namespaced');
                        if (clock === 'valid-full' && wrapped) signals.add('exact-valid-clock-wrapped');
                        if (clock === 'valid-full' && (record(labels[0][1]) || record(dateFields[0]?.[1]))) signals.add('exact-valid-clock-text-wrapper');
                    } else if (recoversExactLabel(rawLabel)) {
                        signals.add('exact-after-lossless-label-decode');
                        if (clock === 'valid-full') signals.add('exact-after-lossless-label-decode-valid-clock');
                    } else if (normalized.startsWith(canonicalLabel)) signals.add('completion-prefix-only');
                    else if (normalized.includes('заверш') && normalized.includes('оформлен')) signals.add('completion-wording-only');
                    else if (rawLabel.includes('\ufffd')) signals.add('lossy-label');
                    if (scalar(own(value,'pr_code')[0]?.[1]).trim() === '4' && normalized !== canonicalLabel) signals.add('code-4-not-exact-label');
                }
                if (depth < 6) for (const [key, child] of Object.entries(value)) {
                    if (explorable.has(local(key)) && stack.length < maxProtocolNodes) stack.push({value:child,path:[...path,key],depth:depth+1});
                }
            }
        }
        if (stack.length) signals.add('walk-capped');
    } catch {
        signals.add('diagnostic-parse-error');
    }
    return { reference, shape, signals:[...signals].sort(), exactClockShapes:shapes };
}

module.exports = { classify };
