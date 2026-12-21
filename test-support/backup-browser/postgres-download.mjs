import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const [origin, path] = process.argv.slice(2);
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const { chromium } = await import(pathToFileURL(process.env.MRNODE_PLAYWRIGHT_MODULE).href);
const browser = await chromium.launch({ executablePath: process.env.MRNODE_PLAYWRIGHT_EXECUTABLE });
try {
    for (const [width, height] of [[1280, 900], [360, 800]]) {
        const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 500, hasTouch: width < 500 });
        try {
            const page = await context.newPage();
            page.setDefaultTimeout(10_000);
            const screen = origin + '/test-support/backup-browser/index.html?postgres-fixture=1';
            assert.equal((await page.goto(screen))?.ok(), true);
            await page.getByRole('button', {name:'Зберегти зашифровану копію'}).click();
            const password = page.getByLabel('Пароль MRNode');
            await password.fill('wrong');
            const submit = page.getByRole('button', {name:/^Підтвердити/});
            const [denied] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/__fixture/backup-download')), submit.click()]);
            assert.equal(denied.status(), 403);
            await page.getByRole('alert').waitFor();
            await password.fill('synthetic-http-password');
            const [response, download] = await Promise.all([
                page.waitForResponse(r => r.url().endsWith('/__fixture/backup-download')),
                page.waitForEvent('download'),
                submit.click(),
            ]);
            assert.equal(response.status(), 200);
            assert.equal(response.headers()['cache-control'], 'private, no-store');
            assert.equal(download.suggestedFilename(), 'backup.mrnode');
            const bytes = await readFile(await download.path());
            assert.equal(bytes.subarray(0,8).toString('ascii'), 'MRNODE01');
            assert.equal(bytes.length, Number(response.headers()['content-length']));
            await download.saveAs(path);
            console.log(`MRNode browser → HTTP → isolated PostgreSQL backup: ${width}px`);
        } finally { await context.close(); }
    }
} finally { await browser.close(); }
