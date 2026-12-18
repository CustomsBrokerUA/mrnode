import { createRequire } from 'node:module';
import { XMLValidator } from 'fast-xml-parser';
import { describe, expect, it } from 'vitest';
import { createArchiveFormProjection } from './archive-form-boxes';
import { customsCompletionFromStoredDetail } from './customs-completion';
import { projectDeclarationPdf } from './declaration-pdf/model';
import { readOverviewPayments } from './pilot-overview-payments';
import { mapXmlToDeclaration } from './xml-mapper';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { demoDeclarationFixtures } = require('../../scripts/demo-declaration-fixtures.cjs');
const asOf = new Date('2026-02-12T00:00:00Z');
const rows = demoDeclarationFixtures(asOf);
const cents = (amount: number) => Math.round(amount * 100);

describe('synthetic demo customs declarations', () => {
    it('makes distinct, repeatable records across the year change', () => {
        expect(rows).toHaveLength(30);
        expect(demoDeclarationFixtures(asOf)).toEqual(rows);
        expect(new Set(rows.map((r: {mrn:string}) => r.mrn)).size).toBe(30);
        expect(new Set(rows.map((r: {customsId:string}) => r.customsId)).size).toBe(30);
        const years = new Set<number>();
        for(const row of rows) {
            const { data60_1, data61_1 } = JSON.parse(row.xmlData);
            const parsed = mapXmlToDeclaration(data61_1)!;
            const year = row.date.getUTCFullYear();
            years.add(year);
            expect(XMLValidator.validate(data61_1)).toBe(true);
            expect(data61_1).toContain('MRNODE_DEMO_FIXTURE');
            expect(row.mrn).toMatch(/^\d{2}UA\d{12}D0$/);
            expect(row.mrn.slice(0,2)).toBe(String(year).slice(2));
            expect(data60_1.MRN).toBe(parsed.header.mrn);
            expect(data60_1.MRN).toBe(row.mrn);
            expect(parsed.header.mdNumberPart1).toBe(row.summary.customsOffice);
            expect(parsed.header.mdNumberPart2).toBe(String(year));
            expect(parsed.header.mdNumberPart3).toMatch(/^\d{6}$/);
            expect(parsed.header.borderCustoms).toBe('UA209030');
            expect(+customsCompletionFromStoredDetail(row.xmlData)!).toBe(+row.summary.customsCompletedAt);
            expect(+row.summary.customsCompletedAt).toBeGreaterThan(+row.date);
        }
        expect([...years]).toEqual([2025,2026]);
    });

    it('keeps invoice, exchange rate, parcel count, weight and payments consistent', () => {
        for (const row of rows) {
            const parsed = mapXmlToDeclaration(JSON.parse(row.xmlData).data61_1)!;
            const { goods, header } = parsed;
            expect(goods).toHaveLength(header.totalItems);
            expect(header.invoiceCurrency).toBe(row.summary.invoiceCurrency);
            expect(header.exchangeRate).toBe(row.summary.exchangeRate);
            expect(cents(header.invoiceValue)).toBe(goods.reduce((a,g)=>a+cents(g.price),0));
            expect(cents(header.invoiceValueUah)).toBe(goods.reduce((a,g)=>a+cents(g.invoiceValueUah),0));
            expect(cents(header.totalValue)).toBe(goods.reduce((a,g)=>a+cents(g.customsValue),0));
            expect(Number(header.packagesCount)).toBe(goods.reduce((a,g)=>a+Number(g.packagesCount),0));
            for (const good of goods) {
                expect(good.grossWeight).toBeGreaterThan(good.netWeight);
                expect(good.originCountry).toMatch(/^[A-Z]{2}$/);
                expect(cents(good.invoiceValueUah)).toBe(cents(good.price * header.exchangeRate));
                expect(good.payments).toHaveLength(1);
                expect(good.payments[0].code.padStart(3,'0')).toBe('028');
                expect(cents(good.payments[0].sum)).toBe(Math.round(cents(good.customsValue)/5));
            }
            const vatCents = goods.reduce((a,g)=>a+cents(g.payments[0].sum),0);
            expect(cents(parsed.generalPayments[0].amount)).toBe(vatCents);
            expect(readOverviewPayments(row.xmlData)).toEqual({values:{'028':vatCents},incomplete:false});
        }
    });

    it('feeds the actual archive and print models for single and multi-goods declarations', () => {
        for(const row of rows.slice(0, 2)) {
            const archive = createArchiveFormProjection(row.xmlData)!;
            const pdf = projectDeclarationPdf(row.xmlData,row.mrn)!;
            expect(pdf.mrn).toBe(row.mrn);
            expect(pdf.goods).toHaveLength(row.summary.totalItems);
            expect(pdf.commonDocuments?.map(doc=>doc[0])).toEqual(['0380*','0730*']);
            expect(pdf.goods.every(g=>g.payments[0]?.[0] === '028')).toBe(true);
            expect(pdf.paymentSummary).toHaveLength(1);
            for (let i = 0; i < row.summary.totalItems; i++) {
                const boxes = archive(i)!;
                for (const box of ['A','1','3','5','6','11','18','20','21','22','23','29','31','33','34','35','36','37','38','42','44','45','47','B']) {
                    expect(boxes[box], box).toBeTruthy();
                }
            }
        }
    });
});
