// Bugs found by the 25 Dec 2026 review of the fork: each one broke a rule without telling anyone.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const {
    loadApp,
    reset,
    settle,
    setInput,
    snap,
    importJSON,
    runner,
    sleep,
} = require('./domHarness');

const rows = (w) =>
    snap(w, 'globalResult.schedule').map((r) => r.selectedDocs.map((s) => s && s.name));

const shiftConfig = (over = {}) => ({
    configVersion: 2,
    doctors: over.doctors || ['A', 'B', 'C', 'D', 'E', 'F'],
    offData: over.offData || [],
    extraSlotsData: [],
    manualOverrides: over.manualOverrides || {},
    inputs: {
        inputMonth: '2',
        inputYear: '2026',
        inputMorningSlots: '1',
        inputAfternoonSlots: '1',
        inputNightSlots: '1',
        inputOffDutyPeriod: '0',
        ...over.inputs,
    },
    checkboxes: { chkShiftBased: true, chkAllowBlankDays: true, ...over.checkboxes },
});

const RUNNER = path.join(__dirname, '..', 'run-roster.js');
// `breakApp` runs in the page before the runner gets hold of it
const runRoster = (cfg, breakApp) =>
    new Promise((resolve) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roster-'));
        const file = path.join(dir, 'config.json');
        fs.writeFileSync(file, JSON.stringify(cfg));
        const script = `
            const harness = require(${JSON.stringify(path.join(__dirname, 'domHarness'))});
            const load = harness.loadApp;
            harness.loadApp = () => load().then((w) => (w.eval(${JSON.stringify(breakApp)}), w));
            require(${JSON.stringify(RUNNER)});`;
        const args = breakApp ? ['-e', script, '--', 'run-roster.js', file] : [RUNNER, file];
        execFile(process.execPath, args, (err, stdout, stderr) => {
            fs.rmSync(dir, { recursive: true });
            resolve({ code: err ? err.code : 0, out: stdout + stderr });
        });
    });

(async () => {
    const w = await loadApp();
    const { test, done } = runner('reviewFixes');

    await test('an off request follows a doctor name that the import cleaned up', async () => {
        reset(w);
        await importJSON(
            w,
            shiftConfig({
                doctors: [' A  B ', 'C', 'D', 'E'],
                offData: [{ id: 1, date: '1-28', names: ' A  B ' }],
            })
        );
        assert.strictEqual(snap(w, 'offData')[0].names, 'A B');
        assert.ok(!rows(w).flat().includes('A B'), 'A B works while off the whole month');
    });

    await test('importing an off request for an unknown doctor warns', async () => {
        reset(w);
        await importJSON(w, shiftConfig({ offData: [{ id: 1, date: '5', names: 'a, B' }] }));
        const warned = w.toasts.filter((t) => t.isError && /\ba\b/.test(t.msg));
        assert.strictEqual(warned.length, 1, JSON.stringify(w.toasts));
    });

    await test('importing off requests without a doctor list warns too', async () => {
        reset(w, ['A', 'B']);
        await importJSON(w, { configVersion: 2, offData: [{ id: 1, date: '5', names: 'ZZ, B' }] });
        assert.strictEqual(snap(w, 'offData')[0].names, 'B');
        const warned = w.toasts.filter((t) => t.isError && t.msg.includes('ZZ'));
        assert.strictEqual(warned.length, 1, JSON.stringify(w.toasts));
    });

    await test('the senior and locked lists follow the cleaned names, and a stranger is named', async () => {
        reset(w);
        const lists = (senior, locked) => ({
            doctors: [' A  B ', 'C', 'D', 'E'],
            inputs: { inputSeniorDocs: senior, inputSpecialDocs: locked },
            checkboxes: { chkUseSpecialRule: true },
        });
        const inUse = () =>
            snap(w, '(({ seniors, specialDocs }) => [seniors, specialDocs])(resultConfig())');
        const warned = () => w.toasts.filter((t) => t.isError && /ZZ|YY/.test(t.msg));
        await importJSON(w, shiftConfig(lists(' A  B , D', 'C, A  B')));
        assert.deepStrictEqual(inUse(), [
            ['A B', 'D'],
            ['C', 'A B'],
        ]);
        assert.deepStrictEqual(warned(), []);

        // Nobody known is left on either list, so both rules go off: not without a word
        await importJSON(w, shiftConfig(lists('ZZ', 'YY')));
        assert.deepStrictEqual(inUse(), [[], []]);
        assert.strictEqual(warned().length, 1, JSON.stringify(w.toasts));
        assert.match(warned()[0].msg, /ZZ, YY/);
    });

    await test('a forbidden pair in a file is either kept apart or named', async () => {
        const load = async (inputConflicts, doctors = [' A  B ', 'C', 'D', 'E']) => {
            reset(w);
            await importJSON(w, shiftConfig({ doctors, inputs: { inputConflicts } }));
            return {
                pairs: w.document.getElementById('inputConflicts').value,
                shown: snap(w, 'readConflictRows()')
                    .map((r) => r.join(':'))
                    .join(', '),
                left: w.toasts.filter((t) => t.isError && t.msg.includes('two listed')),
            };
        };
        const apart = (...pair) => !rows(w).some((day) => pair.every((n) => day.includes(n)));
        await load('');
        assert.ok(!apart('A B', 'C') && !apart('D', 'E'), 'sanity: these share days when free to');

        // Cleaned like the doctor list, and read the same by the solver and the rows on the page
        for (const text of [
            ' A  B :C, D:E',
            'A B conflicts with C\nD-E',
            'A/B:C:, D E',
            ['A B:C', 'D:E'],
        ]) {
            const { pairs, shown, left } = await load(text);
            assert.strictEqual(pairs, 'A B:C, D:E', text);
            assert.strictEqual(shown, pairs, text);
            assert.ok(apart('A B', 'C') && apart('D', 'E'), text);
            assert.deepStrictEqual(left, [], text);
        }
        // What the app writes comes back as it was; the solver takes a name in any case
        for (const text of ['D:C, C:D, E:E', 'd:E'])
            assert.strictEqual((await load(text)).pairs, text);
        const odd = await load('A conflicts B:C', ['A conflicts B', 'C', 'A', 'B C', 'D']);
        assert.strictEqual(odd.pairs, 'A conflicts B:C', 'the colon the app writes comes first');
        assert.ok(apart('A conflicts B', 'C'));

        // The solver takes the first two of a longer entry: they stay apart, and it is named
        const { pairs, left } = await load('A B:ZZ, C, C:D:E, A B:E, E:, C::E');
        assert.strictEqual(pairs, 'C:D, A B:E');
        assert.ok(apart('C', 'D') && apart('A B', 'E'));
        assert.strictEqual(left.length, 1, JSON.stringify(w.toasts));
        assert.match(left[0].msg, /: A B:ZZ, C, C:D:E, E:, C::E$/m);
        for (const [text, named] of [
            [[['D', 'E']], 'D, E'],
            [{ 'A B': 'C' }, 'object'],
        ]) {
            const lost = await load(text);
            assert.strictEqual(lost.pairs, '');
            assert.ok(lost.left[0]?.msg.includes(named), JSON.stringify(w.toasts));
        }
    });

    // Night-only month, one doctor a night, then the next month in the same tab
    const twoMonths = async (gapJan, gapFeb) => {
        reset(w, ['A', 'B', 'C', 'D', 'E', 'F']);
        setInput(w, 'chkShiftBased', true);
        setInput(w, 'chkAllowBlankDays', true);
        setInput(w, 'inputMorningSlots', '0');
        setInput(w, 'inputAfternoonSlots', '0');
        setInput(w, 'inputOffDutyPeriod', String(gapJan));
        await w.generateSchedule();
        await settle(w);
        const jan = rows(w).flat();
        setInput(w, 'chkContinueRoster', true);
        setInput(w, 'inputMonth', '2');
        setInput(w, 'inputOffDutyPeriod', String(gapFeb));
        await w.generateSchedule();
        await settle(w);
        const all = [...jan, ...rows(w).flat()];
        return all.flatMap((doc, i) =>
            i >= 31 && all.slice(i - gapFeb, i).includes(doc) ? [`${doc} on Feb ${i - 30}`] : []
        );
    };

    await test('rest carried from last month covers day 2 onward', async () => {
        assert.deepStrictEqual(await twoMonths(3, 3), []);
    });

    await test('rest carried from last month uses the new, longer gap', async () => {
        assert.deepStrictEqual(await twoMonths(0, 4), []);
    });

    // 6 nights with a 6-day gap: 5 doctors can cover 5 of them, one each
    await test('rest carries through a chain of short date ranges', async () => {
        reset(w, ['A', 'B', 'C', 'D', 'E']);
        setInput(w, 'chkShiftBased', true);
        setInput(w, 'chkAllowBlankDays', true);
        setInput(w, 'inputMorningSlots', '0');
        setInput(w, 'inputAfternoonSlots', '0');
        setInput(w, 'inputOffDutyPeriod', '6');
        setInput(w, 'chkCustomDateRange', true);
        w.eval('isCustomDateRange = true');
        const nights = [];
        for (const [from, to] of [
            ['2026-01-30', '2026-01-31'],
            ['2026-02-01', '2026-02-02'],
            ['2026-02-03', '2026-02-04'],
        ]) {
            setInput(w, 'inputStartDate', from);
            setInput(w, 'inputEndDate', to);
            await w.generateSchedule();
            await settle(w);
            nights.push(...rows(w).flat());
            setInput(w, 'chkContinueRoster', true);
        }
        const worked = nights.filter((n) => ['A', 'B', 'C', 'D', 'E'].includes(n));
        assert.strictEqual(nights.length, 6);
        assert.strictEqual(new Set(worked).size, worked.length, nights.join(' '));
        assert.strictEqual(worked.length, 5, nights.join(' '));
    });

    await test('an extra night doctor gets no morning the next day', async () => {
        reset(w, ['A', 'B', 'C', 'D', 'E', 'F']);
        setInput(w, 'chkShiftBased', true);
        setInput(w, 'chkAllowBlankDays', true);
        setInput(w, 'inputAfternoonSlots', '0');
        setInput(w, 'inputNightSlots', '0');
        setInput(w, 'inputMinNightShifts', '1');
        setInput(w, 'chkAllowExtraNightDoctor', true);
        setInput(w, 'inputOffDutyPeriod', '0');
        await w.generateSchedule();
        await settle(w);
        const grid = rows(w);
        assert.ok(grid.flatMap((r) => r.slice(1)).length >= 6, 'no extra nights were planned');
        const bad = grid.flatMap((r, i) =>
            i && grid[i - 1].slice(1).includes(r[0]) ? [i + 1] : []
        );
        assert.deepStrictEqual(bad, [], `night then morning on days ${bad}`);
    });

    await test('a role name is text in the table header', async () => {
        reset(w, ['A', 'B']);
        const role = '<b id=probe>R</b>';
        setInput(w, 'chkRoleBased', true);
        setInput(w, 'inputDoctorRoles', `A:${role}, B:${role}`);
        setInput(w, 'inputDefaultRoleSlots', `${role}:1`);
        await w.generateSchedule();
        await settle(w);
        const header = w.document.getElementById('scheduleTableHeader');
        assert.ok(header.textContent.includes(role), header.textContent);
        assert.strictEqual(header.querySelector('#probe'), null);
    });

    // Run in a child process: before the fix these inputs loop forever
    await test('huge day numbers in a config do not hang the app', async () => {
        const huge = '9007199254740992';
        const script = `
            const { loadApp, reset, setInput, snap } = require(${JSON.stringify(path.join(__dirname, 'domHarness'))});
            loadApp().then((w) => {
                reset(w);
                setInput(w, 'chkUseSpecialRule', true);
                setInput(w, 'inputSpecialDays', '${huge}');
                w.eval("extraSlotsData = [{ id: 1, date: '${huge}-${huge}', slots: '1' }]");
                for (const start of ['${huge}', '-${huge}0']) {
                    setInput(w, 'inputSpecialStartDay', start);
                    snap(w, 'parseUIConfig().numDays');
                }
                process.exit(0);
            });`;
        const code = await new Promise((resolve) =>
            execFile(process.execPath, ['-e', script], { timeout: 15000 }, (err) =>
                resolve(err ? err.signal || err.code : 0)
            )
        );
        assert.strictEqual(code, 0);
    });

    const realDays = { '2026-01-31': [{ name: 'A', type: 'night', holiday: false }] };
    const off = (date, names) => shiftConfig({ offData: [{ id: 1, date, names }] });

    await test('run-roster.js fails on every request it could not honour', async () => {
        const cases = {
            good: [off('5-7', 'A'), 0, 'SELF-CHECK OK'],
            unknownName: [off('5', 'a'), 1, 'ไม่อยู่ในรายชื่อ'],
            reversedRange: [off('7-5', 'A'), 1, 'ตรวจวันขอหยุดไม่ได้'],
            pastMonthEnd: [off('35', 'A'), 1, 'ตรวจวันขอหยุดไม่ได้'],
            rangePastMonthEnd: [off('25-35', 'A'), 1, 'ตรวจวันขอหยุดไม่ได้'],
            noNames: [off('5', undefined), 0, 'SELF-CHECK OK'],
            unknownConflict: [
                shiftConfig({ inputs: { inputConflicts: 'A-G' } }),
                1,
                'ไม่อยู่ในรายชื่อ',
            ],
            pairOfOne: [shiftConfig({ inputs: { inputConflicts: 'A, B' } }), 1, 'ไม่ใช่ 2 คน'],
            spacedConflict: [
                shiftConfig({
                    doctors: ['A  A', 'B', 'C', 'D', 'E', 'F'],
                    inputs: { inputConflicts: 'A  A:B' },
                }),
                0,
                'SELF-CHECK OK',
            ],
            droppedOverride: [
                shiftConfig({
                    offData: [{ id: 1, date: '1', names: 'A' }],
                    manualOverrides: { 1: { 2: 'A' } },
                }),
                0,
                'manual edit',
            ],
            // Only A can work on the 1st, and not in the morning after that night
            nightBefore: [{ ...off('1', 'B, C, D, E, F'), realDays }, 0, ' 1 Sun* | ขาด | A |'],
            nightNotCounted: [off('1', 'B, C, D, E, F'), 0, ' 1 Sun* | A |'],
        };
        const results = await Promise.all(Object.values(cases).map(([cfg]) => runRoster(cfg)));
        Object.entries(cases).forEach(([name, [, code, text]], i) => {
            assert.strictEqual(results[i].code, code, `${name}: ${results[i].out.slice(-300)}`);
            assert.ok(results[i].out.includes(text), `${name}: ${results[i].out.slice(-300)}`);
        });
        const [counted, notCounted] = results.slice(-2);
        assert.match(
            counted.out,
            /นับเวร.*31\/01\/2569\nแพทย์ที่ไม่มีเวรในช่วงนั้น: B, C, D, E, F\n/
        );
        assert.match(notCounted.out, /ต้องตรวจวันพักกับดึกต่อเช้าช่วงต้นเดือนเอง/);
    });

    await test('run-roster.js reads the off dates of a custom range', async () => {
        const custom = (date) =>
            shiftConfig({
                offData: [{ id: 1, date, names: 'B, C, D, E, F' }],
                inputs: { inputStartDate: '2026-01-28', inputEndDate: '2026-02-10' },
                checkboxes: { chkCustomDateRange: true },
            });
        const dates = '30/01/2026-02/02/2026, 5/2/2569';
        const ignoreOff = `(() => {
            const real = parseUIConfig;
            parseUIConfig = () => Object.assign(real(), { offMap: {} });
        })()`;
        const [good, ignored, ...refused] = await Promise.all([
            runRoster(custom(dates)),
            runRoster(custom(dates), ignoreOff),
            // The day after the range, a date that does not exist, a bare day number
            ...['11/02/2026', '31/02/2026', '5'].map((date) => runRoster(custom(date))),
        ]);
        assert.strictEqual(good.code, 0, good.out.slice(-300));
        assert.match(good.out, /\n30\/01 Fri {2}\| /);
        assert.strictEqual(ignored.code, 1);
        for (const day of ['30/01', '02/02', '05/02'])
            assert.match(ignored.out, new RegExp(`[B-F] ลงเวรวันขอหยุด ${day}\n`));
        assert.doesNotMatch(ignored.out, /ลงเวรวันขอหยุด (29\/01|03\/02|04\/02|06\/02)/);
        refused.forEach((r) => {
            assert.strictEqual(r.code, 1);
            assert.match(r.out, /ตรวจวันขอหยุดไม่ได้/);
        });
    });

    await test('run-roster.js checks the night before the first day on its own', async () => {
        const cfg = { ...off('1', 'B, C, D, E, F'), realDays };
        // An app that forgot that night puts A in the morning: the runner has to notice
        const broken = await runRoster(cfg, 'buildCarryOver = () => null');
        assert.match(broken.out, / 1 Sun\* \| A \|/);
        assert.match(broken.out, /SELF-CHECK FAIL\nA ลงดึกต่อเช้าวันที่ 1\n/);
        assert.strictEqual(broken.code, 1);
    });

    await test('run-roster.js checks the shifts off and the seniors on its own', async () => {
        const cfg = shiftConfig({
            offData: [
                { id: 1, date: '1-28', names: 'A', shifts: 'MN' },
                { id: 2, date: '3', names: 'B, C, D, E, F' },
            ],
            inputs: { inputSeniorDocs: 'A, B, C', inputNightSlots: '2', inputNightOptional: '1' },
            checkboxes: { chkAllowHolidayPairs: true, chkRoleBased: false },
        });
        // The app without one of the rules, while its page and the file still ask for it
        const without = (rule) => `(() => {
            const real = parseUIConfig;
            parseUIConfig = () => Object.assign(real(), ${JSON.stringify(rule)});
        })()`;
        const misspelt = { ...cfg, inputs: { ...cfg.inputs, inputSeniorDocs: 'A, B, c' } };
        const emptied = { ...cfg, manualOverrides: { 5: { 0: '-' }, 6: { 2: '-', 3: '-' } } };
        const [good, noShifts, noSeniors, unknown, short, hidden] = await Promise.all([
            runRoster(cfg),
            runRoster(cfg, without({ shiftOffMap: {} })),
            runRoster(cfg, without({ seniors: [] })),
            runRoster(misspelt),
            runRoster(emptied),
            runRoster(
                emptied,
                'shownAfter = (config, edits) => edits; validateEdits = () => ({ ok: true })'
            ),
        ]);
        assert.strictEqual(good.code, 0, good.out.slice(-300));
        // Only A is there on the 3rd, for the afternoon, and nobody has the night before a day off.
        // One of the two nights may stay empty.
        assert.match(good.out, /\n 2 Mon .* \| ขาด -\n 3 Tue {2}\| ขาด \| A \| ขาด -\n/);
        assert.match(good.out, /ช่องขาดคน 3 · ดึกที่ปล่อยว่าง 2 · /);
        assert.strictEqual(noShifts.code, 1);
        assert.match(noShifts.out, /A ลงเวรเช้าที่ขอไม่ลง \d+\n/);
        assert.match(noShifts.out, /A ลงเวรดึกที่ขอไม่ลง \d+\n/);
        assert.doesNotMatch(noShifts.out, /A ลงเวรบ่ายที่ขอไม่ลง/);
        assert.strictEqual(noSeniors.code, 1);
        assert.match(noSeniors.out, /เวร(เช้า|บ่าย|ดึก)ไม่มีรุ่นพี่ \d+\n/);
        assert.strictEqual(unknown.code, 1);
        assert.match(unknown.out, /รุ่นพี่มีชื่อ c ที่ไม่อยู่ในรายชื่อ/);
        // Emptied by hand on the 5th and the whole night of the 6th: 2 more are short, and it is said
        assert.strictEqual(short.code, 0, short.out.slice(-300));
        assert.match(short.out, /ช่องขาดคน 5 · /);
        assert.strictEqual(hidden.code, 1);
        assert.match(hidden.out, /ไม่ขึ้นว่าขาดคน 5\n.*ไม่ขึ้นว่าขาดคน 6\n/s);
    });

    await test('run-roster.js says why the app refused a file', async () => {
        const march = shiftConfig({ inputs: { inputMonth: '3' } });
        const refused = await runRoster({ ...march, realDays });
        assert.strictEqual(refused.code, 1);
        assert.match(refused.out, /realDays has 2026-01-31, allowed are 2026-02-23, 2026-02-24/);
    });

    await sleep(0);
    done();
})();
