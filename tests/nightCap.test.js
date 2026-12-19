// er-roster fork: hard cap on Night shifts per doctor (Shift-Based Mode), plus the two
// special-duty guarantees the fork fixed on its old base (conflict partner, night before off).
const assert = require('assert');
const { loadApp, reset, settle, setInput, snap, importJSON, runner } = require('./domHarness');

const SHORTAGE = '__SHORTAGE__';

(async () => {
    const w = await loadApp();
    const { test, done } = runner('nightCap');
    assert.strictEqual(w.eval('SHORTAGE_MARKER'), SHORTAGE);

    // January 2026 (31 days), shift mode, no rest gap, every optional rule off
    const setup = (doctors, opts = {}) => {
        reset(w, doctors);
        setInput(w, 'chkShiftBased', true);
        setInput(w, 'inputOffDutyPeriod', '0');
        setInput(w, 'inputMorningSlots', String(opts.morning ?? 1));
        setInput(w, 'inputAfternoonSlots', String(opts.afternoon ?? 0));
        setInput(w, 'inputNightSlots', String(opts.night ?? 1));
        setInput(w, 'inputNightCap', String(opts.cap ?? 0));
        setInput(w, 'chkAllowBlankDays', opts.blank !== false);
        setInput(w, 'chkBalanceShifts', opts.balance !== false);
        setInput(w, 'chkPreventLongGaps', opts.balance !== false);
        setInput(w, 'inputSpecialStartDay', '1');
        w.toasts.length = 0;
    };
    // 3 shifts with R1:1, R2:1 -> R1 morning, R1 afternoon, R2 night; X is the locked doctor
    const setupSpecialNightRole = (cap) => {
        setup(['A', 'B', 'C', 'X', 'Y'], { afternoon: 1, cap });
        setInput(w, 'chkRoleBased', true);
        setInput(w, 'inputDoctorRoles', 'A:R1, B:R1, C:R1, X:R2, Y:R2');
        setInput(w, 'inputDefaultRoleSlots', 'R1:1, R2:1');
        setInput(w, 'chkUseSpecialRule', true);
        setInput(w, 'inputSpecialDays', '31');
        setInput(w, 'inputSpecialDocs', 'X');
    };
    const run = async () => {
        await w.generateSchedule();
        await settle(w);
        return snap(w, 'globalResult ? globalResult.schedule : null');
    };
    const nightStart = () => snap(w, 'resultConfig().morningSlots + resultConfig().afternoonSlots');
    const nightsOf = (schedule, doc) =>
        schedule.reduce(
            (n, row) =>
                n + row.selectedDocs.slice(nightStart()).filter((s) => s && s.name === doc).length,
            0
        );
    const blankNights = (schedule) =>
        schedule.filter((row) =>
            row.selectedDocs.slice(nightStart()).some((s) => s && s.name === SHORTAGE)
        ).length;

    await test('cap is a hard limit even when nights outnumber the cap', async () => {
        const docs = ['A', 'B', 'C', 'D'];
        setup(docs, { cap: 5 }); // 4 x 5 = 20 < 31 nights
        const schedule = await run();
        assert.ok(schedule, 'no schedule');
        docs.forEach((d) =>
            assert.ok(nightsOf(schedule, d) <= 5, `${d} has ${nightsOf(schedule, d)} nights`)
        );
        assert.ok(blankNights(schedule) >= 11, `blank nights ${blankNights(schedule)}`);
    });

    await test('cap 0 means unlimited', async () => {
        const docs = ['A', 'B', 'C', 'D'];
        setup(docs, { cap: 0, blank: false });
        const schedule = await run();
        assert.ok(schedule, 'no schedule');
        assert.strictEqual(
            schedule.filter((row) => row.selectedDocs.some((s) => s.name === SHORTAGE)).length,
            0
        );
        assert.ok(
            docs.some((d) => nightsOf(schedule, d) > 5),
            'nobody above 5 nights without a cap'
        );
    });

    await test('feasible cap is respected and every night is filled', async () => {
        const docs = ['A', 'B', 'C', 'D'];
        setup(docs, { cap: 8 }); // 4 x 8 = 32 >= 31 nights
        const schedule = await run();
        assert.ok(schedule, 'no schedule');
        docs.forEach((d) =>
            assert.ok(nightsOf(schedule, d) <= 8, `${d} has ${nightsOf(schedule, d)} nights`)
        );
        assert.strictEqual(blankNights(schedule), 0);
    });

    await test('cap holds for a locked special-duty doctor whose role takes the night slot', async () => {
        setupSpecialNightRole(1);
        const schedule = await run();
        assert.ok(schedule, 'no schedule');
        ['A', 'B', 'C', 'X', 'Y'].forEach((d) =>
            assert.ok(nightsOf(schedule, d) <= 1, `${d} has ${nightsOf(schedule, d)} nights`)
        );
    });

    await test('a capped special-duty doctor yields the lock to one who is not capped', async () => {
        // Night-only roster, lock on Mon 5 - Thu 8 Jan, X and Y reach it with no nights. Balancing
        // is off, so without the cap check the pick falls on a capped doctor and the lock is lost.
        setup(['A', 'B', 'C', 'D', 'X', 'Y'], { morning: 0, cap: 2, balance: false });
        setInput(w, 'chkUseSpecialRule', true);
        setInput(w, 'inputSpecialStartDay', '5');
        setInput(w, 'inputSpecialDays', '8');
        setInput(w, 'inputSpecialDocs', 'X, Y');
        w.eval(`offData = [{ id: 1, date: '1, 2, 3, 4', names: 'X, Y' }]`);
        const lockNights = (schedule) =>
            schedule
                .slice(4, 8)
                .map((row) => row.selectedDocs[0].name)
                .sort();
        const greedy = snap(w, 'generateSingleScheduleCandidate(0, parseUIConfig()).schedule');
        assert.deepStrictEqual(lockNights(greedy), ['X', 'X', 'Y', 'Y'], 'greedy baseline');
        const schedule = await run();
        assert.ok(schedule, 'no schedule');
        assert.deepStrictEqual(lockNights(schedule), ['X', 'X', 'Y', 'Y'], 'chosen schedule');
    });

    await test("special-duty doctor's conflict partner stays off the same day", async () => {
        setupSpecialNightRole(0);
        setInput(w, 'inputConflicts', 'X-A');
        const schedule = await run();
        assert.ok(schedule, 'no schedule');
        const clash = schedule.filter((row) => {
            const names = row.selectedDocs.map((s) => s.name);
            return names.includes('X') && names.includes('A');
        }).length;
        assert.strictEqual(clash, 0, `X and A share ${clash} days`);
    });

    await test('special night-role doctor skips the night before a requested day off', async () => {
        setupSpecialNightRole(0);
        const offDays = [4, 8, 12, 16, 20, 24, 28];
        w.eval(`offData = [{ id: 1, date: '${offDays.join(', ')}', names: 'X' }]`);
        const schedule = await run();
        assert.ok(schedule, 'no schedule');
        const nightBeforeOff = offDays.filter(
            (d) => schedule[d - 2].selectedDocs.slice(-1)[0].name === 'X'
        );
        assert.deepStrictEqual(nightBeforeOff, []);
        assert.ok(nightsOf(schedule, 'X') > 0, 'X never works a night');
    });

    await test('manual edit that would pass the cap is rejected', async () => {
        const docs = ['A', 'B', 'C', 'D'];
        setup(docs, { cap: 8 });
        const schedule = await run();
        const capped = docs.filter((d) => nightsOf(schedule, d) === 8);
        assert.ok(capped.length > 0, 'nobody at the cap');
        const slot = nightStart();
        const verdicts = [];
        schedule.forEach((row, i) =>
            capped.forEach((doc) => {
                if (row.selectedDocs[slot].name === doc) return;
                const v = w.validateManualAssignment(w.eval('resultConfig()'), i + 1, slot, doc);
                verdicts.push({ day: i + 1, doc, ok: v.ok, reason: v.reason });
            })
        );
        assert.strictEqual(verdicts.filter((v) => v.ok).length, 0, 'a capped doctor was accepted');
        const hit = verdicts.find((v) => v.reason === 'nightCap');
        assert.ok(hit, 'no edit was rejected for the night cap');

        w.toasts.length = 0;
        w.updateDoctorAssignment(hit.day, slot, docs.indexOf(hit.doc));
        assert.ok(
            w.toasts.some((t) => t.isError && /Night cap exceeded/.test(t.msg)),
            `toasts: ${JSON.stringify(w.toasts)}`
        );
        assert.strictEqual(
            snap(w, `globalResult.schedule[${hit.day - 1}].selectedDocs[${slot}].name`),
            schedule[hit.day - 1].selectedDocs[slot].name,
            'the rejected edit changed the schedule'
        );
        // A morning slot is not limited by the night cap
        const morningReasons = schedule.map(
            (_, i) =>
                w.validateManualAssignment(w.eval('resultConfig()'), i + 1, 0, capped[0]).reason
        );
        assert.ok(!morningReasons.includes('nightCap'), 'cap applied to a morning slot');
    });

    await test('cap is saved to JSON and a file without it resets to 0', async () => {
        setup(['A', 'B', 'C', 'D'], { cap: 5 });
        const saved = snap(w, 'getCurrentConfig()');
        assert.strictEqual(saved.inputs.inputNightCap, '5');

        const legacy = JSON.parse(JSON.stringify(saved));
        delete legacy.inputs.inputNightCap;
        await importJSON(w, legacy);
        assert.strictEqual(w.document.getElementById('inputNightCap').value, '0');

        await importJSON(w, saved);
        assert.strictEqual(w.document.getElementById('inputNightCap').value, '5');
        assert.strictEqual(snap(w, 'resultConfig().nightCap'), 5);
    });

    await test('a minimum above the cap is refused with both numbers', async () => {
        setup(['A', 'B', 'C', 'D'], { morning: 0, night: 2, cap: 5 });
        setInput(w, 'inputMinNightShifts', '14');
        await run();
        assert.ok(
            w.toasts.some((t) => t.isError && /14-shift minimum.*night cap of 5/.test(t.msg)),
            `toasts: ${JSON.stringify(w.toasts)}`
        );
    });

    await test('cap is ignored outside Shift-Based Mode', async () => {
        reset(w, ['A', 'B', 'C', 'D']);
        setInput(w, 'inputNightCap', '1');
        const schedule = await run();
        assert.ok(schedule, 'no schedule');
        assert.strictEqual(snap(w, 'resultConfig().nightCap'), 0);
        assert.strictEqual(
            schedule.filter((row) => row.selectedDocs.some((s) => s.name === SHORTAGE)).length,
            0
        );
    });

    done();
})().catch((e) => {
    console.error('❌ [FAILED] nightCap crashed');
    console.error(e);
    process.exit(1);
});
