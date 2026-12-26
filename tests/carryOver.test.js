// Rest and night->morning rules must hold across the month boundary, once the user says the roster on
// screen is real ("Continue from the open roster").
const assert = require('assert');
const { loadApp, reset, settle, setInput, snap, importJSON } = require('./domHarness');

(async () => {
    const w = await loadApp();
    const gen = async (month) => {
        setInput(w, 'inputMonth', String(month));
        await w.generateSchedule();
        await settle(w);
    };
    const begin = (docs, ticked = true) => {
        reset(w, docs);
        setInput(w, 'chkContinueRoster', ticked);
    };
    const names = (row) => row.selectedDocs.map((s) => s.name);
    const rows = () => snap(w, 'globalResult.schedule');

    const start = async () => {
        begin(['A', 'B']);
        setInput(w, 'inputYear', '2026');
        setInput(w, 'inputDefaultSlots', '1');
        setInput(w, 'inputOffDutyPeriod', '1');
        await gen(1);
        const jan = rows();
        return names(jan[jan.length - 1])[0];
    };

    let failed = 0;
    const test = async (name, fn) => {
        try {
            await fn();
            console.log(`✅ [PASSED] ${name}`);
        } catch (e) {
            failed++;
            console.error(`❌ [FAILED] ${name}\n${e.message}`);
        }
    };

    await test('Feb 1 excludes the doctor who worked Jan 31', async () => {
        const last = await start();
        await gen(2);
        const feb1 = names(rows()[0]);
        assert.ok(!feb1.includes(last), `${last} worked Jan 31 and Feb 1`);
        assert.deepStrictEqual(feb1, [last === 'A' ? 'B' : 'A']);
    });

    await test('non-contiguous period gets no carry-over and day 1 is unconstrained', async () => {
        const last = await start();
        // April 1 is a Wednesday; forbid the other doctor so only the Jan 31 worker can take it
        w.eval(`offData = [{ id: 1, date: '1', names: '${last === 'A' ? 'B' : 'A'}' }]`);
        await gen(4);
        assert.strictEqual(snap(w, 'globalResult.config.carryOver'), null);
        assert.deepStrictEqual(names(rows()[0]), [last]);
    });

    await test('regenerating the same period keeps its carry-in', async () => {
        const last = await start();
        await gen(2);
        await gen(2);
        assert.ok(snap(w, 'globalResult.config.carryOver'), 'carry-in lost');
        assert.ok(!names(rows()[0]).includes(last));
    });

    await test('manual edit of the last day is what carries over', async () => {
        const last = await start();
        const other = last === 'A' ? 'B' : 'A';
        w.eval(`globalResult.schedule[30].selectedDocs[0].name = '${other}'`);
        await gen(2);
        const co = snap(w, 'globalResult.config.carryOver');
        assert.deepStrictEqual(co.dutiesByDoctor[other].pop().date, '2026-01-31');
        assert.ok(!names(rows()[0]).includes(other));
    });

    await test('holiday spacing: Jan 31 and Feb 1 are weekend days, no gap needed otherwise', async () => {
        begin(['A', 'B']);
        setInput(w, 'inputYear', '2026');
        setInput(w, 'inputDefaultSlots', '1');
        setInput(w, 'inputOffDutyPeriod', '0');
        await gen(1);
        const last = names(rows()[rows().length - 1])[0];
        assert.ok(snap(w, 'globalResult.carryOver').dutiesByDoctor[last].pop().holiday);
        await gen(2);
        assert.ok(!names(rows()[0]).includes(last));
    });

    await test('night then next-day morning is blocked across the boundary', async () => {
        begin(['A', 'B', 'C']);
        setInput(w, 'inputYear', '2026');
        setInput(w, 'chkShiftBased', true);
        setInput(w, 'inputMorningSlots', '1');
        setInput(w, 'inputAfternoonSlots', '0');
        setInput(w, 'inputNightSlots', '1');
        setInput(w, 'inputOffDutyPeriod', '0');
        await gen(1);
        const jan = rows();
        const night = jan[jan.length - 1].selectedDocs[1].name;
        const offDoc = ['A', 'B', 'C'].find((d) => d !== night);
        w.eval(`offData = [{ id: 1, date: '1', names: '${offDoc}' }]`);
        await gen(2);
        const co = snap(w, 'globalResult.config.carryOver');
        assert.deepStrictEqual(
            co.dutiesByDoctor[night].filter((d) => d.date === '2026-01-31').map((d) => d.type),
            ['night']
        );
        assert.notStrictEqual(rows()[0].selectedDocs[0].name, night);
    });

    await test('day-1 rest relaxed by the carry-over is recorded as a spacing relaxation', async () => {
        begin(['A', 'B', 'C']);
        setInput(w, 'inputYear', '2026');
        setInput(w, 'inputDefaultSlots', '2');
        setInput(w, 'inputOffDutyPeriod', '2');
        await gen(1);
        w.eval(`globalResult.schedule[30].selectedDocs[0].name = 'B';
                globalResult.schedule[30].selectedDocs[1].name = 'C';`);
        await gen(2);
        const feb1 = names(rows()[0]);
        assert.ok(feb1.includes('A'), feb1.join());
        const broke = feb1.find((n) => n === 'B' || n === 'C');
        assert.ok(broke, 'expected a relaxed pick: ' + feb1.join());
        const rel = snap(w, 'globalResult.relaxations');
        assert.ok(
            rel.some((r) => r.day === 1 && r.kind === 'spacing' && r.doctors.includes(broke)),
            JSON.stringify(rel)
        );
    });

    // The year and the month are separate fields and each change makes its own roster, so the way from
    // December to January passes through a month nobody asked for. December must survive the detour.
    const change = async (id, value) => {
        setInput(w, id, value);
        w.document.getElementById(id).dispatchEvent(new w.Event('change', { bubbles: true }));
        await settle(w);
    };
    const december = async (docs = ['A', 'B', 'C', 'D', 'E'], gap = 3, ticked = true) => {
        begin(docs, ticked);
        setInput(w, 'inputDefaultSlots', '1');
        setInput(w, 'inputOffDutyPeriod', String(gap));
        setInput(w, 'inputYear', '2026');
        await change('inputMonth', '12');
        return rows().map(names);
    };
    const restBroken = (before, after, gap) =>
        [...before, ...after].flatMap((n, i, all) =>
            i >= before.length && all.slice(i - gap, i).some((m) => m.includes(n[0]))
                ? [`${n[0]} on day ${i - before.length + 1}`]
                : []
        );
    const firstDay = () => snap(w, 'isoLocal(globalResult.dates[0])');

    const ROUTES = {
        'month, then year': [
            ['inputMonth', '1'],
            ['inputYear', '2027'],
        ],
        'year, then month': [
            ['inputYear', '2027'],
            ['inputMonth', '1'],
        ],
        'month stepped down one at a time, then year': [
            ...[11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((m) => ['inputMonth', String(m)]),
            ['inputYear', '2027'],
        ],
    };
    for (const [route, steps] of Object.entries(ROUTES))
        await test(`December still counts in January: ${route}`, async () => {
            const dec = await december();
            for (const [id, value] of steps) await change(id, value);
            assert.strictEqual(firstDay(), '2027-01-01');
            assert.ok(snap(w, 'globalResult.config.carryOver'), 'December forgotten');
            assert.deepStrictEqual(restBroken(dec, rows().map(names), 3), []);
        });

    await test('December still counts when a custom range moves its end date first', async () => {
        begin(['A', 'B', 'C', 'D', 'E']);
        setInput(w, 'inputDefaultSlots', '1');
        setInput(w, 'inputOffDutyPeriod', '3');
        setInput(w, 'chkCustomDateRange', true);
        w.eval('isCustomDateRange = true');
        setInput(w, 'inputStartDate', '2026-12-01');
        await change('inputEndDate', '2026-12-31');
        const dec = rows().map(names);
        await change('inputEndDate', '2027-01-31');
        await change('inputStartDate', '2027-01-01');
        assert.strictEqual(firstDay(), '2027-01-01');
        assert.deepStrictEqual(restBroken(dec, rows().map(names), 3), []);
    });

    await test('a manual edit on 31 December survives the detour', async () => {
        const dec = await december();
        const docs = ['A', 'B', 'C', 'D', 'E'];
        const editor = docs.find((d) => !dec.slice(-4).flat().includes(d));
        w.updateDoctorAssignment(31, 0, docs.indexOf(editor));
        assert.deepStrictEqual(names(rows()[30]), [editor]);
        await change('inputMonth', '1');
        await change('inputYear', '2027');
        const co = snap(w, 'globalResult.config.carryOver');
        assert.deepStrictEqual(co.dutiesByDoctor[editor].pop().date, '2026-12-31');
        assert.ok(!rows().slice(0, 3).map(names).flat().includes(editor));
    });

    await test('going back a month keeps what that month was given', async () => {
        const last = await start();
        await gen(2);
        await gen(3);
        await gen(2);
        assert.ok(!names(rows()[0]).includes(last), 'January forgotten');
    });

    await test('a doctor named __proto__ does not wipe what the others carry', async () => {
        begin(['A', 'B', '__proto__']);
        setInput(w, 'inputDefaultSlots', '1');
        setInput(w, 'chkAllowBlankDays', true);
        await gen(1);
        const last = names(rows()[30])[0];
        await gen(2);
        assert.ok(snap(w, 'globalResult.config.carryOver'), 'January forgotten');
        assert.ok(!names(rows()[0]).includes(last), `${last} worked Jan 31 and Feb 1`);
    });

    const note = () => w.document.getElementById('carryNote');
    const shown = (el) => !el.classList.contains('hidden');
    const button = () => w.document.getElementById('btnCountCarry');
    const january = async () => {
        await change('inputMonth', '1');
        await change('inputYear', '2027');
    };

    await test('a changed doctor list carries by name', async () => {
        const dec = await december();
        await january();
        const last = dec[30][0];
        w.addDoctor('F');
        await settle(w);
        assert.deepStrictEqual(restBroken(dec, rows().map(names), 3), []);
        assert.match(note().textContent, /26\/12\/2026 to 31\/12\/2026.*not on that roster: F/);
        w.removeDoctor(['A', 'B', 'C', 'D', 'E'].findIndex((d) => d !== last));
        await settle(w);
        assert.strictEqual(snap(w, 'doctors').length, 5);
        assert.deepStrictEqual(restBroken(dec, rows().map(names), 3), []);
        assert.ok(snap(w, 'globalResult.config.carryOver').dutiesByDoctor[last].length);
    });

    await test('a roster left without the tick counts only when the user asks for it', async () => {
        const dec = await december(undefined, undefined, false);
        await january();
        assert.strictEqual(snap(w, 'globalResult.config.carryOver'), null);
        assert.match(note().textContent, /does not count the duties of 26\/12\/2026/);
        // Ticked now, the box speaks for January. December may be the sample the page opened on.
        await change('chkContinueRoster', true);
        assert.strictEqual(snap(w, 'globalResult.config.carryOver'), null);
        assert.ok(shown(note()) && shown(button()));
        await w.countPreviousRoster();
        assert.deepStrictEqual(restBroken(dec, rows().map(names), 3), []);
        assert.match(note().textContent, /counts the duties of 26\/12\/2026/);
        assert.ok(shown(note()) && !shown(button()));
        await change('chkContinueRoster', false);
        assert.strictEqual(snap(w, 'globalResult.config.carryOver'), null);
        assert.ok(shown(button()));
    });

    await test('the note is silent when there is nothing to say, and dates follow the language', async () => {
        await december(undefined, undefined, false);
        assert.ok(!shown(note()));
        await change('chkContinueRoster', true);
        assert.match(note().textContent, /does not continue from another one/);
        assert.ok(!shown(button()));
        await january();
        w.eval("currentLang = 'th'; renderResults(); currentLang = 'en'");
        assert.match(note().textContent, /31\/12\/2569/);
    });

    const range = async (start, end) => {
        setInput(w, 'chkCustomDateRange', true);
        w.eval('isCustomDateRange = true');
        setInput(w, 'inputStartDate', start);
        await change('inputEndDate', end);
    };
    const EIGHT = [...'ABCDEFGH'];

    await test('redoing the last two days keeps the days before them, here and in the next month', async () => {
        const dec = await december(EIGHT, 6);
        await range('2026-12-30', '2026-12-31');
        for (let again = 0; again < 2; again++) {
            const redone = rows().map(names);
            assert.deepStrictEqual(restBroken(dec.slice(0, 29), redone, 6), []);
            await w.generateSchedule();
            await settle(w);
        }
        const all = [...dec.slice(0, 29), ...rows().map(names)];
        await change('inputEndDate', '2027-01-31');
        await change('inputStartDate', '2027-01-01');
        assert.deepStrictEqual(restBroken(all, rows().map(names), 6), []);
        assert.match(note().textContent, /26\/12\/2026 to 31\/12\/2026/);
    });

    await test('a doctor left out of a short roster still rests in the next one', async () => {
        const dec = await december(EIGHT, 6);
        await range('2026-12-30', '2026-12-31');
        const away = dec[28][0];
        w.removeDoctor(EIGHT.indexOf(away));
        await settle(w);
        const all = [...dec.slice(0, 29), ...rows().map(names)];
        await change('inputEndDate', '2027-01-31');
        await change('inputStartDate', '2027-01-01');
        w.addDoctor(away);
        await settle(w);
        assert.deepStrictEqual(restBroken(all, rows().map(names), 6), []);
        assert.ok(!note().textContent.includes('not on that roster'));
    });

    await test('the tick is about the roster on screen, so a config file neither stores nor sets it', async () => {
        begin(['A', 'B', 'C']);
        const saved = snap(w, 'getCurrentConfig()');
        assert.ok(!('chkContinueRoster' in saved.checkboxes));
        saved.checkboxes.chkContinueRoster = false;
        await importJSON(w, saved);
        assert.ok(w.document.getElementById('chkContinueRoster').checked);
    });

    await test('a partial result without config does not throw and carries nothing', async () => {
        w.eval(`
            globalResult = {
                schedule: [{ day: 1, selectedDocs: [{ name: 'A', role: 'Default' }] }],
                doctors: doctors.slice(),
                dates: [new Date(2026, 0, 31)],
            };
        `);
        const co = w.eval('parseUIConfig().carryOver');
        assert.strictEqual(co, null);
        w.eval('globalResult = { schedule: [], doctors: doctors.slice() };');
        assert.strictEqual(w.eval('parseUIConfig().carryOver'), null);
    });

    process.exit(failed ? 1 : 0);
})();
