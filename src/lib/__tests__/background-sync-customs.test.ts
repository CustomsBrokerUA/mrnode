// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdmZip from 'adm-zip';
import axios from 'axios';

const mocks = vi.hoisted(() => ({
    findCompany: vi.fn(), findDeclaration: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
    updateSummary: vi.fn(), findSummary: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('axios', () => ({ default: { post: vi.fn() } }));
vi.mock('@/lib/db', () => {
    const declaration = { findFirst: mocks.findDeclaration, create: mocks.create, update: mocks.update, updateMany: mocks.updateMany };
    return {
        db: {
            company: { findUnique: mocks.findCompany }, declaration, declarationSummary: { findUnique: mocks.findSummary },
            $transaction: (execute: (tx: { declaration: typeof declaration }) => unknown) => execute({ declaration }),
        },
    };
});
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
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.findSummary.mockResolvedValueOnce(null).mockResolvedValue({ updatedAt: new Date('2026-01-01') });
});

describe('Customs adapter (fake gateway and database)', () => {
    it('distinguishes 204 from invalid data and uses exact Kyiv civil dates', async () => {
        post.mockResolvedValueOnce({ status: 204, data: '' });
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toEqual({ ok: true, guids: [] });
        expect(post.mock.calls[0][1]).toMatchObject({
            MessageBody: expect.stringContaining('<date_begin>20260102T000000</date_begin><date_end>20260107T235959</date_end>'),
        });
        post.mockResolvedValueOnce(gatewayXml('<response><error>synthetic error</error></response>'));
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toEqual({ ok: false, failure: { code: 'INVALID_RESPONSE' } });
        expect(mocks.create).not.toHaveBeenCalled();
    });

    it('preserves 61.1 in a rechecked list and keeps writes scoped', async () => {
        const xml61 = '<ccd><ccd_registered>20260102T120000</ccd_registered></ccd>';
        mocks.findDeclaration.mockResolvedValue({ id: 'row-1', xmlData: JSON.stringify({ data61_1: xml61 }), summary: {id:'s1'} });
        post.mockResolvedValueOnce(gatewayXml('<response><md><guid>synthetic-guid</guid><MRN>SYNTH-1</MRN><ccd_registered>20260102T120000</ccd_registered><ccd_status>R</ccd_status></md></response>'));
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toEqual({ ok: true, guids: [] });
        expect(mocks.findDeclaration.mock.calls[0][0].where).toMatchObject({ companyId });
        const updated = mocks.update.mock.calls[0][0].data;
        expect(updated).toMatchObject({ customsId: 'synthetic-guid', mrn: 'SYNTH-1', status: 'CLEARED', date: new Date('2026-01-02') });
        expect(JSON.parse(updated.xmlData)).toMatchObject({ data61_1: xml61, data60_1: { guid: 'synthetic-guid' } });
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
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: false, failure: { code: 'INVALID_RESPONSE' } });
        expect(mocks.updateMany).not.toHaveBeenCalled();
        post.mockResolvedValueOnce(gatewayXml(xml61));
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: true, outcome: 'stored' });
        const change = mocks.updateMany.mock.calls[0][0];
        expect(change.where).toMatchObject({ companyId, customsId: 'synthetic-guid', xmlData: original });
        expect(JSON.parse(change.data.xmlData)).toEqual({ data60_1, data61_1: xml61, backgroundSummaryPending: true });
        expect(JSON.parse(mocks.updateMany.mock.calls[1][0].data.xmlData)).toEqual({ data60_1, data61_1: xml61 });
        expect(mocks.updateSummary).toHaveBeenCalledWith('row-1', change.data.xmlData);
    });

    it('does not certify an out-of-window date', async () => {
        post.mockResolvedValueOnce(gatewayXml('<response><md><guid>synthetic-guid</guid><ccd_registered>20260101T000000</ccd_registered></md></response>'));
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toEqual({ ok: false, failure: { code: 'INVALID_RESPONSE' } });
        expect(mocks.create).not.toHaveBeenCalled();
        expect(mocks.update).not.toHaveBeenCalled();
    });

    it('keeps existing date and status when absent from the customs list', async () => {
        mocks.findDeclaration.mockResolvedValue({ id: 'row-1', date: new Date(fromDay), xmlData: null, summary: null });
        post.mockResolvedValueOnce(gatewayXml('<response><md><guid>synthetic-guid</guid></md></response>'));
        expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toEqual({ ok: true, guids: ['synthetic-guid'] });
        expect(mocks.update.mock.calls[0][0].data).toMatchObject({ date: undefined, status: undefined });
    });

    it('retries internal projection without refetching successful customs data', async () => {
        const original = JSON.stringify({ data60_1: { guid: 'synthetic-guid' } });
        const xml61 = '<ccd><ccd_registered>20260102T120000</ccd_registered></ccd>';
        mocks.findDeclaration.mockResolvedValueOnce({ id: 'row-1', xmlData: original });
        post.mockResolvedValueOnce(gatewayXml(xml61));
        mocks.findSummary.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(null);
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: false, failure: { code: 'TRANSIENT' } });
        expect(mocks.updateMany).toHaveBeenCalledTimes(1);
        const pending = mocks.updateMany.mock.calls[0][0].data.xmlData;
        mocks.findDeclaration.mockResolvedValueOnce({ id: 'row-1', xmlData: pending });
        mocks.findSummary.mockResolvedValueOnce(null).mockResolvedValueOnce({ updatedAt: new Date('2026-01-01') });
        expect(await loadBackgroundSyncDetail(companyId, 'synthetic-guid')).toEqual({ ok: true, outcome: 'already-present' });
        expect(post).toHaveBeenCalledTimes(1);
        expect(JSON.parse(mocks.updateMany.mock.calls[1][0].data.xmlData)).not.toHaveProperty('backgroundSummaryPending');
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
            expect(await loadBackgroundSyncList(companyId, fromDay, toDay)).toEqual({ ok: true, guids: [] });
        } finally {
            vi.useRealTimers();
            log.mockRestore();
            error.mockRestore();
        }
    });
});
