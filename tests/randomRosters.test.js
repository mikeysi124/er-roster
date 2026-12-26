// Random rosters, two months in a row, judged by the rules as written here, never by the app's own checks.
// Three things fail: a rule that may not bend, a bent rule the app does not report, and a bent rule or
// an empty slot that one other doctor could have taken without breaking anything. So does a report of a
// bent rule that nobody bent. Not judged: whether a locked day has exactly one pool doctor.
const assert = require('assert');
const { loadApp, reset, settle, setInput, snap, runner } = require('./domHarness');

const ROSTERS = 60; // per kind of lock
const MAY_BEND = ['spacing', 'conflict', 'dayBeforeOff']; // the app's names, and only when blanks are off

let state = 20261226;
const rnd = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
};
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (list) => list[int(0, list.length - 1)];

function randomConfig(lock) {
    const docs = 'ABCDEFGH'.slice(0, int(5, 8)).split('');
    const foes = Array.from({ length: int(1, 2) }, () => {
        const a = pick(docs);
        return [a, pick(docs.filter((d) => d !== a))];
    });
    const mode = pick(['pool', 'role', 'shift']);
    const firstRole = int(1, 2); // how many doctors can fill R1
    return {
        docs,
        foes,
        mode,
        roleOf: mode === 'role' && docs.map((d, i) => [d, i < firstRole ? 'R1' : 'R2']),
        roleSlots: pick(['R1:1, R2:1', 'R2:1, R1:1']),
        slots: int(1, 3),
        nightCap: mode === 'shift' ? pick([0, 8]) : 0,
        gap: int(0, 2),
        blank: rnd() < 0.5,
        off: Array.from({ length: int(0, 3) }, () => ({ day: int(2, 28), name: pick(docs) })),
        pool: { nobody: [], everyone: docs, 'one of a pair': [foes[0][0]] }[lock],
        lockTo: pick([15, 31]),
        month: pick([12, int(1, 11)]),
        yearFirst: rnd() < 0.5,
    };
}

function apply(w, c) {
    reset(w, c.docs);
    w.eval(
        `offData = ${JSON.stringify(c.off.map((o, id) => ({ id, date: String(o.day), names: o.name })))}`
    );
    Object.entries({
        inputMonth: String(c.month),
        inputDefaultSlots: String(c.slots),
        inputOffDutyPeriod: String(c.gap),
        inputConflicts: c.foes.map((p) => p.join(':')).join(', '),
        chkAllowBlankDays: c.blank,
        chkShiftBased: c.mode === 'shift',
        inputNightCap: String(c.nightCap),
        chkRoleBased: c.mode === 'role',
        inputDoctorRoles: (c.roleOf || []).map((p) => p.join(':')).join(', '),
        inputDefaultRoleSlots: c.mode === 'role' ? c.roleSlots : '',
        chkUseSpecialRule: c.pool.length > 0,
        inputSpecialDocs: c.pool.join(', '),
        lockConditionType: 'firstNDays',
        inputSpecialStartDay: '1',
        inputSpecialDays: String(c.lockTo),
    }).forEach(([id, v]) => setInput(w, id, v));
}

// The second month's doctors: every third pair keeps them, in the others the last one leaves or X joins
function nextMonth(w, c, n) {
    const docs = [c.docs, c.docs.slice(0, -1), [...c.docs, 'X']][n % 3];
    const roleOf = c.roleOf && [...c.roleOf, ['X', 'R2']];
    w.eval(`doctors = ${JSON.stringify(docs)}`);
    if (roleOf) setInput(w, 'inputDoctorRoles', roleOf.map((p) => p.join(':')).join(', '));
    return { ...c, docs, roleOf, pool: c.pool.filter((d) => docs.includes(d)) };
}

// Rules broken by doc in this slot of days[i], next to team. days runs on from the month before.
function broken(c, days, i, slot, doc, team) {
    const date = new Date(days[i].date).getDate();
    const isOff = (day) => c.off.some((o) => o.day === day && o.name === doc);
    const weekend = (row) => /^S/.test(row.date); // Sat, Sun
    const shift = c.mode === 'shift' ? ['morning', 'afternoon', 'night'][slot] : null;
    const before = days[i - 1];
    const out = [];
    if (team.includes(doc)) out.push('twice a day');
    if (c.roleOf && !c.roleOf.some(([d, role]) => d === doc && role === days[i].roles[slot]))
        out.push('role');
    if (isOff(date)) out.push('day off');
    if (shift === 'morning' && before && before.names[2] === doc) out.push('night then morning');
    if (c.foes.some((p) => p.includes(doc) && team.some((t) => t !== doc && p.includes(t))))
        out.push('conflict');
    if (
        days.slice(Math.max(0, i - c.gap), i).some((row) => row.names.includes(doc)) ||
        (before && weekend(before) && weekend(days[i]) && before.names.includes(doc))
    )
        out.push('spacing');
    if (isOff(date + 1) && (!shift || shift === 'night')) out.push('dayBeforeOff');
    return out;
}

function judge(c, before, { rows, relaxations }) {
    const days = [...before, ...rows];
    const problems = [];
    const nights = (doc) => rows.filter((row) => row.names[2] === doc).length;
    if (c.nightCap)
        c.docs
            .filter((d) => nights(d) > c.nightCap)
            .forEach((d) => problems.push(`${d} is over the night cap`));
    rows.forEach(({ names }, k) => {
        const i = before.length + k;
        const locked = k + 1 <= c.lockTo;
        names.forEach((doc, slot) => {
            const team = names.filter((n, s) => s !== slot && c.docs.includes(n));
            // a later duty of d would break a rule if d took this slot as well
            const tooSoon = (d) => {
                const swapped = days.with(i, { ...days[i], names: names.with(slot, d) });
                return days.slice(i + 1, i + 1 + Math.max(c.gap, 1)).some((row, n) => {
                    const bent = (all) =>
                        broken(c, all, i + 1 + n, row.names.indexOf(d), d, []).length;
                    return row.names.includes(d) && bent(swapped) > bent(days);
                });
            };
            const inPool = (d) => c.pool.includes(d);
            const better = c.docs.find(
                (d) =>
                    broken(c, days, i, slot, d, team).length === 0 &&
                    !tooSoon(d) &&
                    !(c.nightCap && slot === 2 && nights(d) >= c.nightCap) &&
                    // a locked day takes one pool doctor, so a second one is not a free swap
                    !(locked && inPool(d) && !inPool(doc) && team.some(inPool))
            );
            const where = `${days[i].date} slot ${slot}`;
            if (!c.docs.includes(doc)) {
                if (better) problems.push(`${where} is empty, ${better} could take it`);
                return;
            }
            broken(c, days, i, slot, doc, team).forEach((rule) => {
                const reported = relaxations.some(
                    (r) => r.day === k + 1 && r.kind === rule && r.doctors.includes(doc)
                );
                if (c.blank || !MAY_BEND.includes(rule)) problems.push(`${where} ${doc}: ${rule}`);
                else if (!reported) problems.push(`${where} ${doc}: ${rule}, not reported`);
                else if (better) problems.push(`${where} ${doc}: ${rule}, ${better} was free`);
            });
        });
    });
    relaxations.forEach(({ day, slot, kind }) => {
        const { names } = rows[day - 1];
        const team = names.filter((n, s) => s !== slot && c.docs.includes(n));
        if (
            MAY_BEND.includes(kind) &&
            !broken(c, days, before.length + day - 1, slot, names[slot], team).includes(kind)
        )
            problems.push(
                `${rows[day - 1].date} slot ${slot} ${names[slot]}: ${kind} reported, not bent`
            );
    });
    return problems;
}

(async () => {
    const w = await loadApp();
    const { test, done } = runner('randomRosters');

    // For speed: nothing drawn, no pauses, and three trials instead of 301, as each must keep the rules
    w.renderResults = w.updateStatsDashboard = () => {};
    w.setTimeout = (fn) => setImmediate(fn);
    const trial = w.generateSingleScheduleCandidate;
    let count, last;
    w.generateSingleScheduleCandidate = (randomness, config) => {
        count = randomness === 0 ? 1 : count + 1;
        if (count <= 3) last = trial(randomness, config);
        return last;
    };

    const read = () =>
        snap(
            w,
            `({ relaxations: globalResult.relaxations, rows: globalResult.schedule.map((row, i) => ({
                date: globalResult.dates[i].toDateString(),
                names: row.selectedDocs.map((d) => d.name),
                roles: row.selectedDocs.map((d) => d.role),
            })) })`
        );
    const change = async (id, value) => {
        setInput(w, id, String(value));
        w.document.getElementById(id).dispatchEvent(new w.Event('change', { bubbles: true }));
        await settle(w);
    };

    for (const lock of ['nobody', 'one of a pair', 'everyone'])
        await test(`${ROSTERS} random rosters with ${lock} locked keep the rules for two months`, async () => {
            const problems = [];
            let bent = 0;
            for (let n = 0; n < ROSTERS; n++) {
                const c = randomConfig(lock);
                apply(w, c);
                await w.generateSchedule();
                await settle(w);
                const first = read();
                // One field at a time, the way the page works
                const steps = [['inputMonth', (c.month % 12) + 1]];
                if (c.month === 12) steps[c.yearFirst ? 'unshift' : 'push'](['inputYear', 2027]);
                setInput(w, 'chkContinueRoster', true);
                const last = steps.pop();
                for (const [id, value] of steps) await change(id, value);
                const c2 = nextMonth(w, c, n);
                await change(...last);
                const second = read();
                assert.strictEqual(
                    new Date(second.rows[0].date) - new Date(first.rows.at(-1).date),
                    864e5
                );
                bent += first.relaxations.length + second.relaxations.length;
                const found = [...judge(c, [], first), ...judge(c2, first.rows, second)];
                if (found.length) problems.push({ n, config: JSON.stringify(c), found });
            }
            assert.ok(bent > ROSTERS, 'the rosters are too easy to test anything');
            assert.deepStrictEqual(problems, []);
        });

    done();
})();
