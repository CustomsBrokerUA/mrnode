import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

async function runBackupBrowser(port: number, temp: string, handle: (request: Request) => Promise<Response>, script: string) {
    const playwright = process.env.MRNODE_PLAYWRIGHT_MODULE;
    if (!playwright) throw new Error('Playwright path is required for the browser/PostgreSQL rehearsal');
    const { createServer } = await import('vite');
    const origin = `http://127.0.0.1:${port}`;
    const server = await createServer({ esbuild: { jsx: "automatic" }, server: { host: '127.0.0.1', port, strictPort: true }, plugins: [{
        name: 'isolated-fixture-backup-transport',
        configureServer(app) {
            app.middlewares.use('/__fixture/backup-download', async (req, res) => {
                try {
                    const headers = new Headers();
                    for (const key of ['origin', 'content-type', 'content-length']) {
                        const value = req.headers[key];
                        if (typeof value === 'string') headers.set(key, value);
                    }
                    const method = req.method ?? 'GET';
                    const input = method === 'POST' ? { body: Readable.toWeb(req), duplex: 'half' as const } : {};
                    const result = await handle(new Request(origin + '/__fixture/backup-download', { method, headers, ...input } as RequestInit));
                    res.statusCode = result.status;
                    result.headers.forEach((value, key) => res.setHeader(key, value));
                    if (result.body) await pipeline(Readable.fromWeb(result.body as Parameters<typeof Readable.fromWeb>[0]), res);
                    else res.end();
                } catch {
                    if (!res.headersSent) res.writeHead(503, { 'Cache-Control': 'no-store' });
                    res.end();
                }
            });
        },
    }] });
    const path = join(temp, 'browser-download.mrnode');
    try {
        await server.listen();
        await new Promise<void>((resolve, reject) => {
            const child = spawn(process.execPath, ['test-support/backup-browser/' + script, origin, path], {
                env: { ...process.env, MRNODE_PLAYWRIGHT_MODULE: playwright },
                stdio: ['ignore', 'inherit', 'inherit'], timeout: 40_000,
            });
            child.once('error', reject);
            child.once('close', code => code === 0 ? resolve() : reject(new Error(`Backup browser failed: ${code}`)));
        });
        return await readFile(path);
    } finally { await server.close(); }
}

export function downloadFromBackupScreen(port: number, temp: string, handle: (request: Request) => Promise<Response>) {
    return runBackupBrowser(port, temp, handle, 'postgres-download.mjs');
}

export function recoverFromBackupScreen(port: number, temp: string, handle: (request: Request) => Promise<Response>) {
    return runBackupBrowser(port, temp, handle, 'postgres-admin-flow.mjs');
}
