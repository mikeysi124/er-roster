// Duties on special holidays are counted apart from Saturdays and Sundays, everywhere the summary shows.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadApp, reset, setInput, snap, runner, validIdx } = require('./domHarness');

const DOCS = [...'ABCDEFGH'];
const TYPED = [1, 2, 3, 4]; // January 2026: Thursday, Friday, Saturday, Sunday
const isWeekend = (day) => [0, 6].includes(new Date(2026, 0, day).getDay());

// [weekday, Sat-Sun, special, total] of each doctor, counted from [day, names] rows
const count = (days, typed) => {
    const out = {};
    days.forEach(([day, names]) =>
        names.forEach((n) => {
            out[n] = out[n] || [0, 0, 0, 0];
            out[n][typed.includes(day) ? 2 : isWeekend(day) ? 1 : 0]++;
            out[n][3]++;
        })
    );
    return out;
};

(async () => {
    const w = await loadApp();
    const { test, done } = runner('specialHolidayColumn');
    let copied = '';
    Object.defineProperty(w.navigator, 'clipboard', {
        value: { writeText: async (t) => (copied = t) },
        configurable: true,
    });
    let sheets = [];
    w.XLSX = {
        utils: {
            aoa_to_sheet: (rows) => rows,
            book_new: () => ({}),
            book_append_sheet: (_wb, ws) => sheets.push(ws),
        },
        writeFile: () => {},
    };

    // The table on screen, the copied text and the Excel sheet, each as [header, ...rows] of strings
    const shown = () => {
        const cells = (sel) =>
            [...w.document.querySelectorAll(`${sel} tr`)].map((tr) =>
                [...tr.children].map((c) => c.textContent.trim())
            );
        w.copySummary();
        sheets = [];
        w.exportToExcel();
        return {
            table: [...cells('#summaryTableHeader'), ...cells('#summaryTableBody')],
            text: copied
                .split('\n')
                .filter((l) => l.includes('|'))
                .map((l) => l.split('|').map((c) => c.trim())),
            excel: [...sheets[1]].map((r) => [...r].map(String)), // spread: arrays of this realm
        };
    };

    const check = (typed) => {
        const want = count(
            snap(w, 'globalResult.schedule').map((r) => [r.day, r.selectedDocs.map((s) => s.name)]),
            typed
        );
        for (const [lang, special] of [
            ['th', /พิเศษ/],
            ['en', /Special/],
        ]) {
            w.eval(`currentLang = '${lang}'; renderSummaryTable(resultConfig())`);
            for (const [where, [head, ...rows]] of Object.entries(shown())) {
                assert.deepStrictEqual(
                    head.map((h) => special.test(h)),
                    head.map((_, i) => i === head.length - 2),
                    `${where} ${lang}: ${head}`
                );
                assert.strictEqual(rows.length, DOCS.length, `${where} ${lang}`);
                rows.forEach((r) => {
                    assert.strictEqual(r.length, head.length, `${where} ${lang}: ${r}`);
                    assert.deepStrictEqual(
                        r.slice(-4).map(Number),
                        want[r[0]],
                        `${where} ${lang}: ${r}`
                    );
                });
            }
        }
        return want;
    };

    for (const shift of [false, true]) {
        await test(`${shift ? '3 shifts' : 'one pool'}: a typed day counts as special, Saturday and Sunday too`, async () => {
            reset(w, DOCS);
            setInput(w, 'chkShiftBased', shift);
            setInput(w, 'inputSpecialHols', TYPED.join(', '));
            await w.generateSchedule();
            const before = check(TYPED);

            // Hand a special-holiday duty to someone else, then take that back
            w.updateDoctorAssignment(1, 0, validIdx(w, 1, 0, 0));
            assert.notDeepStrictEqual(check(TYPED), before, 'the edit moved no count');
            w.undoLastAction();
            assert.deepStrictEqual(check(TYPED), before);
        });
    }

    await test('a month with no special holiday shows 0 for everyone', async () => {
        reset(w, DOCS);
        await w.generateSchedule();
        assert.ok(Object.values(check([])).every((c) => c[2] === 0));
    });

    await test('run-roster.js prints the same two columns', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roster-'));
        const file = path.join(dir, 'config.json');
        fs.writeFileSync(
            file,
            JSON.stringify({
                configVersion: 2,
                doctors: ['A', 'B', 'C', 'D', 'E'],
                offData: [{ id: 1, date: '1-4', names: 'A' }],
                extraSlotsData: [],
                inputs: { inputMonth: '1', inputYear: '2026', inputSpecialHols: TYPED.join(', ') },
                checkboxes: { chkShiftBased: true, chkAllowBlankDays: true },
            })
        );
        const out = execFileSync(
            process.execPath,
            [path.join(__dirname, '../run-roster.js'), file],
            {
                encoding: 'utf8',
            }
        );
        fs.rmSync(dir, { recursive: true });
        const want = count(
            [...out.matchAll(/^ ?(\d+) \w{3}[* ] \| (.*)$/gm)].map((m) => [
                Number(m[1]),
                m[2].match(/\b[A-E]\b/g) || [],
            ]),
            TYPED
        );
        const [, head, body] = out.match(/^(คน \| .*)\n((?:[A-E] \| .*\n)+)/m);
        assert.match(head, /\| ส-อา \| หยุดพิเศษ$/);
        const rows = body.trim().split('\n');
        assert.strictEqual(rows.length, 5);
        rows.forEach((l) => {
            const r = l.split(' | ');
            assert.deepStrictEqual(r.slice(-2).map(Number), want[r[0]].slice(1, 3), l);
            assert.strictEqual(Number(r[1]), want[r[0]][3], l);
        });
        assert.strictEqual(want.A[2], 0);
    });

    done();
})();
