import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const module = process.env.MRNODE_PLAYWRIGHT_MODULE;
if (!module) throw new Error('Chromium fixture dependency is missing');
const { chromium } = await import(pathToFileURL(module).href);
const browser = await chromium.launch();
const fixtureBytes = 'SYNTHETIC-BROWSER-FIXTURE-ONLY '.repeat(3);
try {
    for (const [width, height] of [[1280, 900], [360, 800]]) {
        const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 500, hasTouch: width < 500 });
        const page = await context.newPage();
        page.setDefaultTimeout(12_000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const url = 'http://127.0.0.1:4174/test-support/backup-browser/index.html';
        const ready = await page.goto(url);
        assert.equal(ready?.ok(), true);
        const click = name => page.getByRole('button', { name, exact: true }).click();
        async function confirm(password = 'browser fixture only') {
            await page.getByLabel('Пароль MRNode').fill(password);
            await click('Підтвердити');
        }
        const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
        await page.getByRole('heading', { name: 'Резервні копії та бази' }).waitFor();
        assert.ok(await fits(), 'initial page fits viewport');
        await click('Зберегти зашифровану копію');
        const responseFor = () => page.waitForResponse(response => response.url().endsWith('/__mrnode_fixture/backup-download'));
        const deniedResponse = responseFor();
        await confirm('wrong');
        const denial = await deniedResponse;
        assert.equal(denial.status(), 403);
        assert.equal(denial.headers()['content-disposition'], undefined);
        await page.getByRole('alert').filter({ hasText: 'Дію не підтверджено' }).waitFor();
        const received = page.waitForEvent('download');
        const allowedResponse = responseFor();
        await confirm();
        const success = await allowedResponse;
        assert.equal(success.status(), 200);
        assert.equal(success.headers()['cache-control'], 'no-store');
        assert.equal(success.headers()['content-disposition'], 'attachment; filename="mrnode-backup.mrnode"');
        const download = await received;
        assert.equal(download.suggestedFilename(), 'backup.mrnode');
        assert.equal((await readFile(await download.path(), 'utf8')), fixtureBytes);
        await click('Перевірити файл копії');
        await page.getByLabel('Файл копії').setInputFiles({ name: 'fixture.mrnode', mimeType: 'application/octet-stream', buffer: Buffer.from(fixtureBytes) });
        await confirm();
        await page.getByText('Файл перевірено. Базу ще не створено і робоче підключення не змінилось.').waitFor();
        assert.ok(await fits(), 'confirmation form fits viewport');
        await confirm();
        await page.getByText('Робоча база на стенді: Основна.', { exact: true }).waitFor();
        await click('Перемкнутися на Відновлена з файла');
        await page.getByLabel('Код бази').fill('from-file');
        await confirm();
        await page.getByText('Робоча база на стенді: Відновлена з файла.', { exact: true }).waitFor();
        await click('Перемкнутися на Основна');
        await page.getByLabel('Код бази').fill('old');
        await confirm();
        await page.getByText('Робоча база на стенді: Основна.', { exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: /^Видалити Основна$/ }).count(), 0);
        await click('Видалити Окрема копія');
        await page.getByLabel('Код бази').fill('spare');
        await confirm();
        await page.getByRole('button', { name: /^Перемкнутися на Окрема копія$/ }).waitFor({ state: 'detached' });
        assert.deepEqual(errors, []);
        console.log(`Backup UI fixture passed at ${width}x${height}`);
        await context.close();
    }
} finally { await browser.close(); }
