import { declarationEventTimes, type ProtocolStamp } from './customs-event-times';
import { mapXmlToDeclaration } from './xml-mapper';

/** Store the Kyiv digits without shifting them; SQL uses the calendar date directly. */
export function customsCompletionFromProtocol(protocol: readonly ProtocolStamp[]): Date | null {
    const event = declarationEventTimes(protocol).cleared;
    if (!event) return null;
    // declarationEventTimes already validated the exact date and all clock digits.
    const [day, time] = event.split(' ');
    const [dd, mm, yyyy] = day.split('.');
    return new Date(`${yyyy}-${mm}-${dd}T${time}Z`);
}

/** Use the same mapping as declaration details: only a genuine completion event's pr_date. */
export function customsCompletionFromStoredDetail(raw: string | null): Date | null {
    return inspectStoredCompletion(raw).completedAt;
}

export function inspectStoredCompletion(raw: string | null):
    { state: 'confirmed'; completedAt: Date } | { state: 'no-detail' | 'unreadable' | 'no-confirmed-event'; completedAt: null } {
    const trimmed = raw?.trim();
    if (!trimmed) return { state: 'no-detail', completedAt: null };
    try {
        const detail: unknown = trimmed.startsWith('<') ? trimmed : JSON.parse(trimmed)?.data61_1;
        if (detail === undefined || detail === null || detail === '') return { state: 'no-detail', completedAt: null };
        if (typeof detail !== 'string' || !detail.trimStart().startsWith('<')) {
            return { state: 'unreadable', completedAt: null };
        }
        const mapped = mapXmlToDeclaration(detail, { quiet: true });
        if (!mapped) return { state: 'unreadable', completedAt: null };
        const completedAt = customsCompletionFromProtocol(mapped.protocol);
        return completedAt ? { state: 'confirmed', completedAt } : { state: 'no-confirmed-event', completedAt: null };
    } catch {
        return { state: 'unreadable', completedAt: null };
    }
}
