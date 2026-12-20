// er-roster fork: build a roster from a config file without opening a browser.
//   node run-roster.js <config.json>
// The config is the file the app's "Export Config" button writes. Doctor names in it must be
// codes (A, B, C), never real names: whatever runs this script reads the names it prints.
// Runs the real app through tests/domHarness.js, prints the table and re-checks off requests
// and the night cap on its own.
// shortcut: 3-shift mode and off dates as day numbers or ranges only, extend for roles or dd/mm/yyyy
const fs = require('fs');
const { loadApp, settle, snap, importJSON } = require('./tests/domHarness');

const days = (spec) =>
    String(spec)
        .split(',')
        .flatMap((p) => {
            const [a, b] = p.trim().split('-').map(Number);
            return Array.from({ length: (b || a) - a + 1 }, (_, i) => a + i);
        });

(async () => {
    if (!process.argv[2]) {
        console.log('usage: node run-roster.js <config.json>');
        process.exit(2);
    }
    const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    const w = await loadApp();
    await importJSON(w, cfg);
    w.toasts.length = 0;
    w.eval('globalResult = null'); // a rejected run must not leave an earlier result behind
    await w.generateSchedule();
    await settle(w);
    const g = snap(w, 'globalResult');
    const rc = g && snap(w, 'resultConfig()');
    if (!g || !rc.isShiftBased) {
        console.log(g ? 'โหมด 3 ผลัดเท่านั้น' : 'NO SCHEDULE', JSON.stringify(w.toasts));
        process.exit(1);
    }
    w.toasts.filter((t) => t.isError).forEach((t) => console.log('แอปเตือน:', t.msg));

    const SHORT = w.eval('SHORTAGE_MARKER');
    const cut = [rc.morningSlots, rc.morningSlots + rc.afternoonSlots];
    const name = (s) => (!s ? '-' : s.name === SHORT ? 'ขาด' : s.name);
    const bad = [];
    const off = new Set(
        (cfg.offData || []).flatMap((r) => {
            if (/[^\d,\s-]/.test(String(r.date))) bad.push(`ตรวจวันขอหยุดไม่ได้ ${r.date}`);
            return days(r.date).flatMap((d) => r.names.split(',').map((n) => `${d}|${n.trim()}`));
        })
    );
    let shortage = 0;
    console.log('วัน | เช้า | บ่าย | ดึก');
    for (const row of g.schedule) {
        const names = row.selectedDocs.map(name);
        shortage += names.filter((n) => n === 'ขาด').length;
        names.forEach((n, i) => {
            if (off.has(`${row.day}|${n}`)) bad.push(`${n} ลงเวรวันขอหยุด ${row.day}`);
            if (n !== 'ขาด' && n !== '-' && names.indexOf(n) !== i)
                bad.push(`${n} ซ้ำ 2 กะวันที่ ${row.day}`);
        });
        const part = (a, b) => names.slice(a, b).join(' ') || '-';
        const label = `${String(row.day).padStart(2)} ${row.dayName.slice(0, 3)}${row.isHoliday ? '*' : ' '}`;
        console.log(`${label} | ${part(0, cut[0])} | ${part(cut[0], cut[1])} | ${part(cut[1])}`);
    }
    console.log('\nคน | รวม | เช้า | บ่าย | ดึก | วันหยุด');
    for (const s of g.summary) {
        console.log(
            `${s.name} | ${s.total} | ${s.morning} | ${s.afternoon} | ${s.night} | ${s.holidays}`
        );
        if (rc.nightCap > 0 && s.night > rc.nightCap)
            bad.push(`${s.name} ดึก ${s.night} เกิน cap ${rc.nightCap}`);
    }
    console.log(
        `\nช่องขาดคน ${shortage} · กฎที่ผ่อน ${g.relaxations.length} · Allow Blank Days ${rc.allowBlankDays}`
    );
    if (g.relaxations.length) console.log(JSON.stringify(g.relaxations, null, 1));
    console.log(bad.length ? 'SELF-CHECK FAIL\n' + bad.join('\n') : 'SELF-CHECK OK');
    process.exit(bad.length ? 1 : 0);
})();
