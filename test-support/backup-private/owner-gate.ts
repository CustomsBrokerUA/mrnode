import { createHash, timingSafeEqual } from 'node:crypto';

const NO_CACHE = {
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
} as const;

const WINDOW = 48 * 60 * 60 * 1000;
const launchKey = /^[A-Za-z0-9_-]{43}$/;
const control = /^[\x20-\x7e]+$/;

function reject(status: number, extra?: Record<string, string>): Response {
    return new Response(null, { status, headers: { ...NO_CACHE, ...extra } });
}

function originOf(value: string | undefined): string {
    if (!value) throw new Error('Missing isolated preview origin');
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.origin !== value) throw new Error('Set the exact isolated HTTPS origin');
    return url.origin;
}

export type BackupPreviewConfig = {
    origin?: string;
    token?: string;
    expires?: string;
};

export function makeBackupPreviewGate(
    config: BackupPreviewConfig,
    serve: (request: Request) => Promise<Response>,
    now = Date.now,
) {
    const origin = originOf(config.origin);
    const token = config.token;
    if (!token || !launchKey.test(token) || new Set(token).size < 18) throw new Error('Set a randomly generated preview token');
    const epoch = Date.parse(config.expires ?? '');
    if (!Number.isFinite(epoch) || epoch <= now() || epoch - now() > WINDOW) throw new Error('Set a preview expiry within 48 hours');
    const expected = createHash('sha256').update('owner:' + token).digest();

    return async (req: Request): Promise<Response> => {
        const url = new URL(req.url);
        if (url.origin !== origin || url.username || url.password) return reject(404);
        if (now() >= epoch) return reject(410);
        // Railway needs an unauthenticated readiness signal; never return app data here.
        if (url.pathname === '/__ready' && req.method === 'GET') return reject(204);
        const authorization = req.headers.get('authorization') ?? '';
        const encoded = /^Basic ([A-Za-z0-9+/]{4,128}={0,2})$/i.exec(authorization)?.[1];
        const candidate = encoded ? Buffer.from(encoded, 'base64').toString('utf8') : '';
        if (!control.test(candidate) ||
            !timingSafeEqual(expected, createHash('sha256').update(candidate).digest())) {
            return reject(401, { 'WWW-Authenticate': 'Basic realm="MRNode isolated preview", charset="UTF-8"' });
        }
        if (!['GET','HEAD','POST'].includes(req.method)) return reject(405, { Allow: 'GET, HEAD, POST' });
        if (req.method === 'POST' && req.headers.get('origin') !== origin) return reject(403);
        const headers = new Headers(req.headers);
        headers.delete('authorization');
        try {
            const result = await serve(new Request(req, { headers }));
            const outbound = new Headers(result.headers);
            for (const [name, value] of Object.entries(NO_CACHE)) outbound.set(name, value);
            outbound.delete('Access-Control-Allow-Origin');
            outbound.delete('Access-Control-Allow-Credentials');
            return new Response(result.body, { status: result.status, headers: outbound });
        } catch { return reject(503); }
    };
}
