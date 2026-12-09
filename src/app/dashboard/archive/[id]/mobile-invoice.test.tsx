import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileInvoice } from './mobile-invoice';
import type { MappedInvoicePosition } from '@/lib/xml-mapper';
import { lockDialogBackground } from '@/lib/dialog-scroll-lock';

const fixture: MappedInvoicePosition = {
    pos: '1', name: 'Пакувальний матеріал', article: 'ART-007', packaging: 'Рулон',
    price: 12, sumCur: 24, sumUah: 960, weightGross: 3.2, weightNet: 3,
    trademark: 'Марка', producerName: 'Виробник', producerCountry: 'PL',
    qty: 2, unit: 'шт', qty2: 4, unit2: 'л',
    details: [{ code: 'COLOR', value: 'Синій' }],
    prevDeclarations: [{ mrn: 'TEST-PREV', goodsNum: '7', pos: '1', weightGross: 3.2, weightNet: 3, qty: 2, unit: 'шт' }],
};

describe('mobile invoice', () => {
    const proto = HTMLDialogElement.prototype;
    const saved = Object.getOwnPropertyDescriptors(proto);
    beforeEach(() => {
        for (const [key, value] of Object.entries({ showModal: true, close: false })) {
            Object.defineProperty(proto, key, { configurable: true, value(this: HTMLDialogElement) { this.open = value; } });
        }
    });
    afterEach(() => {
        for (const name of ['showModal', 'close']) {
            if (saved[name]) Object.defineProperty(proto, name, saved[name]);
            else Reflect.deleteProperty(proto, name);
        }
    });

    it('retains invoice and previous declaration fields without nested tables; locks the actual main', () => {
        const onClose = vi.fn();
        const { unmount } = render(<main style={{ overflow: 'auto' }}><MobileInvoice number={2} positions={[fixture]} onClose={onClose} /></main>);
        const modal = screen.getByRole('dialog', { name: 'Електронний інвойс · товар №2' });
        for (const value of ['Рулон', 'Синій', 'TEST-PREV', 'Виробник', 'Кількість 2', 'Сума (грн)']) {
            expect(within(modal).getAllByText(value).length).toBeGreaterThan(0);
        }
        expect(within(modal).queryByRole('table')).not.toBeInTheDocument();
        expect(document.querySelector('main')?.style.overflow).toBe('hidden');
        const release = lockDialogBackground();
        fireEvent(modal, new Event('cancel', { cancelable: true }));
        expect(onClose).toHaveBeenCalledOnce();
        unmount();
        expect(document.body.style.overflow).toBe('hidden');
        act(() => release());
        expect(document.body.style.overflow).toBe('');
    });
});
