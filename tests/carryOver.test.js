// Rest and night->morning rules must hold across the month boundary, for every roster the user ticked as
// real ("Continue from the open roster") and for no other.
const assert = require('assert');
const { loadApp, reset, settle, setInput, snap, importJSON } = require('./domHarness');

(async () => {
    const w = await loadApp();
    // The roster on screen is real, so tick it, then go to another month
    const gen = async (month) => {
        setInput(w, 'chkContinueRoster', true);
        setInput(w, 'inputMonth', String(month));
        await w.generateSchedule();
        await settle(w);
    };
    const names = (row) => row.selectedDocs.map((s) => s.name);
    const rows = () => snap(w, 'globalResult.schedule');

    const start = async () => {
        reset(w, ['A', 'B']);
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
        reset(w, ['A', 'B']);
        setInput(w, 'inputYear', '2026');
        setInput(w, 'inputDefaultSlots', '1');
        setInput(w, 'inputOffDutyPeriod', '0');
        await gen(1);
        const last = names(rows()[rows().length - 1])[0];
        await gen(2);
        const co = snap(w, 'globalResult.config.carryOver');
        assert.ok(co.dutiesByDoctor[last].pop().holiday);
        assert.ok(!names(rows()[0]).includes(last));
    });

    await test('night then next-day morning is blocked across the boundary', async () => {
        reset(w, ['A', 'B', 'C']);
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
        reset(w, ['A', 'B', 'C']);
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
        reset(w, docs);
        setInput(w, 'inputDefaultSlots', '1');
        setInput(w, 'inputOffDutyPeriod', String(gap));
        setInput(w, 'inputYear', '2026');
        await change('inputMonth', '12');
        if (ticked) await change('chkContinueRoster', true);
        return rows().map(names);
    };
    // What the roster on screen was told about the days before it, next to what those days really were
    const told = () =>
        Object.entries(snap(w, 'globalResult.config.carryOver')?.dutiesByDoctor || {})
            .flatMap(([doc, duties]) => duties.map((d) => `${d.date} ${doc}`))
            .sort();
    const lastSix = (dec, end = 31) =>
        dec.slice(end - 6, end).map((n, i) => `2026-12-${end - 5 + i} ${n[0]}`);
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
        reset(w, ['A', 'B', 'C', 'D', 'E']);
        setInput(w, 'inputDefaultSlots', '1');
        setInput(w, 'inputOffDutyPeriod', '3');
        setInput(w, 'chkCustomDateRange', true);
        w.eval('isCustomDateRange = true');
        setInput(w, 'inputStartDate', '2026-12-01');
        await change('inputEndDate', '2026-12-31');
        await change('chkContinueRoster', true);
        const dec = rows().map(names);
        await change('inputEndDate', '2027-01-31');
        await change('inputStartDate', '2027-01-01');
        assert.strictEqual(firstDay(), '2027-01-01');
        assert.deepStrictEqual(told(), lastSix(dec));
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
        reset(w, ['A', 'B', '__proto__']);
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
    const ticked = () => w.document.getElementById('chkContinueRoster').checked;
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
        assert.match(
            note().textContent,
            /26\/12\/2026 to 31\/12\/2026.*\n.*no earlier duty on a ticked roster: F$/m
        );
        await change('chkContinueRoster', true); // F is on January now, but still not on December
        await w.generateSchedule();
        assert.match(note().textContent, /no earlier duty on a ticked roster: F$/m);
        await change('chkContinueRoster', false);
        w.removeDoctor(['A', 'B', 'C', 'D', 'E'].findIndex((d) => d !== last));
        await settle(w);
        assert.strictEqual(snap(w, 'doctors').length, 5);
        assert.deepStrictEqual(restBroken(dec, rows().map(names), 3), []);
        assert.deepStrictEqual(told(), lastSix(dec));
    });

    await test('a doctor list changed before the month leaves the ticked roster as it was', async () => {
        const dec = await december();
        w.removeDoctor(4); // December is made again, for four
        await settle(w);
        assert.ok(!ticked());
        assert.match(note().textContent, /differs from the ticked roster/);
        await january();
        assert.deepStrictEqual(told(), lastSix(dec));
        assert.deepStrictEqual(restBroken(dec, rows().map(names), 3), []);
    });

    await test('a roster left without the tick counts only when the user asks for it', async () => {
        const dec = await december(undefined, undefined, false);
        await january();
        assert.deepStrictEqual(told(), []);
        assert.match(note().textContent, /does not count the duties of 26\/12\/2026/);
        await change('chkContinueRoster', true); // speaks for January, not for December
        await w.generateSchedule();
        assert.deepStrictEqual(told(), []);
        assert.ok(shown(note()) && shown(button()));
        await w.countPreviousRoster();
        assert.deepStrictEqual(told(), lastSix(dec));
        assert.deepStrictEqual(restBroken(dec, rows().map(names), 3), []);
        assert.match(note().textContent, /counts the duties of 26\/12\/2026/);
        assert.ok(!shown(button()));
    });

    await test('the tick belongs to one roster', async () => {
        const dec = await december();
        await change('inputMonth', '11');
        assert.ok(!ticked(), 'November was never ticked');
        await change('inputMonth', '12');
        assert.deepStrictEqual(rows().map(names), dec);
        assert.ok(ticked(), 'December is back, the same as before');
        await change('chkContinueRoster', false);
        await january();
        assert.deepStrictEqual(told(), []);
        assert.ok(shown(button()));
    });

    await test('coming back to a ticked month without its manual edits does not replace it', async () => {
        await december();
        const docs = ['A', 'B', 'C', 'D', 'E'];
        const before = rows().map(names);
        const editor = docs.find((d) => !before.slice(-4).flat().includes(d));
        w.updateDoctorAssignment(31, 0, docs.indexOf(editor));
        const dec = rows().map(names);
        await change('inputMonth', '11');
        await change('inputMonth', '12');
        assert.deepStrictEqual(rows().map(names), before);
        assert.ok(!ticked());
        assert.match(note().textContent, /differs from the ticked roster/);
        await january();
        assert.deepStrictEqual(told(), lastSix(dec));
    });

    await test('the note is silent when there is nothing to say, and dates follow the language', async () => {
        await december(undefined, undefined, false);
        assert.ok(!shown(note()));
        await change('chkContinueRoster', true);
        assert.ok(!shown(note()));
        await change('inputMonth', '5');
        assert.match(note().textContent, /does not continue from a ticked one/);
        assert.ok(!shown(button()));
        await january();
        w.eval("currentLang = 'th'; renderResults(); currentLang = 'en'");
        assert.match(note().textContent, /31\/12\/2569/);
    });

    await test('the sample the page opens on is never offered', async () => {
        const fresh = await loadApp();
        const next = snap(
            fresh,
            'addDays(isoLocal(globalResult.dates[globalResult.dates.length - 1]), 1)'
        );
        setInput(fresh, 'inputYear', next.slice(0, 4));
        setInput(fresh, 'inputMonth', String(+next.slice(5, 7)));
        await fresh.generateSchedule();
        assert.strictEqual(snap(fresh, 'isoLocal(globalResult.dates[0])'), next);
        assert.strictEqual(snap(fresh, 'globalResult.config.carryOver'), null);
        assert.ok(!shown(fresh.document.getElementById('carryNote')));
    });

    const range = async (start, end) => {
        await change('chkCustomDateRange', true);
        await change('inputStartDate', start);
        await change('inputEndDate', end);
    };
    const EIGHT = [...'ABCDEFGH'];
    // December for eight, then its last two days again because whoever had the 30th cannot come
    const redo = async (gap = 6) => {
        setInput(w, 'inputStartDate', '');
        setInput(w, 'inputEndDate', '');
        const dec = await december(EIGHT, gap);
        await range('2026-12-30', '2026-12-31');
        assert.deepStrictEqual(told(), lastSix(dec, 29));
        w.eval(`offData = [{ id: 1, date: '30/12/2026', names: '${names(rows()[0])[0]}' }]`);
        await w.generateSchedule();
        assert.deepStrictEqual(told(), lastSix(dec, 29));
        const redone = [...dec.slice(0, 29), ...rows().map(names)];
        assert.deepStrictEqual(restBroken(dec.slice(0, 29), redone.slice(29), gap), []);
        assert.notDeepStrictEqual(redone, dec);
        return { dec, redone };
    };

    await test('redoing the last two days: January counts the redone ones once they are ticked', async () => {
        const { dec, redone } = await redo(2);
        assert.match(note().textContent, /differs from the ticked roster/);
        await change('chkContinueRoster', true);
        assert.ok(!note().textContent.includes('differs'));
        await change('chkCustomDateRange', false); // the month view makes the whole of December again
        await january();
        assert.deepStrictEqual(told(), lastSix(redone));
        assert.deepStrictEqual(restBroken(redone, rows().map(names), 2), []);

        await redo(2); // not ticked this time: the redone days were given up
        await change('chkCustomDateRange', false);
        await january();
        assert.deepStrictEqual(told(), lastSix(dec));
    });

    await test('redoing the last days of a month that was never ticked offers that month', async () => {
        setInput(w, 'inputStartDate', '');
        setInput(w, 'inputEndDate', '');
        const dec = await december(EIGHT, 6, false);
        await range('2026-12-30', '2026-12-31');
        await w.generateSchedule();
        assert.deepStrictEqual(told(), []);
        assert.match(
            note().textContent,
            /does not count the duties of 24\/12\/2026 to 29\/12\/2026/
        );
        await w.countPreviousRoster();
        assert.deepStrictEqual(told(), lastSix(dec, 29));
        assert.deepStrictEqual(restBroken(dec.slice(0, 29), rows().map(names), 6), []);
        // The 30th and 31st are being redone: the old ones must not become real with the rest
        assert.deepStrictEqual(Object.keys(snap(w, 'globalResult.config.realDays')).slice(-2), [
            '2026-12-28',
            '2026-12-29',
        ]);
    });

    await test('counting a left-out roster later adds only the days no ticked one has', async () => {
        setInput(w, 'inputStartDate', '');
        setInput(w, 'inputEndDate', '');
        const dec = await december(EIGHT, 6, false);
        await range('2026-12-28', '2026-12-29');
        const middle = rows().map(names);
        assert.notDeepStrictEqual(middle, dec.slice(27, 29));
        await change('chkContinueRoster', true);
        await change('chkCustomDateRange', false); // the whole of December again, still not ticked
        await january();
        assert.deepStrictEqual(told(), lastSix([...dec.slice(0, 27), ...middle], 29).slice(4));
        assert.match(
            note().textContent,
            /does not count the duties of 26\/12\/2026 to 31\/12\/2026 except 28\/12\/2026, 29\/12\/2026/
        );
        await w.countPreviousRoster();
        const all = [...dec.slice(0, 27), ...middle, ...dec.slice(29)];
        assert.deepStrictEqual(told(), lastSix(all));
        assert.deepStrictEqual(restBroken(all, rows().map(names), 6), []);
        assert.ok(!shown(button()));
    });

    await test('days missing between two ticked rosters are named', async () => {
        setInput(w, 'inputStartDate', '');
        setInput(w, 'inputEndDate', '');
        await december(EIGHT, 6, false);
        await range('2026-12-26', '2026-12-27');
        await change('chkContinueRoster', true);
        await change('inputEndDate', '2026-12-31');
        await change('inputStartDate', '2026-12-30');
        await change('chkContinueRoster', true);
        await change('inputEndDate', '2027-01-31');
        await change('inputStartDate', '2027-01-01');
        assert.deepStrictEqual(
            told().map((s) => s.slice(8, 10)),
            ['26', '27', '30', '31']
        );
        assert.match(
            note().textContent,
            /counts the duties of 26\/12\/2026 to 31\/12\/2026 except 28\/12\/2026, 29\/12\/2026 from/
        );
        assert.match(note().textContent, /with no duty on those days: \w, \w, \w, \w$/m);
    });

    await test('moving the first redone day back still counts the days before it', async () => {
        const { dec } = await redo();
        await change('inputStartDate', '2026-12-29');
        assert.deepStrictEqual(told(), lastSix(dec, 28));
        assert.deepStrictEqual(restBroken(dec.slice(0, 28), rows().map(names), 6), []);
        // Chrome announces 2 December while 28 is being typed
        await change('inputStartDate', '2026-12-02');
        await change('inputStartDate', '2026-12-28');
        assert.deepStrictEqual(told(), lastSix(dec, 27));
        assert.deepStrictEqual(restBroken(dec.slice(0, 27), rows().map(names), 6), []);
    });

    await test('two days between the rosters: what falls in the six days before still counts', async () => {
        setInput(w, 'inputStartDate', '');
        setInput(w, 'inputEndDate', '');
        const dec = await december(EIGHT, 6);
        await range('2027-01-03', '2027-01-31');
        assert.deepStrictEqual(told(), lastSix(dec).slice(2));
        assert.match(note().textContent, /28\/12\/2026 to 31\/12\/2026/);
        assert.deepStrictEqual(restBroken([...dec, [], []], rows().map(names), 6), []);
    });

    await test('a doctor left out of a short roster still rests in the next one', async () => {
        setInput(w, 'inputStartDate', '');
        setInput(w, 'inputEndDate', '');
        const dec = await december(EIGHT, 6);
        await range('2026-12-30', '2026-12-31');
        const away = dec[28][0];
        w.removeDoctor(EIGHT.indexOf(away));
        await settle(w);
        await change('chkContinueRoster', true);
        const all = [...dec.slice(0, 29), ...rows().map(names)];
        await change('inputEndDate', '2027-01-31');
        await change('inputStartDate', '2027-01-01');
        w.addDoctor(away);
        await settle(w);
        assert.ok(told().includes(`2026-12-29 ${away}`), told().join());
        assert.deepStrictEqual(told(), lastSix(all));
        assert.deepStrictEqual(restBroken(all, rows().map(names), 6), []);
        assert.ok(!note().textContent.includes('no earlier duty'));
    });

    await test('the tick is about the roster on screen, so a config file neither stores nor sets it', async () => {
        await december(['A', 'B', 'C']);
        const saved = snap(w, 'getCurrentConfig()');
        assert.ok(!('chkContinueRoster' in saved.checkboxes));
        await importJSON(w, saved);
        assert.ok(ticked(), 'the same roster came back');
        saved.checkboxes.chkContinueRoster = true;
        saved.inputs.inputMonth = '11';
        delete saved.realDays; // the days before December
        await importJSON(w, saved);
        assert.ok(!ticked(), 'November was never ticked');
    });

    // A file goes to another page, or comes back to this one after a different December
    const fresh = await loadApp();
    const save = () => snap(w, 'getCurrentConfig()');
    const screen = (page) => snap(page, 'globalResult.schedule');
    const toldOn = (page) =>
        Object.entries(snap(page, 'globalResult.config.carryOver')?.dutiesByDoctor || {})
            .flatMap(([doc, duties]) => duties.map((d) => `${d.date} ${doc}`))
            .sort();
    const JAN_FILE_DAYS = [26, 27, 28, 29, 30, 31].map((d) => `2026-12-${d}`);

    await test('a saved January that counted December comes back the same on a fresh page', async () => {
        for (const shift of [false, true]) {
            const dec = await december(shift ? EIGHT : undefined, shift ? 1 : 3);
            if (shift) {
                await change('chkShiftBased', true);
                await change('chkContinueRoster', true);
            }
            await january();
            const file = save();
            assert.deepStrictEqual(Object.keys(file.realDays), JAN_FILE_DAYS);
            await importJSON(fresh, { ...file, realDays: undefined });
            assert.notDeepStrictEqual(screen(fresh), rows(), 'December makes no difference here');
            fresh.eval('globalResult = null');
            await importJSON(fresh, file);
            assert.deepStrictEqual(screen(fresh), rows());
            assert.deepStrictEqual(toldOn(fresh), told());
            if (!shift) assert.deepStrictEqual(told(), lastSix(dec));
        }
        assert.match(
            fresh.document.getElementById('carryNote').textContent,
            /counts the duties of 26\/12\/2026 to 31\/12\/2026/
        );
        // January itself was not ticked, so the file does not say it is real
        assert.ok(!fresh.document.getElementById('chkContinueRoster').checked);
    });

    await test('after an import the note speaks of the days in the file, not of the whole month', async () => {
        await december(EIGHT, 6);
        await january();
        assert.ok(!note().textContent.includes('no earlier duty'), 'all eight worked in December');
        const file = save();
        fresh.eval('globalResult = null');
        await importJSON(fresh, file);
        const text = fresh.document.getElementById('carryNoteText').textContent;
        assert.ok(!text.includes('no earlier duty'), text);
        assert.match(text, /with no duty on those days: \w, \w$/m); // 6 days, one doctor a day
    });

    await test('the days in a file replace those of the December ticked on this page', async () => {
        const dec = await december();
        await january();
        const jan = rows();
        const file = save();
        const other = await december(['E', 'D', 'C', 'B', 'A']);
        assert.notDeepStrictEqual(lastSix(other), lastSix(dec));
        await importJSON(w, file);
        assert.deepStrictEqual(rows(), jan);
        assert.deepStrictEqual(told(), lastSix(dec));

        // Two of the six days were not counted: they stay out, whatever this page has for them
        await december(['E', 'D', 'C', 'B', 'A']);
        file.realDays['2026-12-28'] = null;
        delete file.realDays['2026-12-29'];
        await importJSON(w, file);
        assert.deepStrictEqual(
            told(),
            lastSix(dec).filter((s) => !/-2[89] /.test(s))
        );
    });

    await test('a January that counted nothing comes back so, and the ticked December is offered', async () => {
        await december(undefined, undefined, false);
        await january();
        const jan = rows();
        const file = save();
        assert.deepStrictEqual(Object.keys(file.realDays), JAN_FILE_DAYS);
        assert.deepStrictEqual([...new Set(Object.values(file.realDays))], [null]);
        const dec = await december();
        await importJSON(w, file);
        assert.deepStrictEqual(rows(), jan);
        assert.deepStrictEqual(told(), []);
        assert.match(note().textContent, /does not count the duties of 26\/12\/2026/);
        await w.countPreviousRoster();
        assert.deepStrictEqual(told(), lastSix(dec));
    });

    await test('a file from before the days were saved leaves what this page has ticked', async () => {
        const dec = await december();
        const file = save();
        delete file.realDays;
        Object.assign(file.inputs, { inputMonth: '1', inputYear: '2027' });
        await importJSON(w, file);
        assert.deepStrictEqual(told(), lastSix(dec));
    });

    await test('a file saved before its roster is made, or after it was refused, has the days too', async () => {
        const dec = await december();
        setInput(w, 'inputMonth', '1');
        setInput(w, 'inputYear', '2027');
        const run = w.generateSchedule();
        const early = save();
        await run;
        const jan = rows();
        fresh.eval('globalResult = null');
        await importJSON(fresh, early);
        assert.deepStrictEqual(screen(fresh), jan);

        await december();
        setInput(w, 'inputMinNightShifts', '60'); // more than a month can give
        await january();
        assert.strictEqual(firstDay(), '2026-12-01', 'January should have been refused');
        const refused = save();
        fresh.eval('globalResult = null');
        await importJSON(fresh, refused);
        assert.strictEqual(snap(fresh, 'globalResult'), null, 'refused on this page as well');
        setInput(fresh, 'inputMinNightShifts', '0');
        await fresh.generateSchedule();
        assert.deepStrictEqual(screen(fresh), jan);
        assert.deepStrictEqual(toldOn(fresh), lastSix(dec));
    });

    await test('a file saved without a period says nothing about the days before it', async () => {
        const dec = await december();
        setInput(w, 'inputStartDate', '');
        setInput(w, 'inputEndDate', '');
        await change('chkCustomDateRange', true);
        const file = save();
        assert.deepStrictEqual(file.realDays, {});
        await importJSON(w, file); // opens, and leaves what this page has ticked
        await range('2027-01-01', '2027-01-31');
        assert.deepStrictEqual(told(), lastSix(dec));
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
