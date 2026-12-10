// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractArchiveFormBoxes } from '@/lib/archive-form-boxes';
import { getArchiveFormCompanyWhere, getArchiveFormPilotCompanyWhere } from '@/lib/archive-form-pilot';

vi.mock('server-only', () => ({}));

const xml = '<ccd><MRN>26UA-FAKE</MRN><ccd_22_01>EUR</ccd_22_01><ccd_22_02>0.00</ccd_22_02>' +
    '<ccd_clients><ccd_cl_gr>2</ccd_cl_gr><ccd_cl_name>Фіктивний відправник</ccd_cl_name><ccd_cl_code>00001234</ccd_cl_code></ccd_clients>' +
    '<ccd_goods><ccd_32_01>2</ccd_32_01><ccd_31_01>Не перша позиція</ccd_31_01></ccd_goods>' +
    '<ccd_goods><ccd_32_01>1</ccd_32_01><ccd_31_01>Перша позиція</ccd_31_01><ccd_33_01>0101100000</ccd_33_01>' +
    '<ccd_goods_pay><ccd_47_code>020</ccd_47_code><ccd_47_sum>0.00</ccd_47_sum><ccd_47_sp>01</ccd_47_sp></ccd_goods_pay>' +
    '<ccd_goods_pay><ccd_47_code>999</ccd_47_code><ccd_47_hidden>1</ccd_47_hidden></ccd_goods_pay></ccd_goods>' +
    '<ccd_payments><ccd_pay_code>028</ccd_pay_code><ccd_pay_sum>750</ccd_pay_sum></ccd_payments></ccd>';

describe('pilot first sheet', () => {
    it('extracts original values only, selecting goods #1 and separating 47 from B', () => {
        const result = extractArchiveFormBoxes(JSON.stringify({ data61_1: xml, data60_1: { privateOnly: true } }));
        expect(result).toMatchObject({
            A: ['26UA-FAKE'], '2': ['Фіктивний відправник', '00001234'], '22': ['EUR · 0.00'],
            '31': ['Перша позиція'], '33': ['0101100000'], '47': ['020 · Сума: 0.00 · СП: 01'],
            B: ['028 · 750.00'],
        });
        expect(result?.['35']).toBeUndefined();
        expect(extractArchiveFormBoxes(xml)).toEqual(result);
    });
    it.each([
        null, '', '{}', '<other><MRN>X</MRN></other>', '<ccd><MRN>truncated',
        '<!DOCTYPE ccd [<!ENTITY x "fake">]><ccd><MRN>&x;</MRN></ccd>',
        JSON.stringify({ data60_1: { MRN: 'only list' } }),
    ])('fails closed for absent/invalid details: %s', raw => {
        expect(extractArchiveFormBoxes(raw)).toBeNull();
    });
});

describe('one-company form gate', () => {
    const now = new Date('2030-01-01T00:00:00Z');
    beforeEach(() => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', '00123456');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', '');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', '2030-01-02T00:00:00Z');
        vi.stubEnv('MRNODE_ARCHIVE_FORM_PILOT_DISABLED', '');
    });
    afterEach(() => vi.unstubAllEnvs());
    it('allows precisely the selected active identifier', () => {
        expect(getArchiveFormPilotCompanyWhere(now)).toEqual({
            isActive: true, deletedAt: null, OR: [{ edrpou: { in: ['00123456'] } }],
        });
    });
    it.each([
        ['MRNODE_BACKGROUND_SYNC_COMPANY_CODES', '00123456,99123456'],
        ['MRNODE_BACKGROUND_SYNC_COMPANY_IDS', 'other'],
        ['MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', ''],
        ['MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', '2030-01-01T00:00:00Z'],
        ['MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', 'tomorrow'],
        ['MRNODE_BACKGROUND_SYNC_ENABLED', '0'],
        ['MRNODE_ARCHIVE_FORM_PILOT_DISABLED', '1'],
    ])('fails closed for %s=%s', (key, value) => {
        vi.stubEnv(key, value);
        expect(getArchiveFormPilotCompanyWhere(now)).toBeNull();
    });
});

it('rolls the archive out separately without silently enabling the background pilot', () => {
    vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '0');
    try {
        expect(getArchiveFormCompanyWhere()).toEqual({ isActive: true, deletedAt: null });
        expect(getArchiveFormPilotCompanyWhere()).toBeNull();
    } finally {
        vi.unstubAllEnvs();
    }
});
