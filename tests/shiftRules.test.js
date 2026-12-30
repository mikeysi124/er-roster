// er-roster fork: the five rules a real ER sheet needed on top of the app. Back-to-back holidays on
// request, a doctor kept off some shifts on some days (or on all of them), a senior on every shift,
// and nights that may run short. Judged from the table by the rules as written here.
const assert = require('assert');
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

const SHORTAGE = '__SHORTAGE__';

(async () => {
    const w = await loadApp();
    const { test, done } = runner('shiftRules');

    // January 2026: Thursday the 1st, weekends 3-4, 10-11, 17-18, 24-25, 31. No rest gap.
    const setup = (docs, { slots = [1, 1, 1], off = [], inputs = {}, ticks = {} } = {}) => {
        reset(w, docs);
        const [inputMorningSlots, inputAfternoonSlots, inputNightSlots] = slots;
        Object.entries({
            chkShiftBased: true,
            chkAllowBlankDays: true,
            inputOffDutyPeriod: 0,
            inputNightCap: 0,
            inputSpecialStartDay: 1,
            inputMorningSlots,
            inputAfternoonSlots,
            inputNightSlots,
            ...inputs,
            ...ticks,
        }).forEach(([id, v]) => setInput(w, id, typeof v === 'boolean' ? v : String(v)));
        w.eval(`offData = ${JSON.stringify(off.map((row, i) => ({ id: i + 1, ...row })))}`);
    };
    const names = () =>
        snap(w, 'globalResult.schedule').map((row) => row.selectedDocs.map((s) => s.name));
    const run = async () => {
        await w.generateSchedule();
        await settle(w);
        return names();
    };
    const count = (days, name) => days.flat().filter((n) => n === name).length;
    const verdict = (day, slot, doc) =>
        w.validateManualAssignment(w.eval('resultConfig()'), day, slot, doc);
    const errors = () => w.toasts.filter((t) => t.isError).map((t) => t.msg);

    await test('three doctors cover every weekend once back-to-back holidays are allowed', async () => {
        setup(['A', 'B', 'C']);
        const kept = await run();
        assert.ok(count(kept, SHORTAGE) >= 12, 'the rule is on until someone ticks the box');
        const [saturday] = kept[2];
        assert.strictEqual(verdict(4, 1, saturday).reason, 'holiday');

        setInput(w, 'chkAllowHolidayPairs', true);
        const allowed = await run();
        assert.strictEqual(count(allowed, SHORTAGE), 0);
        assert.deepStrictEqual(snap(w, 'globalResult.relaxations'), []);
        // The same swap by hand: Saturday's afternoon and night trade places
        const [, afternoon, night] = allowed[2];
        const swap = [
            { day: 3, slotIndex: 1, doc: night },
            { day: 3, slotIndex: 2, doc: afternoon },
        ];
        const { reason } = w.validateEdits(w.eval('resultConfig()'), swap);
        assert.notStrictEqual(reason, 'holiday');
    });

    await test('a doctor stays off the shifts named in a row, and only on its days', async () => {
        const off = [
            { date: '1-31', names: 'A, B', shifts: 'MN' }, // afternoons only
            { date: '5, 12-14', names: 'C, D', shifts: 'M' },
            { date: '9', names: 'E', shifts: 'A' },
        ];
        for (const chkAllowBlankDays of [true, false]) {
            setup(['A', 'B', 'C', 'D', 'E', 'F', 'G'], { off, ticks: { chkAllowBlankDays } });
            const days = await run();
            const shiftOf = (doc) => days.flatMap((d) => (d.includes(doc) ? [d.indexOf(doc)] : []));
            for (const doc of ['A', 'B']) assert.deepStrictEqual([...new Set(shiftOf(doc))], [1]);
            for (const day of [5, 12, 13, 14])
                assert.ok(!['C', 'D'].includes(days[day - 1][0]), `day ${day}: ${days[day - 1]}`);
            assert.notStrictEqual(days[8][1], 'E');
            assert.ok(shiftOf('C').includes(0), 'C never works a morning, on any other day either');
            assert.strictEqual(count(days, SHORTAGE), 0);
        }
    });

    await test('a morning off leaves the night before open, a whole day off does not', async () => {
        for (const [shifts, night] of [
            ['M', 'C'],
            [undefined, SHORTAGE],
        ]) {
            const off = [
                { date: '4', names: 'A, B' },
                { date: '5', names: 'C', shifts },
            ];
            setup(['A', 'B', 'C'], {
                slots: [0, 0, 1],
                off,
                ticks: { chkAllowHolidayPairs: true },
            });
            assert.strictEqual((await run())[3][0], night, `shifts ${shifts}`);
        }
    });

    await test('must-fill, a locked doctor and a manual edit keep to the shifts too', async () => {
        const off = [{ date: '1-31', names: 'A, B, X', shifts: 'N' }];
        setup(['A', 'B', 'X'], { off, ticks: { chkAllowBlankDays: false } });
        const forced = await run();
        assert.ok(
            forced.every((day) => day[2] === SHORTAGE && !day.slice(0, 2).includes(SHORTAGE))
        );

        // The locked doctor may not take the first slot of the day, so the lock goes to a later one
        setup(['A', 'B', 'C', 'D', 'X'], {
            off: [{ date: '1-31', names: 'X', shifts: 'M' }],
            inputs: { inputSpecialDocs: 'X', inputSpecialDays: 31 },
            ticks: { chkUseSpecialRule: true, chkAllowHolidayPairs: true },
        });
        const locked = await run();
        assert.ok(locked.every((day) => day.indexOf('X') !== 0));
        assert.strictEqual(count(locked, 'X'), 31, 'X is on every locked day');

        const refused = verdict(7, 0, 'X');
        assert.strictEqual(refused.ok, false);
        // X already works that day: look at a day X is free of, made by hand
        w.updateDoctorAssignment(8, locked[7].indexOf('X'), -1);
        assert.strictEqual(verdict(8, 0, 'X').reason, 'shiftOff');
        w.toasts.length = 0;
        w.updateDoctorAssignment(8, 0, 4);
        assert.match(errors().join(), /Not on this shift.*day 8, X does not work Morning/);
    });

    await test('every shift has a senior, or shows it is short', async () => {
        const seniors = ['A', 'B', 'C'];
        const inputs = { inputSeniorDocs: seniors.join(', ') };
        const ticks = { chkAllowHolidayPairs: true };
        const shifts = (day, size) => [0, 1, 2].map((k) => day.slice(k * size, k * size + size));
        const alone = (shift) => !shift.some((n) => seniors.includes(n) || n === SHORTAGE);

        // Exactly one senior for each shift: nobody may use up two of them on one shift
        setup(['A', 'B', 'C', 'H', 'I', 'J', 'K'], { slots: [2, 2, 2], inputs, ticks });
        const days = await run();
        assert.strictEqual(count(days, SHORTAGE), 0);
        assert.ok(!days.flatMap((d) => shifts(d, 2)).some(alone));

        // Two on leave: the shifts without a senior say so, blanks allowed or not
        for (const chkAllowBlankDays of [true, false]) {
            setup(['A', 'B', 'C', 'H', 'I', 'J', 'K'], {
                slots: [2, 2, 2],
                off: [{ date: '10-12', names: 'B, C' }],
                inputs,
                ticks: { ...ticks, chkAllowBlankDays },
            });
            const short = await run();
            assert.ok(!short.flatMap((d) => shifts(d, 2)).some(alone));
            for (const day of short.slice(9, 12)) {
                assert.strictEqual(count([day], SHORTAGE), 2, `${day}`);
                assert.strictEqual(new Set(day).size, 5, `${day}: the juniors still work`);
            }
        }
    });

    await test('the quotas of a few seniors last to the end of the month', async () => {
        // 93 shifts need one of the five, who have 120 duties: 27 to spare for a second senior
        const docs = 'ABCDEFGHIJKLMN'.split('');
        const quotas = docs.map((d, i) => `${d}:${i < 5 ? 24 : i < 7 ? 15 : 14}`).join(', ');
        setup(docs, {
            slots: [2, 3, 3],
            inputs: { inputSeniorDocs: 'A, B, C, D, E', inputSinglePoolQuota: quotas },
            ticks: { chkAllowHolidayPairs: true },
        });
        const days = await run();
        const short = days.flatMap((d, i) => (d.includes(SHORTAGE) ? [`${i + 1}: ${d}`] : []));
        assert.deepStrictEqual(short, []);
    });

    await test('a manual edit may not leave a shift without its senior', async () => {
        setup(['A', 'B', 'C', 'H', 'I', 'J', 'K', 'L'], {
            slots: [2, 2, 1],
            inputs: { inputSeniorDocs: 'A, B, C' },
            ticks: { chkAllowHolidayPairs: true },
        });
        const days = await run();
        const isSenior = (n) => 'ABC'.includes(n);
        const day = days.findIndex((d) => d.slice(0, 2).filter(isSenior).length === 1) + 1;
        const slot = days[day - 1].findIndex(isSenior);
        const free = ['H', 'I', 'J', 'K', 'L'].find((d) => !days[day - 1].includes(d));
        const config = w.eval('resultConfig()');
        const edit = (doc) => w.validateEdits(config, [{ day, slotIndex: slot, doc }]);
        assert.strictEqual(edit(free).reason, 'senior');
        assert.strictEqual(edit('-').reason, 'senior', 'an open slot does not say who is missing');
        assert.strictEqual(edit(SHORTAGE).ok, true);

        // Morning and afternoon seniors trading places is one edit, not two
        const later = 2 + days[day - 1].slice(2, 4).findIndex(isSenior);
        const swap = [
            { day, slotIndex: slot, doc: days[day - 1][later] },
            { day, slotIndex: later, doc: days[day - 1][slot] },
        ];
        assert.notStrictEqual(w.validateEdits(config, swap).reason, 'senior');
        w.toasts.length = 0;
        w.updateDoctorAssignment(day, slot, snap(w, 'doctors').indexOf(free));
        assert.match(errors().join(), new RegExp(`needs a senior.*day ${day}`, 'i'));
    });

    await test('nights that may run short take the empty slots, and are not a shortage', async () => {
        const docs = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
        const slots = [2, 2, 3]; // 217 a month, 20 doctors short of that
        const quotas = docs.map((d, i) => `${d}:${i < 7 ? 20 : 19}`).join(', ');
        const base = {
            inputs: { inputSinglePoolQuota: quotas },
            ticks: { chkAllowHolidayPairs: true },
        };
        setup(docs, { slots, ...base });
        const before = await run();
        assert.ok(
            count(
                before.map((d) => d.slice(0, 4)),
                SHORTAGE
            ) > 0,
            'any shift could be short'
        );

        for (const chkAllowBlankDays of [true, false]) {
            setup(docs, {
                slots,
                inputs: { ...base.inputs, inputNightOptional: 1 },
                ticks: { ...base.ticks, chkAllowBlankDays },
            });
            w.toasts.length = 0;
            const days = await run();
            assert.strictEqual(count(days, SHORTAGE), 0);
            assert.strictEqual(count(days, '-'), 20);
            assert.ok(
                days.every((d) => !d.slice(0, 6).includes('-')),
                'only the last night slot'
            );
            assert.deepStrictEqual(errors(), []);
            const open = days.flatMap((d, i) => (d[6] === '-' ? [i + 1] : []));
            assert.ok(open.some((d) => d <= 10) && open.some((d) => d > 21), `${open}`);
        }

        // Blanks off: the quotas may stay below the slots by the nights that may run short, no further
        setup(docs, {
            slots,
            inputs: { inputSinglePoolQuota: 'A:20, B:20', inputNightOptional: 1 },
            ticks: { chkAllowBlankDays: false },
        });
        w.toasts.length = 0;
        await w.generateSchedule();
        assert.match(errors().join(), /add 146 more shifts/); // 217 - 31 - 40
    });

    await test('without quotas a night runs short only when nobody is left', async () => {
        const off = [{ date: '7-9', names: 'D' }];
        setup(['A', 'B', 'C', 'D'], {
            slots: [1, 1, 2],
            off,
            inputs: { inputNightOptional: 1 },
            ticks: { chkAllowHolidayPairs: true, chkAllowBlankDays: false },
        });
        const days = await run();
        const open = days.flatMap((d, i) => (d[3] === '-' ? [i + 1] : []));
        assert.deepStrictEqual(open, [7, 8, 9]);
        assert.strictEqual(count(days, SHORTAGE), 0);
        assert.deepStrictEqual(snap(w, 'globalResult.relaxations'), [], 'no rule bends for it');
    });

    await test('a slot emptied by hand is short, except on a night that may run short', async () => {
        const short = () => parseInt(w.document.getElementById('statShortages').textContent, 10);
        const empty = (day, slot) => w.updateDoctorAssignment(day, slot, -2);
        setup(['A', 'B'], {
            slots: [0, 0, 1],
            inputs: { inputSeniorDocs: 'A' },
            ticks: { chkAllowHolidayPairs: true },
        });
        await run();
        empty(1, 0);
        assert.deepStrictEqual(names()[0], [SHORTAGE]);
        assert.strictEqual(short(), 1);

        // One of two nights may stay empty, and B is away on the 1st
        const docs = ['A', 'B', 'C', 'D'];
        setup(docs, {
            slots: [1, 0, 2],
            off: [{ date: '1', names: 'B, C' }],
            inputs: { inputNightOptional: 1 },
            ticks: { chkAllowHolidayPairs: true },
        });
        const [first] = await run();
        assert.strictEqual(first[2], '-');
        assert.strictEqual(short(), 0);
        const [morning, night] = first.map((n) => docs.indexOf(n));
        // From one night slot to the other: as many work the night as before
        const swap = [
            { day: 1, slotIndex: 1, docIndex: -2 },
            { day: 1, slotIndex: 2, docIndex: night },
        ];
        assert.strictEqual(w.applyPairedEdits(swap), true);
        assert.deepStrictEqual(names()[0], [first[0], '-', first[1]]);
        assert.strictEqual(short(), 0);
        // The morning doctor dragged onto the open night leaves a morning nobody works
        const drag = [
            { day: 1, slotIndex: 0, docIndex: -2 },
            { day: 1, slotIndex: 1, docIndex: morning },
        ];
        assert.strictEqual(w.applyPairedEdits(drag), true);
        assert.deepStrictEqual(names()[0], [SHORTAGE, first[0], first[1]]);
        assert.strictEqual(short(), 1);
        // The night may lose one of the two, not both. Back to automatic is an edit like any other
        empty(1, 1);
        assert.deepStrictEqual(names()[0], [SHORTAGE, '-', first[1]]);
        w.resetSlotToAuto(1, 2);
        assert.deepStrictEqual(names()[0], [SHORTAGE, SHORTAGE, '-']);
        assert.strictEqual(w.document.getElementById('statShortages').textContent, '2duties'); // on one day
        // Somebody back on the night, and one may be missing again: by hand, by undo, on screen too
        const cell = () => w.document.getElementById('btn-day-1-slot-1').getAttribute('aria-label');
        assert.match(cell(), /Shortage/);
        w.updateDoctorAssignment(1, 2, night);
        assert.deepStrictEqual(names()[0], [SHORTAGE, '-', first[1]]);
        assert.match(cell(), /Open/);
        assert.strictEqual(short(), 1);
        empty(1, 2);
        assert.deepStrictEqual(names()[0], [SHORTAGE, SHORTAGE, '-']);
        w.undoLastAction();
        assert.deepStrictEqual(names()[0], [SHORTAGE, '-', first[1]]);
        const saved = snap(w, 'getCurrentConfig()');
        assert.deepStrictEqual(saved.manualOverrides[1], { 0: '-', 1: '-', 2: first[1] });

        // A file made before says "open" for all of them; every edit in it stays
        const manualOverrides = { 1: { 0: '-', 1: '-', 2: '-' }, 2: { 0: SHORTAGE } };
        await importJSON(w, { ...saved, manualOverrides });
        assert.deepStrictEqual(names()[0], [SHORTAGE, SHORTAGE, '-']);
        assert.strictEqual(names()[1][0], SHORTAGE);
        assert.strictEqual(short(), 3);
        // Short because the user says so, not because the slot is empty: that stays
        w.updateDoctorAssignment(1, 1, -1);
        w.updateDoctorAssignment(1, 2, night);
        assert.deepStrictEqual(names()[0], [SHORTAGE, SHORTAGE, first[1]]);

        // Two on a night, one of them the senior: only the other may be missing without a word
        setup(['A', 'B', 'C', 'D'], {
            slots: [0, 0, 2],
            inputs: { inputNightOptional: 1, inputSeniorDocs: 'A' },
            ticks: { chkAllowHolidayPairs: true },
        });
        const days = await run();
        const day = days.findIndex((d) => d.includes('A') && !d.includes('-')) + 1;
        const senior = days[day - 1].indexOf('A');
        empty(day, 1 - senior);
        assert.strictEqual(names()[day - 1][1 - senior], '-');
        w.undoLastAction();
        empty(day, senior);
        assert.strictEqual(names()[day - 1][senior], SHORTAGE);
        // The morning's only senior may go to the open night: the morning then says who is missing
        setup(['A', 'B', 'C', 'D'], {
            slots: [2, 0, 2],
            off: [
                { date: '1', names: 'D' },
                { date: '2', names: 'A, B', shifts: 'M' }, // free to work the night before
            ],
            inputs: { inputNightOptional: 1, inputSeniorDocs: 'A, B' },
            ticks: { chkAllowHolidayPairs: true },
        });
        const [[lead, other, late, open]] = await run();
        assert.deepStrictEqual([other, open], ['C', '-']);
        const move = [
            { day: 1, slotIndex: 0, docIndex: -2 },
            { day: 1, slotIndex: 3, docIndex: docs.indexOf(lead) },
        ];
        assert.strictEqual(w.applyPairedEdits(move), true);
        assert.deepStrictEqual(names()[0], [SHORTAGE, 'C', late, lead]);

        // Outside shift mode "open" is what the user says it is
        setup(docs, { ticks: { chkShiftBased: false } });
        await run();
        empty(1, 0);
        assert.strictEqual(names()[0][0], '-');
        assert.strictEqual(short(), 0);
    });

    await test('the menu offers an open slot only where one can stay', async () => {
        const offered = (slot) => {
            const id = `tablecelldropdown-1-${slot}`;
            const table = w.document.getElementById(id).innerHTML;
            w.innerWidth = 390;
            w.openCellDropdown({ stopPropagation() {}, currentTarget: w.document.body }, id);
            w.innerWidth = 1024;
            const phone = w.document.getElementById('mobileDoctorList').innerHTML;
            w.closeMobileSheet();
            const has = (html) => html.includes(`updateDoctorAssignment(1, ${slot}, -2)`);
            assert.ok(phone.includes(`updateDoctorAssignment(1, ${slot}, -1)`), 'the sheet is up');
            assert.strictEqual(has(table), has(phone), `slot ${slot}: table and phone differ`);
            return has(table);
        };
        const docs = ['A', 'B', 'C', 'D', 'E', 'F'];
        for (const [chkShiftBased, inputNightOptional, want] of [
            [true, 0, [false, false, false, false]],
            [true, 1, [false, false, true, true]],
            [false, 0, [true, true]],
        ]) {
            setup(docs, {
                slots: [1, 1, 2],
                inputs: { inputNightOptional },
                ticks: { chkShiftBased },
            });
            await run();
            assert.deepStrictEqual(
                want.map((_, slot) => offered(slot)),
                want
            );
        }
    });

    await test('the copied table and the Excel file tell a short slot from an open one', async () => {
        let copied = '';
        Object.defineProperty(w.navigator, 'clipboard', {
            value: { writeText: async (t) => (copied = t) },
            configurable: true,
        });
        const sheets = [];
        w.XLSX = {
            utils: {
                aoa_to_sheet: (rows) => sheets.push(rows),
                book_new: () => ({}),
                book_append_sheet: () => {},
            },
            writeFile: () => {},
        };
        setup(['A', 'B'], {
            slots: [1, 0, 2],
            off: [{ date: '1', names: 'A, B' }],
            inputs: { inputNightOptional: 1, inputNoDuty: '2' },
        });
        const days = await run();
        assert.deepStrictEqual(days[0], [SHORTAGE, SHORTAGE, '-']);
        for (const [lang, word] of [
            ['th', /ขาดคน/],
            ['en', /Shortage/],
        ]) {
            w.eval(`currentLang = '${lang}'`);
            sheets.length = 0;
            w.exportToExcel();
            w.copyScheduleForExcel();
            const lines = copied.split('\n').map((l) => l.split('\t'));
            for (const rows of [lines, sheets[0]]) {
                const [morning, night, open] = [...rows[1]].slice(2, 5);
                assert.match(morning, word);
                assert.match(night, word);
                assert.strictEqual(open, '');
                assert.deepStrictEqual([...rows[2]].slice(2, 5), ['', '', ''], 'no duty that day');
            }
        }
    });

    await test('of two rosters alike, the one with fewer open nights wins', async () => {
        setup(['A', 'B', 'C', 'D'], { inputs: { inputNightOptional: 0 } });
        await run();
        const score = (name) =>
            w.eval(`(() => {
                const trial = generateSingleScheduleCandidate(0, parseUIConfig());
                if (${JSON.stringify(name)}) trial.schedule[9].selectedDocs[2].name = ${JSON.stringify(name)};
                return scoreSchedule(trial);
            })()`);
        const [full, open, shortage] = [score(''), score('-'), score(SHORTAGE)];
        assert.ok(full > open && open > shortage, `${full} ${open} ${shortage}`);
    });

    await test('a file keeps the five rules, and one without them switches them off', async () => {
        setup(['A', 'B', 'C', 'H', 'I', 'J'], {
            slots: [1, 1, 2],
            off: [
                { date: '1-31', names: 'H', shifts: 'MN' },
                { date: '9', names: 'I' },
            ],
            inputs: { inputSeniorDocs: 'A, B, C', inputNightOptional: 1 },
            ticks: { chkAllowHolidayPairs: true },
        });
        const made = await run();
        const saved = snap(w, 'getCurrentConfig()');
        assert.deepStrictEqual(saved.offData, [
            { id: 1, date: '1-31', names: 'H', shifts: 'MN' },
            { id: 2, date: '9', names: 'I' },
        ]);

        const older = JSON.parse(JSON.stringify(saved));
        delete older.inputs.inputSeniorDocs;
        delete older.inputs.inputNightOptional;
        delete older.checkboxes.chkAllowHolidayPairs;
        older.offData = older.offData.map(({ id, date, names }) => ({ id, date, names }));
        await importJSON(w, older);
        const rules =
            '(({ allowHolidayPairs, seniors, nightOptional }) => [allowHolidayPairs, seniors, nightOptional])(resultConfig())';
        assert.deepStrictEqual(snap(w, rules), [false, [], 0]);
        assert.strictEqual(count(names(), 'H'), 0, 'without the shifts the row is a day off');

        await importJSON(w, saved);
        assert.deepStrictEqual(snap(w, rules), [true, ['A', 'B', 'C'], 1]);
        assert.deepStrictEqual(names(), made);

        const kept = snap(w, 'offData');
        for (const shifts of ['morning', 'MAN', 5, ['M']]) {
            w.toasts.length = 0;
            await importJSON(w, { ...saved, offData: [{ id: 1, date: '1', names: 'A', shifts }] });
            assert.ok(errors().length > 0, `${JSON.stringify(shifts)} went in without a word`);
            assert.deepStrictEqual(snap(w, 'offData'), kept);
        }
    });

    await test('the rules mean nothing outside shift mode, where a row is a whole day off', async () => {
        setup(['A', 'B', 'C', 'D'], {
            off: [{ date: '1-5', names: 'A', shifts: 'M' }],
            inputs: { inputSeniorDocs: 'B', inputNightOptional: 1 },
            ticks: { chkShiftBased: false, chkAllowBlankDays: false },
        });
        const days = await run();
        assert.strictEqual(count(days.slice(0, 5), 'A'), 0);
        assert.strictEqual(count(days, SHORTAGE) + count(days, '-'), 0);
        assert.ok(days.some((d) => !d.includes('B')));
    });

    await test('the fields on the page drive the rules', async () => {
        setup(['A', 'B', 'C', 'D', 'E'], { off: [{ date: '3', names: 'A' }] });
        await run();
        const doc = w.document;
        w.renderDoctorTags();
        const change = async (el, value) => {
            if (el.type === 'checkbox') el.checked = value;
            else el.value = value;
            el.dispatchEvent(new w.Event('change', { bubbles: true }));
            await sleep(60);
            await settle(w);
        };
        w.toggleShiftBasedUI();
        const picker = () => doc.querySelector('#offRequestsList select');
        assert.deepStrictEqual(
            [...picker().options].map((o) => o.value),
            ['', 'M', 'A', 'N', 'AN', 'MN', 'MA']
        );
        await change(picker(), 'MA');
        assert.strictEqual(snap(w, 'offData')[0].shifts, 'MA');
        assert.ok(!names()[2].slice(0, 2).includes('A'));
        await change(picker(), '');
        assert.deepStrictEqual(snap(w, 'offData'), [{ id: 1, date: '3', names: 'A' }]);

        await change(doc.getElementById('chkAllowHolidayPairs'), true);
        assert.strictEqual(snap(w, 'resultConfig()').allowHolidayPairs, true, 'made again at once');
        await change(doc.getElementById('inputNightOptional'), '1');
        const boxes = () => [...doc.querySelectorAll('#seniorDocsCheckboxList input')];
        assert.deepStrictEqual(
            boxes().map((b) => b.value),
            ['A', 'B', 'C', 'D', 'E']
        );
        for (const name of ['A', 'C', 'D'])
            await change(
                boxes().find((b) => b.value === name),
                true
            );
        const { allowHolidayPairs, seniors, nightOptional } = snap(w, 'resultConfig()');
        assert.deepStrictEqual([allowHolidayPairs, seniors], [true, ['A', 'C', 'D']]);
        assert.strictEqual(
            nightOptional,
            0,
            'one night slot: it cannot be the one that may be empty'
        );

        w.removeDoctor(2);
        await settle(w);
        assert.strictEqual(doc.getElementById('inputSeniorDocs').value, 'A, D');
        assert.deepStrictEqual(
            boxes().map((b) => b.value),
            ['A', 'B', 'D', 'E']
        );

        await change(doc.getElementById('chkShiftBased'), false);
        assert.strictEqual(picker(), null);
    });

    // Random rosters judged on the table alone. A slot that one free doctor could take without
    // breaking anything must not be empty.
    let state = 20261230;
    const rnd = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
    const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
    const pick = (list) => list[int(0, list.length - 1)];

    function randomRules() {
        const docs = 'ABCDEFGHIJKLMNOP'.slice(0, int(6, 16)).split('');
        const slots = [int(0, 3), int(0, 3), int(1, 3)];
        const off = Array.from({ length: int(0, 5) }, () => {
            const from = int(1, 28);
            const some = docs.filter(() => rnd() < 0.3).join(', ');
            const shifts = pick(['M', 'A', 'N', 'AN', 'MN', 'MA', undefined]);
            const whole = shifts && rnd() < 0.3;
            return { date: whole ? '1-31' : `${from}-${from + int(0, 3)}`, names: some, shifts };
        });
        return {
            docs,
            slots,
            off,
            foes: rnd() < 0.4 ? [docs[0], docs[docs.length - 1]] : [],
            gap: rnd() < 0.7 ? 0 : 1,
            cap: pick([0, 0, 6]),
            pairs: rnd() < 0.5,
            blank: rnd() < 0.7,
            optional: int(0, 2),
            seniors: rnd() < 0.7 ? docs.filter((_, i) => i % int(2, 3) === 0) : [],
            quota: rnd() < 0.5 ? docs.map(() => int(8, 22)) : null,
            pool: rnd() < 0.3 ? docs.slice(1, 3) : [],
        };
    }

    function judge(c, days, relaxed) {
        const problems = [];
        const [m, a, n] = c.slots;
        const optional = Math.min(c.optional, n - 1);
        const shiftOf = (slot) => (slot < m ? 'M' : slot < m + a ? 'A' : 'N');
        const weekend = (day) => [0, 6].includes(new Date(2026, 0, day).getDay());
        const rowsFor = (day, doc) =>
            c.off.filter(({ date, names: who }) => {
                const [from, to = from] = date.split('-').map(Number);
                return day >= from && day <= to && who.split(', ').includes(doc);
            });
        const on = (day, doc) => (days[day - 1] || []).includes(doc);
        const nights = (doc) => days.filter((d) => d.slice(m + a).includes(doc)).length;
        const quota = (doc) => c.quota && c.quota[c.docs.indexOf(doc)];
        // What is wrong with doc in this slot, their own duty in it aside. For someone already there
        // the later of two duties too close is the one at fault.
        const broken = (day, slot, doc, near = [day - 1, day + 1]) => {
            const shift = shiftOf(slot);
            const others = days[day - 1].filter((_, i) => i !== slot);
            const out = [];
            if (others.includes(doc)) out.push('twice a day');
            if (rowsFor(day, doc).some((r) => !r.shifts)) out.push('day off');
            if (rowsFor(day, doc).some((r) => r.shifts?.includes(shift))) out.push('shift off');
            if (shift === 'N' && rowsFor(day + 1, doc).some((r) => !r.shifts))
                out.push('dayBeforeOff');
            if (shift === 'M' && (days[day - 2] || []).slice(m + a).includes(doc))
                out.push('night then morning');
            if (c.foes.includes(doc) && others.some((o) => o !== doc && c.foes.includes(o)))
                out.push('conflict');
            const tooClose = (d) => c.gap || (!c.pairs && weekend(day) && weekend(d));
            if (near.some((d) => on(d, doc) && tooClose(d))) out.push('spacing');
            return out;
        };
        days.forEach((row, i) => {
            const day = i + 1;
            row.forEach((doc, slot) => {
                const where = `day ${day} slot ${slot}`;
                if (doc === '-' && !(slot >= m + a + n - optional))
                    problems.push(`${where} is open, not short`);
                if (c.docs.includes(doc)) {
                    broken(day, slot, doc, [day - 1]).forEach((rule) => {
                        const told = relaxed.some((r) => r.day === day && r.doctors.includes(doc));
                        const may =
                            !c.blank && ['conflict', 'spacing', 'dayBeforeOff'].includes(rule);
                        if (!may || !told) problems.push(`${where} ${doc}: ${rule}`);
                    });
                    return;
                }
                // With quotas a slot can be left empty on purpose, and a locked day takes one pool doctor
                if (c.quota || c.pool.length) return;
                const from = shiftOf(slot) === 'M' ? 0 : shiftOf(slot) === 'A' ? m : m + a;
                const free = c.docs.find(
                    (d) =>
                        !on(day, d) &&
                        broken(day, slot, d).length === 0 &&
                        !(shiftOf(slot) === 'N' && (days[day] || []).slice(0, m).includes(d)) &&
                        !(c.cap && shiftOf(slot) === 'N' && nights(d) >= c.cap) &&
                        !(c.seniors.length && slot === from && !c.seniors.includes(d))
                );
                if (free) problems.push(`${where} is empty, ${free} could take it`);
            });
            [
                ['M', row.slice(0, m)],
                ['A', row.slice(m, m + a)],
                ['N', row.slice(m + a)],
            ].forEach(([shift, team]) => {
                if (
                    c.seniors.length &&
                    team.some((d) => c.docs.includes(d)) &&
                    !team.some((d) => c.seniors.includes(d) || d === SHORTAGE)
                )
                    problems.push(`day ${day} ${shift} has no senior: ${team}`);
            });
        });
        c.docs.forEach((d) => {
            if (c.cap && nights(d) > c.cap) problems.push(`${d} is over the night cap`);
            if (c.quota && count(days, d) > quota(d)) problems.push(`${d} is over the quota`);
        });
        return problems;
    }

    await test('150 random rosters with the rules mixed keep all of them', async () => {
        const render = [w.renderResults, w.updateStatsDashboard, w.setTimeout];
        const trial = w.generateSingleScheduleCandidate;
        let made, last;
        // For speed: nothing drawn, no pauses, and four trials instead of 301 or more
        w.renderResults = w.updateStatsDashboard = () => {};
        w.setTimeout = (fn) => setImmediate(fn);
        w.generateSingleScheduleCandidate = (randomness, config) => {
            made = randomness === 0 && !config.keepRoom ? 1 : made + 1;
            if (made <= 3 || (config.keepRoom && randomness === 0))
                last = trial(randomness, config);
            return last;
        };
        const seen = { seniors: 0, open: 0, shifts: 0, pairs: 0, rosters: 0 };
        const problems = [];
        let refused = 0;
        for (let k = 0; k < 150; k++) {
            const c = randomRules();
            const total = 31 * c.slots.reduce((x, y) => x + y, 0);
            if (c.quota && c.quota.reduce((x, y) => x + y, 0) > total) c.quota = null;
            if (c.quota) c.blank = true; // the sums would have to match otherwise
            setup(c.docs, {
                slots: c.slots,
                off: c.off,
                inputs: {
                    inputOffDutyPeriod: c.gap,
                    inputNightCap: c.cap,
                    inputNightOptional: c.optional,
                    inputSeniorDocs: c.seniors.join(', '),
                    inputConflicts: c.foes.join(':'),
                    inputSpecialDocs: c.pool.join(', '),
                    inputSpecialDays: 31,
                    inputSinglePoolQuota: c.quota
                        ? c.docs.map((d, i) => `${d}:${c.quota[i]}`).join(', ')
                        : '',
                },
                ticks: {
                    chkAllowHolidayPairs: c.pairs,
                    chkAllowBlankDays: c.blank,
                    chkUseSpecialRule: c.pool.length > 0,
                },
            });
            await w.generateSchedule();
            await settle(w);
            if (w.eval('!globalResult')) {
                refused++; // nobody could take any slot at all, and the app says so
                continue;
            }
            const days = names();
            const found = judge(c, days, snap(w, 'globalResult.relaxations'));
            if (found.length) problems.push({ k, config: JSON.stringify(c), found });
            seen.rosters++;
            seen.seniors += c.seniors.length > 0;
            seen.open += count(days, '-');
            seen.shifts += c.off.some((r) => r.shifts && r.names);
            seen.pairs += c.pairs;
        }
        [w.renderResults, w.updateStatsDashboard, w.setTimeout] = render;
        w.generateSingleScheduleCandidate = trial;
        assert.ok(
            Object.values(seen).every((v) => v >= 50),
            `too easy to test anything: ${JSON.stringify(seen)}`
        );
        assert.ok(refused <= 5, `${refused} rosters refused`);
        assert.deepStrictEqual(problems.slice(0, 5), []);
    });

    done();
})().catch((e) => {
    console.error('❌ [FAILED] shiftRules crashed');
    console.error(e);
    process.exit(1);
});
