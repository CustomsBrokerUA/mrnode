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
    const trimmed = raw?.trim();
    if (!trimmed) return null;
    try {
        const detail: unknown = trimmed.startsWith('<') ? trimmed : JSON.parse(trimmed)?.data61_1;
        if (typeof detail !== 'string' || !detail.trimStart().startsWith('<')) return null;
        const mapped = mapXmlToDeclaration(detail);
        return mapped ? customsCompletionFromProtocol(mapped.protocol) : null;
    } catch {
        return null;
    }
}
