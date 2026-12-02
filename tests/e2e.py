#!/usr/bin/env python3
"""Browser-Test mit Playwright (Chromium). Ausführen:  python3 tests/e2e.py
Startet den Server in einer temporären Kopie (fester Testzeitpunkt: Dienstag, 10.11.2026) und klickt die Oberfläche durch."""
import json, os, re, shutil, subprocess, sys, tempfile, time, urllib.request, hashlib, base64
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP = tempfile.mkdtemp(prefix='essen-e2e-'); SHOTS = os.environ.get('SHOTS', '/tmp/shots'); os.makedirs(SHOTS, exist_ok=True)
PORT = 3700 + int(time.time()) % 200; BASE = f'http://127.0.0.1:{PORT}'
ok = fail = 0
def check(c, name, extra=''):
    global ok, fail
    if c: ok += 1; print('  ok  ', name)
    else: fail += 1; print('  FEHLER', name, extra)

def h(pw):
    salt = os.urandom(16); d = hashlib.pbkdf2_hmac('sha256', pw.encode(), salt, 1000, 32)
    return f'pbkdf2-sha256$1000${base64.b64encode(salt).decode()}${base64.b64encode(d).decode()}'
for f in ('server.js', 'essen.js'): shutil.copy(os.path.join(ROOT, f), TMP)
shutil.copytree(os.path.join(ROOT, 'public'), os.path.join(TMP, 'public'))
cfg = json.loads(re.sub(r'^[\s\S]*?window\.APP_CONFIG =', '', open(os.path.join(ROOT, 'config.js'), encoding='utf8').read()).strip().rstrip(';'))
cfg['settings']['kdf']['iterations'] = 1000; cfg['kitchenAccounts'] = [{'username': 'kueche', 'passwordHash': h('Kuechenpass1'), 'createdAt': '2026-01-01T00:00:00Z'}]
open(os.path.join(TMP, 'config.js'), 'w', encoding='utf8').write('window.APP_CONFIG = ' + json.dumps(cfg) + ';')
env = dict(os.environ, PORT=str(PORT), HOST='127.0.0.1', ESSEN_NOW='2026-11-10T09:00:00Z')
srv = subprocess.Popen(['node', 'server.js'], cwd=TMP, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
for _ in range(50):
    try: urllib.request.urlopen(BASE + '/api/ping'); break
    except Exception: time.sleep(.1)

def api(method, path, body=None, token=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={'Content-Type': 'application/json', **({'Authorization': 'Bearer ' + token} if token else {})})
    return json.loads(urllib.request.urlopen(req).read())
K = api('POST', '/api/login', {'name': 'kueche', 'password': 'Kuechenpass1'})['token']
dishes = [('Schnitzel mit Pommes', 'Gurkensalat', ['a', 'g']), ('Gemüsepfanne', 'mit Reis', ['i']), ('', '', []), ('Gulasch', 'Nudeln', ['a']), ('Käsespätzle', '', ['a', 'g'])]
days = [{'dishes': [{'title': t, 'desc': d, 'allergens': a}, {'title': 'Veg: ' + t if t else '', 'desc': '', 'allergens': []}]} for t, d, a in dishes]
api('PUT', '/api/plan', {'plan': {'from': '2026-11-16', 'published': True, 'days': days}}, K)
codes = api('POST', '/api/invites', {'dept': 'Metalltechnik', 'count': 2}, K)['codes']

problems = []; external = []
try:
    with sync_playwright() as p:
        br = p.chromium.launch(); ctx = br.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='de-DE', accept_downloads=True)
        pg = ctx.new_page()
        pg.on('console', lambda m: problems.append(m.text) if m.type in ('error', 'warning') and '401' not in m.text else None)   # 401 = erwartete Fehlanmeldung im Test
        pg.on('pageerror', lambda e: problems.append('JS: ' + str(e)))
        pg.on('request', lambda r: external.append(r.url) if not r.url.startswith(BASE) and not r.url.startswith('data:') and not r.url.startswith('blob:') else None)

        print('Teilnehmer (Handy 390x844)')
        pg.goto(BASE + '/?e=' + codes[0]); pg.wait_for_selector('form[data-form=register]')
        check(pg.input_value('#regCode').replace('-', '') == codes[0].replace('-', ''), 'QR/Link ?e=CODE füllt den Einladungscode vor')
        pg.screenshot(path=f'{SHOTS}/01_registrieren.png')
        pg.fill('#regPw', 'Handypass123'); pg.fill('#regPw2', 'Anders1234'); pg.click('button[type=submit]')
        check('stimmen nicht überein' in pg.inner_text('#regErr'), 'Passwort-Wiederholung wird geprüft')
        pg.fill('#regPw2', 'Handypass123'); pg.click('button[type=submit]'); pg.wait_for_selector('.bigid')
        uid = pg.inner_text('.bigid').strip(); check(re.fullmatch(r'\d{5}', uid) is not None, f'ID wird angezeigt ({uid})')
        pg.screenshot(path=f'{SHOTS}/02_id.png')
        pg.click('[data-act=welcomeGo]'); pg.wait_for_selector('.day')
        txt = pg.inner_text('#app'); low = txt.lower()
        check('noch nicht gemeldet' in low and 'Schnitzel mit Pommes' in txt and 'fleisch' in low, 'Meldeansicht: Hinweis, Gerichte, Fleisch-Kennzeichnung Mo/Do')
        check('Kein Mittagessen' in txt and 'Allergene: Gluten (a), Milch (g)' in txt, 'Feiertag (Mittwoch) und Allergene werden angezeigt')
        pg.screenshot(path=f'{SHOTS}/03_meldung_leer.png', full_page=True)
        pg.click('[data-act=uPick][data-a="0"][data-b="1"]'); pg.click('[data-act=uPick][data-a="1"][data-b="2"]')
        pg.click('[data-act=uSave]')
        check('Ort wählen' in pg.inner_text('#app'), 'Speichern ohne Ort wird abgefangen')
        pg.click('[data-act=uOrtAll][data-a=Kley]'); pg.click('[data-act=uOrt][data-a="1"][data-b=Oespel]')
        pg.click('[data-act=uSave]'); pg.wait_for_selector('.msg.ok')
        check('Gespeichert' in pg.inner_text('.msg') and '✓ Gemeldet' in pg.inner_text('#app'), 'Meldung gespeichert, Status "Gemeldet"')
        check(pg.evaluate("getComputedStyle(document.querySelector('.msg.ok')).color") == 'rgb(22, 101, 52)', 'Erfolgsmeldung ist grün (früher fehlende CSS-Klasse)')
        pg.screenshot(path=f'{SHOTS}/04_meldung_gespeichert.png', full_page=True)
        pg.reload(); pg.wait_for_selector('.day')
        check(pg.locator('.dish.sel').count() == 2, 'Auswahl bleibt nach Neuladen erhalten (Sitzung + Server)')
        small = pg.evaluate("[...document.querySelectorAll('button,.dish,.ort,input,select')].filter(e=>e.offsetParent&&e.getBoundingClientRect().height<36).length")
        check(small == 0, 'Alle Bedienelemente mindestens 36 px hoch (Touch)', small)
        check(pg.evaluate("document.documentElement.scrollWidth<=window.innerWidth"), 'Kein horizontaler Scroll auf dem Handy')
        check('user-scalable' not in pg.evaluate("document.querySelector('meta[name=viewport]').content"), 'Zoomen erlaubt (Barrierefreiheit)')
        pg.click('[data-act=uNone]'); pg.click('[data-act=askYes]'); pg.wait_for_selector('.msg.ok')
        check(pg.locator('.dish.sel').count() == 0, 'Ausdrückliche Abmeldung ("nehme nicht teil")')
        pg.click('[data-act=uPick][data-a="3"][data-b="1"]'); pg.click('[data-act=uOrtAll][data-a=Oespel]'); pg.click('[data-act=uSave]'); pg.wait_for_selector('.msg.ok')
        with pg.expect_download() as dl: pg.click('[data-act=ics]')
        ics = open(dl.value.path(), encoding='utf8').read()
        check('RRULE:FREQ=WEEKLY;BYDAY=FR' in ics and 'DTSTART:20261113T110000' in ics, 'Kalender-Erinnerung (.ics) wöchentlich Fr 11:00')
        pg.click('[data-act=logout]'); pg.wait_for_selector('form[data-form=login]')
        check(pg.input_value('#loginId') == uid and 'bereits die ID' in pg.inner_text('#app'), 'Gerät merkt sich die ID; Gerätehinweis')
        pg.fill('#loginPw', 'falschfalsch'); pg.click('button[type=submit]'); pg.wait_for_selector('#loginErr:not(.hide)')
        pg.fill('#loginPw', 'Handypass123'); pg.click('button[type=submit]'); pg.wait_for_selector('.day')
        check(True, 'Anmeldung mit ID + Passwort')
        pg.click('[data-act=logout]'); pg.click('[data-act=authTab][data-a=register]'); pg.fill('#regCode', codes[1]); pg.fill('#regPw', 'Zweitgeraet123'); pg.fill('#regPw2', 'Zweitgeraet123'); pg.click('button[type=submit]')
        check('bereits ein Konto' in pg.inner_text('#regErr'), 'Gerätesperre: zweite Registrierung auf demselben Gerät blockiert')

        print('Ausbilder')
        api('POST', '/api/accounts', {'role': 'trainer', 'username': 'ausb.metall', 'password': 'Ausbilder123', 'dept': 'Metalltechnik'}, K)
        pg.click('[data-act=staffLogin]'); pg.fill('#stUser', 'ausb.metall'); pg.fill('#stPw', 'Ausbilder123'); pg.click('.dialog button[type=submit]'); pg.wait_for_selector('#rBody .stats')
        t = pg.inner_text('#app')
        check('ausbilder · metalltechnik' in t.lower() and 'Meldequote je Abteilung' in t and 'Elektrotechnik' not in t, 'Ausbilder sieht nur die eigene Abteilung')
        check(re.search(r'Metalltechnik\s+2\s+1\s+1\s+1', t) is not None, 'Quote: Soll 2 (1 Konto + 1 offener Code), 1 gemeldet', t[-300:])
        check(pg.locator('[data-act=stTab]').count() == 2, 'Ausbilder hat keinen Zugriff auf Pläne/Zugänge/Protokoll (Reiter fehlen)')
        pg.click('[data-act=stTab][data-a=people]'); pg.wait_for_selector('#pList table')
        check(pg.locator('#pList .badge.ok').count() == 1, 'Teilnehmerliste mit Meldestatus')
        pg.fill('#cCount', '3'); pg.click('form[data-form=codes] button[type=submit]'); pg.wait_for_selector('.codecard svg')
        check(pg.locator('.codecard svg').count() == 3, '3 Einladungs-QR-Karten erzeugt (lokal gerendert)')
        pg.screenshot(path=f'{SHOTS}/05_ausbilder_codes.png', full_page=True)
        pg.click('[data-act=pReset]'); pg.click('[data-act=askYes]'); pg.wait_for_selector('.pwshow')
        check(len(pg.inner_text('.pwshow').strip()) == 10, 'Passwort zurücksetzen zeigt Initialpasswort'); pg.click('.dialog [data-act=close]')
        pg.click('[data-act=logout]')

        print('Küche (Desktop)')
        pg.set_viewport_size({'width': 1280, 'height': 900})
        pg.click('[data-act=staffLogin]'); pg.fill('#stUser', 'kueche'); pg.fill('#stPw', 'Kuechenpass1'); pg.click('.dialog button[type=submit]'); pg.wait_for_selector('#rBody .stats')
        t = pg.inner_text('#app')
        check('Bedarf je Tag, Ort und Gericht' in t and 'Meldequote je Abteilung' in t and 'Wochenarchiv' in t, 'Auswertung: Bedarf + Quote + Archiv')
        rows = pg.evaluate("[...document.querySelectorAll('#rBody table')[0].querySelectorAll('tbody tr')].map(r=>[...r.cells].map(c=>c.innerText))")
        check(rows[-1][1] == '1' and rows[0][1] == '0', 'Bedarfstabelle: 1 Essen in der Woche (Donnerstag, Oespel)', rows[-1])
        pg.screenshot(path=f'{SHOTS}/06_kueche_auswertung.png', full_page=True)
        with pg.expect_download() as dl: pg.click('[data-act=rCsv]')
        check('Woche;Tag;Ort;Gericht;Abteilung;Anzahl' in open(dl.value.path(), encoding='utf8').read(), 'CSV-Export der Auswertung')
        pg.click('[data-act=stTab][data-a=menu]'); pg.wait_for_selector('form[data-form=plan]')
        pg.fill('#t_2_0', 'Brückentag-Suppe'); pg.click('form[data-form=plan] button[type=submit]'); pg.wait_for_selector('#mEd .msg')
        check('zurückziehen' in pg.inner_text('#mEd').lower() and 'Gespeichert' in pg.inner_text('#mEd'), 'Plan speichern behält Status "veröffentlicht"')
        pg.click('[data-act=planPub]'); pg.wait_for_selector('#mEd .badge.warn')
        check('speichern & veröffentlichen' in pg.inner_text('#mEd').lower() and len(api('GET','/api/public')['plans']) == 0, 'Zurückziehen macht den Plan öffentlich unsichtbar')
        pg.click('[data-act=planPub]'); pg.wait_for_selector('#mEd .badge.ok')
        check(len(api('GET','/api/public')['plans']) == 1, 'Veröffentlichen macht den Plan sichtbar')
        pg.fill('#mNew', '2026-11-26'); pg.click('form[data-form=newplan] button'); pg.wait_for_selector('#mEd .badge.warn')
        check('KW 48' in pg.inner_text('#mEd') and 'Entwurf' in pg.inner_text('#mEd'), 'Neue Woche (beliebiger Tag => Montag), Entwurf')
        pg.screenshot(path=f'{SHOTS}/07_kueche_menue.png', full_page=True)
        pg.click('[data-act=stTab][data-a=accounts]'); pg.wait_for_selector('form[data-form=account]')
        check('ausb.metall' in pg.inner_text('#stBody') and 'Ausbilder' in pg.inner_text('#stBody'), 'Zugänge: Küche + Ausbilder')
        pg.click('[data-act=stTab][data-a=logs]'); pg.wait_for_selector('#stBody th:text("Ereignis")')
        lt = pg.inner_text('#stBody'); check('Anmeldung fehlgeschlagen' in lt and 'Registrierung' in lt and 'Handypass123' not in lt, 'Protokoll zeigt Ereignisse, keine Passwörter')
        pg.screenshot(path=f'{SHOTS}/08_kueche_protokoll.png')
        pg.click('[data-act=logout]')

        print('Menükarte (Stele/TV, Druck)')
        pg2 = ctx.new_page(); pg2.on('pageerror', lambda e: problems.append('JS: ' + str(e)))
        pg2.set_viewport_size({'width': 1920, 'height': 1080}); pg2.goto(BASE + '/?anzeige&wechsel'); pg2.wait_for_selector('.pg')
        vis = pg2.evaluate("[...document.querySelectorAll('.pg')].map(e=>getComputedStyle(e).display!=='none')")
        check(vis == [True, False], 'TV-Modus: zuerst Gericht 1, Gericht 2 ausgeblendet (Wechsel alle 15 s)', vis)
        t = pg2.inner_text('body'); check('Allergene: a = Gluten' in t and 'Brückentag-Suppe' in t and 'Kein Mittagessen' not in t, 'Menükarte mit Allergen-Legende, veröffentlichter Plan')
        pg2.screenshot(path=f'{SHOTS}/09_menuekarte_tv.png')
        pg3 = ctx.new_page(); pg3.goto(BASE + '/?anzeige'); pg3.wait_for_selector('.pg')
        pg3.pdf(path=f'{SHOTS}/menuekarte.pdf', format='A4', prefer_css_page_size=True)
        pages = len(re.findall(rb'/Type\s*/Page[^s]', open(f'{SHOTS}/menuekarte.pdf', 'rb').read()))
        check(pages == 2, 'Druck: genau 2 × DIN A4 (Gericht 1 und 2)', pages)
        pg3.set_viewport_size({'width': 390, 'height': 844}); pg3.screenshot(path=f'{SHOTS}/10_menuekarte_handy.png', full_page=True)
        pg3.goto(BASE + '/?anzeige=aktuell'); pg3.wait_for_selector('.pg')
        check('KW 46' in pg3.inner_text('body') and 'noch nicht online' in pg3.inner_text('body'), '?anzeige=aktuell zeigt die laufende Woche')

        print('Anonymer QR-Zugang')
        qc = api('POST', '/api/codes', {'dept': 'Elektrotechnik', 'count': 1}, K)['codes'][0]
        ctx2 = br.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True); pq = ctx2.new_page(); pq.goto(BASE + '/?c=' + qc); pq.wait_for_selector('.userbar')
        check('Abteilung Elektrotechnik' in pq.inner_text('#app') and 'c=' not in pq.url, 'Scan des QR-Codes meldet direkt an; Code verschwindet aus der Adresszeile')
        br.close()
finally:
    srv.terminate(); shutil.rmtree(TMP, ignore_errors=True)

print('Konsole / Sicherheit')
check(not external, 'Keine Anfragen an externe Server (Schriften, Icons, QR-Dienst)', external[:3])
check(not problems, 'Keine JS-Fehler und keine CSP-Verstöße in der Konsole', problems[:5])
print(f'\n{ok} bestanden, {fail} fehlgeschlagen'); sys.exit(1 if fail else 0)
