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

    for (const midway of [false, true])
        await test(`C3: a locked doctor removed ${midway ? 'between passes' : 'as a run starts'} raises no error`, async () => {
            reset(w);
            setInput(w, 'chkUseSpecialRule', true);
            setInput(w, 'inputSpecialDocs', 'D');
            setInput(w, 'inputSpecialDays', '31');
            const pass = w.generateSingleScheduleCandidate;
            let calls = 0;
            w.generateSingleScheduleCandidate = (...args) => {
                if (++calls === 1 && midway) setTimeout(() => w.removeDoctor(3)); // at the next pause
                return pass(...args);
            };
            const run = w.generateSchedule();
            if (!midway) w.removeDoctor(3);
            await run;
            w.generateSingleScheduleCandidate = pass;
            assert.deepStrictEqual(
                w.toasts.filter((t) => t.isError),
                []
            );
            assert.ok(!snap(w, 'globalResult.schedule').flatMap(names).includes('D'));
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
    const daysOffExcept = (days) =>
        Array.from({ length: 31 }, (_, i) => i + 1)
            .filter((day) => !days.includes(day))
            .join(', ');
    const tally = (rows) => {
        const count = {};
        rows.flat().forEach((n) => (count[n] = (count[n] || 0) + 1));
        return count;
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
        const day2 = names(candidate().schedule[1]);
        assert.deepStrictEqual(together([day2], ['A', 'D']), []);
        assert.ok(!day2.includes(SHORT), `day 2: ${day2}`);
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
        const r2 = { C: 8, D: 8, E: 8, F: 8, G: 8, H: 8 };
        assert.deepStrictEqual(tally(await roster()), { A: 11, B: 11, ...r2, [SHORT]: 23 });
    });

    // D is off on day 2, so only C can do the night of day 1. Passes that go for the quotas first put
    // C in the afternoon and leave the night to B, A's forbidden partner, or to nobody.
    for (const [locked, days, quota] of [
        ['C', [1, 2], 1],
        ['', [1, 2, 5, 6, 7, 8], 3],
    ])
        for (const blank of [false, true])
            await test(`quotas: C is kept for the night, ${locked ? 'locked' : 'no lock'}, blanks ${blank ? 'on' : 'off'}`, async () => {
                reset(w, ['A', 'E', 'D', 'C', 'B', 'F']);
                setInput(w, 'inputOffDutyPeriod', '0');
                setInput(w, 'chkAllowBlankDays', blank);
                setInput(w, 'chkShiftBased', true);
                setInput(w, 'chkRoleBased', true);
                setInput(w, 'inputDoctorRoles', 'A:R1, E:R1, D:R2, C:R2, B:R2, F:R2');
                setInput(w, 'inputDefaultRoleSlots', 'R1:1, R2:2');
                setInput(w, 'inputRoleQuotas', `R1:${quota}, R2:${quota}`);
                setInput(w, 'inputConflicts', 'A:B');
                setInput(w, 'inputNoDuty', daysOffExcept(days));
                setInput(w, 'chkUseSpecialRule', !!locked);
                setInput(w, 'inputSpecialDocs', locked);
                setInput(w, 'inputSpecialDays', '1');
                w.eval(`offData = [
                    { id: 1, date: '1', names: 'E, F' },
                    { id: 2, date: '2', names: 'D' },
                    ${locked ? '' : "{ id: 3, date: '6', names: 'C' }, { id: 4, date: '8', names: 'C' },"}
                ];`);
                const rows = (await roster()).filter((_, i) => days.includes(i + 1));
                assert.deepStrictEqual(together(rows, ['A', 'B']), []);
                assert.deepStrictEqual(
                    tally(rows),
                    Object.fromEntries([...'ABCDEF'].map((doc) => [doc, quota]))
                );
            });

    // The first 301 passes stay as they were
    await test('quotas: the extra passes come after the usual 301, and only with a pair', async () => {
        const pass = w.generateSingleScheduleCandidate;
        const quota = 'A:16, B:16, C:15, D:15';
        for (const [conflicts, quotas, extra] of [
            ['A:B', quota, 101],
            ['A:A', quota, 0],
            ['', quota, 0],
            ['A:B', '', 0],
        ]) {
            reset(w);
            setInput(w, 'inputConflicts', conflicts);
            setInput(w, 'inputSinglePoolQuota', quotas);
            const calls = [];
            w.generateSingleScheduleCandidate = (randomness, config) => {
                calls.push([randomness, !!config.keepRoom]);
                return pass(randomness, config);
            };
            await w.generateSchedule();
            w.generateSingleScheduleCandidate = pass;
            assert.deepStrictEqual(
                calls,
                Array.from({ length: 301 + extra }, (_, i) => [i % 301 ? 0.85 : 0, i >= 301]),
                `pair "${conflicts}", quotas "${quotas}"`
            );
        }
    });

    // In each of these an extra pass scores higher by giving up something the usual 301 passes had.
    // due: a letter per duty owed · best: pairs together, empty slots, duties missing
    const R1AB = 'A:R1, B:R1, C:R2, D:R2, E:R2, F:R2, G:R2, H:R2';
    const twoShifts = { chkShiftBased: true, inputAfternoonSlots: '0' };
    const byRole = (slots) => ({ chkRoleBased: true, inputDefaultRoleSlots: slots });
    for (const [what, docs, days, inputs, off, due, best] of [
        [
            'a minimum met with a pair is not refused for an empty slot',
            'ABCDE',
            [1, 5, 6, 7],
            { ...byRole('R1:1, R2:1'), inputMinNightShifts: '1', inputConflicts: 'A:C' },
            { 1: 'A', 5: 'D, E', 7: 'B, C' },
            'ABCDE',
            [1, 0, 0],
        ],
        [
            'a minimum met with three pairs is not refused for a missed duty',
            'ABCDE',
            [1, 5],
            { ...byRole('R1:1, R2:3'), inputMinNightShifts: '1', inputConflicts: 'A:C, A:D, A:E' },
            { 1: 'A' },
            'ABCDE',
            [3, 0, 0],
        ],
        [
            'the only quota is kept',
            'ABCD',
            [1, 2],
            {
                ...twoShifts,
                chkAllowBlankDays: true,
                inputSinglePoolQuota: 'A:1',
                inputConflicts: 'A:B',
            },
            { 1: 'D', 2: 'A, C' },
            'A',
            [0, 1, 0],
        ],
        [
            'quotas met with a pair do not turn into an empty slot',
            'ABCD',
            [1, 2],
            {
                ...twoShifts,
                ...byRole('R1:1, R2:1'),
                inputRoleQuotas: 'R1:1, R2:1',
                inputConflicts: 'A:C',
            },
            { 1: 'D', 2: 'A' },
            'ABCD',
            [1, 0, 0],
        ],
        [
            'two pairs do not turn into three',
            'ABCDEFGH',
            [1, 5, 8],
            {
                ...byRole('R1:1, R2:2'),
                inputRoleQuotas: 'R1:1, R2:1',
                inputConflicts: 'A:C, A:D, A:E, A:F, A:G',
            },
            { 1: 'E, F, G, H', 5: 'H', 8: 'A' },
            'ABCDEFGH',
            [2, 0, 0],
        ],
        [
            'a quota set for one role is kept',
            'ABCD',
            [1, 5],
            {
                ...byRole('R1:1, R2:2'),
                chkAllowBlankDays: true,
                inputRoleQuotas: 'R1:1',
                inputConflicts: 'A:C, A:D',
            },
            { 5: 'A' },
            'AB',
            [0, 2, 0],
        ],
        [
            'one missed duty does not turn into two',
            'ABCD',
            [1, 5, 8],
            {
                chkAllowBlankDays: true,
                inputSinglePoolQuota: 'A:3',
                inputConflicts: 'A:B, A:C',
            },
            { 1: 'D', 8: 'A' },
            'AAA',
            [0, 1, 1],
        ],
    ])
        await test(`extra passes: ${what}`, async () => {
            reset(w, [...docs]);
            setInput(w, 'inputDoctorRoles', R1AB.split(', ').slice(0, docs.length).join(', '));
            setInput(w, 'inputOffDutyPeriod', days.length > 3 ? '1' : '0');
            setInput(w, 'inputNoDuty', daysOffExcept(days));
            Object.entries(inputs).forEach(([id, value]) => setInput(w, id, value));
            w.eval(
                `offData = ${JSON.stringify(
                    Object.entries(off).map(([date, who], i) => ({ id: i + 1, date, names: who }))
                )}`
            );
            if (docs.length === 8)
                w.eval(`extraSlotsData = [
                    { id: 1, date: '5', slots: 'R2:3, R1:1' }, { id: 2, date: '8', slots: 'R2:1' },
                ];`);
            await w.generateSchedule();
            assert.ok(w.eval('!!globalResult'), `refused: ${w.toasts.at(-1)?.msg}`);
            const rows = snap(w, 'globalResult.schedule').map(names);
            const foesOfA = inputs.inputConflicts.replace(/A:|, /g, '');
            const withA = rows.filter((n) => n.includes('A')).flat();
            const count = tally(rows);
            const missing = [...new Set(due)].reduce(
                (n, doc) => n + Math.max(0, due.split(doc).length - 1 - (count[doc] || 0)),
                0
            );
            assert.deepStrictEqual(
                [withA.filter((n) => foesOfA.includes(n)).length, count[SHORT] || 0, missing],
                best,
                `${rows}`
            );
        });

    // Made-up rosters, morning then night. B works in all three, but never at night in `missed`
    await test('extra passes: neither a missed night nor a lower score wins', async () => {
        reset(w, ['A', 'B', 'C']);
        const days = [1, 3, 5];
        const inputs = { ...twoShifts, inputMinNightShifts: '1', inputConflicts: 'A:B' };
        Object.entries(inputs).forEach(([id, value]) => setInput(w, id, value));
        setInput(w, 'inputNoDuty', daysOffExcept(days));
        const met = 'CA CB AC';
        const missed = 'AC BC CA';
        const other = 'CB CA BC';
        // The roster and score of pass n: the baseline, the 300 usual ones, then the extra ones
        const plan = (n) =>
            n === 1 ? [missed, -3] : n <= 301 ? [met, -1] : n === 302 ? [missed, 0] : [other, -2];
        const { generateSingleScheduleCandidate: pass, scoreSchedule: score } = w;
        let n = 0;
        w.scoreSchedule = () => plan(n)[1];
        w.generateSingleScheduleCandidate = (_, config) => {
            const made = pass(0, config);
            const rows = plan(++n)[0].split(' ');
            const none = { A: 0, B: 0, C: 0 };
            days.forEach((day, k) =>
                made.schedule[day - 1].selectedDocs.forEach((slot, i) => (slot.name = rows[k][i]))
            );
            const tCounts = { ...none, ...tally(rows.map((row) => [...row])) };
            const nCounts = { ...none, ...tally(rows.map((row) => row[1])) };
            return { ...made, relaxations: [], tCounts, nCounts };
        };
        await w.generateSchedule();
        Object.assign(w, { generateSingleScheduleCandidate: pass, scoreSchedule: score });
        assert.ok(w.eval('!!globalResult'), `refused: ${w.toasts.at(-1)?.msg}`);
        const shown = snap(w, 'globalResult.schedule').map(names);
        assert.strictEqual(days.map((day) => shown[day - 1].join('')).join(' '), met);
    });

    // Day 2: picking C from the locked pair holds A back, and nobody else can do R1
    await test('lock: a minimum is not refused when the other locked doctor fits', async () => {
        reset(w, ['A', 'C', 'D', 'E']);
        setInput(w, 'inputOffDutyPeriod', '0');
        setInput(w, 'inputMinNightShifts', '1');
        setInput(w, 'chkAllowBlankDays', true);
        setInput(w, 'chkRoleBased', true);
        setInput(w, 'inputDoctorRoles', 'A:R1, C:R2, D:R2, E:R2');
        setInput(w, 'inputDefaultRoleSlots', 'R1:1, R2:1');
        setInput(w, 'inputConflicts', 'D:E');
        setInput(w, 'inputNoDuty', daysOffExcept([1, 2, 3]));
        lockAllMonth('A, C');
        setInput(w, 'inputSpecialStartDay', '2');
        setInput(w, 'inputSpecialDays', '2');
        w.eval(`offData = [{ id: 1, date: '1', names: 'C' }];`);
        await w.generateSchedule();
        setInput(w, 'inputSpecialStartDay', '1'); // reset() leaves this field alone
        assert.ok(w.eval('!!globalResult'), `refused: ${w.toasts.at(-1)?.msg}`);
        const count = tally(snap(w, 'globalResult.schedule').map(names));
        assert.ok(!count[SHORT] && ['A', 'C', 'D', 'E'].every((doc) => count[doc] >= 1));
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
