import { describe, expect, it } from 'vitest';
import { getCustomsValueUsdPerKg } from '../customs-value-usd-kg';

describe('customs value in USD per net kg', () => {
    it('divides the selected item value in UAH by the UAH per USD rate and its net kg', () => {
        expect(getCustomsValueUsdPerKg(40_000, 40, 250)).toBe(4);
        expect(getCustomsValueUsdPerKg(3_600, 40, 2.5)).toBe(36);
    });

    it('retains precision, so the view can round only its rendered value', () => {
        expect(getCustomsValueUsdPerKg(10, 3, 2)).toBeCloseTo(1.6666666666667, 12);
        expect(getCustomsValueUsdPerKg(10, 3, 2)?.toFixed(4)).toBe('1.6667');
    });

    it.each([null, undefined, 0, -1, NaN, Infinity])('reports unavailable with invalid or absent values (%s)', (input) => {
        expect(getCustomsValueUsdPerKg(input, 40, 25)).toBeNull();
        expect(getCustomsValueUsdPerKg(40_000, input, 25)).toBeNull();
        expect(getCustomsValueUsdPerKg(40_000, 40, input)).toBeNull();
    });

    it('reports unavailable if the arithmetic overflows', () => {
        expect(getCustomsValueUsdPerKg(Number.MAX_VALUE, 0.1, 1)).toBeNull();
    });
});
