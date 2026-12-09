import { describe, expect, it } from 'vitest';
import { buildOverview, isOverviewRange, overviewRange, type OverviewSnapshot } from '../pilot-overview-model';
import { readOverviewPayments } from '../pilot-overview-payments';

const full:OverviewSnapshot = {
    today:'2026-12-08',firstDay:'2023-01-01',lastCheckedAt:null,
    verified:['2026-12-02','2026-12-03'],
    days:[
        {day:'2023-01-01',count:2,imports:1,exports:1,customs:100,invoice:75,customsKnown:2},
        {day:'2026-12-02',count:1,imports:1,exports:0,customs:50,invoice:37,customsKnown:1},
    ],
};
describe('pilot overview and payment rows',()=>{
    it('uses the whole saved history by month and leaves the current month partial',()=>{
        const v=buildOverview(full,'all');
        expect(v.points).toHaveLength(48);
        expect(v.points[0]).toMatchObject({from:'2023-01-01',to:'2023-01-31',count:2});
        expect(v.points.at(-1)).toMatchObject({from:'2026-12-01',to:'2026-12-08',checkedDays:2,partial:true});
        expect(v.totals).toMatchObject({count:3,imports:2,exports:1,customs:150,invoice:112});
    });
    it('separates a checked zero from an unchecked date',()=>{
        const v=buildOverview(full,'7d');
        expect(v.points).toHaveLength(7);
        expect(v.points[1]).toMatchObject({from:'2026-12-03',count:0,checkedDays:1,totalDays:1});
        expect(v.points[2]).toMatchObject({from:'2026-12-04',count:0,checkedDays:0,totalDays:1});
        expect(overviewRange('30d',full.today,full.firstDay).from).toBe('2026-11-09');
    });
    it('rejects invented dates, reversed windows and future scopes',()=>{
        expect(isOverviewRange({from:'2026-02-30',to:'2026-03-01'},full.today)).toBe(false);
        expect(isOverviewRange({from:'2026-12-08',to:'2026-12-09'},full.today)).toBe(false);
        expect(isOverviewRange({from:'2026-12-08',to:'2026-12-02'},full.today)).toBe(false);
        expect(isOverviewRange({from:'2026-12-02',to:'2026-12-08'},full.today)).toBe(true);
    });
    const p=(code:string,method:string,sum:string,extra='')=>
        `<ccd_payments><ccd_pay_code>${code}</ccd_pay_code><ccd_pay_sp>${method}</ccd_pay_sp><ccd_pay_sum>${sum}</ccd_pay_sum>${extra}</ccd_payments>`;
    it('counts declaration-level method 01 once, preserves leading zero and negative corrections',()=>{
        const xml='<ccd><ccd_status>R</ccd_status>'+p('28','01','10,20')+p('028','01','-1.05')+p('020','06','999')+p('020','01','7.00')+
            '<ccd_goods>'+p('028','01','500')+'</ccd_goods></ccd>';
        expect(readOverviewPayments(JSON.stringify({data60_1:{},data61_1:xml}))).toEqual({values:{'028':915,'020':700},incomplete:false});
    });
    it('does not confuse missing details with a valid declaration without payments',()=>{
        expect(readOverviewPayments(JSON.stringify({data60_1:{MRN:'test'}}))).toBeNull();
        expect(readOverviewPayments('<ccd><ccd_status>R')).toBeNull();
        expect(readOverviewPayments('<ccd><ccd_status>R</ccd_status></ccd>')).toEqual({values:{},incomplete:false});
        expect(readOverviewPayments('<ccd><ccd_status>R</ccd_status>'+p('028','01','---')+p('028','01','7','<ccd_pay_cur>USD</ccd_pay_cur>')+'</ccd>'))
            .toEqual({values:{},incomplete:true});
    });
});
