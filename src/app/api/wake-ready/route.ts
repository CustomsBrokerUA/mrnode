export const dynamic = 'force-dynamic';

// The fixed marker proves that the web process is serving requests; no database,
// account, secret, or runtime connection details are accessed here.
export function GET() {
    return Response.json({ marker: 'mrnode-ready-v1', enabled: process.env.MRNODE_WAKE_SCREEN_ENABLED === '1' }, {
        headers: { 'Cache-Control': 'no-store' },
    });
}
