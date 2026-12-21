import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const [origin, path] = process.argv.slice(2);
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const { chromium } = await import(pathToFileURL(process.env.MRNODE_PLAYWRIGHT_MODULE).href);
const browser = await chromium.launch({ executablePath: process.env.MRNODE_PLAYWRIGHT_EXECUTABLE });
try {
    const width = process.env.MRNODE_ADMIN_BROWSER_WIDTH === '1280' ? 1280 : 390;
    const context = await browser.newContext({ viewport: { width, height: 850 }, isMobile:width < 500, hasTouch:width < 500 });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const click = name => page.getByRole('button', { name, exact: true }).click();
    const confirm = async () => {
        await page.getByLabel('Пароль MRNode').fill('synthetic admin-flow password');
        await page.getByRole('button', { name: /^Підтвердити/ }).click();
    };
    const choose = async file => {
        await click('Перевірити файл копії');
        await page.getByLabel('Файл копії').setInputFiles(file);
        await confirm();
    };
    await page.goto(origin + '/test-support/backup-browser/index.html?postgres-fixture=1&admin-flow=1');
    await click('Зберегти зашифровану копію');
    const [download] = await Promise.all([page.waitForEvent('download'), confirm()]);
    await download.saveAs(path);
    assert.equal((await readFile(path)).subarray(0,8).toString(), 'MRNODE01');
    await choose({name:'invalid.mrnode',mimeType:'application/octet-stream',buffer:Buffer.from('invalid fixture')});
    await page.getByRole('alert').filter({hasText:'Файл не пройшов перевірку'}).waitFor();
    await choose(path);
    await page.getByText('Файл перевірено. Базу ще не створено і робоче підключення не змінилось.').waitFor();
    await confirm();
    await page.getByText('Робоча база на стенді: Основна.', {exact:true}).waitFor();
    await click('Перемкнутися на Відновлена');
    await page.getByLabel('Код бази').fill('restored');
    await confirm();
    await page.getByText('Робоча база на стенді: Відновлена.', {exact:true}).waitFor();
    await click('Перемкнутися на Основна');
    await page.getByLabel('Код бази').fill('original');
    await confirm();
    await page.getByText('Робоча база на стенді: Основна.', {exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Видалити Основна',exact:true}).count(),0);
    await click('Видалити Зайва копія');
    await page.getByLabel('Код бази').fill('spare');
    await confirm();
    await page.getByRole('button',{name:'Видалити Зайва копія',exact:true}).waitFor({state:'detached'});
    console.log(`Chromium ${width}px: wrote encrypted file, rejected invalid file, restored separately, switched, returned and deleted only spare`);
} finally { await browser.close(); }
