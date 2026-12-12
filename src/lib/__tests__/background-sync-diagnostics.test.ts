import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomsService } from '../customs-api';
import { safeBackgroundSyncEvidence } from '../background-sync-diagnostics';

const unlisted = 'Указаний ініціатор запиту відсутній в обліковій картці указаного учасника ЗЕД';

describe('customs evidence', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
        [400, 'Unknown MessageBody format', 'REQUEST_FORMAT'],
        [400, 'Тип запиту =UA.SFS.REQ.60.1 не підтримується', 'REQUEST_FORMAT'],
        [400, 'SYNTHETIC-RETURNED-SECRET', 'INVALID_REQUEST'],
        [401, 'SYNTHETIC-RETURNED-SECRET', 'AUTH'],
        [403, 'SYNTHETIC-RETURNED-SECRET', 'ACCESS_DENIED'],
        [502, 'SYNTHETIC-RETURNED-SECRET', 'TRANSIENT'],
    ])('keeps HTTP %s but does not carry the raw body', async (status, data, code) => {
        const post = vi.spyOn(axios, 'post').mockRejectedValueOnce({ response: { status, data } });
        const r = await new CustomsService('SYNTHETIC-TOKEN', '12345678', { background: true })
            .getDeclarationsList(new Date('2026-11-13'), new Date('2026-11-14'));
        expect(r.failure).toMatchObject({ status, origin: 'http', code });
        expect(safeBackgroundSyncEvidence(r.failure)).toEqual({ origin: 'http', httpStatus: status });
        expect(JSON.stringify(r)).not.toContain(data);
        expect(JSON.stringify(r)).not.toContain('SYNTHETIC-TOKEN');
        expect(post).toHaveBeenCalledTimes(1);
    });

    it.each([
        [400, unlisted, 'INITIATOR_NOT_REGISTERED'],
        [400, JSON.stringify({ ErrorMessage: unlisted, trace: 'SYNTHETIC-RAW-DATA' }), 'INITIATOR_NOT_REGISTERED'],
        [400, { error: '  ' + unlisted + '. ' }, 'INITIATOR_NOT_REGISTERED'],
        [400, { messageBody: 'SYNTHETIC-RAW-DATA', error: unlisted }, 'INVALID_REQUEST'],
        [400, { error: { message: unlisted } }, 'INVALID_REQUEST'],
        [400, unlisted + ' extra', 'INVALID_REQUEST'],
        [403, unlisted, 'ACCESS_DENIED'],
    ])('matches only the verified Customs denial for HTTP %s', async (status, data, code) => {
        const post = vi.spyOn(axios, 'post').mockRejectedValueOnce({ response: { status, data } });
        const r = await new CustomsService('SYNTHETIC-TOKEN', '12345678', { background: true })
            .getDeclarationsList(new Date('2026-10-23'), new Date('2026-10-29'));
        expect(r.failure).toMatchObject({ status, origin: 'http', code });
        expect(JSON.stringify(r)).not.toContain(unlisted);
        expect(JSON.stringify(r)).not.toContain('SYNTHETIC-RAW-DATA');
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('distinguishes internal wait and allows only fixed stage and HTTP evidence', () => {
        expect(safeBackgroundSyncEvidence({ origin: 'scheduled-limit', status: 429 }))
            .toEqual({ origin: 'scheduled-limit', httpStatus: null });
        expect(safeBackgroundSyncEvidence({ origin: 'http', status: 10000 }))
            .toEqual({ origin: 'http', httpStatus: null });
        expect(safeBackgroundSyncEvidence({ origin: 'SYNTHETIC-RETURNED-SECRET', status: 403 }))
            .toEqual({ origin: null, httpStatus: null });
    });
});
