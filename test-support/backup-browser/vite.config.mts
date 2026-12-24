import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const authority = '127.0.0.1:4174';
const uri = '/__mrnode_fixture/backup-download';
export default defineConfig({
    resolve: { alias: { 'server-only': fileURLToPath(new URL('../server-only.ts', import.meta.url)) } },
    server: { host: '127.0.0.1', port: 4174, strictPort: true },
    plugins: [{
        name: 'mrnode-backup-browser-fixture',
        configureServer(server) {
            if (process.env.MRNODE_BACKUP_BROWSER_FIXTURE !== '1' || server.config.server.host !== '127.0.0.1') {
                throw new Error('Start this synthetic test only with its explicit loopback opt-in.');
            }
            server.middlewares.use((req, res, next) => {
                if (req.url !== uri) return next();
                void (async () => {
                    res.setHeader('Cache-Control', 'no-store');
                    if (req.method !== 'POST' || req.headers.host !== authority || req.headers.origin !== 'http://' + authority ||
                        req.headers['sec-fetch-site'] !== 'same-origin' || req.headers['content-type'] !== 'application/json') {
                        res.writeHead(403).end();
                        return;
                    }
                    const parts: Buffer[] = [];
                    let received = 0;
                    for await (const chunk of req) {
                        const part = Buffer.from(chunk);
                        received += part.length;
                        if (received > 2048) { res.writeHead(413).end(); return; }
                        parts.push(part);
                    }
                    const { runFixtureDownload } = await server.ssrLoadModule('/test-support/backup-browser/download-server.ts');
                    const result = await runFixtureDownload(Buffer.concat(parts).toString('utf8')) as Response;
                    const body = Buffer.from(await result.arrayBuffer());
                    result.headers.forEach((value, key) => res.setHeader(key, value));
                    res.writeHead(result.status).end(body);
                })().catch(() => {
                    if (!res.headersSent) res.writeHead(500);
                    res.end();
                });
            });
        },
    }],
});
