const assert = require('assert');
const { loadApp, reset, settle, setInput, snap, runner } = require('./domHarness');

(async () => {
    const w = await loadApp();
    const d = w.document;
    const { test, done } = runner('specialDoctor');
    const names = (row) => row.selectedDocs.map((s) => s.name);
    const candidate = () => w.generateSingleScheduleCandidate(0, w.parseUIConfig());

    await test('C3: removing a locked doctor unlocks them everywhere', async () => {
        reset(w);
        setInput(w, 'chkUseSpecialRule', true);
        setInput(w, 'inputSpecialDocs', 'D');
        setInput(w, 'inputSpecialDays', '3');
        w.eval(`offData = [{ id: 1, date: '2', names: 'D, A' }];`);
        w.removeDoctor(3);
        await settle(w);
        assert.strictEqual(d.getElementById('inputSpecialDocs').value, '');
        assert.ok(
            ![...d.querySelectorAll('#specialDocsCheckboxList label')].some((l) =>
                l.textContent.includes('D')
            )
        );
        assert.strictEqual(snap(w, 'offData')[0].names, 'A');
        const first3 = snap(
            w,
            'globalResult.schedule.slice(0, 3).flatMap((r) => r.selectedDocs.map((s) => s.name))'
        );
        assert.ok(!first3.includes('D'), `D still scheduled: ${first3}`);
    });

    await test('C3: parseUIConfig ignores special docs that are not doctors', () => {
        reset(w);
        setInput(w, 'inputSpecialDocs', 'D, Ghost');
        w.eval(`doctors = doctors.slice(0, 3);`);
        assert.deepStrictEqual(snap(w, 'parseUIConfig().specialDocs'), []);
    });

    // The search is randomized: repeat so a lucky run cannot hide a violation.
    const RUNS = 20;

    await test('C4: a special doctor never shares a day with a conflicting doctor', () => {
        reset(w);
        setInput(w, 'chkRoleBased', true);
        setInput(w, 'inputDoctorRoles', 'A:R1,B:R1,C:R2,D:R2');
        setInput(w, 'inputDefaultRoleSlots', 'R1:1,R2:1');
        setInput(w, 'inputConflicts', 'A:D, B:D');
        setInput(w, 'chkUseSpecialRule', true);
        setInput(w, 'inputSpecialDocs', 'D');
        setInput(w, 'inputSpecialDays', '31');
        for (let k = 0; k < RUNS; k++) {
            const r = candidate();
            const clashes = r.schedule.filter((row) => {
                const n = names(row);
                return n.includes('D') && (n.includes('A') || n.includes('B'));
            });
            assert.strictEqual(clashes.length, 0, `${clashes.length} of 31 days put D with A or B`);
            assert.ok(
                r.schedule.every((row) => !names(row).includes('__SHORTAGE__')),
                'fallback left a hole'
            );
        }
    });

    await test('C4: a special doctor obeys the rest window', () => {
        reset(w);
        setInput(w, 'chkUseSpecialRule', true);
        setInput(w, 'inputSpecialDocs', 'D');
        setInput(w, 'inputSpecialDays', '3');
        for (let k = 0; k < RUNS; k++) {
            const has = candidate()
                .schedule.slice(0, 3)
                .map((row) => names(row).includes('D'));
            assert.ok(!(has[0] && has[1]) && !(has[1] && has[2]), `D on consecutive days: ${has}`);
        }
    });

    await test('C4: a special doctor skips an off day and the day before it', () => {
        reset(w);
        setInput(w, 'chkUseSpecialRule', true);
        setInput(w, 'inputSpecialDocs', 'D');
        setInput(w, 'inputSpecialDays', '5');
        setInput(w, 'inputOffDutyPeriod', '0');
        w.eval(`offData = [{ id: 1, date: '3', names: 'D' }];`);
        for (let k = 0; k < RUNS; k++) {
            const has = candidate()
                .schedule.slice(0, 5)
                .map((row) => names(row).includes('D'));
            assert.ok(!has[1] && !has[2], `D on day 2 or 3: ${has}`);
        }
    });

    // One doctor's forbidden partner is needed for another slot: the lock must give way, not the pair rule
    const SHORT = '__SHORTAGE__';
    const roster = async () => {
        await w.generateSchedule();
        await settle(w);
        return snap(w, 'globalResult.schedule').map(names);
    };
    const lockAllMonth = (docs) => {
        setInput(w, 'chkUseSpecialRule', true);
        setInput(w, 'inputSpecialDocs', docs);
        setInput(w, 'inputSpecialDays', '31');
    };
    const together = (rows, ...pairs) =>
        rows.flatMap((n, i) =>
            pairs.some(([a, b]) => n.includes(a) && n.includes(b)) ? [`${i + 1}: ${n}`] : []
        );

    for (const slots of ['R2:1, R1:1', 'R1:1, R2:1'])
        await test(`lock: S steps aside when only their forbidden partner can fill R1 (${slots})`, async () => {
            reset(w, ['A', 'S', 'D', 'E']);
            setInput(w, 'inputOffDutyPeriod', '0');
            setInput(w, 'chkRoleBased', true);
            setInput(w, 'inputDoctorRoles', 'A:R1, S:R2, D:R2, E:R2');
            setInput(w, 'inputDefaultRoleSlots', slots);
            setInput(w, 'inputConflicts', 'A:S');
            lockAllMonth('S');
            const rows = await roster();
            assert.deepStrictEqual(together(rows, ['A', 'S']), []);
            assert.ok(!rows.flat().includes(SHORT), 'stepping aside left a hole');
        });

    await test('lock: with blanks allowed, S does not empty the slot of a forbidden partner', async () => {
        reset(w, ['A', 'B', 'S', 'D', 'E']);
        setInput(w, 'inputOffDutyPeriod', '0');
        setInput(w, 'chkAllowBlankDays', true);
        setInput(w, 'chkRoleBased', true);
        setInput(w, 'inputDoctorRoles', 'A:R1, B:R1, S:R2, D:R2, E:R2');
        setInput(w, 'inputDefaultRoleSlots', 'R2:1, R1:1');
        setInput(w, 'inputConflicts', 'A:S, B:S');
        lockAllMonth('S');
        const rows = await roster();
        assert.deepStrictEqual(together(rows, ['A', 'S'], ['B', 'S']), []);
        assert.strictEqual(rows.flat().filter((n) => n === SHORT).length, 0, 'blank slots');
    });

    await test('lock: S has two forbidden partners and the day needs both', async () => {
        reset(w, ['S', 'A', 'B', 'C']);
        setInput(w, 'inputOffDutyPeriod', '0');
        setInput(w, 'inputDefaultSlots', '3');
        setInput(w, 'inputConflicts', 'A:S, B:S');
        lockAllMonth('S');
        assert.deepStrictEqual(together(await roster(), ['A', 'S'], ['B', 'S']), []);
    });

    await test('lock: a second pool doctor is used before a forbidden pair, and it is reported', async () => {
        reset(w, ['S', 'D', 'A']);
        setInput(w, 'inputOffDutyPeriod', '0');
        setInput(w, 'inputConflicts', 'A:S, A:D');
        lockAllMonth('S, D');
        assert.deepStrictEqual(together(await roster(), ['A', 'S'], ['A', 'D']), []);
        const kinds = new Set(snap(w, 'globalResult.relaxations').map((r) => r.kind));
        assert.ok(kinds.has('special') && !kinds.has('conflict'), [...kinds].join());
    });

    await test('lock: a conflict that costs nobody a slot does not loosen the lock', async () => {
        const kept = [];
        for (const conflicts of ['', 'A:S']) {
            reset(w, ['A', 'S', 'D', 'E', 'F', 'G']);
            setInput(w, 'inputConflicts', conflicts);
            lockAllMonth('S');
            const rows = await roster();
            if (conflicts) assert.deepStrictEqual(together(rows, ['A', 'S']), []);
            assert.ok(!rows.flat().includes(SHORT), 'empty slot');
            kept.push(rows.filter((n) => n.includes('S')).length);
        }
        assert.ok(kept[0] > 0, 'S never on duty');
        assert.strictEqual(
            kept[1],
            kept[0],
            `S on duty ${kept[0]} days, ${kept[1]} with the conflict`
        );
    });

    // Day 2: B and E cannot do the night, so once D is on, only C can without a forbidden pair
    await test('a doctor with no forbidden pair is kept for the slot only they can fill', () => {
        reset(w, ['A', 'B', 'D', 'C', 'E']);
        setInput(w, 'inputOffDutyPeriod', '0');
        setInput(w, 'inputDefaultSlots', '3');
        setInput(w, 'chkShiftBased', true);
        setInput(w, 'inputConflicts', 'A:D');
        w.eval(
            `offData = [{ id: 1, date: '1', names: 'C' }, { id: 2, date: '3', names: 'B, E' }];`
        );
        assert.strictEqual(names(candidate().schedule[1]).join(), 'D,B,C');
    });

    // F has no forbidden pair. Stepping aside for the R1 slot would leave them a duty short of 8.
    await test('lock: a doctor with no forbidden pair still gets their quota', async () => {
        reset(w, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
        setInput(w, 'chkAllowBlankDays', true);
        setInput(w, 'chkRoleBased', true);
        setInput(w, 'inputDoctorRoles', 'A:R1, B:R1, C:R2, D:R2, E:R2, F:R2, G:R2, H:R2');
        setInput(w, 'inputDefaultRoleSlots', 'R1:1, R2:2');
        setInput(w, 'inputRoleQuotas', 'R1:11, R2:8');
        setInput(w, 'inputConflicts', 'A:B');
        lockAllMonth('A, B, F');
        w.eval(`offData = [
            { id: 1, date: '28', names: 'G, H' },
            { id: 2, date: '4', names: 'F' },
            { id: 3, date: '6', names: 'F' },
            { id: 4, date: '20', names: 'B' },
        ];`);
        assert.strictEqual((await roster()).flat().filter((n) => n === 'F').length, 8);
    });

    // S has to work with A to reach the minimum: refusing the roster would be worse than the warning
    await test('lock: the minimum per doctor still wins over the pair rule', async () => {
        reset(w, ['A', 'S', 'D', 'E']);
        setInput(w, 'inputOffDutyPeriod', '0');
        setInput(w, 'inputMinNightShifts', '5');
        setInput(w, 'chkRoleBased', true);
        setInput(w, 'inputDoctorRoles', 'A:R1, S:R2, D:R2, E:R2');
        setInput(w, 'inputDefaultRoleSlots', 'R2:1, R1:1');
        setInput(w, 'inputConflicts', 'A:S');
        lockAllMonth('S');
        const rows = await roster();
        assert.ok(rows.filter((n) => n.includes('S')).length >= 5);
    });

    done();
})();
