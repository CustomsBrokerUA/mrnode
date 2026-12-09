import { describe, expect, it } from 'vitest';
import { formatQuickSyncMessage, formatSyncHistoryLabel } from '../sync-display-labels';

describe('plain-language synchronization labels', () => {
    it.each([
        ['Запит 60.1 (Витяг)', 'Завантаження списку декларацій'],
        ['Запит 61.1 (Оновлення)', 'Завантаження деталей декларацій'],
        ['Завантаження всього періоду (60.1)', 'Список декларацій за весь період'],
        ['Завантаження всього періоду (61.1)', 'Деталі декларацій за весь період'],
        ['Невідомий тип', 'Невідомий тип'],
    ])('displays %s as a label, without touching history storage', (input, expected) => {
        expect(formatSyncHistoryLabel(input)).toBe(expected);
    });

    it('leaves the number of new declarations intact and hides the technical task code', () => {
        expect(formatQuickSyncMessage('Синхронізація завершена. Нових декларацій: 2. (запущено завдання 61.1: test-job)'))
            .toBe('Список декларацій оновлено. Нових декларацій: 2. Деталі декларацій завантажуються у фоні.');
        expect(formatQuickSyncMessage('Дані вже синхронізовані.')).toBe('Дані вже синхронізовані.');
    });
});
