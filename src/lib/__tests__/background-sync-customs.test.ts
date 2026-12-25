// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdmZip from 'adm-zip';
import { createHash } from 'node:crypto';
import axios from 'axios';

const mocks = vi.hoisted(() => ({
    findCompany: vi.fn(), findDeclaration: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
    rawIdentity: vi.fn(), updateSummary: vi.fn(), findSummary: vi.fn(), findDeleted: vi.fn(), lockChanges: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('axios', () => ({ default: { post: vi.fn() } }));
vi.mock('@/lib/db', () => {
    const declaration = { findFirst: mocks.findDeclaration, create: mocks.create, update: mocks.update, updateMany: mocks.updateMany };
    return {
        db: {
            company: { findUnique: mocks.findCompany }, declaration, declarationSummary: { findUnique: mocks.findSummary },
            $transaction: (execute: (tx: { declaration: typeof declaration; $queryRaw: typeof mocks.rawIdentity }) => unknown) => execute({ declaration, $queryRaw: mocks.rawIdentity }),
        },
    };
});
vi.mock('@/lib/deleted-declarations', () => ({
    findDeletedDeclaration: mocks.findDeleted, lockDeclarationChanges: mocks.lockChanges,
}));
vi.mock('@/lib/crypto', () => ({ decrypt: async () => 'synthetic-key' }));
vi.mock('@/lib/declaration-summary', () => ({ updateDeclarationSummary: mocks.updateSummary }));

import { loadBackgroundSyncDetail, loadBackgroundSyncList } from '../background-sync-customs';

const companyId = 'company-test';
const fromDay = '2026-01-02';
const toDay = '2026-01-07';
const post = vi.mocked(axios.post);

function gatewayXml(xml: string) {
    const zip = new AdmZip();
    zip.addFile('synthetic.xml', Buffer.from(xml));
    return { status: 200, data: { messageBody: zip.toBuffer().toString('base64') } };
}

beforeEach(() => {
    vi.resetAllMocks();
    mocks.findCompany.mockResolvedValue({ customsToken: 'encrypted-synthetic', edrpou: '12345678', isActive: true, deletedAt: null });
    mocks.findDeclaration.mockResolvedValue(null);
    mocks.rawIdentity.mockResolvedValue([]);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.findDeleted.mockResolvedValue(null);
    mocks.findSummary.mockResolvedValueOnce(null).mockResolvedValue({ updatedAt: new Date('2026-01-01') });
});

describe('Customs adapter (fake gateway and database)', () => {
    it('distinguishes 204 from invalid data and uses exact Kyiv civil dates', async () => {
        post.mockResolvedValueOnce({ status: 204, data: '' });
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toMatchObject({ ok: true, guids: [] });
        expect(post.mock.calls[0][1]).toMatchObject({
            MessageBody: expect.stringContaining('<date_begin>20260102T000000</date_begin><date_end>20260107T235959</date_end>'),
        });
        post.mockResolvedValueOnce(gatewayXml('<response><error>synthetic error</error></response>'));
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toEqual({ ok: false, failure: { code: 'INVALID_RESPONSE', origin: 'response-format' } });
        expect(mocks.create).not.toHaveBeenCalled();
    });

    it('reports only aggregate list persistence, with repeated declarations counted once', async () => {
        const log = vi.spyOn(console, 'info').mockImplementation(() => {});
        try {
            const row = '<md><guid>synthetic-id</guid><MRN>synthetic-MRN</MRN><ccd_submitted>20260103T120000</ccd_submitted><ccd_registered>20260104T120000</ccd_registered></md>';
            post.mockResolvedValueOnce(gatewayXml('<response>' + row + row + '</response>'));
            expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toMatchObject({ ok: true, guids: ['synthetic-id'] });
            expect(log.mock.calls).toEqual([['[background-sync] list persisted', JSON.stringify({
                fromDay, toDay, received: 2, added: 1, updated: 0, skippedDeleted: 0, archived: 1, pendingDetails: 1,
            })]]);
        } finally {
            log.mockRestore();
        }
    });

    it('preserves 61.1 in a rechecked list and keeps writes scoped', async () => {
        const xml61 = '<ccd><ccd_registered>20260102T120000</ccd_registered></ccd>';
        mocks.rawIdentity.mockResolvedValue([{id:'row-1', customsId:'synthetic-guid', mrn:null}]);
        mocks.findDeclaration.mockResolvedValue({ id: 'row-1', xmlData: JSON.stringify({ data61_1: xml61 }), summary: {id:'s1'} });
        post.mockResolvedValueOnce(gatewayXml('<response><md><guid>synthetic-guid</guid><MRN>SYNTH-1</MRN><ccd_submitted>20260102T113000</ccd_submitted><ccd_registered>20260102T120000</ccd_registered><ccd_status>R</ccd_status></md></response>'));
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toMatchObject({ ok: true, guids: [] });
        expect(mocks.findDeclaration.mock.calls[0][0].where).toMatchObject({ companyId });
        const updated = mocks.update.mock.calls[0][0].data;
        expect(updated).toMatchObject({ customsId: 'synthetic-guid', mrn: 'SYNTH-1', status: 'CLEARED', date: new Date('2026-01-02') });
        expect(JSON.parse(updated.xmlData)).toMatchObject({ data61_1: xml61, data60_1: { guid: 'synthetic-guid' } });
    });

    it('rechecks the manual requester and rejects changed status or mismatched XML without updating the archive', async () => {
        const missing={id:'row-1',mrn:'SYNTH-1',xmlData:'{"data60_1":{}}'};
        mocks.findDeclaration.mockResolvedValue(missing);
        const recent={customsToken:'encrypted-synthetic',edrpou:'12345678',isActive:true,deletedAt:null,updatedAt:new Date('2026-01-01Z')};
        const proof={requestedBy:'manual-member',credentialVersion:createHash('sha256').update(recent.customsToken).digest('hex'),
            companyUpdatedAt:recent.updatedAt};
        mocks.findCompany.mockResolvedValue(recent);
        mocks.findCompany.mockResolvedValueOnce(null);
        expect(await loadBackgroundSyncDetail(companyId,'synthetic-guid',proof)).toEqual({ok:true,outcome:'not-found'});
        expect(mocks.findCompany.mock.calls[0][0]).toMatchObject({where:{userCompanies:{some:{
            userId:'manual-member',isActive:true,role:{in:['OWNER','MEMBER']},
        }}}});
        mocks.findCompany.mockResolvedValueOnce({...recent,customsToken:'rotated-ciphertext'});
        expect(await loadBackgroundSyncDetail(companyId,'synthetic-guid',proof)).toEqual({ok:true,outcome:'not-found'});
        mocks.findCompany.mockResolvedValueOnce({...recent,updatedAt:new Date('2026-01-02Z')});
        expect(await loadBackgroundSyncDetail(companyId,'synthetic-guid',proof)).toEqual({ok:true,outcome:'not-found'});
        expect(post).not.toHaveBeenCalled();
        for(const xml of [
            '<ccd><MRN>SYNTH-1</MRN><ccd_status>N</ccd_status></ccd>',
            '<ccd><MRN>SYNTH-1</MRN><ccd_status>r</ccd_status></ccd>',
            '<ccd><MRN>SOMEONE-ELSE</MRN><ccd_status>R</ccd_status></ccd>',
            '<ccd><MRN>SYNTH-1</MRN><guid>another-guid</guid><ccd_status>R</ccd_status></ccd>',
        ]) {
            post.mockResolvedValueOnce(gatewayXml(xml));
            expect(await loadBackgroundSyncDetail(companyId,'synthetic-guid',proof)).toEqual({ok:false,failure:{code:'INVALID_RESPONSE',origin:'response-format'}});
        }
        expect(mocks.updateMany).not.toHaveBeenCalled();
        mocks.findDeclaration.mockResolvedValueOnce({...missing,xmlData:'<ccd><MRN>SYNTH-1</MRN></ccd>'});
        expect(await loadBackgroundSyncDetail(companyId,'synthetic-guid',proof)).toEqual({ok:true,outcome:'already-present'});
        expect(mocks.updateSummary).not.toHaveBeenCalled();
        expect(post).toHaveBeenCalledTimes(4);
    });

    it('does not call customs for an already stored detail', async () => {
        mocks.findDeclaration.mockResolvedValue({ id: 'row-1', xmlData: JSON.stringify({ data61_1: '<ccd/>' }), summary: { id: 's1' } });
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: true, outcome: 'already-present' });
        expect(post).not.toHaveBeenCalled();
    });

    it('validates and persists a detail, retaining the original list data', async () => {
        const data60_1 = { guid: 'synthetic-guid' };
        const original = JSON.stringify({ data60_1 });
        const xml61 = '<ccd><ccd_registered>20260102T120000</ccd_registered></ccd>';
        mocks.findDeclaration.mockResolvedValue({ id: 'row-1', xmlData: original });
        post.mockResolvedValueOnce(gatewayXml('<response><error>synthetic</error></response>'));
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: false, failure: { code: 'INVALID_RESPONSE', origin: 'response-format' } });
        expect(mocks.updateMany).not.toHaveBeenCalled();
        post.mockResolvedValueOnce(gatewayXml(xml61));
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: true, outcome: 'stored' });
        const change = mocks.updateMany.mock.calls[0][0];
        expect(change.where).toMatchObject({ companyId, customsId: 'synthetic-guid', xmlData: original });
        expect(JSON.parse(change.data.xmlData)).toEqual({ data60_1, data61_1: xml61, backgroundSummaryPending: true });
        expect(JSON.parse(mocks.updateMany.mock.calls[1][0].data.xmlData)).toEqual({ data60_1, data61_1: xml61 });
        expect(mocks.updateSummary).toHaveBeenCalledWith('row-1', change.data.xmlData);
    });

    it('uses inclusive submission days across New Year without constraining the archive date', async () => {
        post.mockResolvedValueOnce(gatewayXml(
            '<response>' +
            '<md><guid>first-guid</guid><ccd_submitted>20251231T000000</ccd_submitted><ccd_registered>20260104T083000</ccd_registered></md>' +
            '<md><guid>last-guid</guid><ccd_submitted>20260101T235959</ccd_submitted><ccd_registered>20260103T080000</ccd_registered></md>' +
            '</response>',
        ));
        expect(await loadBackgroundSyncList(companyId, '2025-12-31', '2026-01-01')).toMatchObject({
            ok: true, guids: ['first-guid', 'last-guid'],
        });
        const writes = mocks.create.mock.calls.map(([args]) => args.data);
        expect(writes.map(write => write.date)).toEqual([new Date('2026-01-04'), new Date('2026-01-03')]);
        expect(JSON.parse(writes[0].xmlData).data60_1).toMatchObject({
            ccd_submitted: '20251231T000000', ccd_registered: '20260104T083000',
        });
    });

    it.each([
        ['before the requested days', '<ccd_submitted>20260101T235959</ccd_submitted>'],
        ['after the requested days', '<ccd_submitted>20260108T000000</ccd_submitted>'],
        ['missing', ''],
        ['invalid calendar date', '<ccd_submitted>20260229T120000</ccd_submitted>'],
        ['invalid time', '<ccd_submitted>20260102T240000</ccd_submitted>'],
    ])('does not certify submissions %s even when their registration is in range', async (_description, submitted) => {
        post.mockResolvedValueOnce(gatewayXml(
            '<response><md><guid>in-range-guid</guid><ccd_submitted>20260102T010000</ccd_submitted></md>' +
            '<md><guid>synthetic-guid</guid>' + submitted +
            '<ccd_registered>20260103T000000</ccd_registered></md></response>',
        ));
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toEqual({ ok: false, failure: { code: 'INVALID_RESPONSE', origin: 'response-format' } });
        expect(mocks.create).not.toHaveBeenCalled();
        expect(mocks.update).not.toHaveBeenCalled();
    });

    it('indexes a new list row by submission when optional registration is absent, without fabricating registration', async () => {
        post.mockResolvedValueOnce(gatewayXml('<response><md><guid>synthetic-guid</guid><ccd_submitted>20260102T050000</ccd_submitted></md></response>'));
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toMatchObject({ ok: true, guids: ['synthetic-guid'] });
        const saved = mocks.create.mock.calls[0][0].data;
        expect(saved.date).toEqual(new Date(fromDay));
        expect(JSON.parse(saved.xmlData)).toEqual({
            data60_1: { guid: 'synthetic-guid', ccd_submitted: '20260102T050000' },
            backgroundArchiveDateFromSubmission: true,
        });
    });

    it('keeps an existing registration and date when optional registration and status are absent', async () => {
        mocks.rawIdentity.mockResolvedValue([{id:'row-1',customsId:'synthetic-guid',mrn:null}]);
        mocks.findDeclaration.mockResolvedValue({
            id: 'row-1',
            date: new Date('2026-01-09'),
            xmlData: JSON.stringify({ data60_1: { ccd_registered: '20260109T100000' } }),
            summary: null,
        });
        post.mockResolvedValueOnce(gatewayXml('<response><md><guid>synthetic-guid</guid><ccd_submitted>20260102T050000</ccd_submitted></md></response>'));
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toMatchObject({ ok: true, guids: ['synthetic-guid'] });
        const updated = mocks.update.mock.calls[0][0].data;
        expect(updated).toMatchObject({ date: undefined, status: undefined });
        expect(JSON.parse(updated.xmlData)).toEqual({
            data60_1: { guid: 'synthetic-guid', ccd_submitted: '20260102T050000', ccd_registered: '20260109T100000' },
        });
    });

    it('promotes only a flagged provisional date using the exact declaration-level registration in 61.1', async () => {
        const before = new Date(fromDay);
        const original = JSON.stringify({ data60_1: { ccd_submitted: '20260102T050000' }, backgroundArchiveDateFromSubmission: true });
        const xml61 = '<ccd><version_start>20260102T080000</version_start><ccd_registered>20260109T100000</ccd_registered><inner><ccd_registered>20260103T000000</ccd_registered></inner></ccd>';
        mocks.findDeclaration.mockResolvedValue({ id: 'row-1', xmlData: original, date: before });
        post.mockResolvedValueOnce(gatewayXml(xml61));
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: true, outcome: 'stored' });
        const change = mocks.updateMany.mock.calls[0][0];
        expect(change.where).toMatchObject({ companyId, customsId: 'synthetic-guid', xmlData: original, date: before });
        expect(change.data.date).toEqual(new Date('2026-01-09'));
        expect(JSON.parse(change.data.xmlData)).not.toHaveProperty('backgroundArchiveDateFromSubmission');
    });

    it('does not replace a provisional archive date with a nested or version date', async () => {
        const original = JSON.stringify({ data60_1: { ccd_submitted: '20260102T050000' }, backgroundArchiveDateFromSubmission: true });
        const xml61 = '<ccd><version_start>20260109T100000</version_start><inner><ccd_registered>20260109T100000</ccd_registered></inner></ccd>';
        mocks.findDeclaration.mockResolvedValue({ id: 'row-1', xmlData: original, date: new Date(fromDay) });
        post.mockResolvedValueOnce(gatewayXml(xml61));
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: true, outcome: 'stored' });
        const change = mocks.updateMany.mock.calls[0][0].data;
        expect(change).not.toHaveProperty('date');
        expect(JSON.parse(change.xmlData)).toHaveProperty('backgroundArchiveDateFromSubmission', true);
    });

    it('retries internal projection without refetching successful customs data', async () => {
        const original = JSON.stringify({ data60_1: { guid: 'synthetic-guid' } });
        const xml61 = '<ccd><ccd_registered>20260102T120000</ccd_registered></ccd>';
        mocks.findDeclaration.mockResolvedValueOnce({ id: 'row-1', xmlData: original });
        post.mockResolvedValueOnce(gatewayXml(xml61));
        mocks.findSummary.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(null);
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: false, failure: { code: 'TRANSIENT', origin: 'processing' } });
        expect(mocks.updateMany).toHaveBeenCalledTimes(1);
        const pending = mocks.updateMany.mock.calls[0][0].data.xmlData;
        mocks.findDeclaration.mockResolvedValueOnce({ id: 'row-1', xmlData: pending });
        mocks.findSummary.mockResolvedValueOnce(null).mockResolvedValueOnce({ updatedAt: new Date('2026-01-01') });
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: true, outcome: 'already-present' });
        expect(post).toHaveBeenCalledTimes(1);
        expect(JSON.parse(mocks.updateMany.mock.calls[1][0].data.xmlData)).not.toHaveProperty('backgroundSummaryPending');
    });

    it('keeps an excluded GUID or MRN out of the archive, detail queue and archived count', async () => {
        const row = (guid: string, mrn: string) =>
            `<md><guid>${guid}</guid><MRN>${mrn}</MRN><ccd_submitted>20260102T050000</ccd_submitted></md>`;
        post.mockResolvedValueOnce(gatewayXml('<response>'
            + row('excluded-guid', 'MRN-A')
            + row('another-guid', 'EXCLUDED-MRN')
            + row('remaining-guid', 'MRN-C')
            + row('remaining-guid', 'MRN-C')
            + '</response>'));
        mocks.findDeleted.mockImplementation(async (_client, scopedCompany, ids) =>
            scopedCompany === companyId && (ids.customsId === 'excluded-guid' || ids.mrn === 'EXCLUDED-MRN')
                ? { id: 'synthetic-exclusion' } : null);
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toEqual({
            ok: true, guids: ['remaining-guid'],
            counts: { received: 4, added: 1, updated: 0, skippedDeleted: 2 },
        });
        expect(mocks.create).toHaveBeenCalledTimes(1);
        expect(mocks.create.mock.calls[0][0].data.customsId).toBe('remaining-guid');
        expect(mocks.lockChanges).toHaveBeenCalledTimes(3);
        expect(mocks.lockChanges.mock.invocationCallOrder[0]).toBeLessThan(mocks.findDeleted.mock.invocationCallOrder[0]);
        expect(mocks.updateSummary).not.toHaveBeenCalled();
    });

    it('certifies an excluded-only response without recreating any row', async () => {
        post.mockResolvedValueOnce(gatewayXml('<response><md><guid>excluded-guid</guid><ccd_submitted>20260102T050000</ccd_submitted></md></response>'));
        mocks.findDeleted.mockResolvedValue({ id: 'synthetic-exclusion' });
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toEqual({
            ok: true, guids: [], counts: { received: 1, added: 0, updated: 0, skippedDeleted: 1 },
        });
        expect(mocks.create).not.toHaveBeenCalled();
        expect(mocks.update).not.toHaveBeenCalled();
    });

    it('does not process stale detail work when a deletion commits after the request began', async () => {
        mocks.findDeclaration.mockResolvedValue({ id: 'row-1', mrn: 'MRN-A', xmlData: JSON.stringify({ data60_1: {} }) });
        post.mockImplementationOnce(async () => {
            mocks.findDeleted.mockResolvedValue({ id: 'synthetic-exclusion' });
            return gatewayXml('<ccd><ccd_registered>20260102T120000</ccd_registered></ccd>');
        });
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: true, outcome: 'not-found' });
        expect(post).toHaveBeenCalledTimes(1);
        expect(mocks.lockChanges).toHaveBeenCalledTimes(1);
        expect(mocks.updateMany).not.toHaveBeenCalled();
        expect(mocks.updateSummary).not.toHaveBeenCalled();
    });

    it('does not call Customs at all for existing excluded detail work', async () => {
        mocks.findDeclaration.mockResolvedValue({ id: 'row-1', mrn: 'EXCLUDED-MRN', xmlData: null });
        mocks.findDeleted.mockResolvedValue({ id: 'synthetic-exclusion' });
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: true, outcome: 'not-found' });
        expect(mocks.findDeleted).toHaveBeenCalledWith(expect.anything(), companyId, {
            customsId: 'synthetic-guid', mrn: 'EXCLUDED-MRN',
        });
        expect(post).not.toHaveBeenCalled();
    });

    it('defers 429 without emitting the request and does not retry 403', async () => {
        vi.useFakeTimers();
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            post.mockRejectedValueOnce({ response: { status: 403, headers: {} } });
            expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toMatchObject({ ok: false, failure: { code: 'ACCESS_DENIED', status: 403 } });
            post.mockRejectedValueOnce({ response: { status: 429, headers: { 'retry-after': '120' } } });
            expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toMatchObject({ ok: false, failure: { code: 'RATE_LIMIT', status: 429, retryAfter: 120 } });
            expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toMatchObject({ ok: false, failure: { code: 'RATE_LIMIT', retryAfter: 120 } });
            expect(post).toHaveBeenCalledTimes(2);
            expect(log).not.toHaveBeenCalled();
            expect(error).not.toHaveBeenCalled();
            vi.setSystemTime(Date.now() + 121_000);
            post.mockResolvedValueOnce({ status: 204 });
            expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toMatchObject({ ok: true, guids: [] });
        } finally {
            vi.useRealTimers();
            log.mockRestore();
            error.mockRestore();
        }
    });
});


it('online-only authorization denies both list and detail immediately before network transport', async () => {
    const permit = vi.fn().mockResolvedValue(false);
    mocks.findDeclaration.mockResolvedValue({id:'row-1',mrn:'SYNTH-1',xmlData:'{"data60_1":{}}'});
    expect(await loadBackgroundSyncList(companyId, fromDay, toDay, [], permit)).toMatchObject({ok:false,failure:{code:'ONLINE_INACTIVE'}});
    expect(await loadBackgroundSyncDetail(companyId,'synthetic-guid',undefined,permit)).toMatchObject({ok:false,failure:{code:'ONLINE_INACTIVE'}});
    expect(permit).toHaveBeenCalledTimes(2);
    expect(post).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
});
