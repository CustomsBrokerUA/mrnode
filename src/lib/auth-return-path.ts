// Auth.js may attach its configured origin. Use the result only to distinguish
// the expected return path from an error; never redirect to the returned URL.
export function isExpectedAuthReturn(destination: unknown, path: string): boolean {
    if (typeof destination !== "string") return false;
    try {
        const url = new URL(destination, "https://mrnode.invalid");
        return url.pathname === path && url.search === "" && url.hash === "";
    } catch {
        return false;
    }
}
