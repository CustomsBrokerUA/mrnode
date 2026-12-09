import React, { createRef } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ResponsivePilotView, { pilotArchiveRow } from './responsive-pilot-view';
import type { DeclarationWithRawData } from '../../types';

const doc: DeclarationWithRawData = {
    id: 'fixture-doc', mrn: '26UA-TEST-001', customsId: 'CUSTOMS-ID', status: 'R',
    companyId: 'company-a', date: new Date('2026-12-01T10:00:00Z'), updatedAt: new Date(),
    rawData: null,
    summary: {
        id: 's1', currency: null, customsValue: null, totalItems: 3, customsOffice: 'Приклад',
        declarantName: null, senderName: 'Відправник демо', recipientName: 'Отримувач демо',
        declarationType: 'ІМ 40 АА', contractHolder: null, registeredDate: new Date('2026-11-30T00:00:00Z'),
        invoiceValue: 0, invoiceCurrency: 'USD', invoiceValueUah: null, exchangeRate: null,
        transportDetails: 'NOT-BOX-18',
    },
};
function setup(viewMode: 'table' | 'cards' | 'compact' = 'table') {
    const handler = { selectAll: vi.fn(), selectOne: vi.fn(), onSort: vi.fn(), onDelete: vi.fn() };
    render(<ResponsivePilotView viewMode={viewMode} docs={[doc]} groups={null}
        allSelected={false} selectAllRef={createRef()} selectedIds={new Set()}
        sortColumn={null} sortDirection="desc" isDeleting={false} {...handler} />);
    return handler;
}

describe('responsive archive pilot', () => {
    it('uses the existing summary, including zero, without presenting ambiguous vehicle data as graph 18', () => {
        const row = pilotArchiveRow(doc);
        expect(row).toMatchObject({ md: '26UA-TEST-001', sender: 'Відправник демо',
            recipient: 'Отримувач демо', invoice: '0 USD', goods: 3 });
        expect(row.registered).toMatch(/^30/);
        expect(JSON.stringify(row)).not.toContain('NOT-BOX-18');
    });
    it('reads cached Customs clock digits without adding the Kyiv offset in winter or summer', () => {
        for (const month of ['12', '07']) {
            const row = pilotArchiveRow({ ...doc, summary: { ...doc.summary!, registeredDate: new Date(`2026-${month}-09T10:25:57Z`) } });
            expect(row.registered).toContain('10:25:57');
            expect(row.registered).not.toMatch(/12:25:57|13:25:57/);
        }
        const raw = pilotArchiveRow({ ...doc, summary: null, rawData: { ccd_registered: '20261209T102557' } });
        expect(raw.registered).toContain('10:25:57');
        expect(pilotArchiveRow({ ...doc, summary: null }).registered).not.toContain(':');
    });
    it('renders the direct detail link, explicit participants and actions, with no preview or status UI', () => {
        const handler = setup();
        const table = within(screen.getByRole('table'));
        expect(table.getByRole('link', { name: 'Деталі' })).toHaveAttribute('href', '/dashboard/archive/fixture-doc');
        expect(table.getByText('Відправник демо')).toBeInTheDocument();
        expect(table.getByText('Отримувач демо')).toBeInTheDocument();
        expect(table.queryByText(/Перегляд|Статус|Оформлено|В роботі/)).not.toBeInTheDocument();
        fireEvent.click(table.getByRole('checkbox', { name: 'Вибрати 26UA-TEST-001' }));
        expect(handler.selectOne).toHaveBeenCalledWith('fixture-doc', true);
        fireEvent.click(table.getByRole('button', { name: 'Видалити 26UA-TEST-001' }));
        expect(handler.onDelete).toHaveBeenCalledWith('fixture-doc', '26UA-TEST-001');
        fireEvent.click(screen.getByRole('checkbox', { name: 'Вибрати всі на сторінці' }));
        expect(handler.selectAll).toHaveBeenCalledWith(true);
        fireEvent.change(screen.getByRole('combobox', { name: 'Поле сортування' }), { target: { value: 'consignee' } });
        expect(handler.onSort).toHaveBeenCalledWith('consignee');
    });
    it.each(['cards', 'compact'] as const)('preserves direct navigation and selection in %s', mode => {
        setup(mode);
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Деталі' })).toHaveAttribute('href', '/dashboard/archive/fixture-doc');
        expect(screen.getByRole('checkbox', { name: 'Вибрати 26UA-TEST-001' })).toBeInTheDocument();
    });
});
