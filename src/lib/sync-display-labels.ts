/** Present the existing history values without changing persisted request types. */
export function formatSyncHistoryLabel(label: string): string {
    switch (label) {
        case 'Запит 60.1 (Витяг)':
            return 'Завантаження списку декларацій';
        case 'Запит 61.1 (Оновлення)':
            return 'Завантаження деталей декларацій';
        case 'Завантаження всього періоду (60.1)':
            return 'Список декларацій за весь період';
        case 'Завантаження всього періоду (61.1)':
            return 'Деталі декларацій за весь період';
        default:
            return label;
    }
}

/** Do not show the internal task identifier to regular users. */
export function formatQuickSyncMessage(message: string): string {
    const detailsTask = / \(запущено завдання 61\.1: [^)]+\)$/;
    if (!detailsTask.test(message)) return message;
    return message
        .replace(/^Синхронізація завершена\./, 'Список декларацій оновлено.')
        .replace(detailsTask, ' Деталі декларацій завантажуються у фоні.');
}
