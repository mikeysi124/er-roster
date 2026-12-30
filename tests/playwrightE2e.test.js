// End-to-end check in a real browser. Runs last in `npm test`; uses the system Chrome
// through playwright-core, so no browser download is needed.
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');
const { chromium } = require('playwright-core');

const APP_URL = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

let total = 0;
let passed = 0;

async function test(name, fn) {
    total++;
    try {
        await fn();
        console.log(`✅ [PASSED] ${name}`);
        passed++;
    } catch (err) {
        console.error(`❌ [FAILED] ${name}`);
        console.error(err.message);
    }
}

async function waitFor(page, fn, timeout = 10000) {
    const started = process.hrtime.bigint();
    for (;;) {
        if (await fn()) return;
        if (Number(process.hrtime.bigint() - started) / 1e6 > timeout)
            throw new Error('timed out waiting for condition');
        await page.waitForTimeout(100);
    }
}

(async () => {
    const browser = await chromium.launch({
        executablePath: CHROME,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);

    // Skip the first-visit manual modal; localStorage may be unavailable on file://
    await page.addInitScript(() => {
        try {
            localStorage.setItem('hasSeenManual', 'true');
            localStorage.setItem('schedule_dark', 'false');
            localStorage.setItem('schedule_lang', 'en');
        } catch {
            /* ignore */
        }
    });

    try {
        await page.goto(APP_URL, { waitUntil: 'load' });
        await page.waitForSelector('#resultsContainer:not(.hidden)');
        await waitFor(page, async () => (await page.locator('#scheduleTableBody tr').count()) > 0);

        await test('a schedule renders from the default roster', async () => {
            const rows = await page.locator('#scheduleTableBody tr').count();
            assert.ok(rows >= 28, `expected a month of rows, got ${rows}`);
            const totalDuties = await page.locator('#statTotalDuties').innerText();
            assert.ok(parseInt(totalDuties, 10) > 0, `total duties not set: "${totalDuties}"`);
            assert.ok((await page.locator('#fairnessStrip .doc-chip').count()) >= 6);
        });

        await test('default roster meets the 14-shift floor', async () => {
            // er-roster fork: the floor is off by default, so switch it on first (the input sits
            // in a collapsed panel, so it is set directly)
            await page.evaluate(() => {
                document.getElementById('inputMinNightShifts').value = '14';
                return generateSchedule();
            });
            await waitFor(page, () =>
                page.evaluate(() => !isCalculating && globalResult.config.minNightShifts === 14)
            );
            const data = await page.evaluate(() => ({
                floor: globalResult.config.minNightShifts,
                totals: globalResult.summary.map((s) => s.total),
                plan: globalResult.config.floorPlan,
                note: document.getElementById('floorPlanNote').textContent,
            }));
            assert.strictEqual(data.floor, 14, 'floor not applied');
            assert.ok(data.totals.length > 0, 'no summary');
            assert.ok(
                data.totals.every((t) => t >= 14),
                `totals below the floor: ${data.totals}`
            );
            assert.ok(data.plan && data.plan.extrasNeeded >= 0, 'no floor plan');
            assert.ok(/Plan:|แผน:/.test(data.note), `plan note: "${data.note}"`);
        });

        await test('duty-sheet identity is applied', async () => {
            const bodyBg = await page.evaluate(
                () => getComputedStyle(document.body).backgroundColor
            );
            assert.strictEqual(bodyBg, 'rgb(242, 245, 244)', 'paper page background');
            const headerBg = await page.evaluate(
                () => getComputedStyle(document.querySelector('header')).backgroundColor
            );
            assert.strictEqual(headerBg, 'rgb(20, 37, 44)', 'ink masthead');
            const font = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
            assert.ok(font.includes('Anuphan'), `body font is ${font}`);
            const spine = await page.evaluate(() => {
                const chip = document.querySelector('.doc-chip');
                const s = getComputedStyle(chip);
                return { width: s.borderLeftWidth, color: s.borderLeftColor };
            });
            assert.strictEqual(spine.width, '4px', 'doctor chip spine width');
            assert.notStrictEqual(spine.color, 'rgba(0, 0, 0, 0)', 'doctor chip spine colour');
        });

        await test('weekends carry a semantic edge', async () => {
            const edge = page.locator('#scheduleTableBody .weekend-edge').first();
            assert.ok((await edge.count()) > 0, 'no weekend row');
            const shadow = await edge.evaluate((el) => getComputedStyle(el).boxShadow);
            assert.ok(shadow !== 'none' && shadow.includes('inset'), `edge shadow: ${shadow}`);
        });

        await test('table, calendar and person views switch', async () => {
            await page.click('#btnCalendarView');
            await waitFor(page, () => page.locator('#calendarViewContainer').isVisible());
            assert.ok(
                !(await page.locator('#tableViewContainer').isVisible()),
                'table still visible'
            );
            assert.ok((await page.locator('#calendarGrid > div').count()) > 0, 'calendar empty');

            await page.click('#btnPersonView');
            await waitFor(page, () => page.locator('#personViewContainer').isVisible());
            assert.ok((await page.locator('#personViewBody tr').count()) > 0, 'person rows empty');

            await page.click('#btnTableView');
            await waitFor(page, () => page.locator('#tableViewContainer').isVisible());
        });

        await test('an export pressed right after typing in a field gives the file of it', async () => {
            // Leaving the field starts a run between press and release. It redraws every icon, and in
            // a window of this height its toast comes up over the .xlsx button, a long one as well.
            const xlsx = '[onclick="exportToExcel()"]';
            const middle = async (selector) => {
                const box = await page.locator(selector).boundingBox();
                return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
            };
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.setViewportSize({
                width: 1440,
                height: Math.round((await middle(xlsx)).y) + 38, // under the toast from its first frame
            });
            const noSuchDays = Array.from({ length: 40 }, (_, i) => 32 + i).join(', ');
            let year = 2030;
            for (const [target, badDays] of [
                [`${xlsx} svg`, ''],
                [`${xlsx} span`, ''],
                [`${xlsx} span`, noSuchDays],
                ['[onclick="exportConfigJSON()"] svg', ''],
            ]) {
                await waitFor(page, () =>
                    page.evaluate(
                        () =>
                            !isCalculating &&
                            document.getElementById('toast').classList.contains('opacity-0')
                    )
                );
                await page.evaluate(
                    (days) => (document.getElementById('inputSpecialHols').value = days),
                    badDays
                );
                await page.click('#inputYear', { clickCount: 3 });
                await page.keyboard.type(String(++year));
                const at = await middle(target);
                const file = page.waitForEvent('download', { timeout: 10000 }).catch(() => null);
                await page.mouse.move(at.x, at.y);
                await page.mouse.down();
                await page.mouse.up();
                const toast = await page.locator('#toast').boundingBox();
                assert.ok(await file, `no file from ${target} ${badDays}`);
                if (target.startsWith(xlsx)) {
                    const name = (await file).suggestedFilename();
                    assert.ok(name.includes(`Year_${year}`), `the roster before: ${name}`);
                    assert.ok(
                        at.x > toast.x &&
                            at.x < toast.x + toast.width &&
                            at.y > toast.y &&
                            at.y < toast.y + toast.height,
                        'the toast is no longer over the .xlsx button, move the window'
                    );
                }
            }
            await page.setViewportSize({ width: 1440, height: 1000 });
        });

        await test('a toast too long for the window still scrolls under the mouse', async () => {
            await page.evaluate(() => showToast('line\n'.repeat(80), true));
            const box = await page.locator('#toast').boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.wheel(0, 200);
            await waitFor(page, () =>
                page.evaluate(() => document.getElementById('toastContent').scrollTop > 0)
            );
            // and the short one that takes its place is out of the way again
            const covers = await page.evaluate(() => {
                showToast('short');
                const { x, y, width, height } = document
                    .getElementById('toast')
                    .getBoundingClientRect();
                return !!document.elementFromPoint(x + width / 2, y + height / 2).closest('#toast');
            });
            assert.ok(!covers, 'a short toast takes the mouse');
        });

        await test('phone settings drawer closes with Escape and after an import', async () => {
            await page.setViewportSize({ width: 390, height: 844 });
            await page.waitForTimeout(200);
            assert.ok(await page.locator('#btnSettings').isVisible(), 'settings button hidden');
            await page.click('#btnSettings');
            await waitFor(page, () => page.locator('#settingsPanel').isVisible());
            await page.keyboard.press('Escape');
            await waitFor(page, async () => !(await page.locator('#settingsPanel').isVisible()));

            // The drawer lies over the toasts, so importing from it has to get it out of the way
            await page.click('#btnSettings');
            await page.setInputFiles('#importConfigFile', {
                name: 'config.json',
                mimeType: 'application/json',
                buffer: Buffer.from('{"inputs":{"inputConflicts":"A:ZZ"}}'),
            });
            await waitFor(page, async () =>
                (await page.locator('#toastMsg').innerText()).includes('A:ZZ')
            );
            assert.ok(!(await page.locator('#settingsPanel').isVisible()), 'drawer over the toast');
            await page.setViewportSize({ width: 1440, height: 1000 });
        });

        await test('print view keeps the document header and hides chrome', async () => {
            await page.emulateMedia({ media: 'print' });
            assert.ok(await page.locator('#printHeader').isVisible(), 'print header hidden');
            assert.ok(!(await page.locator('header').isVisible()), 'masthead printed');
            const period = await page.locator('#printPeriod').innerText();
            assert.ok(period.trim().length > 0, 'print period empty');
            await page.emulateMedia({ media: 'screen' });
        });
    } finally {
        await browser.close();
    }

    console.log(`\nplaywrightE2e: PASSED: ${passed}/${total}, FAILED: ${total - passed}`);
    process.exit(passed === total ? 0 : 1);
})().catch((err) => {
    console.error('❌ [FAILED] playwrightE2e crashed');
    console.error(err);
    process.exit(1);
});
