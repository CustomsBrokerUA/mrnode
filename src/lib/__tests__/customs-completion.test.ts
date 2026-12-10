import { expect, it } from 'vitest';
import { customsCompletionFromProtocol, customsCompletionFromStoredDetail, inspectStoredCompletion } from '../customs-completion';

const name = 'Завершення митного оформлення';
const xml = (events: string) => `<ccd><MRN>TEST</MRN><ccd_status>R</ccd_status>${events}</ccd>`;
const protocol = (action: string, date: string, serverDate = '20261201T010203') =>
    `<ccd_proc><pr_code>4</pr_code><proc_name>${action}</proc_name><pr_date>${date}</pr_date><pr_srv_date>${serverDate}</pr_srv_date></ccd_proc>`;

it('uses the latest real Customs protocol event and preserves Kyiv midnight digits in raw or enveloped detail', () => {
    const payload = xml(protocol('Реєстрація митної декларації', '20261031T235958') +
        protocol(name, '20261101T000001') + protocol(' ЗАВЕРШЕННЯ  митного оформлення ', '20261101T000005'));
    const expected = new Date('2026-11-01T00:00:05Z');
    expect(customsCompletionFromStoredDetail(payload)).toEqual(expected);
    expect(customsCompletionFromStoredDetail(JSON.stringify({ data60_1: {}, data61_1: payload }))).toEqual(expected);
    expect(customsCompletionFromProtocol([{ actionName: name, date: '01.11.2026 00:00:05' }])).toEqual(expected);
});

it('never uses registration, saved clocks, server time, code-only, malformed dates or 60.1 as substitutes', () => {
    const payload = xml(protocol('Реєстрація митної декларації', '20261101T000000') +
        protocol(name, '20261131T000001') + protocol(name, '20261101') + protocol('Інша дія', '20261101T020001'));
    expect(customsCompletionFromStoredDetail(payload)).toBeNull();
    expect(customsCompletionFromStoredDetail(JSON.stringify({ data60_1: { ccd_registered: '20261101T000000', ccd_status: 'R' } }))).toBeNull();
    expect(customsCompletionFromStoredDetail('{broken')).toBeNull();
});

it('separates no detail, unreadable envelopes and parsed detail without a confirmed event', () => {
    expect(inspectStoredCompletion(JSON.stringify({data60_1:{ccd_status:'R'}})))
        .toEqual({ state:'no-detail', completedAt:null });
    expect(inspectStoredCompletion('{broken')).toEqual({ state:'unreadable', completedAt:null });
    expect(inspectStoredCompletion(xml(protocol('Інша дія','20261101T020001'))))
        .toEqual({ state:'no-confirmed-event', completedAt:null });
});
