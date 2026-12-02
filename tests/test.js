'use strict';
// Ausführen:  node tests/test.js        (benötigt Node >= 18; arbeitet in einer temporären Kopie, die echten Daten bleiben unberührt)
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..'), TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'essen-test-')), PORT = 3300 + Math.floor(Math.random() * 400), BASE = `http://127.0.0.1:${PORT}`;

const hash = pw => { const salt = crypto.randomBytes(16), h = crypto.pbkdf2Sync(pw, salt, 1000, 32, 'sha256'); return `pbkdf2-sha256$1000$${salt.toString('base64')}$${h.toString('base64')}`; };
for (const f of ['server.js', 'essen.js']) fs.copyFileSync(path.join(ROOT, f), path.join(TMP, f));
fs.cpSync(path.join(ROOT, 'public'), path.join(TMP, 'public'), { recursive: true });
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8').replace(/^[\s\S]*?window\.APP_CONFIG =/, '').trim().replace(/;$/, ''));
cfg.settings.kdf.iterations = 1000; cfg.kitchenAccounts = [{ username: 'kueche', passwordHash: hash('Kuechenpass1'), createdAt: new Date().toISOString() }]; cfg.settings.meldungRetentionWeeks = 1;
fs.writeFileSync(path.join(TMP, 'config.js'), 'window.APP_CONFIG = ' + JSON.stringify(cfg) + ';');
fs.writeFileSync(path.join(TMP, 'secret_note.txt'), 'GEHEIM-NICHT-AUSLIEFERN');

let pass = 0, fail = 0, srv, now = '2026-11-10T09:00:00Z';   // Dienstag, KW 46 => Folgewoche = 2026-11-16
const ok = (c, name, extra) => { if (c) { pass++; console.log('  ok  ', name); } else { fail++; console.log('  FEHLER', name, extra !== undefined ? JSON.stringify(extra) : ''); } };
const call = async (method, p, body, token) => {
    const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch (e) {}
    return { s: r.status, j, text, h: r.headers };
};
const start = async () => {
    srv = spawn(process.execPath, ['server.js'], { cwd: TMP, env: { ...process.env, PORT, HOST: '127.0.0.1', ESSEN_NOW: now }, stdio: 'ignore' });
    for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/api/ping')).ok) return; } catch (e) {} await new Promise(r => setTimeout(r, 100)); }
    throw new Error('Server startet nicht');
};
const stop = () => new Promise(r => { srv.once('exit', r); srv.kill(); });
const plan = (from, published) => ({ from, published, days: [0, 1, 2, 3, 4].map(i => ({ dishes: [{ title: i === 2 ? '' : 'Schnitzel ' + i, desc: 'mit Soße', allergens: ['a', 'g', 'x'] }, { title: i === 2 ? '' : 'Gemüsepfanne ' + i }] })) });

(async () => {
    await start();
    console.log('Sicherheit');
    ok((await call('GET', '/config.js')).s === 404, '/config.js wird nicht ausgeliefert');
    ok((await call('GET', '/secret_note.txt')).s === 404 && (await call('GET', '/server.js')).s === 404 && (await call('GET', '/data/secret.json')).s === 404, 'Dateien außerhalb von public/ nicht erreichbar');
    ok((await call('GET', '/../server.js')).s === 404 && (await call('GET', '/%2e%2e/server.js')).s === 404, 'Pfad-Tricks abgewiesen');
    const pub = await call('GET', '/api/public');
    ok(pub.s === 200 && !/passwordHash|pbkdf2|kitchenAccounts/.test(pub.text), '/api/public enthält keine Zugangsdaten');
    const root = await call('GET', '/');
    ok(/script-src 'self'/.test(root.h.get('content-security-policy') || '') && root.h.get('x-frame-options') === 'DENY', 'Sicherheits-Header gesetzt');
    ok((await call('PUT', '/api/plan', { plan: plan('2026-11-16', true) })).s === 401, 'Plan ändern ohne Login: 401');
    ok((await call('GET', '/api/config')).s === 401 && (await call('GET', '/api/logs')).s === 401, 'Küchen-Endpunkte ohne Login: 401');
    ok((await call('POST', '/api/login', { name: 'kueche', password: 'falsch' })).s === 401, 'Falsches Küchenpasswort abgelehnt');

    console.log('Küche');
    const L = await call('POST', '/api/login', { name: 'kueche', password: 'Kuechenpass1' }), K = L.j.token;
    ok(L.s === 200 && L.j.role === 'kitchen' && K, 'Küchen-Login');
    const p1 = await call('PUT', '/api/plan', { plan: plan('2026-11-16', true) }, K);
    ok(p1.s === 200 && p1.j.plan.rev === 1 && JSON.stringify(p1.j.plan.days[0].dishes[0].allergens) === '["a","g"]', 'Speiseplan anlegen (Allergene bereinigt)', p1.j);
    ok((await call('PUT', '/api/plan', { plan: plan('2026-11-17', true) }, K)).s === 400, 'Plan ohne Montag abgelehnt');
    ok((await call('PUT', '/api/plan', { plan: plan('2026-11-16', true) }, K)).s === 409, 'Zweiter Plan für dieselbe Woche abgelehnt');
    const stale = await call('PUT', '/api/plan', { plan: { ...p1.j.plan, rev: 0 } }, K);
    ok(stale.s === 409, 'Veraltete Planversion (Lost-Update) abgelehnt');
    const p2 = await call('PUT', '/api/plan', { plan: { ...p1.j.plan, published: false } }, K);
    ok(p2.s === 200 && p2.j.plan.rev === 2, 'Plan zurückziehen erhöht Revision');
    ok((await call('GET', '/api/public')).j.plans.length === 0, 'Entwurf ist öffentlich nicht sichtbar');
    await call('PUT', '/api/plan', { plan: { ...p2.j.plan, published: true } }, K);

    const inv = await call('POST', '/api/invites', { dept: 'Elektrotechnik', count: 3 }, K), codes = inv.j.codes || [];
    ok(inv.s === 200 && codes.length === 3 && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(codes[0]), 'Einladungscodes erzeugen', inv.j);
    ok((await call('POST', '/api/invites', { dept: 'Unbekannt', count: 1 }, K)).s === 400, 'Ungültige Abteilung abgelehnt');

    console.log('Registrierung (Doppelanmeldung ausgeschlossen)');
    ok((await call('POST', '/api/register', { code: 'XXXX-XXXX', password: 'Passwort123' })).s === 400, 'Ungültiger Code abgelehnt');
    ok((await call('POST', '/api/register', { code: codes[0], password: 'kurz' })).s === 400, 'Zu kurzes Passwort abgelehnt');
    const r1 = await call('POST', '/api/register', { code: codes[0].toLowerCase().replace('-', ' '), password: 'Passwort123' });
    ok(r1.s === 200 && /^\d{5}$/.test(r1.j.id) && r1.j.dept === 'Elektrotechnik', 'Registrierung mit Code (Schreibweise egal), ID 5-stellig, Abteilung gesetzt', r1.j);
    ok((await call('POST', '/api/register', { code: codes[0], password: 'Anderes12345' })).s === 400, 'Derselbe Code ein zweites Mal: abgelehnt');
    const par = await Promise.all([call('POST', '/api/register', { code: codes[1], password: 'Passwort123' }), call('POST', '/api/register', { code: codes[1], password: 'Passwort123' })]);
    ok(par.filter(x => x.s === 200).length === 1, 'Gleichzeitige Doppel-Registrierung: nur eine gelingt', par.map(x => x.s));
    let blocked = 0; for (let i = 0; i < 14; i++) if ((await call('POST', '/api/register', { code: 'AAAA-' + i, password: 'Passwort123' })).s === 429) blocked++;
    ok(blocked > 0, 'Code-Raten wird per Rate-Limit gebremst');

    console.log('Teilnehmer');
    const U = r1.j.token, uid = r1.j.id;
    const bad = await call('POST', '/api/plogin', { role: 'user', name: uid, password: 'falsch' });
    ok(bad.s === 401, 'Login mit falschem Passwort: 401');
    const lg = await call('POST', '/api/plogin', { role: 'user', name: uid, password: 'Passwort123' });
    ok(lg.s === 200 && lg.j.token, 'Login mit ID + Passwort');
    const my = await call('GET', '/api/my', null, U);
    ok(my.s === 200 && my.j.state.week === '2026-11-16' && my.j.state.locked === false, 'Zeitlogik: Dienstag => Folgewoche offen', my.j.state);
    const days = (g, ort) => [0, 1, 2, 3, 4].map(i => ({ g: i === 2 ? 0 : g, ort: i === 2 ? '' : ort }));
    ok((await call('PUT', '/api/my', { week: '2026-11-16', days: days(1, '') }, U)).s === 400, 'Gericht ohne Ort abgelehnt');
    const noDish = days(1, 'Kley'); noDish[2] = { g: 1, ort: 'Kley' };
    ok((await call('PUT', '/api/my', { week: '2026-11-16', days: noDish }, U)).s === 400, 'Gericht an Tag ohne Speiseplan (Feiertag) abgelehnt');
    ok((await call('PUT', '/api/my', { week: '2026-11-09', days: days(1, 'Kley') }, U)).s === 400, 'Falsche Woche abgelehnt');
    ok((await call('PUT', '/api/my', { week: '2026-11-16', days: days(3, 'Kley') }, U)).s === 200 && (await call('GET', '/api/my', null, U)).j.mine['2026-11-16'].days[0].g === 0, 'Ungültige Gerichtsnummer wird zu "kein Gericht"');
    const put = await call('PUT', '/api/my', { week: '2026-11-16', days: days(1, 'Kley') }, U);
    ok(put.s === 200, 'Meldung speichern');
    await call('PUT', '/api/my', { week: '2026-11-16', days: days(2, 'Oespel') }, U);
    const mine = (await call('GET', '/api/my', null, U)).j.mine['2026-11-16'];
    ok(mine.days[0].g === 2 && mine.days[0].ort === 'Oespel', 'Erneutes Speichern überschreibt (genau 1 Datensatz je Woche)');

    console.log('Auswertung & Rollen');
    const a = await call('GET', '/api/auswertung?week=2026-11-16', null, K);
    const sum = a.j.rows.reduce((s, r) => s + r.anzahl, 0), q = a.j.abteilungen.Elektrotechnik;
    ok(a.s === 200 && sum === 4 && a.j.rows.every(r => r.ort === 'Oespel' && r.gericht === 2 && r.abteilung === 'Elektrotechnik'), 'Auswertung Tag × Ort × Gericht', a.j.rows);
    ok(q.total === 3 && q.gemeldet === 1 && q.teilnehmer === 1, 'Meldequote: 3 Soll (2 Konten + 1 offener Code), 1 gemeldet', q);
    ok((await call('GET', '/api/auswertung', null, U)).s === 403, 'Teilnehmer darf keine Auswertung sehen');
    const tr = await call('POST', '/api/accounts', { role: 'trainer', username: 'ausbilder.elektro', password: 'Ausbilder123', dept: 'Elektrotechnik' }, K);
    ok(tr.s === 200, 'Ausbilder-Konto anlegen');
    ok((await call('POST', '/api/accounts', { role: 'trainer', username: 'ausbilder.elektro', password: 'Ausbilder123', dept: 'Elektrotechnik' }, K)).s === 409, 'Doppelter Benutzername abgelehnt');
    const T = (await call('POST', '/api/login', { name: 'ausbilder.elektro', password: 'Ausbilder123' })).j.token;
    const ta = await call('GET', '/api/auswertung?week=2026-11-16&dept=Metalltechnik', null, T);
    ok(ta.s === 200 && Object.keys(ta.j.abteilungen).join() === 'Elektrotechnik', 'Ausbilder sieht nur die eigene Abteilung (Parameter ignoriert)', Object.keys(ta.j.abteilungen));
    ok((await call('POST', '/api/invites', { dept: 'Metalltechnik', count: 1 }, T)).j.dept === 'Elektrotechnik', 'Ausbilder erzeugt Codes nur für die eigene Abteilung');
    ok((await call('PUT', '/api/plan', { plan: plan('2026-11-23', true) }, T)).s === 403 && (await call('GET', '/api/logs', null, T)).s === 403, 'Ausbilder darf weder Pläne ändern noch Logs lesen');
    const tl = (await call('GET', '/api/teilnehmer', null, T)).j.teilnehmer, kl = (await call('GET', '/api/teilnehmer', null, K)).j.teilnehmer;
    ok(tl.length === 2 && tl.some(x => x.id === uid && x.gemeldet === true) && kl.every(x => x.gemeldet === undefined), 'Meldestatus nur für Ausbilder, nicht für die Küche');

    console.log('Passwort-Reset, QR-Zugang, Löschen');
    const rs = await call('POST', '/api/teilnehmer/reset', { id: uid }, T);
    ok(rs.s === 200 && rs.j.password.length === 10, 'Ausbilder setzt Passwort zurück');
    ok((await call('GET', '/api/my', null, U)).s === 401, 'Alter Token nach Reset ungültig');
    ok((await call('POST', '/api/plogin', { role: 'user', name: uid, password: rs.j.password })).s === 200, 'Login mit Initialpasswort');
    const cd = await call('POST', '/api/codes', { dept: 'Metalltechnik', count: 2 }, K), cid = cd.j.codes[0];
    const ql = await call('POST', '/api/plogin', { role: 'code', name: cid });
    ok(ql.s === 200 && ql.j.name === 'Abteilung Metalltechnik', 'QR-Zugang (anonym)');
    ok((await call('POST', '/api/plogin', { role: 'user', name: cid, password: 'x' })).s === 401, 'QR-Zugang nicht per Passwort-Login nutzbar');
    ok((await call('POST', '/api/teilnehmer/delete', { id: cid }, T)).s === 404, 'Ausbilder kann fremde Abteilung nicht löschen');
    ok((await call('POST', '/api/teilnehmer/delete', { id: cid }, K)).s === 200 && (await call('POST', '/api/plogin', { role: 'code', name: cid })).s === 401, 'Code sperren/löschen (Küche)');
    const pwc = await call('POST', '/api/staff/password', { old: 'Ausbilder123', new: 'NeuesPasswort1' }, T);
    ok(pwc.s === 200 && (await call('GET', '/api/invites', null, T)).s === 401 && (await call('GET', '/api/invites', null, pwc.j.token)).s === 200, 'Passwortwechsel Ausbilder: alter Token ungültig, neuer gültig');
    ok((await call('POST', '/api/accounts/delete', { username: 'kueche' }, K)).s === 400, 'Eigenes/letztes Küchenkonto nicht löschbar');

    console.log('Server-Log & Archiv');
    const logs = (await call('GET', '/api/logs', null, K)).j.logs || [];
    ok(logs.some(l => l.ev === 'login_fail') && logs.some(l => l.ev === 'register') && !JSON.stringify(logs).includes('Passwort123'), 'Server-Log enthält Ereignisse, keine Passwörter');
    const bf = []; for (let i = 0; i < 7; i++) bf.push((await call('POST', '/api/login', { name: 'kueche', password: 'x' + i })).s);
    ok(bf.includes(429), 'Brute-Force-Sperre Küchen-Login', bf);

    await stop(); now = '2026-11-13T12:05:00Z'; await start();   // Freitag nach 12:00 => gesperrt + Archiv
    const k2 = (await call('POST', '/api/login', { name: 'kueche', password: 'Kuechenpass1' })).j.token;
    const t2 = (await call('POST', '/api/plogin', { role: 'user', name: uid, password: rs.j.password })).j.token;
    const st = (await call('GET', '/api/my', null, t2)).j.state;
    ok(st.locked === true && st.passed === true, 'Freitag 12:05: Anmeldung gesperrt', st);
    ok((await call('PUT', '/api/my', { week: st.week, days: days(1, 'Kley') }, t2)).s === 403, 'Meldung nach Fristende abgelehnt');
    await new Promise(r => setTimeout(r, 300));
    const wk = (await call('GET', '/api/archiv', null, k2)).j.weeks;
    ok(Array.isArray(wk) && wk.includes('2026-11-16'), 'Wochenarchiv automatisch angelegt', wk);
    const csv = await call('GET', '/api/archiv/datei?week=2026-11-16&fmt=csv', null, k2);
    ok(csv.s === 200 && csv.text.includes('Woche;Tag;Ort;Gericht;Abteilung;Anzahl') && csv.text.includes('Elektrotechnik') && !csv.text.includes(uid), 'CSV-Archiv ohne Namen/IDs');
    ok((await call('GET', '/api/archiv/datei?week=../../config&fmt=csv', null, k2)).s === 400, 'Archiv-Pfad-Manipulation abgelehnt');
    ok(fs.readdirSync(path.join(TMP, 'backup')).length >= 1, 'Tägliches Backup angelegt');
    await stop();
    fs.rmSync(TMP, { recursive: true, force: true });
    console.log(`\n${pass} bestanden, ${fail} fehlgeschlagen`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); try { srv.kill(); } catch (x) {} process.exit(1); });
