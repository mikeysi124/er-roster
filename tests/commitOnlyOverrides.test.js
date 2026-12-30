// Imported overrides and doctor-removal pruning apply only when a run commits.
const assert = require('assert');
const {
    loadApp,
    reset: baseReset,
    settle,
    setInput,
    snap,
    importJSON,
    runner,
} = require('./domHarness');

// No rest window so a different doctor is a legal edit
const reset = (w, docs) => {
    baseReset(w, docs);
    w.document.getElementById('inputOffDutyPeriod').value = '0';
};

(async () => {
    const w = await loadApp();
    const { test, done } = runner('commitOnlyOverrides');
    const names = (d) => snap(w, `globalResult.schedule[${d - 1}].selectedDocs.map(s=>s.name)`);
    // Apply an edit the validator accepts at (day, slot 0); returns the doctor's name
    const edit = (day) => {
        const all = snap(w, 'globalResult.doctors');
        const cur = snap(w, `globalResult.schedule[${day - 1}].selectedDocs[0].name`);
        const i = all.findIndex(
            (n) => n !== cur && w.validateManualAssignment(w.eval('resultConfig()'), day, 0, n).ok
        );
        assert.ok(i >= 0, `no valid doctor for day ${day}`);
        w.updateDoctorAssignment(day, 0, i);
        return all[i];
    };
    const failQuota = async () => {
        setInput(w, 'inputSinglePoolQuota', 'A:1');
        await w.generateSchedule();
        assert.ok(w.toasts.slice(-1)[0].isError, 'the run must fail');
    };

    await test('S1 failed run after import leaves displayed result, edits and undo untouched', async () => {
        reset(w);
        await w.generateSchedule();
        const d5 = edit(5);
        const cfg = JSON.parse(JSON.stringify(snap(w, 'getCurrentConfig()')));
        cfg.inputs.inputMonth = '2';
        cfg.inputs.inputSinglePoolQuota = 'A:1';
        cfg.manualOverrides = { 10: { 0: 'B' } };
        const day10 = names(10);
        await importJSON(w, cfg);
        assert.ok(w.toasts.slice(-1)[0].isError, 'import run fails');
        assert.deepStrictEqual(snap(w, 'manualOverrides'), { 5: { 0: d5 } });
        assert.strictEqual(snap(w, 'undoStack.length'), 1);
        edit(7);
        w.undoLastAction();
        assert.deepStrictEqual(names(10), day10);
        assert.strictEqual(names(5)[0], d5);
        assert.deepStrictEqual(snap(w, 'manualOverrides'), { 5: { 0: d5 } });
    });

    await test('S1 successful import adopts imported overrides and clears undo', async () => {
        reset(w);
        await w.generateSchedule();
        edit(5);
        const cfg = JSON.parse(JSON.stringify(snap(w, 'getCurrentConfig()')));
        // Adopted overrides are re-validated against the new roster: use a doctor legal on day 10
        const free = snap(w, 'globalResult.doctors').find(
            (n) => w.validateManualAssignment(w.eval('resultConfig()'), 10, 0, n).ok
        );
        assert.ok(free, 'no legal doctor for day 10');
        cfg.manualOverrides = { 10: { 0: free } };
        await importJSON(w, cfg);
        assert.deepStrictEqual(snap(w, 'manualOverrides'), { 10: { 0: free } });
        assert.strictEqual(snap(w, 'undoStack.length'), 0);
        assert.strictEqual(names(10)[0], free);
    });

    await test('a saved file holds the edits the next run will apply, not those of the last one', async () => {
        const saved = () => snap(w, 'getCurrentConfig()').manualOverrides;
        reset(w);
        await w.generateSchedule();
        const jan = { 5: { 0: edit(5) } };
        assert.deepStrictEqual(saved(), jan);
        setInput(w, 'inputYear', '');
        assert.deepStrictEqual(saved(), jan, 'an empty year is no other month');
        setInput(w, 'inputYear', '2026');
        setInput(w, 'inputMonth', '2');
        assert.deepStrictEqual(saved(), {}, 'January edits would land on February days');
        await failQuota();
        assert.deepStrictEqual(saved(), {});

        // An import that was refused still waits: its edits, then the run that takes them
        const cfg = snap(w, 'getCurrentConfig()');
        cfg.manualOverrides = { 10: { 0: 'B' } };
        await importJSON(w, cfg);
        assert.deepStrictEqual(snap(w, 'manualOverrides'), jan, 'the import must be refused');
        assert.deepStrictEqual(saved(), { 10: { 0: 'B' } });
        setInput(w, 'inputSinglePoolQuota', '');
        const run = w.generateSchedule();
        assert.deepStrictEqual(saved(), { 10: { 0: 'B' } });
        await run;
        assert.strictEqual(names(10)[0], 'B');
        assert.deepStrictEqual(saved(), { 10: { 0: 'B' } });
    });

    await test('an export says when the roster on screen is not the one in the file', async () => {
        w.HTMLAnchorElement.prototype.click = () => {}; // jsdom cannot download
        const said = () => {
            w.toasts.length = 0;
            w.exportConfigJSON();
            return w.toasts[0].msg;
        };
        reset(w);
        await w.generateSchedule();
        const jan = { 5: { 0: edit(5) } };
        const screen = snap(w, 'globalResult.schedule');
        assert.match(said(), /exported successfully/);
        setInput(w, 'inputMonth', '2');
        await failQuota();
        assert.match(said(), /not the roster on screen/);
        setInput(w, 'inputMonth', '1');
        assert.match(said(), /not the roster on screen/, 'nor when only the quota was refused');
        // Going straight back to that month brings its roster and edits into the file again
        setInput(w, 'inputMonth', '3');
        setInput(w, 'inputSinglePoolQuota', '');
        const run = w.generateSchedule();
        assert.match(said(), /exported successfully/, 'the run is about to show that roster');
        setInput(w, 'inputMonth', '1');
        w.generateSchedule();
        await run;
        assert.match(said(), /exported successfully/);
        assert.deepStrictEqual(snap(w, 'globalResult.schedule'), screen);
        const file = snap(w, 'getCurrentConfig()');
        assert.deepStrictEqual(file.manualOverrides, jan);

        file.inputs.inputSinglePoolQuota = 'A:1';
        await importJSON(w, file); // refused, so it waits while the older roster stays
        assert.match(said(), /not the roster on screen/);
    });

    await test('S2 removeDoctor after a failed run keeps the edit until a run commits', async () => {
        reset(w);
        await w.generateSchedule();
        const d5 = edit(5);
        setInput(w, 'inputMonth', '2');
        await failQuota();
        w.removeDoctor(3);
        await settle(w);
        assert.deepStrictEqual(snap(w, 'globalResult.doctors'), ['A', 'B', 'C', 'D']);
        assert.strictEqual(names(5)[0], d5);
        edit(7);
        w.undoLastAction();
        assert.strictEqual(names(5)[0], d5, 'earlier edit must not revert');
    });

    await test('S2 a committed run prunes overrides of doctors no longer in the result', async () => {
        reset(w);
        setInput(w, 'inputOffDutyPeriod', '0'); // no rest window, so D is a valid edit somewhere
        await w.generateSchedule();
        const day = [3, 5, 7, 9, 11, 13, 15].find(
            (d) => w.validateManualAssignment(w.eval('resultConfig()'), d, 0, 'D').ok
        );
        assert.ok(day, 'no day where D is a valid edit');
        w.updateDoctorAssignment(day, 0, 3); // D
        assert.strictEqual(snap(w, 'manualOverrides')[day][0], 'D', 'edit to D must be accepted');
        w.removeDoctor(3);
        await settle(w);
        assert.deepStrictEqual(snap(w, 'globalResult.doctors'), ['A', 'B', 'C']);
        assert.deepStrictEqual(snap(w, 'manualOverrides'), {});
        assert.ok(!names(day).includes('D'));
    });

    done();
})();
