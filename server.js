'use strict';
// Digitaler Essensplan - Server (Node.js >= 18, keine Abhängigkeiten)
// Start: node server.js   ->   http://localhost:3000
// Optional HTTPS direkt: Zertifikat in cert/server.crt + cert/server.key ablegen (oder Reverse-Proxy nutzen, siehe ANLEITUNG).
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const pbkdf2 = require('util').promisify(crypto.pbkdf2);

const DIR = __dirname, PUBLIC = path.join(DIR, 'public'), DATA = path.join(DIR, 'data'), LOGS = path.join(DIR, 'logs'), BACKUP = path.join(DIR, 'backup');
const CFG_FILE = path.join(DIR, 'config.js');
const PORT = +process.env.PORT || 3000, HOST = process.env.HOST || '0.0.0.0';
const PREFIX = 'pbkdf2-sha256$';
const HEADER = '/* Konfiguration Digitaler Essensplan - wird vom Server automatisch geschrieben (nicht öffentlich erreichbar) */\n';
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
for (const d of [DATA, LOGS]) fs.mkdirSync(d, { recursive: true });

/* ---------------------------------------------------------------- Konfiguration */
const DEFAULTS = {
    appName: 'Digitaler Essensplan', organization: '', weekdays: ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag'],
    minPasswordLength: 8, logRetentionDays: 14, liveRefreshSeconds: 20, kdf: { algorithm: 'PBKDF2-SHA-256', iterations: 600000, saltBytes: 16 },
    locations: ['Kley', 'Oespel'], departments: [], meatDays: ['Montag', 'Donnerstag'], menuNames: ['Normal', 'Vegetarisch'],
    timezone: 'Europe/Berlin', registration: { weekday: 5, time: '12:00', lock: true },
    meldungRetentionWeeks: 8, backupKeepDays: 14, departmentTargets: {}, trustProxy: false, publicUrl: null
};
let cfg;
try { const t = fs.readFileSync(CFG_FILE, 'utf8'); cfg = JSON.parse(t.slice(t.indexOf('window.APP_CONFIG =') + 19).trim().replace(/;$/, '')); }
catch (e) { console.error('config.js fehlt oder ist ungültig:', e.message); process.exit(1); }
const st0 = cfg.settings || {};
cfg.settings = { ...DEFAULTS, ...st0, registration: { ...DEFAULTS.registration, ...(st0.registration || {}) }, kdf: { ...DEFAULTS.kdf, ...(st0.kdf || {}) } };
if (!cfg.settings.publicUrl && st0.qr && st0.qr.targetUrl) cfg.settings.publicUrl = st0.qr.targetUrl;
delete cfg.settings.qr; delete cfg.users;
cfg.kitchenAccounts = cfg.kitchenAccounts || []; cfg.trainerAccounts = cfg.trainerAccounts || []; cfg.plans = cfg.plans || [];
cfg.plans.forEach(p => { if (typeof p.published !== 'boolean') p.published = true; p.rev = p.rev || 1; });
const S = () => cfg.settings;

function save() {   // atomar schreiben: erst temporäre Datei, dann umbenennen
    cfg.revision = (cfg.revision || 0) + 1;
    fs.writeFileSync(CFG_FILE + '.tmp', HEADER + 'window.APP_CONFIG = ' + JSON.stringify(cfg, null, 2) + ';\n');
    fs.renameSync(CFG_FILE + '.tmp', CFG_FILE);
}
function publicSettings() {
    const s = S(), o = {};
    for (const k of ['appName', 'organization', 'weekdays', 'minPasswordLength', 'liveRefreshSeconds', 'locations', 'departments', 'meatDays', 'menuNames', 'timezone', 'registration', 'publicUrl']) o[k] = s[k];
    return o;
}

/* ---------------------------------------------------------------- Hilfsfunktionen: Passwörter, Token, Limits, Log */
const rdJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch (e) { return d; } };
const wrJson = (f, o) => { const p = path.join(DATA, f); fs.writeFileSync(p + '.tmp', JSON.stringify(o)); fs.renameSync(p + '.tmp', p); };
let secret = rdJson('secret.json', null);
if (!secret) { secret = crypto.randomBytes(32).toString('hex'); wrJson('secret.json', secret); }

const tooShort = pw => typeof pw !== 'string' || pw.length < S().minPasswordLength || pw.length > 200;
async function hashPw(pw) { const k = S().kdf, salt = crypto.randomBytes(k.saltBytes), h = await pbkdf2(pw, salt, k.iterations, 32, 'sha256'); return `${PREFIX}${k.iterations}$${salt.toString('base64')}$${h.toString('base64')}`; }
async function check(pw, stored) {   // Format: pbkdf2-sha256$Iterationen$Salt$Hash
    try {
        if (typeof pw !== 'string' || pw.length > 200 || typeof stored !== 'string' || !stored.startsWith(PREFIX)) return false;
        const [, it, salt, hash] = stored.split('$'), exp = Buffer.from(hash, 'base64');
        const got = await pbkdf2(pw, Buffer.from(salt, 'base64'), parseInt(it, 10), exp.length, 'sha256');
        return got.length === exp.length && crypto.timingSafeEqual(got, exp);
    } catch (e) { return false; }
}
const dummyHash = () => `${PREFIX}${S().kdf.iterations}$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(32).toString('base64')}`;   // gleiche Rechenzeit bei unbekannten Konten

const sig = s => crypto.createHmac('sha256', secret).update(s).digest('base64url');
const sign = (payload, ttlMs) => { const b = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlMs })).toString('base64url'); return b + '.' + sig(b); };
const pv = hash => hash ? crypto.createHash('sha256').update(hash).digest('base64url').slice(0, 10) : '';   // Passwortversion: Passwortwechsel macht alte Token ungültig
function unsign(t) {
    const [b, s] = String(t || '').split('.');
    if (!b || !s || s.length !== sig(b).length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(sig(b)))) return null;
    try { const o = JSON.parse(Buffer.from(b, 'base64url')); return o.exp > Date.now() ? o : null; } catch (e) { return null; }
}

const hits = new Map();   // Rate-Limits (im Speicher)
const rl = {
    tooMany: (key, max, win) => (hits.get(key) || []).filter(t => Date.now() - t < win).length >= max,
    hit: key => { const a = (hits.get(key) || []).filter(t => Date.now() - t < 36e5); a.push(Date.now()); hits.set(key, a); }
};
const ip = req => {
    if (S().trustProxy || process.env.TRUST_PROXY === '1') { const f = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (f) return f; }
    return req.socket.remoteAddress || '';
};

const day = () => new Date().toISOString().slice(0, 10);
function log(ev, f = {}) {
    const line = JSON.stringify({ t: new Date().toISOString(), ev, ...f });
    try { fs.appendFileSync(path.join(LOGS, day() + '.log'), line + '\n'); } catch (e) {}
    console.log(line);
}
function readLogs(limit = 500) {
    const files = fs.readdirSync(LOGS).filter(f => /^\d{4}-\d{2}-\d{2}\.log$/.test(f)).sort().reverse(), out = [];
    for (const f of files) {
        const lines = fs.readFileSync(path.join(LOGS, f), 'utf8').split('\n').filter(Boolean).reverse();
        for (const l of lines) { try { out.push(JSON.parse(l)); } catch (e) {} if (out.length >= limit) return out; }
    }
    return out;
}
function pruneOld(dir, days, re) {
    const limit = Date.now() - days * 864e5;
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) { if (!re.test(f)) continue; const p = path.join(dir, f); try { if (fs.statSync(p).mtimeMs < limit) fs.rmSync(p, { recursive: true, force: true }); } catch (e) {} }
}

/* ---------------------------------------------------------------- Routen & Authentifizierung */
const routes = new Map();
const route = (method, p, fn) => routes.set(method + ' ' + p, fn);
let E;   // Fachlogik (essen.js)

function authOf(req) {
    const o = unsign((req.headers.authorization || '').replace(/^Bearer /, ''));
    if (!o) return null;
    if (o.r === 'kitchen') { const a = cfg.kitchenAccounts.find(k => k.username === o.u); return a && pv(a.passwordHash) === o.v ? { role: 'kitchen', sub: a.username } : null; }
    if (o.r === 'trainer') { const a = cfg.trainerAccounts.find(k => k.username === o.u); return a && pv(a.passwordHash) === o.v ? { role: 'trainer', sub: a.username, dept: a.dept } : null; }
    if (o.r === 'user') { const x = E.user(o.u); return x && pv(x.hash) === o.v ? { role: 'user', sub: x.id, user: x } : null; }
    return null;
}
function need(req, roles) {
    const a = authOf(req);
    if (!a) throw new HttpError(401, 'Nicht angemeldet.');
    if (!roles.includes(a.role)) throw new HttpError(403, 'Keine Berechtigung.');
    return a;
}
const staffToken = a => sign({ r: a.role, u: a.sub, v: pv(a.hash) }, 12 * 36e5);

const str = (s, n) => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').slice(0, n);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isMonday = iso => { const d = new Date(iso + 'T00:00:00Z'); return ISO.test(iso) && !isNaN(d) && d.getUTCDay() === 1 && d.toISOString().slice(0, 10) === iso; };

/* ---- Anmeldung Küche / Ausbilder ---- */
route('POST', '/api/login', async ({ req, body }) => {
    const name = str(body.name, 40), addr = ip(req), key = addr + '|' + name.toLowerCase();
    if (rl.tooMany(key, 5, 6e5) || rl.tooMany('ip|' + addr, 40, 6e5)) throw new HttpError(429, 'Zu viele Versuche, bitte später erneut versuchen.');
    const k = cfg.kitchenAccounts.find(x => x.username.toLowerCase() === name.toLowerCase());
    const t = k ? null : cfg.trainerAccounts.find(x => x.username.toLowerCase() === name.toLowerCase());
    const acc = k || t, ok = await check(body.password, acc ? acc.passwordHash : dummyHash());
    if (!acc || !ok) { rl.hit(key); rl.hit('ip|' + addr); log('login_fail', { role: 'staff', user: name, ip: addr }); throw new HttpError(401, 'Anmeldung fehlgeschlagen.'); }
    const a = { role: k ? 'kitchen' : 'trainer', sub: acc.username, hash: acc.passwordHash };
    log('login', { role: a.role, user: acc.username, ip: addr });
    return { token: staffToken(a), role: a.role, name: acc.username, dept: acc.dept || '' };
});
route('POST', '/api/staff/password', async ({ req, body }) => {
    const a = need(req, ['kitchen', 'trainer']), acc = (a.role === 'kitchen' ? cfg.kitchenAccounts : cfg.trainerAccounts).find(x => x.username === a.sub);
    if (!(await check(body.old, acc.passwordHash))) throw new HttpError(403, 'Das aktuelle Passwort ist falsch.');
    if (tooShort(body.new)) throw new HttpError(400, `Mindestens ${S().minPasswordLength} Zeichen.`);
    acc.passwordHash = await hashPw(body.new); save(); log('staff_password', { user: a.sub });
    return { ok: true, token: staffToken({ role: a.role, sub: a.sub, hash: acc.passwordHash }) };
});

/* ---- Öffentliche Daten (Einstellungen + veröffentlichte Speisepläne, keine Zugangsdaten) ---- */
route('GET', '/api/ping', () => ({ ok: true }));
route('GET', '/api/public', () => ({ revision: cfg.revision || 0, settings: publicSettings(), plans: cfg.plans.filter(p => p.published) }));
route('GET', '/api/config', ({ req }) => { need(req, ['kitchen']); return { revision: cfg.revision || 0, settings: publicSettings(), plans: cfg.plans }; });

/* ---- Speisepläne (Küche) ---- */
const ALLERGENS = 'abcdefghijklmn';
function cleanPlan(p, old) {
    if (!p || typeof p !== 'object') throw new HttpError(400, 'Ungültiger Speiseplan.');
    const from = old ? old.from : String(p.from || '');
    if (!isMonday(from)) throw new HttpError(400, 'Der Speiseplan muss an einem Montag beginnen.');
    const id = old ? old.id : (/^[\w-]{1,40}$/.test(String(p.id || '')) ? p.id : 'p_' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'));
    const days = S().weekdays.map((day, i) => {
        const src = (p.days && p.days[i]) || {};
        return { day, dishes: [0, 1].map(g => {
            const x = (src.dishes && src.dishes[g]) || {}, al = Array.isArray(x.allergens) ? x.allergens : [];
            return { id: `${id}_${i}_${g}`, title: str(x.title, 120), desc: str(x.desc, 300), allergens: [...new Set(al.map(a => String(a).toLowerCase()).filter(a => a.length === 1 && ALLERGENS.includes(a)))].sort() };
        }) };
    });
    const to = new Date(from + 'T00:00:00Z'); to.setUTCDate(to.getUTCDate() + 4);
    return { id, from, to: to.toISOString().slice(0, 10), published: !!p.published, days };
}
route('PUT', '/api/plan', ({ req, body }) => {
    const a = need(req, ['kitchen']), i = cfg.plans.findIndex(x => x.id === (body.plan && body.plan.id)), old = i >= 0 ? cfg.plans[i] : null;
    const plan = cleanPlan(body.plan, old);
    if (cfg.plans.some(x => x.from === plan.from && x.id !== plan.id)) throw new HttpError(409, 'Für diese Woche existiert bereits ein Speiseplan.');
    if (old) { if ((+body.plan.rev || 0) !== old.rev) throw new HttpError(409, 'Der Speiseplan wurde zwischenzeitlich von jemand anderem geändert. Bitte neu laden.'); plan.rev = old.rev + 1; cfg.plans[i] = plan; }
    else { plan.rev = 1; cfg.plans.push(plan); }
    save(); log('plan_save', { user: a.sub, week: plan.from, published: plan.published });
    return { plan };
});
route('POST', '/api/plan/delete', ({ req, body }) => {
    const a = need(req, ['kitchen']), i = cfg.plans.findIndex(x => x.id === body.id);
    if (i < 0) throw new HttpError(404, 'Speiseplan nicht gefunden.');
    const w = cfg.plans[i].from; cfg.plans.splice(i, 1); save(); log('plan_delete', { user: a.sub, week: w });
    return { ok: true };
});

/* ---- Küchen- und Ausbilder-Zugänge ---- */
route('GET', '/api/accounts', ({ req }) => {
    need(req, ['kitchen']);
    return { kitchen: cfg.kitchenAccounts.map(k => ({ username: k.username, createdAt: k.createdAt })), trainers: cfg.trainerAccounts.map(k => ({ username: k.username, dept: k.dept, createdAt: k.createdAt })) };
});
route('POST', '/api/accounts', async ({ req, body }) => {
    const a = need(req, ['kitchen']), name = str(body.username, 32), role = body.role === 'trainer' ? 'trainer' : 'kitchen';
    if (!/^[\w.-]{3,32}$/.test(name)) throw new HttpError(400, 'Benutzername: 3-32 Zeichen (Buchstaben, Ziffern, . _ -).');
    if (tooShort(body.password)) throw new HttpError(400, `Das Passwort muss mindestens ${S().minPasswordLength} Zeichen lang sein.`);
    if (role === 'trainer' && !S().departments.includes(body.dept)) throw new HttpError(400, 'Abteilung ungültig.');
    if ([...cfg.kitchenAccounts, ...cfg.trainerAccounts].some(k => k.username.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'Dieser Benutzername existiert bereits.');
    const acc = { username: name, passwordHash: await hashPw(body.password), createdAt: new Date().toISOString() };
    if (role === 'trainer') { acc.dept = body.dept; cfg.trainerAccounts.push(acc); } else cfg.kitchenAccounts.push(acc);
    save(); log('account_create', { user: a.sub, account: name, role });
    return { ok: true };
});
route('POST', '/api/accounts/delete', ({ req, body }) => {
    const a = need(req, ['kitchen']), n = String(body.username || '');
    if (n === a.sub) throw new HttpError(400, 'Das eigene Konto kann nicht gelöscht werden.');
    const k = cfg.kitchenAccounts.findIndex(x => x.username === n), t = cfg.trainerAccounts.findIndex(x => x.username === n);
    if (k >= 0) { if (cfg.kitchenAccounts.length <= 1) throw new HttpError(400, 'Der letzte Küchen-Zugang kann nicht gelöscht werden.'); cfg.kitchenAccounts.splice(k, 1); }
    else if (t >= 0) cfg.trainerAccounts.splice(t, 1);
    else throw new HttpError(404, 'Konto nicht gefunden.');
    save(); log('account_delete', { user: a.sub, account: n });
    return { ok: true };
});
route('POST', '/api/accounts/reset', async ({ req, body }) => {
    const a = need(req, ['kitchen']), n = String(body.username || ''), acc = [...cfg.kitchenAccounts, ...cfg.trainerAccounts].find(x => x.username === n);
    if (!acc) throw new HttpError(404, 'Konto nicht gefunden.');
    if (tooShort(body.password)) throw new HttpError(400, `Das Passwort muss mindestens ${S().minPasswordLength} Zeichen lang sein.`);
    acc.passwordHash = await hashPw(body.password); save(); log('account_reset', { user: a.sub, account: n });
    return { ok: true };
});
route('GET', '/api/logs', ({ req }) => { need(req, ['kitchen']); return { logs: readLogs(500), days: S().logRetentionDays }; });

/* ---- Fachlogik: Teilnehmer, Meldungen, Auswertung, Archiv ---- */
E = require('./essen.js')({ cfg, S, DIR, DATA, rdJson, wrJson, route, HttpError, sign, pv, hashPw, check, tooShort, rl, ip, log, need, str, isMonday, dummyHash });

/* ---- Backup, Aufräumen ---- */
function backup() {
    const dest = path.join(BACKUP, E.today());
    if (fs.existsSync(dest)) return;
    fs.mkdirSync(dest, { recursive: true });
    for (const n of ['data', 'archiv']) if (fs.existsSync(path.join(DIR, n))) fs.cpSync(path.join(DIR, n), path.join(dest, n), { recursive: true });
    fs.copyFileSync(CFG_FILE, path.join(dest, 'config.js'));
    pruneOld(BACKUP, S().backupKeepDays, /^\d{4}-\d{2}-\d{2}$/);
    log('backup', { dest });
}
function tick() {
    try { E.tick(); backup(); pruneOld(LOGS, S().logRetentionDays, /\.log$/); } catch (e) { log('tick_error', { msg: e.message }); }
    for (const [k, a] of hits) { const f = a.filter(t => Date.now() - t < 36e5); f.length ? hits.set(k, f) : hits.delete(k); }
}
setInterval(tick, 60000); tick();

/* ---- HTTP ---- */
const readBody = req => new Promise((res, rej) => {
    let d = '', n = 0;
    req.on('data', c => { n += c.length; if (n > 2e5) { rej(new HttpError(413, 'Anfrage zu groß.')); req.destroy(); } else d += c; });
    req.on('end', () => { try { res(JSON.parse(d || '{}')); } catch (e) { rej(new HttpError(400, 'Ungültiges JSON.')); } });
    req.on('error', rej);
});

function serveStatic(req, res, p, send) {
    const rel = p === '/' ? 'digitaler_essensplan.html' : p.slice(1);
    if (rel.includes('\0') || rel.split('/').some(s => !s || s.startsWith('.'))) return false;
    const f = path.join(PUBLIC, rel), ext = path.extname(f).toLowerCase();
    if (!f.startsWith(PUBLIC + path.sep) || !TYPES[ext]) return false;
    let data; try { if (!fs.statSync(f).isFile()) return false; data = fs.readFileSync(f); } catch (e) { return false; }
    send(200, req.method === 'HEAD' ? '' : data, TYPES[ext], { 'Cache-Control': 'no-cache' });
    return true;
}

const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'";
const handler = async (req, res) => {
    const secure = !!req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
    const send = (code, body, type = 'application/json', extra = {}) => {
        res.writeHead(code, {
            'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
            'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': csp, ...(secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}), ...extra
        });
        res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
        const url = new URL(req.url, 'http://x'), p = decodeURIComponent(url.pathname);
        if (p.startsWith('/api/')) {
            const fn = routes.get(req.method + ' ' + p);
            if (!fn) throw new HttpError(404, 'Nicht gefunden.');
            const body = req.method === 'POST' || req.method === 'PUT' ? await readBody(req) : {};
            const out = await fn({ req, q: url.searchParams, body });
            if (out && out.raw) return send(200, out.raw, out.type, { 'Content-Disposition': `attachment; filename="${out.filename}"` });
            return send(200, out);
        }
        if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(req, res, p, send)) return;
        throw new HttpError(404, 'Nicht gefunden.');
    } catch (e) {
        if (e instanceof HttpError) return send(e.status, { error: e.message });
        if (e instanceof URIError) return send(400, { error: 'Ungültige Anfrage.' });
        log('error', { msg: e.message, at: String(e.stack || '').split('\n')[1] });
        send(500, { error: 'Interner Serverfehler.' });
    }
};

const certDir = path.join(DIR, 'cert'), crt = process.env.CERT_FILE || path.join(certDir, 'server.crt'), key = process.env.KEY_FILE || path.join(certDir, 'server.key');
const tls = fs.existsSync(crt) && fs.existsSync(key);
const server = tls ? https.createServer({ cert: fs.readFileSync(crt), key: fs.readFileSync(key) }, handler) : http.createServer(handler);
server.listen(PORT, HOST, () => log('start', { url: `${tls ? 'https' : 'http'}://localhost:${PORT}`, https: tls, config: CFG_FILE }));
if (!tls) console.warn('HINWEIS: Der Server läuft ohne HTTPS. Für den Echtbetrieb HTTPS einrichten (siehe ANLEITUNG).');

process.on('uncaughtException', e => { log('fatal', { msg: e.message, stack: e.stack }); process.exit(1); });   // start.bat startet den Server neu
process.on('unhandledRejection', e => log('unhandled_rejection', { msg: String(e && e.message || e) }));
process.on('SIGINT', () => process.exit(0)); process.on('SIGTERM', () => process.exit(0));
