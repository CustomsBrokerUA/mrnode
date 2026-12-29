import { describe, expect, it } from 'vitest';
import { overviewBarGeometry, overviewChartScale } from './overview-chart-scale';

describe('overview rendering-only scale', () => {
    it.each([0,1,3,11,24,98,12345,1000000])('shows five whole, equal count ticks and headroom at %s', value => {
        const scale = overviewChartScale([0,value], 'count');
        expect(scale.axis).toHaveLength(5);
        expect(scale.axis.every(Number.isInteger)).toBe(true);
        expect(scale.axis[4]).toBe(0);
        expect(scale.maximum).toBeGreaterThan(value);
        const increments=scale.axis.slice(1).map((v,i)=>scale.axis[i]-v);
        expect(increments.every(n=>n===increments[0]&&n>0)).toBe(true);
        const point=overviewBarGeometry(value,scale.maximum,scale.withNegative);
        expect(point.ratio).toBeCloseTo(value/scale.maximum*100);
        expect(point.bottom).toBe(0);
    });

    it('keeps a visible baseline and equal symmetric ticks for negative financial values', () => {
        const scale=overviewChartScale([-250,120,0],'payments');
        expect(scale.withNegative).toBe(true);
        expect(scale.axis[2]).toBe(0);
        expect(scale.axis[4]).toBe(-scale.axis[0]);
        expect(scale.axis[3]).toBe(-scale.axis[1]);
        const negative=overviewBarGeometry(-250,scale.maximum,true);
        const positive=overviewBarGeometry(120,scale.maximum,true);
        const zero=overviewBarGeometry(0,scale.maximum,true);
        expect(negative.bottom+negative.ratio).toBeCloseTo(50);
        expect(positive.bottom).toBe(50);
        expect(zero.ratio).toBe(0);
        expect(zero.baseline).toBe(50);
    });

    it('keeps different positive tick amounts at low currency values', () => {
        const scale=overviewChartScale([.01,.12,0],'customs');
        expect(scale.maximum).toBeGreaterThanOrEqual(.12);
        expect(new Set(scale.axis.map(x=>x.toFixed(2))).size).toBe(5);
    });
});
