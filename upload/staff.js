/* Digitaler Essensplan - Client für Küche und Ausbilder */
(() => {
'use strict';
const A = window.APP, { $, esc, api, post, S, ico } = A;
let T = { tab: '' }, K = null, timer = null, batch = null, R = { week: '' }, P = { dept: '' };
const role = () => A.ses().role, isK = () => role() === 'kitchen';
const stop = () => { clearInterval(timer); timer = null; };
const when = s => s ? new Date(s).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
const base = () => A.baseUrl();
const download = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
const failBox = (r, fallback) => `<div class="alert err" role="alert">${esc(r.error || fallback || 'Fehler beim Laden.')}</div>`;

/* ---------------------------------------------------------------- Rahmen */
function shell() {
    const s = A.ses(), list = isK() ? [['report', 'Auswertung'], ['menu', 'Speisepläne'], ['people', 'Teilnehmer & Codes'], ['accounts', 'Zugänge'], ['logs', 'Protokoll']] : [['report', 'Meldungen'], ['people', 'Teilnehmer & Codes']];
    A.render(`<div class="card wide"><div class="row between mb noprint"><div><h2 class="title">${isK() ? 'Küchen-Verwaltung' : 'Ausbilder · ' + esc(s.dept)}</h2><div class="xs muted">Angemeldet als ${esc(s.name)}</div></div>
      <div class="row"><button class="iconbtn" data-act="pw">${ico('key')} Passwort</button><button class="iconbtn danger" data-act="logout">${ico('logout')} Abmelden</button></div></div>
      <div class="tabs noprint" role="tablist">${list.map(([k, t]) => `<button class="tab" role="tab" aria-selected="${T.tab === k}" data-act="stTab" data-a="${k}">${t}</button>`).join('')}</div><div id="stBody"></div></div>`);
    body();
}
function body() { stop(); ({ report: tabReport, menu: tabMenu, people: tabPeople, accounts: tabAccounts, logs: tabLogs })[T.tab]($('stBody')); }
A.ACT.stTab = t => { T.tab = t; document.querySelectorAll('.tabs .tab').forEach(x => x.setAttribute('aria-selected', x.dataset.a === t)); body(); };
A.views.trainer = () => { T.tab = 'report'; shell(); };
A.views.kitchen = async () => {
    A.render('<div class="card"><p class="muted center">Lade …</p></div>');
    const c = await api('/api/config'); if (c.status === 401) return;
    if (!c.ok) return A.render(A.errCard(c.error || 'Fehler beim Laden.', 'reload'));
    K = { plans: c.plans, sel: null, msg: '' }; T.tab = 'report'; shell();
};

/* ---------------------------------------------------------------- Auswertung / Meldequote */
async function tabReport(box) {
    box.innerHTML = '<p class="muted">Lade …</p>';
    const st = await api('/api/state'); if (!st.ok) return box.innerHTML = failBox(st);
    let weeks = [st.week, st.current];
    R.archive = [];
    if (isK()) { weeks.push(...K.plans.map(p => p.from)); const ar = await api('/api/archiv'); if (ar.ok) { R.archive = ar.weeks; weeks.push(...ar.weeks); } }
    weeks = [...new Set(weeks)].sort().reverse(); R.state = st;
    if (!R.week || !weeks.includes(R.week)) R.week = st.week;
    box.innerHTML = `<div id="rWarn"></div><div class="row mb noprint toolbar"><label for="rWeek" style="margin:0">Woche</label>
      <select id="rWeek" class="inline" data-chg="rWeek">${weeks.map(w => `<option value="${w}"${w === R.week ? ' selected' : ''}>${esc(A.weekLabel(w))}${w === st.week ? ' (Folgewoche)' : w === st.current ? ' (aktuell)' : ''}</option>`).join('')}</select>
      <div class="row"><button class="iconbtn" data-act="rPrint">${ico('printer')} Drucken</button><button class="iconbtn" data-act="rCsv">${ico('download')} CSV</button></div></div>
      <p class="xs muted noprint">Anmeldefrist: ${esc(st.deadline)}${st.locked ? ' – <b>geschlossen</b>' : ''} · Aktualisiert sich automatisch.</p>
      <div id="rBody"></div>
      ${isK() ? `<h3 class="sub noprint">Wochenarchiv (automatisch freitags, ohne Namen)</h3><div id="rArch" class="row noprint">${R.archive.length ? R.archive.map(w => `<span class="badge grey">${esc(A.weekLabel(w))} <button class="linkbtn" style="padding:0;min-height:0" data-act="arch" data-a="${w}" data-b="csv">CSV</button> <button class="linkbtn" style="padding:0;min-height:0" data-act="arch" data-a="${w}" data-b="json">JSON</button></span>`).join('') : '<span class="muted small">Noch kein Archiv vorhanden (wird nach Fristende automatisch angelegt).</span>'}</div>` : ''}`;
    await fillReport();
    timer = setInterval(() => { if ($('rBody')) fillReport(); else stop(); }, Math.max(5, S().liveRefreshSeconds) * 1000);
}
async function fillReport() {
    const r = await api('/api/auswertung?week=' + R.week), out = $('rBody'); if (!out) return;
    if (!r.ok) { out.innerHTML = failBox(r); return; }
    R.data = r;
    if (isK() && $('rWarn')) { const p = K.plans.find(x => x.from === R.state.week); $('rWarn').innerHTML = (!p || !p.published || !A.hasDishes(p)) ? `<div class="alert err" role="alert"><b>Für die Folgewoche (KW ${A.kw(R.state.week)}) ist kein veröffentlichter Speiseplan vorhanden.</b> Er muss montags online sein (Reiter „Speisepläne“).</div>` : ''; }
    const L = S().locations, cnt = (i, o, g) => r.rows.filter(x => (i < 0 || x.i === i) && (!o || x.ort === o) && (!g || x.gericht === g)).reduce((s, x) => s + x.anzahl, 0);
    const line = (n, i, cls) => `<tr class="${cls || ''}"><td>${esc(n)}</td><td class="n">${cnt(i)}</td>${L.map(o => `<td class="n">${cnt(i, o, 1)}</td><td class="n">${cnt(i, o, 2)}</td>`).join('')}<td class="n">${cnt(i, '', 1)}</td><td class="n">${cnt(i, '', 2)}</td></tr>`;
    const deps = Object.entries(r.abteilungen).filter(([n, a]) => a.total || n !== 'Ohne Abteilung');
    const sum = k => deps.reduce((s, [, a]) => s + a[k], 0), total = sum('total'), gem = sum('gemeldet'), mit = sum('teilnehmer');
    out.innerHTML = `<div class="stats"><div class="stat"><b>${total}</b><span>Soll</span></div><div class="stat"><b>${gem}</b><span>Gemeldet (${total ? Math.round(gem / total * 100) : 0} %)</span></div><div class="stat"><b>${mit}</b><span>Davon mit Essen</span></div><div class="stat"><b>${Math.max(total - gem, 0)}</b><span>Noch offen</span></div></div>
      <h3 class="sub">Bedarf je Tag, Ort und Gericht</h3><div class="tw"><table><thead><tr><th>Tag</th><th>Essen</th>${L.map(o => `<th>${esc(o)} G1</th><th>${esc(o)} G2</th>`).join('')}<th>Gericht 1 · ${esc(A.MN()[0])}</th><th>Gericht 2 · ${esc(A.MN()[1])}</th></tr></thead><tbody>${S().weekdays.map((n, i) => line(n, i)).join('')}${line('Woche gesamt', -1, 'total')}</tbody></table></div>
      <h3 class="sub">Meldequote je Abteilung</h3><div class="tw"><table><thead><tr><th>Abteilung</th><th>Soll</th><th>Gemeldet</th><th>Davon mit Essen</th><th>Noch offen</th><th>Quote</th></tr></thead><tbody>${deps.map(([n, a]) => { const q = a.total ? Math.min(100, Math.round(a.gemeldet / a.total * 100)) : 0; return `<tr><td>${esc(n)}</td><td class="n">${a.total}</td><td class="n">${a.gemeldet}</td><td class="n">${a.teilnehmer}</td><td class="n">${Math.max(a.total - a.gemeldet, 0)}</td><td style="min-width:110px"><div class="bar" aria-label="${q} Prozent"><i style="width:${q}%"></i></div><span class="xs">${q} %</span></td></tr>`; }).join('')}</tbody></table></div>
      <p class="xs muted mt">Soll = registrierte Konten + noch nicht eingelöste Einladungscodes (oder die Sollzahl je Abteilung aus settings.php). „Noch offen“ = hat für diese Woche noch nichts gemeldet.</p>`;
}
Object.assign(A.ACT, {
    rWeek: w => { R.week = w; fillReport(); },
    rPrint: () => window.print(),
    rCsv: () => { if (!R.data) return; const csv = '\ufeffWoche;Tag;Ort;Gericht;Abteilung;Anzahl\n' + R.data.rows.map(x => [R.week, x.tag, x.ort, x.gericht, String(x.abteilung).replace(/;/g, ','), x.anzahl].join(';')).join('\n') + '\n'; download(new Blob([csv], { type: 'text/csv' }), `essensplan_${R.week}.csv`); },
    arch: async (w, fmt) => { const r = await api(`/api/archiv/datei?week=${w}&fmt=${fmt}`, { raw: true }); if (r.ok) download(r.blob, `essensplan_${w}.${fmt}`); else A.toast('Download fehlgeschlagen.'); }
});

/* ---------------------------------------------------------------- Teilnehmer & Codes */
const qrUrl = (type, c) => `${base()}?${type === 'invite' ? 'e' : 'c'}=${encodeURIComponent(c)}`;
const card = (type, dept, c) => `<div class="codecard"><b>${esc(dept)}</b>${window.qrSvg(qrUrl(type, c), 120)}${type === 'invite' ? `<div class="big">${esc(c)}</div><div>Einladungscode zur Registrierung</div>` : '<div>QR-Zugang · persönlich, nicht weitergeben</div>'}<div class="xs muted">${esc(S().appName)}</div></div>`;
function printCards(cards) { $('printArea').innerHTML = cards.join(''); document.body.classList.add('sheet'); const done = () => { document.body.classList.remove('sheet'); window.removeEventListener('afterprint', done); }; window.addEventListener('afterprint', done); window.print(); }
function tabPeople(box) {
    const s = A.ses(), local = /^(localhost|127\.|\[::1\])/.test(location.hostname) && !S().publicUrl;
    box.innerHTML = `<h3 class="sub" style="margin-top:0">Zugänge ausstellen</h3>
      <div class="alert info small"><b>Einladungscode (empfohlen):</b> Der Teilnehmer registriert sich einmalig selbst und wählt sein Passwort. Ein Code gilt nur für <b>ein</b> Konto – so sind Doppelanmeldungen ausgeschlossen. <b>QR-Direktzugang:</b> Anmeldung ohne Passwort per Scan (anonym, für Teilnehmer ohne eigenes Handy-Passwort).</div>
      ${local ? '<div class="alert warn small"><b>Achtung:</b> Die QR-Codes enthalten aktuell „localhost“ und funktionieren auf anderen Geräten nicht. Bitte in settings.php bei <code>publicUrl</code> die echte Adresse eintragen (z. B. https://essen.beispiel.de).</div>' : ''}
      <form data-form="codes"><div class="grid3"><div><label for="cDept">Abteilung</label>${isK() ? `<select id="cDept" name="dept">${S().departments.map(d => `<option>${esc(d)}</option>`).join('')}</select>` : `<input id="cDept" name="dept" value="${esc(s.dept)}" readonly>`}</div>
      <div><label for="cCount">Anzahl (1–200)</label><input id="cCount" name="count" type="number" min="1" max="200" value="10" required></div>
      <div><label for="cType">Art</label><select id="cType" name="type"><option value="invite">Einladungscode (mit Passwort) – empfohlen</option><option value="qr">QR-Direktzugang (ohne Passwort)</option></select></div></div>
      <button class="btn-blue sm mt" type="submit"><span>Erzeugen</span></button></form><div id="codeOut"></div>
      <h3 class="sub">Offene Einladungscodes</h3><div id="invList"></div>
      <h3 class="sub">Teilnehmer</h3>${isK() ? `<div class="row mb"><label for="pDept" style="margin:0">Abteilung</label><select id="pDept" class="inline" data-chg="pDept"><option value="">Alle</option>${S().departments.map(d => `<option${P.dept === d ? ' selected' : ''}>${esc(d)}</option>`).join('')}</select></div>` : ''}<div id="pList"></div>`;
    fillInv(); fillPeople();
}
A.FORM.codes = async f => {
    const type = f.type.value, r = await post(type === 'invite' ? '/api/invites' : '/api/codes', { dept: f.dept.value, count: +f.count.value });
    if (!r.ok) return $('codeOut').innerHTML = failBox(r, 'Fehler');
    batch = { type, dept: r.dept, codes: r.codes };
    $('codeOut').innerHTML = `<div class="alert ok mt" role="status">${r.codes.length} ${type === 'invite' ? 'Einladungscodes' : 'QR-Zugänge'} für ${esc(r.dept)} erzeugt. <b>Bitte jetzt drucken oder speichern</b>${type === 'qr' ? ' – QR-Zugänge werden später nicht mehr angezeigt' : ''}.</div>
      <button class="btn sm mb" data-act="printBatch"><span>${ico('printer')} Karten drucken</span></button><div class="grid-codes">${r.codes.map(c => card(type, r.dept, c)).join('')}</div>`;
    fillInv(); fillPeople();
};
A.ACT.printBatch = () => batch && printCards(batch.codes.map(c => card(batch.type, batch.dept, c)));
async function fillInv() {
    const r = await api('/api/invites'), out = $('invList'); if (!out) return;
    if (!r.ok) return out.innerHTML = failBox(r);
    out.innerHTML = r.invites.length ? `<div class="row mb"><button class="iconbtn" data-act="printOpen">${ico('printer')} Alle offenen Codes drucken</button></div><div class="tw"><table><thead><tr><th>Code</th><th>Abteilung</th><th>Erstellt</th><th></th></tr></thead><tbody>${r.invites.map(i => `<tr><td><code>${esc(i.code)}</code></td><td>${esc(i.dept)}</td><td>${when(i.created)}</td><td class="acts"><button class="iconbtn danger" data-act="invRevoke" data-a="${esc(i.code)}">Sperren</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="small muted">Keine offenen Einladungscodes.</p>';
    out.dataset.invites = JSON.stringify(r.invites);
}
A.ACT.printOpen = () => { try { printCards(JSON.parse($('invList').dataset.invites).map(i => card('invite', i.dept, i.code))); } catch (e) {} };
A.ACT.invRevoke = async c => { if (!(await A.ask(`Einladungscode ${c} sperren? Er kann dann nicht mehr eingelöst werden.`, 'Sperren'))) return; const r = await post('/api/invites/revoke', { code: c }); A.toast(r.ok ? 'Code gesperrt.' : r.error); fillInv(); fillPeople(); };
async function fillPeople() {
    const r = await api('/api/teilnehmer'), out = $('pList'); if (!out) return;
    if (!r.ok) return out.innerHTML = failBox(r);
    const list = r.teilnehmer.filter(x => !P.dept || x.dept === P.dept), tr = !isK();
    out.innerHTML = list.length ? `<p class="xs muted mb">${list.length} Konten${tr ? ' · Meldestatus für die Folgewoche (nur für dich als Ausbilder sichtbar)' : ''}</p><div class="tw"><table><thead><tr><th>ID</th><th>Abteilung</th><th>Art</th><th>Angelegt</th>${tr ? '<th>Gemeldet</th>' : ''}<th></th></tr></thead><tbody>${list.map(x => `<tr><td><code>${esc(x.anon ? x.id.slice(0, 4) + '…' + x.id.slice(-2) : x.id)}</code></td><td>${esc(x.dept)}</td><td>${x.anon ? 'QR-Zugang' : 'Passwort'}</td><td>${when(x.created)}</td>${tr ? `<td>${x.gemeldet ? '<span class="badge ok">ja</span>' : '<span class="badge warn">offen</span>'}</td>` : ''}<td class="acts">${x.anon ? '' : `<button class="iconbtn" data-act="pReset" data-a="${esc(x.id)}">Passwort zurücksetzen</button> `}<button class="iconbtn danger" data-act="pDel" data-a="${esc(x.id)}">Löschen</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="small muted">Noch keine Teilnehmer.</p>';
}
Object.assign(A.ACT, {
    pDept: v => { P.dept = v; fillPeople(); },
    pReset: async id => {
        if (!(await A.ask(`Für ID ${id} ein neues Initialpasswort erzeugen? Das bisherige Passwort wird ungültig.`, 'Zurücksetzen', false))) return;
        const r = await post('/api/teilnehmer/reset', { id }); if (!r.ok) return A.toast(r.error || 'Fehler');
        A.modal(`<h3>Neues Passwort für ID ${esc(r.id)}</h3><p class="small muted">Bitte dem Teilnehmer persönlich mitteilen. Er kann es danach über das Schlüsselsymbol („Passwort“) selbst ändern. Wird nur jetzt angezeigt.</p><div class="pwshow">${esc(r.password)}</div><button class="btn-blue sm block" data-act="close"><span>Fertig</span></button>`);
    },
    pDel: async id => { if (!(await A.ask(`Konto ${id} samt Meldungen wirklich löschen?`, 'Löschen'))) return; const r = await post('/api/teilnehmer/delete', { id }); A.toast(r.ok ? 'Konto gelöscht.' : r.error); fillPeople(); }
});

/* ---------------------------------------------------------------- Speisepläne (Küche) */
function tabMenu(box) {
    const plans = [...K.plans].sort((a, b) => b.from.localeCompare(a.from));
    if (!K.sel || !K.plans.some(p => p.id === K.sel)) K.sel = (plans[0] || {}).id;
    box.innerHTML = `<div class="menu-bar mb"><div class="grow"><label for="mSel" style="margin-top:0">Woche wählen</label><select id="mSel" data-chg="mSel">${plans.map(p => `<option value="${esc(p.id)}"${p.id === K.sel ? ' selected' : ''}>${esc(A.weekLabel(p.from))} – ${p.published ? 'veröffentlicht' : 'Entwurf'}</option>`).join('') || '<option value="">Noch kein Speiseplan</option>'}</select></div>
      <form data-form="newplan" class="row" style="align-items:flex-end"><div><label for="mNew" style="margin-top:0">Neue Woche anlegen (beliebiger Tag)</label><input id="mNew" name="date" type="date" required class="inline"></div><button class="btn-blue sm" type="submit"><span>Anlegen</span></button></form></div><div id="mEd"></div>`;
    editor();
}
function editor() {
    const p = K.plans.find(x => x.id === K.sel), box = $('mEd'); if (!p) return box.innerHTML = '<p class="muted">Bitte zuerst eine Woche anlegen.</p>';
    const MN = A.MN();
    box.innerHTML = `<div class="row between mb"><div><b>${esc(A.weekLabel(p.from))}</b> <span class="badge ${p.published ? 'ok' : 'warn'}">${p.published ? 'Veröffentlicht' : 'Entwurf'}</span></div></div>
      <div class="alert info small">Gericht 1 = ${esc(MN[0])}, Gericht 2 = ${esc(MN[1])}. <b>Beide Felder eines Tages leer lassen = kein Mittagessen</b> (Feiertag/Ferien). Teilnehmer und Menükarte sehen nur <b>veröffentlichte</b> Pläne. Der Plan muss montags für die Folgewoche veröffentlicht sein.</div>
      <form data-form="plan">${p.days.map((day, i) => `<div class="edday"><h4>${esc(day.day)}, ${A.fmtDate(A.shift(p.from, i))}</h4><div class="edgrid">${day.dishes.map((x, g) => `<div><label for="t_${i}_${g}">${esc(A.gname(day.day, g))}</label><input id="t_${i}_${g}" name="t_${i}_${g}" maxlength="120" value="${esc(x.title)}" placeholder="Gericht"><input name="d_${i}_${g}" maxlength="300" value="${esc(x.desc)}" placeholder="Beschreibung / Beilagen (optional)" aria-label="Beschreibung">
        <details class="al"><summary>Allergene${x.allergens && x.allergens.length ? ' (' + x.allergens.join(', ') + ')' : ''}</summary><div class="allg">${A.ALLERGENS.map(([c, n]) => `<label><input type="checkbox" name="a_${i}_${g}" value="${c}"${x.allergens && x.allergens.includes(c) ? ' checked' : ''}> ${c} ${esc(n)}</label>`).join('')}</div></details></div>`).join('')}</div></div>`).join('')}
      <div class="row mt"><button class="btn-blue sm" type="submit"><span>Speichern</span></button><button type="button" class="btn sm" data-act="planPub"><span>${p.published ? 'Zurückziehen (Entwurf)' : 'Speichern & veröffentlichen'}</span></button><button type="button" class="btn-red sm" data-act="planDel"><span>Löschen</span></button></div></form>
      ${K.msg ? `<p class="msg ${K.msg.startsWith('ok') ? 'ok' : 'err'}" role="status">${esc(K.msg.slice(3))}</p>` : ''}`;
}
async function savePlan(published) {
    const p = K.plans.find(x => x.id === K.sel), f = document.querySelector('form[data-form=plan]'); if (!p || !f) return;
    const plan = { id: p.id, rev: p.rev, published, days: S().weekdays.map((d, i) => ({ dishes: [0, 1].map(g => ({ title: f.elements[`t_${i}_${g}`].value, desc: f.elements[`d_${i}_${g}`].value, allergens: [...f.querySelectorAll(`input[name="a_${i}_${g}"]:checked`)].map(c => c.value) })) })) };
    const r = await api('/api/plan', { method: 'PUT', body: { plan } });
    if (r.ok) { K.plans[K.plans.findIndex(x => x.id === p.id)] = r.plan; K.msg = `ok:${published ? 'Gespeichert und veröffentlicht.' : 'Gespeichert (Entwurf – für Teilnehmer nicht sichtbar).'}`; }
    else { K.msg = 'err:' + (r.error || 'Fehler beim Speichern.'); if (r.status === 409) { const c = await api('/api/config'); if (c.ok) K.plans = c.plans; } }
    tabMenu($('stBody'));
}
A.FORM.plan = () => savePlan(!!(K.plans.find(x => x.id === K.sel) || {}).published);
A.ACT.planPub = () => savePlan(!(K.plans.find(x => x.id === K.sel) || {}).published);
A.ACT.mSel = v => { K.sel = v; K.msg = ''; editor(); };
A.ACT.planDel = async () => { const p = K.plans.find(x => x.id === K.sel); if (!p || !(await A.ask(`Speiseplan ${A.weekLabel(p.from)} wirklich löschen? Das kann nicht rückgängig gemacht werden.`, 'Löschen'))) return; const r = await post('/api/plan/delete', { id: p.id }); if (r.ok) { K.plans = K.plans.filter(x => x.id !== p.id); K.sel = null; K.msg = ''; } else K.msg = 'err:' + r.error; tabMenu($('stBody')); };
A.FORM.newplan = async f => {
    const from = A.mondayOf(f.date.value), ex = K.plans.find(p => p.from === from);
    if (ex) { K.sel = ex.id; K.msg = ''; return tabMenu($('stBody')); }
    const r = await api('/api/plan', { method: 'PUT', body: { plan: { from, published: false, days: S().weekdays.map(() => ({ dishes: [{}, {}] })) } } });
    if (!r.ok) return A.toast(r.error || 'Fehler');
    K.plans.push(r.plan); K.sel = r.plan.id; K.msg = 'ok:Woche angelegt. Bitte Gerichte eintragen und speichern.'; tabMenu($('stBody'));
};

/* ---------------------------------------------------------------- Zugänge (Küche, Ausbilder) */
async function tabAccounts(box) {
    const r = await api('/api/accounts'); if (!r.ok) return box.innerHTML = failBox(r);
    const me = A.ses().name, min = S().minPasswordLength;
    const rows = [...r.kitchen.map(k => ({ ...k, rolle: 'Küche' })), ...r.trainers.map(k => ({ ...k, rolle: 'Ausbilder' }))];
    box.innerHTML = `<div class="tw"><table><thead><tr><th>Benutzername</th><th>Rolle</th><th>Abteilung</th><th>Angelegt</th><th></th></tr></thead><tbody>${rows.map(a => `<tr><td>${esc(a.username)}${a.username === me ? ' <span class="badge grey">du</span>' : ''}</td><td>${a.rolle}</td><td>${esc(a.dept || '–')}</td><td>${when(a.createdAt)}</td><td class="acts"><button class="iconbtn" data-act="acReset" data-a="${esc(a.username)}">Passwort setzen</button> ${a.username === me ? '' : `<button class="iconbtn danger" data-act="acDel" data-a="${esc(a.username)}">Löschen</button>`}</td></tr>`).join('')}</tbody></table></div>
      <h3 class="sub">Neuen Zugang anlegen</h3><form data-form="account"><div class="grid2"><div><label for="aRole">Rolle</label><select id="aRole" name="role"><option value="kitchen">Küche (Vollzugriff)</option><option value="trainer">Ausbilder (nur eigene Abteilung)</option></select></div><div><label for="aDept">Abteilung (nur Ausbilder)</label><select id="aDept" name="dept">${S().departments.map(d => `<option>${esc(d)}</option>`).join('')}</select></div></div>
      <div class="grid2"><div><label for="aUser">Benutzername</label><input id="aUser" name="user" autocomplete="off" autocapitalize="none" required></div><div><label for="aPw">Passwort (mind. ${min} Zeichen)</label><input id="aPw" name="pw" type="password" autocomplete="new-password" minlength="${min}" required></div></div>
      <div id="aMsg"></div><button class="btn-blue sm mt" type="submit"><span>Anlegen</span></button></form>`;
}
A.FORM.account = async f => {
    const r = await post('/api/accounts', { role: f.role.value, dept: f.dept.value, username: f.user.value, password: f.pw.value });
    if (!r.ok) return $('aMsg').innerHTML = failBox(r, 'Fehler'); A.toast('Zugang angelegt.'); tabAccounts($('stBody'));
};
Object.assign(A.ACT, {
    acDel: async u => { if (!(await A.ask(`Zugang „${u}“ wirklich löschen?`, 'Löschen'))) return; const r = await post('/api/accounts/delete', { username: u }); A.toast(r.ok ? 'Zugang gelöscht.' : r.error); tabAccounts($('stBody')); },
    acReset: u => A.modal(`<h3>Passwort für „${esc(u)}“ setzen</h3><form data-form="acreset" data-u="${esc(u)}"><label for="arPw">Neues Passwort (mind. ${S().minPasswordLength} Zeichen)</label><input id="arPw" name="pw" type="password" autocomplete="new-password" minlength="${S().minPasswordLength}" required><div id="arErr" class="alert err hide" role="alert"></div><div class="row mt"><button class="btn-blue sm" type="submit"><span>Speichern</span></button><button type="button" class="btn-grey sm" data-act="close"><span>Abbrechen</span></button></div></form>`)
});
A.FORM.acreset = async f => { const r = await post('/api/accounts/reset', { username: f.dataset.u, password: f.pw.value }); if (!r.ok) return A.err('arErr', r.error || 'Fehler'); A.closeModal(); A.toast('Passwort geändert.'); };

/* ---------------------------------------------------------------- Protokoll (Server-Log) */
const EV = { login: 'Anmeldung', login_fail: 'Anmeldung fehlgeschlagen', register: 'Registrierung', register_fail: 'Registrierung fehlgeschlagen', password_reset: 'Passwort zurückgesetzt', password_change: 'Passwort geändert', staff_password: 'Passwort geändert (Zugang)', plan_save: 'Speiseplan gespeichert', plan_delete: 'Speiseplan gelöscht', invites_create: 'Einladungscodes erzeugt', invite_revoke: 'Code gesperrt', codes_create: 'QR-Zugänge erzeugt', participant_delete: 'Konto gelöscht', account_create: 'Zugang angelegt', account_delete: 'Zugang gelöscht', account_reset: 'Zugangs-Passwort gesetzt', archiv: 'Wochenarchiv gespeichert', backup: 'Backup angelegt', start: 'Server gestartet', error: 'Fehler' };
async function tabLogs(box) {
    const r = await api('/api/logs'); if (!r.ok) return box.innerHTML = failBox(r);
    box.innerHTML = `<p class="xs muted mb">Server-Protokoll der letzten ${r.days} Tage (max. 500 Einträge). Enthält keine Passwörter.</p><div class="tw"><table><thead><tr><th>Zeit</th><th>Ereignis</th><th>Details</th><th>IP</th></tr></thead><tbody>${r.logs.map(l => `<tr><td style="white-space:nowrap">${when(l.t)}</td><td>${esc(EV[l.ev] || l.ev)}</td><td class="xs wrap">${esc(Object.entries(l).filter(([k]) => !['t', 'ev', 'ip', 'stack'].includes(k)).map(([k, v]) => `${k}: ${v}`).join(' · '))}</td><td class="xs">${esc(l.ip || '')}</td></tr>`).join('')}</tbody></table></div>`;
}
})();
