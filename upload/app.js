/* Digitaler Essensplan - Client (Kern): Anmeldung, Teilnehmer-Meldung, Menükarte. Küche/Ausbilder: staff.js */
(() => {
'use strict';
const A = window.APP = { ACT: {}, FORM: {}, views: {} };
const $ = A.$ = id => document.getElementById(id);
const esc = A.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = localStorage, SS = sessionStorage;
let CFG = null, SES = null;
A.cfg = () => CFG; A.S = () => CFG.settings; A.ses = () => SES;
const S = A.S;
// Öffentliche Basisadresse (für QR-Codes und Kalender): publicUrl aus settings.php, sonst die aktuelle Adresse ohne Dateinamen
A.baseUrl = () => (S().publicUrl || (location.origin + location.pathname.replace(/[^/]*$/, ''))).replace(/\/+$/, '') + '/';

/* ---------------------------------------------------------------- Datum */
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const shift = A.shift = (s, n) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fmtDate = A.fmtDate = s => { const [y, m, d] = s.split('-'); return `${d}.${m}.${y}`; };
const kw = A.kw = iso => { const d = parse(iso); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3); const y = new Date(Date.UTC(d.getUTCFullYear(), 0, 4)); return 1 + Math.round(((d - y) / 864e5 - 3 + ((y.getUTCDay() + 6) % 7)) / 7); };
A.weekLabel = w => `KW ${kw(w)} · ${fmtDate(w)} – ${fmtDate(shift(w, 4))}`;
const mondayOf = iso => { const d = parse(iso); return shift(iso, -((d.getUTCDay() + 6) % 7)); };
A.mondayOf = mondayOf;

/* ---------------------------------------------------------------- Speiseplan-Hilfen */
const MN = A.MN = () => S().menuNames || ['Normal', 'Vegetarisch'];
A.gname = (day, gi) => `Gericht ${gi + 1} · ${MN()[gi]}${gi === 0 && S().meatDays.includes(day) ? ' · Fleisch' : ''}`;
A.ALLERGENS = [['a', 'Gluten'], ['b', 'Krebstiere'], ['c', 'Eier'], ['d', 'Fisch'], ['e', 'Erdnüsse'], ['f', 'Soja'], ['g', 'Milch'], ['h', 'Schalenfrüchte'], ['i', 'Sellerie'], ['j', 'Senf'], ['k', 'Sesam'], ['l', 'Sulfite'], ['m', 'Lupinen'], ['n', 'Weichtiere']];
const aName = c => (A.ALLERGENS.find(x => x[0] === c) || [c, c])[1];
A.allergenText = arr => arr && arr.length ? 'Allergene: ' + arr.map(c => `${aName(c)} (${c})`).join(', ') : '';
const hasDishes = p => !!p && p.days.some(d => d.dishes.some(x => x.title));
A.hasDishes = hasDishes;
const planOf = A.planOf = w => CFG.plans.find(p => p.from === w);

/* ---------------------------------------------------------------- Server, Sitzung */
// Aufrufe der Oberfläche heißen intern /api/ROUTE; auf dem Hosting werden sie zu api.php?r=ROUTE (funktioniert ohne Rewrite-Regeln)
const apiUrl = (path, put) => { const [p, q] = path.split('?'); return 'api.php?r=' + encodeURIComponent(p.replace(/^\/api\//, '')) + (put ? '&m=PUT' : '') + (q ? '&' + q : ''); };   // PUT wird als POST mit &m=PUT gesendet (manche Hoster sperren PUT)
async function api(path, { method = 'GET', body, raw } = {}) {
    try {
        const r = await fetch(apiUrl(path, method === 'PUT'), { method: method === 'PUT' ? 'POST' : method, cache: 'no-store', headers: { 'Content-Type': 'application/json', ...(SES ? { 'X-Auth-Token': SES.token } : {}) }, body: body ? JSON.stringify(body) : undefined });
        if (raw && r.ok) return { ok: true, blob: await r.blob() };
        let j = {}; try { j = await r.json(); } catch (e) {}
        if (r.status === 401 && SES && !/^\/api\/(login|plogin)$/.test(path)) { expired(); }
        return { ...j, ok: r.ok, status: r.status };
    } catch (e) { return { ok: false, status: 0, error: 'Server nicht erreichbar. Bitte Verbindung prüfen.' }; }
}
A.api = api;
A.post = (path, body) => api(path, { method: 'POST', body });
function setSes(s) { SES = s; SS.removeItem('cjd_ses'); LS.removeItem('cjd_ses'); if (s) (s.role === 'user' ? LS : SS).setItem('cjd_ses', JSON.stringify(s)); }
A.setSes = setSes;
function loadSes() { try { SES = JSON.parse(SS.getItem('cjd_ses') || LS.getItem('cjd_ses')); } catch (e) { SES = null; } }
function expired() { if (!SES) return; setSes(null); renderAuth('login', 'Deine Anmeldung ist abgelaufen oder wurde geändert. Bitte neu anmelden.'); }
A.logout = () => { setSes(null); renderAuth('login'); };
A.loadPublic = async () => {
    const r = await api('/api/public'); if (!r.ok) return false;
    CFG = { revision: r.revision, settings: r.settings, plans: r.plans };
    document.title = S().appName + (S().organization ? ' - ' + S().organization : ''); $('appTitle').textContent = S().appName;
    return true;
};

/* ---------------------------------------------------------------- Darstellung: Ansicht, Dialog, Hinweis, Icons */
const ICONS = {
    key: '<path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    printer: '<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    check: '<polyline points="20 6 9 17 4 12"/>',
    moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
    sun: '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>'
};
A.ico = name => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
function applyTheme(t) {
    const dark = t === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#0b1219' : '#006B99';
    const b = $('themeBtn');
    if (b) {
        b.innerHTML = `${A.ico(dark ? 'sun' : 'moon')}<span class="theme-lbl">${dark ? 'Hell' : 'Dunkel'}</span>`;
        b.title = dark ? 'Zum hellen Modus wechseln' : 'Zum dunklen Modus wechseln';
        b.setAttribute('aria-label', b.title);
        b.setAttribute('aria-pressed', String(dark));
    }
}
(() => {
    let saved = '';
    try { saved = LS.getItem('cjd_theme') || ''; } catch (e) {}
    if (!saved && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) saved = 'dark';
    applyTheme(saved === 'dark' ? 'dark' : 'light');
})();
const render = A.render = (html, top = true) => {
    $('app').innerHTML = html;
    document.body.classList.toggle('is-dash', /\bcard dash\b/.test(html));
    document.body.classList.toggle('is-wide', /\bcard wide\b/.test(html));
    if (top) window.scrollTo(0, 0);
};
A.modal = html => { $('modal').innerHTML = `<div class="overlay"><div class="dialog" role="dialog" aria-modal="true">${html}</div></div>`; const f = $('modal').querySelector('input,button'); if (f) f.focus(); };
A.closeModal = () => { $('modal').innerHTML = ''; };
let askRes = null;
A.ask = (text, label = 'Ja, ausführen', danger = true) => new Promise(res => { askRes = res; A.modal(`<h3>Bitte bestätigen</h3><p class="mt mb">${esc(text)}</p><div class="row"><button class="${danger ? 'btn-red' : 'btn-blue'} sm" data-act="askYes"><span>${esc(label)}</span></button><button class="btn-grey sm" data-act="askNo"><span>Abbrechen</span></button></div>`); });
A.toast = t => { const d = document.createElement('div'); d.className = 'toast'; d.setAttribute('role', 'status'); d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 3500); };
A.err = (id, t) => { const e = $(id); if (e) { e.textContent = t; e.classList.remove('hide'); } };
A.busy = (f, on) => f.querySelectorAll('button[type=submit]').forEach(b => b.disabled = on);
A.errCard = (t, act) => `<div class="card"><div class="alert err" role="alert">${esc(t)}</div><button class="btn-blue block mt" data-act="${act}"><span>Erneut versuchen</span></button></div>`;

/* Ereignisse zentral (keine Inline-Handler => strenge Content-Security-Policy) */
document.addEventListener('click', e => { const t = e.target.closest('[data-act]'); if (!t || t.disabled) return; const fn = A.ACT[t.dataset.act]; if (fn) { e.preventDefault(); fn(t.dataset.a, t.dataset.b, t); } });
document.addEventListener('submit', e => { const f = e.target.closest('form[data-form]'); if (!f) return; e.preventDefault(); const fn = A.FORM[f.dataset.form]; if (fn) fn(f); });
document.addEventListener('change', e => { const t = e.target.closest('[data-chg]'); if (t && A.ACT[t.dataset.chg]) A.ACT[t.dataset.chg](t.value, t.dataset.b, t); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('modal').firstChild && !askRes) A.closeModal(); });
Object.assign(A.ACT, {
    close: () => A.closeModal(), reload: () => boot(),
    askYes: () => { A.closeModal(); const r = askRes; askRes = null; if (r) r(true); }, askNo: () => { A.closeModal(); const r = askRes; askRes = null; if (r) r(false); },
    logout: () => A.logout(),
    toggleTheme: () => { const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; try { LS.setItem('cjd_theme', next); } catch (e) {} applyTheme(next); }
});

/* ---------------------------------------------------------------- Anmeldung / Registrierung */
function renderAuth(tab = 'login', msg = '', code = '') {
    const dev = LS.getItem('cjd_device'), min = S().minPasswordLength;
    render(`<div class="card">
      <div class="center mb"><h2 class="title">Willkommen</h2><p class="small muted">Anmeldung nur mit ID und Passwort – ohne Namen.</p></div>
      ${msg ? `<div class="alert warn" role="alert">${esc(msg)}</div>` : ''}
      ${dev ? `<div class="alert info small">Auf diesem Gerät ist bereits die ID <b>${esc(dev)}</b> registriert.</div>` : ''}
      <div class="authtabs" role="tablist"><button role="tab" aria-selected="${tab === 'login'}" data-act="authTab" data-a="login">Anmelden</button><button role="tab" aria-selected="${tab === 'register'}" data-act="authTab" data-a="register">Neu registrieren</button></div>
      ${tab === 'login' ? `<form data-form="login" autocomplete="on">
        <label for="loginId">Deine ID</label><input class="num" id="loginId" name="id" type="text" inputmode="numeric" pattern="[0-9]{5}" maxlength="5" autocomplete="username" placeholder="12345" value="${esc(dev || '')}" required>
        <label for="loginPw">Dein Passwort</label><input id="loginPw" name="pw" type="password" autocomplete="current-password" required>
        <div id="loginErr" class="alert err hide" role="alert"></div>
        <button class="btn-blue block mt" type="submit"><span>Anmelden</span></button>
        <p class="xs muted center mt">ID oder Passwort vergessen? Bitte bei deinem Ausbilder melden – er kann dir ein neues Passwort ausstellen.</p>
      </form>` : `<form data-form="register" autocomplete="on">
        <div class="alert info small">Deinen <b>Einladungscode</b> erhältst du von deinem Ausbilder (gedruckt oder als QR-Code). Danach bekommst du deine persönliche ID.</div>
        <label for="regCode">Einladungscode</label><input class="code" id="regCode" name="code" type="text" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="9" placeholder="XXXX-XXXX" value="${esc(code)}" required>
        <label for="regPw">Passwort wählen</label><input id="regPw" name="pw" type="password" autocomplete="new-password" minlength="${min}" placeholder="Mindestens ${min} Zeichen" required>
        <label for="regPw2">Passwort wiederholen</label><input id="regPw2" name="pw2" type="password" autocomplete="new-password" minlength="${min}" required>
        <div id="regErr" class="alert err hide" role="alert"></div>
        <button class="btn-blue block mt" type="submit"><span>Konto erstellen</span></button>
      </form>`}
    </div>`);
}
A.ACT.authTab = t => renderAuth(t);
A.ACT.staffLogin = () => A.modal(`<h3>Küche / Ausbilder</h3><p class="small muted mb">Anmeldung für Küchenpersonal und Ausbilder.</p>
  <form data-form="staff"><label for="stUser">Benutzername</label><input id="stUser" name="user" autocomplete="username" autocapitalize="none" required>
  <label for="stPw">Passwort</label><input id="stPw" name="pw" type="password" autocomplete="current-password" required>
  <div id="stErr" class="alert err hide" role="alert"></div>
  <div class="row mt"><button class="btn-blue sm" type="submit"><span>Anmelden</span></button><button type="button" class="btn-grey sm" data-act="close"><span>Abbrechen</span></button></div></form>`);

function startUser(r) { setSes({ role: 'user', token: r.token, id: r.id, name: r.name, dept: r.dept }); userDash(); }
A.FORM.login = async f => {
    const err = $('loginErr'); err.classList.add('hide'); A.busy(f, true);
    const r = await A.post('/api/plogin', { role: 'user', name: f.id.value.trim(), password: f.pw.value });
    A.busy(f, false);
    if (!r.ok) return A.err('loginErr', r.error || 'Anmeldung fehlgeschlagen.');
    LS.setItem('cjd_device', r.id); startUser(r);
};
A.FORM.register = async f => {
    $('regErr').classList.add('hide');
    const dev = LS.getItem('cjd_device');
    if (dev) return A.err('regErr', `Auf diesem Gerät existiert bereits ein Konto (ID ${dev}). Bitte anmelden.`);
    if (f.pw.value !== f.pw2.value) return A.err('regErr', 'Die Passwörter stimmen nicht überein.');
    A.busy(f, true);
    const r = await A.post('/api/register', { code: f.code.value, password: f.pw.value });
    A.busy(f, false);
    if (!r.ok) return A.err('regErr', r.error || 'Registrierung fehlgeschlagen.');
    LS.setItem('cjd_device', r.id); setSes({ role: 'user', token: r.token, id: r.id, name: r.name, dept: r.dept });
    render(`<div class="card center"><h2 class="title">Konto erstellt</h2><p class="mt">Das ist deine persönliche ID. <b>Bitte notiere sie dir gut</b> – du brauchst sie zusammen mit deinem Passwort für jede Anmeldung.</p><div class="bigid">${esc(r.id)}</div><p class="small muted mb">Abteilung: ${esc(r.dept)}</p><button class="btn-blue block" data-act="welcomeGo"><span>Weiter zur Meldung</span></button></div>`);
};
A.ACT.welcomeGo = () => userDash();
A.FORM.staff = async f => {
    $('stErr').classList.add('hide'); A.busy(f, true);
    const r = await A.post('/api/login', { name: f.user.value, password: f.pw.value });
    A.busy(f, false);
    if (!r.ok) return A.err('stErr', r.error || 'Anmeldung fehlgeschlagen.');
    A.closeModal(); setSes({ role: r.role, token: r.token, name: r.name, dept: r.dept }); route();
};

/* Passwort ändern (Teilnehmer, Ausbilder, Küche) */
A.ACT.pw = () => { const min = S().minPasswordLength; A.modal(`<h3>Passwort ändern</h3><form data-form="pw">
  <label for="pwOld">Aktuelles Passwort</label><input id="pwOld" name="old" type="password" autocomplete="current-password" required>
  <label for="pwNew">Neues Passwort</label><input id="pwNew" name="n1" type="password" autocomplete="new-password" minlength="${min}" placeholder="Mindestens ${min} Zeichen" required>
  <label for="pwNew2">Neues Passwort wiederholen</label><input id="pwNew2" name="n2" type="password" autocomplete="new-password" minlength="${min}" required>
  <div id="pwErr" class="alert err hide" role="alert"></div><div id="pwOk" class="alert ok hide" role="status">Passwort geändert.</div>
  <div class="row mt"><button class="btn-blue sm" type="submit"><span>Speichern</span></button><button type="button" class="btn-grey sm" data-act="close"><span>Schließen</span></button></div></form>`); };
A.FORM.pw = async f => {
    $('pwErr').classList.add('hide'); $('pwOk').classList.add('hide');
    if (f.n1.value !== f.n2.value) return A.err('pwErr', 'Die neuen Passwörter stimmen nicht überein.');
    const r = await A.post(SES.role === 'user' ? '/api/password' : '/api/staff/password', { old: f.old.value, new: f.n1.value });
    if (!r.ok) return A.err('pwErr', r.error || 'Fehler beim Ändern.');
    SES.token = r.token; setSes(SES); $('pwOk').classList.remove('hide'); f.reset();
};

/* ---------------------------------------------------------------- Teilnehmer: Folgewoche melden (Handy-optimiert) */
let U = null;
const emptyDays = () => S().weekdays.map(() => ({ g: 0, ort: '' }));
const blockedAt = (g, ort) => {
    const m = S().blockedDishesByLocation;
    return !!(g && ort && m && Array.isArray(m[ort]) && m[ort].includes(+g));
};
const blockedOrts = g => S().locations.filter(o => blockedAt(g, o));
async function userDash() {
    render('<div class="card"><p class="muted center">Lade …</p></div>');
    const [r, ok] = await Promise.all([api('/api/my'), A.loadPublic()]);
    if (r.status === 401) return;
    if (!r.ok || !ok) return render(A.errCard(r.error || 'Fehler beim Laden.', 'reload'));
    const st = r.state, nx = r.mine[st.week], cu = r.mine[st.current];
    U = { me: r.me, state: st, tab: 'next', days: nx ? nx.days : emptyDays(), cur: cu ? cu.days : null, saved: !!nx, msg: '' };
    uRender();
}
function uRender() {
    const st = U.state, nxt = U.tab === 'next', week = nxt ? st.week : st.current, plan = planOf(week), days = nxt ? U.days : (U.cur || emptyDays()), edit = nxt && !st.locked;
    let h = `<div class="card dash"><div class="userbar"><div><div class="bold">${esc(U.me.name)}</div><div class="xs muted">${esc(U.me.dept || '')}${U.me.anon ? ' · QR-Zugang' : ''}</div></div>
      <div class="row">${U.me.anon ? '' : `<button class="iconbtn" data-act="pw" title="Passwort ändern" aria-label="Passwort ändern">${A.ico('key')} Passwort</button>`}<button class="iconbtn danger" data-act="logout">${A.ico('logout')} Abmelden</button></div></div>
      <div class="dash-top"><div class="tabs2"><button class="tab" role="tab" aria-selected="${nxt}" data-act="uTab" data-a="next">Nächste Woche</button><button class="tab" role="tab" aria-selected="${!nxt}" data-act="uTab" data-a="cur">Diese Woche</button></div>
      <p class="small muted week-txt">${A.weekLabel(week)}</p></div>`;
    if (nxt) {
        if (st.locked) h += `<div class="alert err" role="status"><span><b>Anmeldung geschlossen</b> (Frist war ${esc(st.deadline)}). ${U.saved ? 'Deine Meldung ist gespeichert.' : 'Du hast nicht gemeldet – bitte wende dich an die Küche.'}</span></div>`;
        else if (!U.saved) h += `<div class="alert warn" role="status"><span><b>Noch nicht gemeldet!</b> Bitte bis <b>${esc(st.deadline)}</b> melden.</span></div>`;
        else h += `<div class="alert ok" role="status">${A.ico('check')}<span>Gemeldet – Änderungen sind bis ${esc(st.deadline)} möglich.</span></div>`;
    }
    if (!plan || !hasDishes(plan)) {
        if (nxt && !st.locked) h += `<button class="linkbtn" data-act="ics">${A.ico('calendar')} Wöchentliche Erinnerung im Handy-Kalender speichern</button>`;
        render(h + '<div class="alert warn">Der Speiseplan für diese Woche ist noch nicht online. Er wird montags für die Folgewoche veröffentlicht.</div></div>', false);
        return;
    }
    if (edit || (nxt && !st.locked)) {
        h += `<div class="dash-tools">`;
        if (edit) h += `<div class="row small"><b>Ort für alle gewählten Tage:</b>${S().locations.map(o => `<button class="iconbtn" data-act="uOrtAll" data-a="${esc(o)}">${esc(o)}</button>`).join('')}</div>`;
        if (nxt && !st.locked) h += `<button class="linkbtn" data-act="ics">${A.ico('calendar')} Wöchentliche Erinnerung speichern</button>`;
        h += `</div>`;
    }
    h += '<div class="days">' + plan.days.map((day, i) => {
        const d = days[i], none = day.dishes.every(x => !x.title);
        const body = none ? '<div class="nofood">Kein Mittagessen (z. B. Feiertag)</div>' : '<div class="dishes">' + day.dishes.map((x, gi) => {
            if (!x.title) return '';
            const bOrts = blockedOrts(gi + 1);
            return `<button class="dish${d.g === gi + 1 ? ' sel' : ''}" ${edit ? `data-act="uPick" data-a="${i}" data-b="${gi + 1}"` : 'disabled'} aria-pressed="${d.g === gi + 1}"><span class="k"><span>${esc(A.gname(day.day, gi))}</span>${d.g === gi + 1 ? `<span class="picked">${A.ico('check')} gewählt</span>` : (bOrts.length ? `<span class="dish-note">nicht in ${esc(bOrts.join(', '))}</span>` : '')}</span><span class="t">${esc(x.title)}</span>${x.desc ? `<span class="d">${esc(x.desc)}</span>` : ''}${x.allergens && x.allergens.length ? `<span class="a">${esc(A.allergenText(x.allergens))}</span>` : ''}</button>`;
        }).join('') + '</div>';
        const ort = d.g ? `<div class="orts"><span class="lab">Ort:</span>${S().locations.map(o => {
            const off = blockedAt(d.g, o), dis = !edit || off;
            return `<button class="ort${d.ort === o ? ' sel' : ''}${off ? ' off' : ''}" ${dis ? 'disabled' : `data-act="uOrt" data-a="${i}" data-b="${esc(o)}"`} aria-pressed="${d.ort === o}"${off ? ` title="${esc(MN()[d.g - 1] || 'Dieses Gericht')} ist in ${esc(o)} nicht wählbar"` : ''}>${esc(o)}${off ? '<span class="ort-sub">nicht wählbar</span>' : ''}</button>`;
        }).join('')}</div>` : '';
        return `<div class="day${d.g && (!d.ort || blockedAt(d.g, d.ort)) && U.msg.startsWith('err') ? ' bad' : ''}"><h4>${esc(day.day)}, ${fmtDate(shift(week, i))}</h4>${body}${ort}</div>`;
    }).join('') + '</div>';
    if (edit) {
        const n = days.filter(d => d.g).length;
        h += `<div class="savebar">${U.msg ? `<p class="msg ${U.msg.startsWith('ok') ? 'ok' : 'err'}" role="status" style="margin:0 0 8px">${esc(U.msg.slice(U.msg.indexOf(':') + 1))}</p>` : ''}<div class="save-actions"><button class="btn-blue block" data-act="uSave"><span>Meldung speichern (${n} ${n === 1 ? 'Tag' : 'Tage'})</span></button><button class="btn-grey sm block" data-act="uNone"><span>Diese Woche nehme ich nicht teil</span></button></div></div>`;
    }
    render(h + '</div>', false);
}
Object.assign(A.ACT, {
    uTab: t => { U.tab = t; U.msg = ''; uRender(); },
    uPick: (i, g) => { const d = U.days[+i]; d.g = d.g === +g ? 0 : +g; if (!d.g || blockedAt(d.g, d.ort)) d.ort = ''; U.msg = ''; uRender(); },
    uOrt: (i, o) => { const d = U.days[+i]; if (blockedAt(d.g, o)) return; d.ort = o; U.msg = ''; uRender(); },
    uOrtAll: o => {
        let skipped = false;
        U.days.forEach(d => {
            if (!d.g) return;
            if (blockedAt(d.g, o)) { skipped = true; if (d.ort === o) d.ort = ''; }
            else d.ort = o;
        });
        U.msg = skipped ? `err:Bei der vegetarischen Option ist ${o} nicht wählbar – bitte dort einen anderen Ort wählen.` : '';
        uRender();
    },
    uNone: async () => { if (U.days.some(d => d.g) && !(await A.ask('Alle gewählten Gerichte dieser Woche entfernen und als „nimmt nicht teil“ speichern?', 'Ja, abmelden'))) return; U.days = emptyDays(); A.ACT.uSave(); },
    uSave: async () => {
        const miss = U.days.findIndex(d => d.g && !d.ort);
        if (miss >= 0) { U.msg = `err:Bitte für ${S().weekdays[miss]} den Ort wählen.`; return uRender(); }
        const bad = U.days.findIndex(d => d.g && blockedAt(d.g, d.ort));
        if (bad >= 0) { U.msg = `err:Für ${S().weekdays[bad]} ist diese Kombination aus Gericht und Ort nicht wählbar.`; return uRender(); }
        const r = await api('/api/my', { method: 'PUT', body: { week: U.state.week, days: U.days } });
        if (r.ok) U.saved = true;
        U.msg = r.ok ? `ok:Gespeichert! Änderungen sind bis ${U.state.deadline} möglich.` : 'err:' + (r.error || 'Fehler beim Speichern.');
        uRender();
    },
    ics: () => {   // Wiederkehrende Kalender-Erinnerung (lokale Zeit, ohne Personendaten)
        const r = S().registration, [h, m] = r.time.split(':').map(Number), rh = Math.max(h - 1, 0), pad = n => String(n).padStart(2, '0');
        const d = shift(U.state.current, r.weekday - 1).replace(/-/g, ''), by = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'][r.weekday - 1];
        const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Essensplan//DE', 'BEGIN:VEVENT', `UID:essensplan-erinnerung@${location.host}`, `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, '')}`,
            `DTSTART:${d}T${pad(rh)}${pad(rh === h ? m : 0)}00`, 'DURATION:PT15M', `RRULE:FREQ=WEEKLY;BYDAY=${by}`, `SUMMARY:Essen für die Folgewoche melden (bis ${r.time} Uhr)`, `DESCRIPTION:${A.baseUrl()}`,
            'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Essen melden', 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' })); a.download = 'essen-melden-erinnerung.ics'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }
});

/* ---------------------------------------------------------------- Menükarte für Handy, Stele und TV: ?anzeige | ?anzeige=aktuell | &wechsel */
async function showDisplay(q) {
    document.body.classList.add('display');
    let st = await api('/api/state'), idx = 0, stand = '';
    const wechsel = q.has('wechsel');
    const page = (gi, week, plan) => {
        const used = new Set();
        const rows = plan ? plan.days.map((day, i) => {
            const x = day.dishes[gi], none = day.dishes.every(d => !d.title);
            (x.allergens || []).forEach(c => used.add(c));
            return `<div class="r"><b>${esc(day.day)}, ${fmtDate(shift(week, i))}${gi === 0 && S().meatDays.includes(day.day) ? '<span class="tag">Fleisch</span>' : ''}</b><div class="t">${none ? 'Kein Mittagessen' : x.title ? esc(x.title) : '–'}</div>${[x.desc, x.allergens && x.allergens.length ? 'Allergene: ' + x.allergens.join(', ') : ''].filter(Boolean).length ? `<small>${esc([x.desc, x.allergens && x.allergens.length ? 'Allergene: ' + x.allergens.join(', ') : ''].filter(Boolean).join(' · '))}</small>` : ''}</div>`;
        }).join('') : '<div class="r"><div class="t">Der Speiseplan ist noch nicht online.</div></div>';
        const legend = used.size ? `<div class="legend">Allergene: ${[...used].sort().map(c => `${esc(c)} = ${esc(aName(c))}`).join(' · ')}</div>` : '';
        return `<section class="pg"><h1>Speiseplan: ${esc(MN()[gi])}</h1><h2>Gericht ${gi + 1} · KW ${kw(week)} · ${fmtDate(week)} – ${fmtDate(shift(week, 4))}</h2>${rows}${legend}</section>`;
    };
    const draw = () => {
        const week = q.get('anzeige') === 'aktuell' ? st.current : st.week;
        render(page(0, week, planOf(week)) + page(1, week, planOf(week)) + `<div class="stand noprint">${esc(stand)}</div>`, false);
        if (wechsel) [...document.querySelectorAll('.pg')].forEach((e, k) => e.style.display = k === idx ? '' : 'none');
    };
    const refresh = async () => {
        const [ok, s] = await Promise.all([A.loadPublic(), api('/api/state')]);
        const t = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        if (ok && s.ok) { st = s; stand = 'Stand: ' + t; } else stand = 'Stand: ' + (stand.replace(/^Stand: | \(offline\)$/g, '') || '?') + ' (offline)';
        if (CFG && st.week) draw();
    };
    if (!CFG && !(await A.loadPublic())) { render('<div class="pg"><h1>Menükarte</h1><div class="r"><div class="t">Server nicht erreichbar.</div></div></div>'); }
    if (!st.week) st = await api('/api/state');
    if (CFG && st.week) { stand = 'Stand: ' + new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); draw(); }
    if (wechsel) setInterval(() => { idx ^= 1; document.querySelectorAll('.pg').forEach((e, k) => e.style.display = k === idx ? '' : 'none'); }, 15000);
    setInterval(refresh, 5 * 6e4);
    try { if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {}); } catch (e) {}   // Bildschirm am TV nicht abdunkeln (nur mit HTTPS)
}

/* ---------------------------------------------------------------- Start */
function route() {
    if (!SES) return renderAuth('login');
    if (SES.role === 'user') return userDash();
    if (A.views[SES.role]) return A.views[SES.role]();
    renderAuth('login');
}
A.route = route;
async function boot() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
    const q = new URLSearchParams(location.search);
    if (q.has('anzeige')) { await A.loadPublic(); return showDisplay(q); }
    if (!(await A.loadPublic())) return render(A.errCard('Der Server ist nicht erreichbar. Bitte Verbindung prüfen.', 'reload'));
    loadSes();
    if (q.get('c')) {   // anonymer Zugang per QR-Code
        const r = await A.post('/api/plogin', { role: 'code', name: q.get('c') });
        history.replaceState(null, '', location.pathname);
        if (r.ok) return startUser(r);
        return renderAuth('login', 'Dieser QR-Code ist ungültig oder wurde gesperrt. Bitte bei deinem Ausbilder melden.');
    }
    if (q.get('e')) { history.replaceState(null, '', location.pathname); return renderAuth('register', '', q.get('e')); }
    route();
}
document.addEventListener('DOMContentLoaded', boot);   // staff.js ist dann bereits geladen
})();
