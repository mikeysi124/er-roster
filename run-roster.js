// er-roster fork: build a roster from a config file without opening a browser.
//   node run-roster.js <config.json>
// The config is the file the app's "Export Config" button writes. Doctor names in it, realDays
// included, must be codes (A, B, C), never real names: whatever runs this script reads what it prints.
// realDays holds the duties of the 6 days before the first one and of no other day: { "2026-12-31":
// [{ "name": "A", "type": "night" or "duty", "holiday": false }] }, each doctor once a type. The rest
// rules count them. Leave out a day not known, [] is a day nobody worked.
// Runs the real app through tests/domHarness.js, prints the table and re-checks on its own:
// off requests and shifts off, one duty a day, no morning after a night, the night cap, a senior on
// every shift, no empty slot that does not say it is short.
// Off dates are day numbers in a month, DD/MM/YYYY in a custom date range, as in the app.
// shortcut: 3-shift mode only, extend when a roster in another mode has to run here
const fs = require('fs');
const { loadApp, settle, snap, importJSON } = require('./tests/domHarness');

(async () => {
    if (!process.argv[2]) {
        console.log('usage: node run-roster.js <config.json>');
        process.exit(2);
    }
    const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    const w = await loadApp();
    w.eval('globalResult = null'); // a rejected run must not leave the start-up result behind
    await importJSON(w, cfg); // the import builds the roster; its warnings are printed below
    await settle(w);
    const g = snap(w, 'globalResult');
    const rc = g && snap(w, 'resultConfig()');
    if (!g || !rc.isShiftBased) {
        const { error = '' } = w.eval('sanitizeConfig')(cfg);
        console.log(g ? 'โหมด 3 ผลัดเท่านั้น' : 'NO SCHEDULE', error, JSON.stringify(w.toasts));
        process.exit(1);
    }
    w.toasts.filter((t) => t.isError).forEach((t) => console.log('แอปเตือน:', t.msg));

    const SHORT = w.eval('SHORTAGE_MARKER');
    const cut = [rc.morningSlots, rc.morningSlots + rc.afternoonSlots];
    const name = (s) => (!s ? '-' : s.name === SHORT ? 'ขาด' : s.name);
    const bad = [];
    const doctors = snap(w, 'doctors');
    const clean = w.eval('sanitizeName');
    const known = (n, where) => {
        if (n && !doctors.includes(n)) bad.push(`${where}มีชื่อ ${n} ที่ไม่อยู่ในรายชื่อ`);
    };
    const addDays = w.eval('addDays');
    const isoDays = Array.from({ length: rc.numDays }, (_, i) => addDays(rc.periodStart, i));
    // Its place in the roster, 0 when it is not a day of it
    const dayNo = (text) => {
        if (!rc.isCustomDateRange) return /^\d+$/.test(text) ? Number(text) : 0;
        const [, d, m, y] = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/) || [];
        if (!d) return 0;
        const iso = [y > 2500 ? y - 543 : y, m.padStart(2, '0'), d.padStart(2, '0')].join('-');
        return isoDays.indexOf(iso) + 1;
    };
    // Day 1 of a custom range is no 1st of a month: name it by its date
    const dayText = (n) =>
        rc.isCustomDateRange ? isoDays[n - 1].slice(5).split('-').reverse().join('/') : String(n);
    const off = new Set();
    const shiftOff = new Set();
    const SHIFTS = { M: 'เช้า', A: 'บ่าย', N: 'ดึก' };
    const shiftOf = (i) => (i < cut[0] ? 'M' : i < cut[1] ? 'A' : 'N');
    (cfg.offData || []).forEach((r) => {
        const names = String(r.names ?? '')
            .split(',')
            .map((n) => clean(n))
            .filter(Boolean);
        names.forEach((n) => known(n, 'วันขอหยุด'));
        if (!names.length) return;
        String(r.date)
            .split(',')
            .forEach((p) => {
                const [a, b = a, more] = p.split('-').map((x) => dayNo(x.trim()));
                if (more !== undefined || a < 1 || a > b || b > rc.numDays)
                    return bad.push(`ตรวจวันขอหยุดไม่ได้ ${p.trim()}`);
                for (let d = a; d <= b; d++)
                    names.forEach((n) => {
                        if (r.shifts) for (const s of r.shifts) shiftOff.add(`${d}${s}|${n}`);
                        else off.add(`${d}|${n}`);
                    });
            });
    });
    // A misspelt name in these two silently switches the rule off
    const inputs = cfg.inputs || {};
    String(inputs.inputConflicts ?? '')
        .split(/[\n,]+/)
        .forEach((p) => {
            const sep = [' conflicts with ', ' conflicts ', ':', '-'].find((x) => p.includes(x));
            p.trim()
                .split(sep || /\s+/)
                .forEach((n) => known(n.trim(), 'คู่ห้ามอยู่ด้วยกัน'));
        });
    if (rc.useSpecialRule)
        String(inputs.inputSpecialDocs ?? '')
            .split(',')
            .forEach((n) => known(n.trim(), 'เวรล็อกคิว'));
    const seniors = String(inputs.inputSeniorDocs ?? '')
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean);
    seniors.forEach((n) => known(n, 'รุ่นพี่'));
    if (rc.roleBased) console.log('บทบาท', w.document.getElementById('inputDoctorRoles').value);
    let shortage = 0;
    let open = 0;
    // Who had the night before the first day, when the file holds it
    const eve = rc.realDays[w.eval('addDays(globalResult.config.periodStart, -1)')] || [];
    let lastNight = eve.filter((d) => d.type === 'night').map((d) => d.name);
    console.log('วัน | เช้า | บ่าย | ดึก');
    for (const row of g.schedule) {
        const names = row.selectedDocs.map(name);
        shortage += names.filter((n) => n === 'ขาด').length;
        if (!row.isNoDuty) open += names.filter((n) => n === '-').length;
        for (const [s, shift] of Object.entries(SHIFTS)) {
            const team = names.filter((n, i) => shiftOf(i) === s && n !== '-');
            if (seniors.length && team.length && !team.some((n) => ['ขาด', ...seniors].includes(n)))
                bad.push(`เวร${shift}ไม่มีรุ่นพี่ ${dayText(row.day)}`);
        }
        const nights = names.slice(cut[1]).filter((n) => n !== '-').length;
        const tooFew = nights < rc.nightSlots - rc.nightOptional;
        if (!row.isNoDuty && (tooFew || names.slice(0, cut[1]).includes('-')))
            bad.push(`มีช่องว่างที่ไม่ขึ้นว่าขาดคน ${dayText(row.day)}`);
        names.forEach((n, i) => {
            if (off.has(`${row.day}|${n}`)) bad.push(`${n} ลงเวรวันขอหยุด ${dayText(row.day)}`);
            if (shiftOff.has(`${row.day}${shiftOf(i)}|${n}`))
                bad.push(`${n} ลงเวร${SHIFTS[shiftOf(i)]}ที่ขอไม่ลง ${dayText(row.day)}`);
            if (n !== 'ขาด' && n !== '-' && names.indexOf(n) !== i)
                bad.push(`${n} ซ้ำ 2 กะวันที่ ${dayText(row.day)}`);
            if (i < cut[0] && n !== 'ขาด' && n !== '-' && lastNight.includes(n))
                bad.push(`${n} ลงดึกต่อเช้าวันที่ ${dayText(row.day)}`);
        });
        lastNight = names.slice(cut[1]);
        const part = (a, b) => names.slice(a, b).join(' ') || '-';
        const label = `${dayText(row.day).padStart(2)} ${row.dayName.slice(0, 3)}${row.isHoliday ? '*' : ' '}`;
        console.log(`${label} | ${part(0, cut[0])} | ${part(cut[0], cut[1])} | ${part(cut[1])}`);
    }
    console.log('\nคน | รวม | เช้า | บ่าย | ดึก | ส-อา | หยุดพิเศษ');
    for (const s of g.summary) {
        console.log(
            `${s.name} | ${s.total} | ${s.morning} | ${s.afternoon} | ${s.night} | ${s.holidays - s.special} | ${s.special}`
        );
        if (rc.nightCap > 0 && s.night > rc.nightCap)
            bad.push(`${s.name} ดึก ${s.night} เกิน cap ${rc.nightCap}`);
    }
    console.log(
        `\nช่องขาดคน ${shortage} · ${rc.nightOptional ? `ดึกที่ปล่อยว่าง ${open} · ` : ''}กฎที่ผ่อน ${g.relaxations.length} · Allow Blank Days ${rc.allowBlankDays}`
    );
    if (g.relaxations.length) console.log(JSON.stringify(g.relaxations, null, 1));
    w.eval("currentLang = 'th'; renderCarryNote()"); // the app's own words on the days before
    const note = w.document.getElementById('carryNoteText').textContent;
    if (note) console.log(note);
    if (!rc.carryOver)
        console.log('ไม่ได้ดูเวรท้ายเดือนก่อน ต้องตรวจวันพักกับดึกต่อเช้าช่วงต้นเดือนเอง');
    console.log(bad.length ? 'SELF-CHECK FAIL\n' + bad.join('\n') : 'SELF-CHECK OK');
    process.exit(bad.length ? 1 : 0);
})();
