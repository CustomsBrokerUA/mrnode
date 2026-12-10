// Customs sends a Kyiv wall-clock time, without an offset. The existing
// summary caches those clock digits in the UTC slots of a JS Date.
export function customsWallClockCache(value: string | undefined): Date | null {
    const match = value?.trim().match(/^(\d{4})(\d{2})(\d{2})T([01]\d|2[0-3])([0-5]\d)([0-5]\d)$/);
    if (!match) return null;
    const [, year, month, day, hour, minute, second] = match;
    const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
    const cached = new Date(`${iso}Z`);
    return Number.isFinite(cached.getTime()) && cached.toISOString().startsWith(iso) ? cached : null;
}

export type ProtocolStamp = { actionName: string; date: string };

export function declarationEventTimes(protocol: readonly ProtocolStamp[]) {
    let registered: { order: number; label: string } | undefined;
    let cleared: { order: number; label: string } | undefined;
    for (const event of protocol) {
        const action = event.actionName.trim().replace(/\s+/gu, ' ').toLocaleLowerCase('uk-UA');
        if (action !== 'реєстрація митної декларації' && action !== 'завершення митного оформлення') continue;
        // mapXmlToDeclaration formats pr_date as DD.MM.YYYY HH:MM:SS.
        // Never substitute pr_srv_date, status codes, or a generic date field.
        const parts = event.date.match(/^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2}):(\d{2})$/);
        if (!parts) continue;
        const [, d, m, y, h, min, s] = parts;
        const clock = customsWallClockCache(`${y}${m}${d}T${h}${min}${s}`);
        if (!clock) continue;
        const candidate = { order: clock.getTime(), label: event.date };
        if (action === 'реєстрація митної декларації' && (!registered || candidate.order < registered.order)) registered = candidate;
        if (action === 'завершення митного оформлення' && (!cleared || candidate.order > cleared.order)) cleared = candidate;
    }
    return { registered: registered?.label ?? null, cleared: cleared?.label ?? null };
}
