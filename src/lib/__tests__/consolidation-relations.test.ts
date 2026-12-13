import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const { planRelations } = createRequire(import.meta.url)('../../../scripts/alias-ledger-prototype/consolidation-relations.cjs');
const sampleDate = new Date('2026-11-10T12:00:00Z');
const short = {
    id: 'short', companyId: 'company-a', date: sampleDate,
    summary: { id: 'short-summary', declarationId: 'short', declarationType: 'ІМ 40 ДЕ', customsValue: null },
    hsCodes: [{ hsCode: '1111111111' }], comments: [{ id: 'c1' }],
};
const full = {
    id: 'full', companyId: 'company-a', date: new Date(sampleDate),
    summary: { id: 'full-summary', declarationId: 'full', declarationType: 'ІМ / 40 / ДЕ', customsValue: 200 },
    hsCodes: [{ hsCode: '1111111111' }, { hsCode: '2222222222' }], comments: [],
};

describe('permanent duplicate relation preflight', () => {
    it('marks equivalent summaries/codes and identifies comments to reattach', () => {
        expect(planRelations(short, full)).toEqual({
            eligible: true, archiveFields: [], summaryFields: [], codesNotOnFull: 0, commentsToRepoint: 1,
        });
    });
    it('blocks changes in dates, unique data and summary conflicts', () => {
        expect(planRelations({
            ...short, date: new Date('2026-11-11T12:00:00Z'), recipientName: 'Unique',
            summary: { ...short.summary, customsValue: 100, registeredDate: sampleDate },
            hsCodes: [{ hsCode: '9999999999' }],
        }, full)).toMatchObject({
            eligible: false, archiveFields: ['date','recipientName'], summaryFields: ['customsValue','registeredDate'],
            codesNotOnFull: 1,
        });
    });
    it('distinguishes an explicit zero from missing data and a genuinely different declaration type', () => {
        expect(planRelations({ ...short, summary: { customsValue: 0, declarationType: 'ІМ 40 АА' } },
            { ...full, summary: { customsValue: null, declarationType: 'ІМ / 40 / ДЕ' } }))
            .toMatchObject({ eligible: false, summaryFields: ['customsValue','declarationType'] });
    });
    it('rejects a self reference or a cross-company pair', () => {
        expect(planRelations(short, { ...full, companyId: 'company-b' })).toEqual({ eligible: false, reason: 'invalid-scope' });
        expect(planRelations(short, short)).toEqual({ eligible: false, reason: 'invalid-scope' });
    });
});
