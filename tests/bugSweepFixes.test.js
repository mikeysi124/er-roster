const assert = require('assert');
const {
    loadApp,
    reset: baseReset,
    settle,
    setInput,
    snap,
    drawToasts,
    runner,
    sleep,
    validIdx,
} = require('./domHarness');
// No rest window: these tests make arbitrary edits, which the override validator would reject inside one
const reset = (w, docs) => {
    baseReset(w, docs);
    setInput(w, 'inputOffDutyPeriod', '0');
};

(async () => {
    const w = await loadApp();
    const d = w.document;
    const { test, done } = runner('bugSweepFixes');
    const grab = () => {
        const g = { blob: null };
        w.URL.createObjectURL = (b) => ((g.blob = b), 'blob:x');
        w.URL.revokeObjectURL = () => {};
        w.HTMLAnchorElement.prototype.click = () => {};
        g.read = () =>
            new Promise((r) => {
                const f = new w.FileReader();
                f.onload = () => r(f.result);
                f.readAsText(g.blob);
            });
        return g;
    };
    const names = (day) => snap(w, `globalResult.schedule[${day - 1}].selectedDocs.map(s=>s.name)`);

    await test('L1 custom range: DD/MM/YYYY chips map to range day indexes', async () => {
        reset(w);
        setInput(w, 'chkCustomDateRange', true);
        d.getElementById('chkCustomDateRange').dispatchEvent(new w.Event('change'));
        setInput(w, 'inputStartDate', '2026-12-28');
        setInput(w, 'inputEndDate', '2027-01-05');
        setInput(w, 'inputNoDuty', '01/01/2027, 25/06/2030');
        setInput(w, 'inputSpecialHols', '31/12/2026');
        await w.generateSchedule();
        const rows = snap(w, 'globalResult.schedule.map(r=>({n:r.isNoDuty,h:r.isHoliday}))');
        assert.strictEqual(rows[4].n, true, 'day 5 (01/01/2027) is no-duty');
        assert.ok(!rows[0].n, 'day 1 is not no-duty');
        assert.strictEqual(rows[3].h, true, 'day 4 (31/12/2026) is a special holiday');
        assert.strictEqual(rows.filter((r) => r.n).length, 1, 'out-of-range token dropped');
    });

    await test('L2 undo after removeDoctor leaves no ghost doctor', async () => {
        reset(w);
        await w.generateSchedule();
        w.updateDoctorAssignment(5, 1, validIdx(w, 5, 1, 0));
        w.removeDoctor(0);
        await settle(w);
        w.undoLastAction();
        for (let i = 1; i <= 31; i++) assert.ok(!names(i).includes('A'), `A on day ${i}`);
        const sumTotal = snap(w, 'globalResult.summary.reduce((a,s)=>a+s.total,0)');
        const gridTotal = snap(
            w,
            "globalResult.schedule.reduce((a,r)=>a+r.selectedDocs.filter(s=>s.name&&s.name!=='-'&&s.name!=='__SHORTAGE__').length,0)"
        );
        assert.strictEqual(sumTotal, gridTotal);
    });

    await test('L3 an export during a run is of its roster, after a failed run of the one displayed', async () => {
        reset(w);
        await w.generateSchedule();
        const g = grab();
        const record = w.showToast;
        const onScreen = drawToasts(w);
        const wrote = [];
        w.XLSX = {
            utils: { aoa_to_sheet: (rows) => rows, book_new: () => ({}), book_append_sheet() {} },
            writeFile: (_wb, name) => wrote.push(name),
        };
        Object.defineProperty(w.navigator, 'clipboard', {
            value: { writeText: async (text) => wrote.push(text.split('\n').slice(0, 2).join()) },
            configurable: true,
        });
        // Leaving a field to press one of these starts the run
        const pressAll = async () => {
            g.blob = null;
            wrote.length = 0;
            w.toasts.length = 0;
            const run = w.generateSchedule();
            for (let i = 0; i < 2; i++) {
                w.exportToExcel();
                w.exportCalendar('apple');
                w.copyScheduleForExcel();
                w.copySummary();
            }
            assert.ok(w.eval('isCalculating') && !g.blob && !wrote.length, 'not of this run');
            await run;
            await sleep(5);
        };
        setInput(w, 'inputMonth', '2');
        setInput(w, 'inputSpecialHols', '30'); // no such day, and that must stay on screen to the end
        await pressAll();
        let st = (await g.read()).split('\r\n').filter((l) => /^DTSTART/.test(l));
        assert.ok(st[0].includes('20260201'), st[0]);
        assert.strictEqual(wrote.length, 3, `once each: ${wrote}`);
        assert.strictEqual(wrote[0], 'OnCall_Month_2_Year_2026.xlsx');
        assert.match(wrote[1], /,01\/02\/2026/);
        assert.match(wrote[2], /2\/2026/);
        assert.match(onScreen(), /copy success!\nIgnored date "30"/);

        // No doctor has the role asked for: the solver gives up, and what it says stays on screen
        setInput(w, 'inputSpecialHols', '');
        setInput(w, 'chkRoleBased', true);
        setInput(w, 'inputDoctorRoles', 'A:R1, B:R1, C:R1, D:R1');
        setInput(w, 'inputDefaultRoleSlots', 'R9:1');
        await pressAll();
        assert.ok(!g.blob && !wrote.length, 'a run that made no roster gives no file');
        assert.match(onScreen(), /Critical Coverage Error/);
        setInput(w, 'chkRoleBased', false);
        await w.generateSchedule();
        assert.ok(!g.blob && !wrote.length, 'nor does the next run write it');
        // failed run: bad quota
        setInput(w, 'inputMonth', '1');
        await w.generateSchedule();
        setInput(w, 'inputMonth', '3');
        setInput(w, 'inputSinglePoolQuota', 'A:1');
        await w.generateSchedule();
        assert.strictEqual(w.eval('scheduleDates[0].getMonth()'), 0, 'dates restored');
        w.exportCalendar('apple');
        st = (await g.read()).split('\r\n').filter((l) => /^DTSTART/.test(l));
        assert.ok(st[0].includes('2026'), st[0]);
        assert.ok(st[0].includes('0101'), st[0]);
        // That run fails at once, before a press can wait for it: the toast has to tell the two apart
        const why = w.eval('runWarnings.at(-1)');
        const older = /^\.ics downloaded.*\nIt is the roster on screen, from earlier settings/;
        assert.match(onScreen(), older);
        assert.ok(why && onScreen().endsWith(`\n${why}`), onScreen());
        setInput(w, 'inputMonth', '1');
        w.exportCalendar('apple');
        assert.match(onScreen(), older, 'the month is the same, the settings are not');
        setInput(w, 'inputSinglePoolQuota', '');
        await w.generateSchedule();
        w.exportCalendar('apple');
        assert.match(onScreen(), /^\.ics downloaded.*$/);
        w.showToast = record;
    });

    await test('L3 a press is for what was chosen then, and the toast tells what came after it', async () => {
        reset(w);
        await w.generateSchedule();
        const g = grab();
        const files = [];
        w.HTMLAnchorElement.prototype.click = function () {
            files.push(this.download);
        };
        const record = w.showToast;
        const onScreen = drawToasts(w);
        const press = (who) => {
            d.getElementById('selectCalendarScope').value = who;
            d.getElementById('btnCalendarApple').click();
        };
        const change = (id, value) => {
            setInput(w, id, value);
            return w.generateSchedule();
        };
        const written = async () => {
            const start = /DTSTART[^:]*:(\d{6})/.exec(await g.read())[1];
            return [files.splice(0).join(), start].join(' ');
        };
        let run = change('inputMonth', '2');
        press('person:A');
        press('person:B');
        press('person:B');
        await run;
        assert.strictEqual(await written(), 'schedule-A.ics,schedule-B.ics 202602');
        assert.match(onScreen(), /^\.ics downloaded.*$/);

        // The roster a press was for never comes when something changes before the run is over
        const late = /^\.ics downloaded.*\nYou pressed export or copy before your last change/;
        run = change('inputMonth', '3');
        press('all');
        change('inputMonth', '4');
        await run;
        assert.strictEqual(await written(), 'schedule-Everyone.ics 202604');
        assert.match(onScreen(), late);
        // An edit by hand is such a change to a run of the same month, when it came after the press
        const edit = () => {
            const shown = names(7)[0]; // Tuesday 7 April: on a weekend no one else is free
            w.updateDoctorAssignment(7, 0, validIdx(w, 7, 0, 2));
            assert.notStrictEqual(names(7)[0], shown);
        };
        run = change('inputSpecialHols', '9');
        press('all');
        edit();
        await run;
        assert.match(onScreen(), late);
        run = change('inputSpecialHols', '10');
        edit();
        press('all');
        await run;
        assert.match(onScreen(), /^\.ics downloaded.*$/, 'edited, then pressed');
        run = change('inputSpecialHols', '11');
        w.addOffRow(); // empty, so it starts no run
        press('all');
        await run;
        assert.match(onScreen(), /^\.ics downloaded.*$/, 'a row added, then pressed');
        run = change('inputMonth', '5');
        press('all');
        edit();
        change('inputMonth', '6');
        change('inputMonth', '5');
        await run;
        assert.match(onScreen(), /^\.ics downloaded.*$/, 'the roster of May, as asked');
        run = change('inputMonth', '6');
        press('all');
        change('inputMonth', '7');
        press('all');
        await run;
        assert.match(onScreen(), /^\.ics downloaded.*$/, 'pressed again after the change');
        files.length = 0;
        w.removeDoctor(3);
        press('person:D');
        await settle(w);
        assert.deepStrictEqual(files, [], 'the calendar of one who left is not that of everyone');
        assert.match(onScreen(), /^No duties for this selection/);

        // What the run said is still there after a toast that takes its place
        const clipboard = (value) =>
            Object.defineProperty(w.navigator, 'clipboard', { value, configurable: true });
        clipboard({ writeText: () => Promise.reject(new Error('denied')) });
        run = change('inputSpecialHols', '32');
        w.copySummary();
        await run;
        await sleep(5);
        assert.match(onScreen(), /^Copy failed\nIgnored date "32"/);
        setInput(w, 'inputSpecialHols', '');
        await change('inputYear', '12');
        const why = onScreen();
        assert.match(why, /^Enter a valid year/);
        w.open = () => null; // a pop-up blocker
        for (const [again, said] of [
            [() => press('all'), /^\.ics downloaded.*\nIt is the roster on screen, from earlier/],
            [d.getElementById('btnCalendarGoogle').onclick, /^Pop-up blocked.*\nIt is the roster/],
            [w.exportConfigJSON, /^This file .*not the roster on screen/],
            [w.copySummary, /^Copy failed\n/],
            [() => clipboard(undefined) && w.copySummary(), /^Clipboard is not available/],
        ]) {
            again();
            await sleep(5);
            assert.match(onScreen(), said);
            assert.ok(onScreen().endsWith(`\n${why}`), onScreen());
        }
        // The browser may answer when the next run goes on, which has nothing to do with that reason
        let deny;
        clipboard({ writeText: () => new Promise((_, reject) => (deny = reject)) });
        w.copySummary();
        run = change('inputYear', '2026');
        deny(new Error('denied'));
        await run;
        assert.match(onScreen(), /\nCopy failed$/);
        await change('inputYear', '12');
        setInput(w, 'inputSpecialHols', '33');
        run = change('inputYear', '2026');
        press('all');
        await run;
        assert.match(onScreen(), /^\.ics downloaded.*\nIgnored date "33"[^\n]*$/, 'said once');
        setInput(w, 'inputSpecialHols', '');
        setInput(w, 'inputStartDate', '2026-03-05');
        setInput(w, 'inputEndDate', '2026-03-01');
        w.eval('isCustomDateRange = true');
        w.handleCustomDateRangeChange();
        press('all');
        assert.match(onScreen(), /from earlier settings.*\nStart date must be before end date$/);
        w.showToast = record;
    });

    await test('L4 edit and copies work after a failed run', async () => {
        reset(w);
        await w.generateSchedule();
        setInput(w, 'inputSinglePoolQuota', 'A:1');
        await w.generateSchedule();
        const di = validIdx(w, 5, 0, 3);
        const picked = snap(w, 'globalResult.doctors')[di];
        w.updateDoctorAssignment(5, 0, di);
        assert.strictEqual(names(5)[0], picked);
        assert.strictEqual(d.querySelector('#btn-day-5-slot-0 span.truncate').textContent, picked);
        assert.deepStrictEqual(snap(w, 'manualOverrides[5]'), { 0: picked });
        const sumTotal = snap(w, 'globalResult.summary.reduce((a,s)=>a+s.total,0)');
        const gridTotal = snap(
            w,
            "globalResult.schedule.reduce((a,r)=>a+r.selectedDocs.filter(s=>s.name&&s.name!=='-'&&s.name!=='__SHORTAGE__').length,0)"
        );
        assert.strictEqual(sumTotal, gridTotal);
        w.copyScheduleForExcel();
        w.copySummary();
        const g = grab();
        w.exportCalendar('apple');
        assert.ok(g.blob, 'calendar exported');
    });

    await test('L5 sanitizeName rejects marker names', () => {
        assert.strictEqual(w.eval("sanitizeName('-')"), '');
        assert.strictEqual(w.eval("sanitizeName('__SHORTAGE__')"), '');
        assert.strictEqual(w.eval("sanitizeName(' Dr-A ')"), 'Dr-A');
    });

    await test('L6 removeDoctor strips the stale quota entry', async () => {
        reset(w);
        setInput(w, 'inputSinglePoolQuota', 'A:3, B:3, C:3, D:3');
        w.removeDoctor(0);
        await settle(w);
        const v = d.getElementById('inputSinglePoolQuota').value;
        assert.ok(!/(^|,\s*)A:/.test(v), v);
        assert.ok(/B:3/.test(v), v);
        assert.ok(
            ![...d.querySelectorAll('#structuredSinglePoolQuotasContainer *')].some(
                (e) => e.value === 'A' || e.textContent.trim() === 'A'
            )
        );
    });

    done();
})();
