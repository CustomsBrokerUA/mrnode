import { describe, expect, it } from 'vitest';
import { resolveSettingsCompany } from './settings-company-scope';

const a = { id: 'fixture-a' };
const b = { id: 'fixture-b' };

describe('settings company scope', () => {
    it('waits when there are several companies', () => {
        expect(resolveSettingsCompany([a, b], undefined)).toBeUndefined();
    });

    it('automatically opens the sole company and tolerates an empty list', () => {
        expect(resolveSettingsCompany([b], undefined)).toBe(b);
        expect(resolveSettingsCompany([], undefined)).toBeUndefined();
    });

    it('honors a permitted explicit company', () => {
        expect(resolveSettingsCompany([a, b], b.id)).toBe(b);
    });

    it.each([['revoked'], [''], [[a.id, b.id]]])('does not fall back on an invalid or revoked selection: %s', requested => {
        expect(resolveSettingsCompany([b], requested)).toBeUndefined();
    });
});
