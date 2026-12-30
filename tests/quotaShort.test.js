// After every run the app names each doctor below their quota and by how much, in the toast and above
// the summary. The expected numbers are counted from the roster itself, not read from the app's totals.
const assert = require('assert');
const {
    loadApp,
    reset,
    setInput,
    settle,
    snap,
    importJSON,
    drawToasts,
    runner,
} = require('./domHarness');

(async () => {
    const w = await loadApp();
    const { test, done } = runner('quotaShort');
    const note = () => w.document.getElementById('quotaNote');
    const hidden = () => note().classList.contains('hidden');

    const run = async (inputs = {}) => {
        Object.entries(inputs).forEach(([id, v]) => setInput(w, id, v));
        w.toasts.length = 0;
        await w.generateSchedule();
        await settle(w);
        return w.toasts[w.toasts.length - 1];
    };
    // [[doctor, duties missing]] for a { doctor: quota } map
    const missing = (quota) => {
        const names = snap(w, 'globalResult.schedule').flatMap((r) =>
            r.selectedDocs.map((s) => s.name)
        );
        return Object.entries(quota)
            .map(([doc, q]) => [doc, q - names.filter((n) => n === doc).length])
            .filter(([, n]) => n > 0);
    };
    const en = (short) =>
        `Doctors below their quota: ${short.map(([d, n]) => `${d} short by ${n}`).join(', ')}`;
    const th = (short) =>
        `แพทย์ที่ได้เวรไม่ครบโควตา: ${short.map(([d, n]) => `${d} ขาด ${n} เวร`).join(', ')}`;

    // 29 open days, but no two holidays in a row: A cannot reach 29 and B fills the rest
    const oneShort = {
        inputDefaultSlots: '1',
        inputOffDutyPeriod: '0',
        inputNoDuty: '30, 31',
        inputSinglePoolQuota: 'A:29',
        chkAllowBlankDays: true,
    };

    await test('a full roster that misses a quota is not called a success', async () => {
        for (const [lang, line, success] of [
            ['en', en, /successfully/],
            ['th', th, /สำเร็จ/],
        ]) {
            reset(w, ['A', 'B']);
            w.eval(`currentLang = '${lang}'`);
            const toast = await run(oneShort);
            const short = missing({ A: 29 });
            assert.strictEqual(short.length, 1, 'the setting must leave A short');
            assert.ok(toast.isError && !success.test(toast.msg), JSON.stringify(toast));
            assert.ok(toast.msg.endsWith(`\n${line(short)}`), JSON.stringify(toast));
            assert.strictEqual(note().textContent, line(short));
            assert.ok(!hidden());
        }
        w.toggleLanguage();
        assert.strictEqual(note().textContent, en(missing({ A: 29 })), 'follows the language');
    });

    await test('a run that lays manual edits on top names whoever ends up short', async () => {
        const quota = { A: 12, B: 12, C: 12, D: 12 };
        reset(w);
        const first = await run({
            inputOffDutyPeriod: '0',
            inputSinglePoolQuota: 'A:12, B:12, C:12, D:12',
            chkAllowBlankDays: true,
        });
        assert.deepStrictEqual(missing(quota), [], 'everyone starts at the quota');
        assert.ok(!/below their quota/.test(first.msg) && hidden(), JSON.stringify(first));

        const row = snap(w, 'globalResult.schedule').find((r) => r.selectedDocs[0].name === 'A');
        w.updateDoctorAssignment(row.day, 0, -1);
        assert.strictEqual(note().textContent, en([['A', 1]]), 'a manual edit updates the note');
        assert.ok(!hidden());

        const toast = await run({ inputConflicts: 'C:D' });
        const short = missing(quota);
        assert.ok(short.length > 0, 'the setting must leave someone short');
        assert.ok(toast.isError && toast.msg.endsWith(`\n${en(short)}`), JSON.stringify(toast));
        assert.strictEqual(note().textContent, en(short));

        w.clearManualOverrides();
        assert.strictEqual(note().textContent, missing(quota).length ? en(missing(quota)) : '');
    });

    await test('a role quota is counted for each doctor of the role', async () => {
        reset(w);
        const toast = await run({
            chkRoleBased: true,
            inputDoctorRoles: 'A:R1, B:R1, C:R2, D:R2',
            inputDefaultRoleSlots: 'R1:1, R2:1',
            inputRoleQuotas: 'R1:15',
            inputOffDutyPeriod: '1',
            inputNoDuty: '30, 31',
            chkAllowBlankDays: true,
        });
        // 30 duties for A and B together, 29 slots of their role
        const short = missing({ A: 15, B: 15 });
        assert.ok(short.length > 0, 'the setting must leave someone short');
        assert.ok(toast.isError && toast.msg.endsWith(`\n${en(short)}`), JSON.stringify(toast));
        assert.strictEqual(note().textContent, en(short));
    });

    await test('without a quota, or with every quota met, success is still success', async () => {
        reset(w);
        assert.deepStrictEqual(await run(), {
            msg: 'Schedule calculated successfully with Smart Solver!',
            isError: false,
        });
        assert.ok(hidden());

        const met = await run({
            inputOffDutyPeriod: '0',
            inputSinglePoolQuota: 'A:15, B:15, C:16, D:16',
        });
        assert.deepStrictEqual(missing({ A: 15, B: 15, C: 16, D: 16 }), []);
        assert.ok(!met.isError && /successfully/.test(met.msg), JSON.stringify(met));
        assert.ok(hidden() && note().textContent === '');
    });

    await test('everyone short is named, however many and however far, and as plain text', async () => {
        reset(w, ['<i>A</i>', 'B', 'C', 'D']);
        w.eval(`offData = [{ id: 1, date: '1-25', names: '<i>A</i>, B' }]`);
        const toast = await run({
            inputOffDutyPeriod: '0',
            inputSinglePoolQuota: '<i>A</i>:29, B:29',
            chkAllowBlankDays: true,
        });
        const short = missing({ '<i>A</i>': 29, B: 29 });
        assert.ok(short.length === 2 && short.every(([, n]) => n > 20), JSON.stringify(short));
        assert.ok(toast.msg.endsWith(`\n${en(short)}`), JSON.stringify(toast));
        assert.strictEqual(note().textContent, en(short));
        assert.strictEqual(note().children.length, 0, 'a name became markup');
    });

    const onScreen = drawToasts(w);

    await test('a warning after the closing message does not take the names off the screen', async () => {
        // 2 to 4 January, one duty a day: A gets the 3rd only, once the 2nd is B's by hand
        const three = {
            inputDefaultSlots: '1',
            inputOffDutyPeriod: '0',
            inputNoDuty: Array.from({ length: 28 }, (_, i) => (i ? i + 4 : 1)).join(', '),
            inputSinglePoolQuota: 'A:3',
            chkAllowBlankDays: true,
        };
        reset(w, ['A', 'B']);
        await run(three);
        const day = snap(w, 'globalResult.schedule').find(
            (r) => r.selectedDocs[0].name === 'A'
        ).day;
        w.updateDoctorAssignment(day, 0, 1);
        w.eval(`offData = [{ id: 1, date: '${day}', names: 'B' }]`);
        await run();
        assert.match(onScreen(), /^Dropped 1 manual edit/);
        assert.ok(onScreen().endsWith(`\n${en(missing({ A: 3 }))}`), onScreen());

        // The same for the names an imported file has and the list does not
        const file = snap(w, 'getCurrentConfig()');
        file.offData.push({ id: 2, date: '3', names: 'Z' });
        await importJSON(w, file);
        assert.match(onScreen(), /Z/);
        assert.ok(onScreen().endsWith(`\n${en(missing({ A: 3 }))}`), onScreen());
    });

    done();
})();
