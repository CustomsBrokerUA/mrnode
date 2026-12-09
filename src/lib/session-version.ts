/** Existing signed sessions predate the version field and start at version zero. */
export function sessionVersionMatches(current: number, signed: unknown): boolean {
    return Number.isSafeInteger(current) && current >= 0 &&
        (signed === undefined ? current === 0 : signed === current);
}
