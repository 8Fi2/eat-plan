'use strict';
// Forecast-Mittagessen: Teilnehmer, Einladungscodes, Wochenmeldungen, Auswertung, Wochenarchiv (wird von server.js geladen)
const fs = require('fs'), path = require('path'), crypto = require('crypto');

module.exports = ctx => {
    const { cfg, S, DIR, rdJson, wrJson, route, HttpError, sign, pv, hashPw, check, tooShort, rl, ip, log, need, str, dummyHash } = ctx;
    const ARCH = path.join(DIR, 'archiv'); fs.mkdirSync(ARCH, { recursive: true });
    const P = rdJson('teilnehmer.json', []), M = rdJson('meldungen.json', {}), INV = rdJson('einladungen.json', []);
    const saveP = () => wrJson('teilnehmer.json', P), saveM = () => wrJson('meldungen.json', M), saveInv = () => wrJson('einladungen.json', INV);

    /* ------------------------------------------------------------ Zeitlogik (Anmeldung für die Folgewoche bis zum Stichtag) */
    const nowD = () => process.env.ESSEN_NOW ? new Date(process.env.ESSEN_NOW) : new Date();   // ESSEN_NOW nur für Tests
    const now = () => {
        const f = new Intl.DateTimeFormat('en-CA', { timeZone: S().timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(nowD());
        const g = t => f.find(x => x.type === t).value;
        return { iso: `${g('year')}-${g('month')}-${g('day')}`, dow: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(g('weekday')) + 1, hm: `${g('hour')}:${g('minute')}` };
    };
    const add = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    function state() {
        const n = now(), r = S().registration, current = add(n.iso, 1 - n.dow);
        const passed = n.dow > r.weekday || (n.dow === r.weekday && n.hm >= r.time);
        return { current, week: add(current, 7), passed, locked: !!r.lock && passed, deadline: `${S().weekdays[r.weekday - 1]} ${r.time} Uhr` };
    }
    const publishedPlan = w => cfg.plans.find(p => p.from === w && p.published);

    /* ------------------------------------------------------------ Hilfen */
    const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // ohne O/0/I/1
    const mkInvite = () => { let s = ''; for (let i = 0; i < 8; i++) s += ALPHA[crypto.randomInt(ALPHA.length)]; return s.slice(0, 4) + '-' + s.slice(4); };
    const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const tempPw = () => { let s = ''; for (let i = 0; i < 10; i++) s += ALPHA[crypto.randomInt(ALPHA.length)]; return s; };
    const freeId = () => { let i; do { i = String(10000 + crypto.randomInt(90000)); } while (P.some(x => x.id === i)); return i; };
    const label = x => x.anon ? `Abteilung ${x.dept}` : `ID ${x.id}`;
    const isoWeek = w => /^\d{4}-\d{2}-\d{2}$/.test(String(w || ''));
    const user = id => P.find(x => x.id === id) || null;
    const userToken = x => sign({ r: 'user', u: x.id, v: pv(x.hash) }, 90 * 864e5);
    const session = x => ({ token: userToken(x), id: x.id, name: label(x), dept: x.dept });
    const deptOk = d => S().departments.includes(d);
    // Ausbilder sehen und verwalten nur ihre eigene Abteilung
    const scope = (a, wanted) => { if (a.role === 'trainer') return a.dept; if (wanted && !deptOk(wanted)) throw new HttpError(400, 'Abteilung ungültig.'); return wanted || ''; };
    const countOf = b => Math.min(Math.max(parseInt(b.count, 10) || 0, 1), 200);

    /* ------------------------------------------------------------ Auswertung: nur Zahlen, anonymisiert bis auf die Abteilung */
    function compute(week, only) {
        const NO = 'Ohne Abteilung', per = {}, idx = {}, w = M[week] || {};
        [...S().departments, NO].forEach(d => per[d] = { total: 0, gemeldet: 0, teilnehmer: 0, konten: 0, offeneCodes: 0 });
        const dk = d => per[d] ? d : NO;
        P.forEach(x => per[dk(x.dept)].konten++);
        INV.forEach(i => per[dk(i.dept)].offeneCodes++);
        for (const d of Object.keys(per)) per[d].total = Math.max(per[d].konten + per[d].offeneCodes, +(S().departmentTargets || {})[d] || 0);
        for (const [pid, r] of Object.entries(w)) {
            const x = user(pid); if (!x) continue;
            const d = dk(x.dept);
            per[d].gemeldet++; if (r.days.some(v => v.g)) per[d].teilnehmer++;
            r.days.forEach((v, i) => { if (v.g) { const k = [i, v.ort, v.g, d].join('|'); idx[k] = (idx[k] || 0) + 1; } });
        }
        let rows = Object.entries(idx).map(([k, n]) => { const [i, ort, g, abteilung] = k.split('|'); return { i: +i, tag: S().weekdays[+i], ort, gericht: +g, abteilung, anzahl: n }; });
        if (only) { for (const d of Object.keys(per)) if (d !== only) delete per[d]; rows = rows.filter(r => r.abteilung === only); }
        return { week, abteilungen: per, rows };
    }
    const csvOf = (week, c) => '\ufeffWoche;Tag;Ort;Gericht;Abteilung;Anzahl\n' + c.rows.map(r => [week, r.tag, r.ort, r.gericht, String(r.abteilung).replace(/;/g, ','), r.anzahl].join(';')).join('\n') + '\n';

    // Automatisches Wochenarchiv (JSON + CSV) ab dem Stichtag, auch nachträglich nach Server-Ausfall
    function archive(week) {
        const f = path.join(ARCH, `${week}.json`); if (fs.existsSync(f)) return;
        const c = compute(week);
        fs.writeFileSync(f, JSON.stringify({ ...c, gespeichert: new Date().toISOString() }, null, 1));
        fs.writeFileSync(f.replace('.json', '.csv'), csvOf(week, c));
        log('archiv', { week });
    }
    function purge() {   // Einzelmeldungen nach X Wochen löschen, aber nur wenn das anonyme Archiv existiert
        const keep = +S().meldungRetentionWeeks; if (!keep) return;
        const limit = add(state().current, -7 * keep); let ch = false;
        for (const w of Object.keys(M)) if (w < limit && fs.existsSync(path.join(ARCH, w + '.json'))) { delete M[w]; ch = true; }
        if (ch) saveM();
    }
    function tick() { const s = state(); if (s.passed) archive(s.week); const prev = add(s.week, -7); if (M[prev]) archive(prev); purge(); }

    /* ------------------------------------------------------------ Registrierung nur mit Einladungscode (1 Code = 1 Konto => keine Doppelanmeldung) */
    route('GET', '/api/state', () => state());
    route('POST', '/api/register', async ({ req, body }) => {
        const addr = ip(req);
        if (rl.tooMany('reg|' + addr, 10, 6e5)) throw new HttpError(429, 'Zu viele Versuche, bitte später erneut versuchen.');
        const code = normCode(body.code), inv = INV.find(i => normCode(i.code) === code);
        if (!code || !inv) { rl.hit('reg|' + addr); log('register_fail', { ip: addr }); throw new HttpError(400, 'Der Einladungscode ist ungültig oder wurde bereits verwendet.'); }
        if (tooShort(body.password)) throw new HttpError(400, `Das Passwort muss mindestens ${S().minPasswordLength} Zeichen lang sein.`);
        const hash = await hashPw(body.password), at = INV.indexOf(inv);
        if (at < 0) throw new HttpError(400, 'Der Einladungscode ist ungültig oder wurde bereits verwendet.');   // währenddessen anderweitig eingelöst
        INV.splice(at, 1);   // Code verbraucht; keine Verknüpfung zwischen Code und ID gespeichert
        const x = { id: freeId(), dept: inv.dept, hash, created: new Date().toISOString() };
        P.push(x); saveP(); saveInv(); log('register', { id: x.id, dept: x.dept, ip: addr });
        return session(x);
    });
    route('POST', '/api/plogin', async ({ req, body }) => {
        const name = String(body.name || '').slice(0, 40), addr = ip(req), key = addr + '|' + name;
        if (rl.tooMany(key, 5, 6e5) || rl.tooMany('ip|' + addr, 40, 6e5)) throw new HttpError(429, 'Zu viele Versuche, bitte später erneut versuchen.');
        const x = P.find(y => y.id === name && (body.role === 'code' ? y.anon : !y.anon));
        const ok = x ? (x.anon ? true : await check(body.password, x.hash)) : (await check(body.password, dummyHash()), false);
        if (!ok) { rl.hit(key); rl.hit('ip|' + addr); log('login_fail', { role: body.role === 'code' ? 'code' : 'user', id: name.slice(0, 6), ip: addr }); throw new HttpError(401, 'ID oder Passwort falsch.'); }
        log('login', { role: x.anon ? 'code' : 'user', id: x.id, ip: addr });
        return session(x);
    });

    /* ------------------------------------------------------------ Teilnehmer: eigene Meldung */
    route('GET', '/api/my', ({ req }) => {
        const x = need(req, ['user']).user, st = state();
        return { me: { id: x.id, name: label(x), dept: x.dept, anon: !!x.anon }, state: st, mine: { [st.current]: (M[st.current] || {})[x.id] || null, [st.week]: (M[st.week] || {})[x.id] || null } };
    });
    route('PUT', '/api/my', ({ req, body }) => {
        const x = need(req, ['user']).user, st = state(), L = S().locations;
        if (st.locked) throw new HttpError(403, 'Die Anmeldung für diese Woche ist geschlossen.');
        if (body.week !== st.week || !Array.isArray(body.days) || body.days.length !== S().weekdays.length) throw new HttpError(400, 'Ungültige Meldung.');
        const plan = publishedPlan(st.week);
        if (!plan) throw new HttpError(400, 'Der Speiseplan für diese Woche ist noch nicht veröffentlicht.');
        const days = body.days.map((d, i) => {
            const g = d && [1, 2].includes(d.g) ? d.g : 0, ort = d && L.includes(d.ort) ? d.ort : '';
            if (g) {
                const dish = plan.days[i] && plan.days[i].dishes[g - 1];
                if (!dish || !dish.title) throw new HttpError(400, `Für ${S().weekdays[i]} gibt es kein Gericht ${g}.`);
                if (!ort) throw new HttpError(400, 'Bitte bei jedem gewählten Gericht den Ort angeben.');
            }
            return { g, ort: g ? ort : '' };
        });
        (M[st.week] = M[st.week] || {})[x.id] = { days, at: new Date().toISOString() };   // je Person und Woche genau ein Datensatz
        saveM();
        return { ok: true };
    });
    route('POST', '/api/password', async ({ req, body }) => {
        const x = need(req, ['user']).user;
        if (x.anon) throw new HttpError(400, 'QR-Zugänge haben kein Passwort.');
        if (!(await check(body.old, x.hash))) throw new HttpError(403, 'Das aktuelle Passwort ist falsch.');
        if (tooShort(body.new)) throw new HttpError(400, `Mindestens ${S().minPasswordLength} Zeichen.`);
        x.hash = await hashPw(body.new); saveP(); log('password_change', { id: x.id });
        return { ok: true, token: userToken(x) };
    });

    /* ------------------------------------------------------------ Küche / Ausbilder */
    route('GET', '/api/auswertung', ({ req, q }) => {
        const a = need(req, ['kitchen', 'trainer']), week = q.get('week') || state().week;
        if (!isoWeek(week)) throw new HttpError(400, 'Ungültige Woche.');
        return compute(week, scope(a, q.get('dept')));
    });
    route('POST', '/api/invites', ({ req, body }) => {
        const a = need(req, ['kitchen', 'trainer']), dept = scope(a, body.dept);
        if (!dept) throw new HttpError(400, 'Abteilung ungültig.');
        const codes = []; for (let i = 0; i < countOf(body); i++) { let c; do { c = mkInvite(); } while (INV.some(v => v.code === c)); INV.push({ code: c, dept, created: new Date().toISOString() }); codes.push(c); }
        saveInv(); log('invites_create', { user: a.sub, dept, n: codes.length });
        return { codes, dept };
    });
    route('GET', '/api/invites', ({ req }) => { const a = need(req, ['kitchen', 'trainer']); return { invites: INV.filter(i => a.role === 'kitchen' || i.dept === a.dept) }; });
    route('POST', '/api/invites/revoke', ({ req, body }) => {
        const a = need(req, ['kitchen', 'trainer']), i = INV.findIndex(v => v.code === body.code && (a.role === 'kitchen' || v.dept === a.dept));
        if (i < 0) throw new HttpError(404, 'Code nicht gefunden.');
        INV.splice(i, 1); saveInv(); log('invite_revoke', { user: a.sub });
        return { ok: true };
    });
    route('POST', '/api/codes', ({ req, body }) => {   // anonyme QR-Zugänge ohne Passwort
        const a = need(req, ['kitchen', 'trainer']), dept = scope(a, body.dept);
        if (!dept) throw new HttpError(400, 'Abteilung ungültig.');
        const codes = []; for (let i = 0; i < countOf(body); i++) { const id = crypto.randomBytes(6).toString('hex'); P.push({ id, anon: true, dept, created: new Date().toISOString() }); codes.push(id); }
        saveP(); log('codes_create', { user: a.sub, dept, n: codes.length });
        return { codes, dept };
    });
    route('GET', '/api/teilnehmer', ({ req }) => {   // nur IDs; Meldestatus sieht ausschließlich der Ausbilder der Abteilung
        const a = need(req, ['kitchen', 'trainer']), nxt = state().week;
        const list = P.filter(x => a.role === 'kitchen' || x.dept === a.dept).map(x => ({ id: x.id, dept: x.dept, anon: !!x.anon, created: x.created, ...(a.role === 'trainer' ? { gemeldet: !!(M[nxt] || {})[x.id] } : {}) }));
        return { teilnehmer: list.sort((p, q) => (p.dept + p.id).localeCompare(q.dept + q.id)) };
    });
    const target = (a, id) => { const x = user(String(id || '')); if (!x || (a.role === 'trainer' && x.dept !== a.dept)) throw new HttpError(404, 'Teilnehmer nicht gefunden.'); return x; };
    route('POST', '/api/teilnehmer/reset', async ({ req, body }) => {
        const a = need(req, ['kitchen', 'trainer']), x = target(a, body.id);
        if (x.anon) throw new HttpError(400, 'QR-Zugänge haben kein Passwort. Bitte löschen und neu ausstellen.');
        const pw = tempPw(); x.hash = await hashPw(pw); saveP(); log('password_reset', { user: a.sub, id: x.id });
        return { password: pw, id: x.id };
    });
    route('POST', '/api/teilnehmer/delete', ({ req, body }) => {
        const a = need(req, ['kitchen', 'trainer']), x = target(a, body.id);
        P.splice(P.indexOf(x), 1); for (const w of Object.keys(M)) delete M[w][x.id];
        saveP(); saveM(); log('participant_delete', { user: a.sub, id: x.id });
        return { ok: true };
    });
    route('GET', '/api/archiv', ({ req }) => {
        need(req, ['kitchen']);
        return { weeks: fs.readdirSync(ARCH).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map(f => f.slice(0, 10)).sort().reverse() };
    });
    route('GET', '/api/archiv/datei', ({ req, q }) => {
        need(req, ['kitchen']);
        const week = q.get('week'), fmt = q.get('fmt') === 'csv' ? 'csv' : 'json';
        if (!isoWeek(week)) throw new HttpError(400, 'Ungültige Woche.');
        const f = path.join(ARCH, `${week}.${fmt}`);
        if (!fs.existsSync(f)) throw new HttpError(404, 'Kein Archiv für diese Woche.');
        return { raw: fs.readFileSync(f), type: fmt === 'csv' ? 'text/csv' : 'application/json', filename: `essensplan_${week}.${fmt}` };
    });

    return { tick, user, today: () => now().iso };
};
