import { describe, expect, it } from 'vitest';
import { customsInspectionPlace } from './customs-inspection-place';
import { createArchiveFormProjection } from './archive-form-boxes';
import { projectDeclarationPdf } from './declaration-pdf/model';

describe('Customs declaration box 30', () => {
    it.each([
        ['A', '123-456-7-8', 'A-123-456-7-8'],
        ['А-', '123-456-7-8', 'А-123-456-7-8'],
        ['A-123-456-7-8', '123-456-7-8', 'A-123-456-7-8'],
        ['A', '', 'A'],
        ['B-LOCATION', '123-456-7-8', 'B-LOCATION'],
        ['', '123-456-7-8', ''],
    ])('formats %s and %s as %s', (type, dest, display) => {
        expect(customsInspectionPlace(type, dest)).toBe(display);
    });

    it('uses the same combined value in the archive form and the PDF projection', () => {
        const xml='<ccd><MRN>00UA000000000000XX</MRN><ccd_30_01>A</ccd_30_01><ccd_cust_dest>123-456-7-8</ccd_cust_dest><ccd_goods><ccd_32_01>1</ccd_32_01></ccd_goods></ccd>';
        expect(createArchiveFormProjection(xml)?.()?.['30']).toEqual(['A-123-456-7-8']);
        expect(projectDeclarationPdf(xml, null)?.header['30']).toEqual(['A-123-456-7-8']);
    });
});

