import { expect, it } from 'vitest';
import { inspectStoredCompletion } from '../customs-completion';
import diagnostic from '../../../scripts/lib/overview-completion-diagnostic.cjs';
import iconv from 'iconv-lite';

const label = 'Завершення митного оформлення';
const event = (name: string, clock: string) =>
    '<ccd_proc><proc_name>'+name+'</proc_name><pr_date>'+clock+'</pr_date><pr_srv_date>20261105T010101</pr_srv_date></ccd_proc>';
const inspect = (xml: string) => diagnostic.classify(xml, inspectStoredCompletion);

it('recognizes transparent namespaced and wrapped evidence without treating it as a production date', () => {
    const namespaced=inspect('<n:ccd xmlns:n="urn:fixture"><n:ccd_proc><n:proc_name>'+label+
        '</n:proc_name><n:pr_date>20261105T235959</n:pr_date></n:ccd_proc></n:ccd>');
    expect(namespaced.reference).toBe('no-confirmed-event');
    expect(namespaced.signals).toContain('exact-valid-clock-namespaced');
    const wrapped=inspect('<ccd><ccd_procs>'+event(label,'20261105T235959')+'</ccd_procs></ccd>');
    expect(wrapped.reference).toBe('no-confirmed-event');
    expect(wrapped.signals).toContain('exact-valid-clock-wrapped');
});

it('classifies exact label without a valid event clock, ignoring server timestamp as proof', () => {
    const result=inspect('<ccd>'+event(label,'20261131T235959')+event(label,'20261130')+
        event(label,'2026-11-30T23:59:59')+event(label,'')+'</ccd>');
    expect(result.reference).toBe('no-confirmed-event');
    expect(result.exactClockShapes).toEqual({'invalid-calendar':1,'day-only-shape':1,'iso-clock-shape':1,missing:1});
    expect(result.signals).toContain('field-present:pr_srv_date');
    expect(inspect('<ccd>'+event(label,'20261130T235959')+'</ccd>').reference).toBe('confirmed');
});

it('requires exact reversible label recovery and never leaks source strings', () => {
    const rawLatin1=iconv.encode(label,'win1251').toString('latin1');
    const mistaken1251=iconv.decode(Buffer.from(label,'utf8'),'win1251');
    for (const source of [rawLatin1,mistaken1251]) {
        const result=inspect('<ccd><MRN>DO-NOT-PRINT</MRN>'+event(source,'20261105T090000')+'</ccd>');
        expect(result.reference).toBe('no-confirmed-event');
        expect(result.signals).toContain('exact-after-lossless-label-decode-valid-clock');
        const text=JSON.stringify(result);
        expect(text).not.toContain(source);
        expect(text).not.toContain('DO-NOT-PRINT');
        expect(text).not.toContain('20261105');
    }
    expect(inspect('<ccd>'+event('Завершення митного оформлення чи інша дія','20261105T235959')+'</ccd>').signals)
        .toContain('completion-prefix-only');
    expect(inspect('<ccd>'+event('Завершення митного оф�рмлення','20261105T235959')+'</ccd>').signals)
        .not.toContain('exact-after-lossless-label-decode');
});
