<?php
/*
 * SELBSTTEST - prüft Hosting-Umgebung und alle wichtigen Funktionen (in einem temporären Verzeichnis, echte Daten bleiben unberührt).
 * Aufruf:  https://IHRE-DOMAIN/selbsttest.php?key=IHR_SCHLUESSEL      (selbsttestKey in settings.php eintragen)
 * Nach dem Test: selbsttestKey in settings.php wieder leeren und diese Datei löschen.
 */
define('ESSEN', 1);
error_reporting(E_ALL);
ini_set('display_errors', '0');
@set_time_limit(120);
header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex');

require __DIR__ . '/lib/Essen.php';
$settings = require __DIR__ . '/settings.php';
$key = isset($settings['selbsttestKey']) ? (string)$settings['selbsttestKey'] : '';
if ($key === '') {
    http_response_code(403);
    echo '<p>Der Selbsttest ist abgeschaltet. Zum Einschalten in <code>settings.php</code> bei <code>selbsttestKey</code> ein Kennwort eintragen und <code>selbsttest.php?key=KENNWORT</code> aufrufen.</p>';
    exit;
}
if (!isset($_GET['key']) || !hash_equals($key, (string)$_GET['key'])) { http_response_code(403); echo 'Forbidden'; exit; }

$pass = 0; $fail = 0; $warn = 0; $lines = array();
function t_ok($cond, $name, $extra = '')
{
    global $pass, $fail, $lines;
    if ($cond) { $pass++; $lines[] = '<li class="ok">✔ ' . htmlspecialchars($name) . '</li>'; }
    else { $fail++; $lines[] = '<li class="bad">✘ ' . htmlspecialchars($name) . ($extra !== '' ? ' <small>(' . htmlspecialchars(is_string($extra) ? $extra : json_encode($extra)) . ')</small>' : '') . '</li>'; }
}
function t_warn($cond, $name)
{
    global $pass, $warn, $lines;
    if ($cond) { $pass++; $lines[] = '<li class="ok">✔ ' . htmlspecialchars($name) . '</li>'; }
    else { $warn++; $lines[] = '<li class="warn">⚠ ' . htmlspecialchars($name) . '</li>'; }
}
function t_head($s) { global $lines; $lines[] = '<h2>' . htmlspecialchars($s) . '</h2>'; }
function t_rmrf($p)
{
    if (is_dir($p) && !is_link($p)) {
        foreach (scandir($p) as $f) { if ($f !== '.' && $f !== '..') { t_rmrf($p . '/' . $f); } }
        @rmdir($p);
    } elseif (file_exists($p)) { @unlink($p); }
}
function t_call($E, $method, $route, $q = array(), $body = array(), $token = '')
{
    $h = ($token !== '') ? array('x-auth-token' => $token) : array();
    return $E->handle($method, $route, $q, $body, $h, '127.0.0.1');
}
function t_hash($pw)
{
    $salt = random_bytes(16);
    return 'pbkdf2-sha256$1000$' . base64_encode($salt) . '$' . base64_encode(hash_pbkdf2('sha256', $pw, $salt, 1000, 32, true));
}
function t_plan($from, $published)
{
    $days = array();
    for ($i = 0; $i < 5; $i++) {
        $days[] = array('dishes' => array(
            array('title' => ($i === 2 ? '' : 'Schnitzel ' . $i), 'desc' => 'mit Soße', 'allergens' => array('a', 'g', 'x')),
            array('title' => ($i === 2 ? '' : 'Gemüsepfanne ' . $i))
        ));
    }
    return array('from' => $from, 'published' => $published, 'days' => $days);
}

$tmp = '';
try {
    /* ---------------------------------------------------------------- Umgebung */
    t_head('1. Hosting-Umgebung');
    t_ok(version_compare(PHP_VERSION, '7.4.0', '>='), 'PHP-Version 7.4 oder neuer (hier: ' . PHP_VERSION . ')');
    foreach (array('hash_pbkdf2', 'hash_hmac', 'hash_equals', 'random_bytes', 'random_int', 'json_encode', 'base64_encode', 'preg_match') as $fn) {
        t_ok(function_exists($fn), 'PHP-Funktion ' . $fn . ' vorhanden');
    }
    t_ok(class_exists('DateTime') && class_exists('DateTimeZone'), 'Datum/Zeit-Klassen vorhanden');
    t_warn(function_exists('mb_substr'), 'Erweiterung mbstring vorhanden (empfohlen für Umlaute)');
    $tzOk = true;
    try { new DateTimeZone(isset($settings['timezone']) ? $settings['timezone'] : 'Europe/Berlin'); } catch (Exception $e) { $tzOk = false; }
    t_ok($tzOk, 'Zeitzone gültig');
    $real = Essen::dataDir($settings);
    $parent = dirname($real);
    t_ok((is_dir($real) && is_writable($real)) || (!is_dir($real) && is_writable($parent)), 'Datenverzeichnis ist anlegbar/beschreibbar');
    $docroot = isset($_SERVER['DOCUMENT_ROOT']) ? rtrim(str_replace('\\', '/', (string)$_SERVER['DOCUMENT_ROOT']), '/') : '';
    $inside = ($docroot !== '' && strpos(str_replace('\\', '/', $real), $docroot . '/') === 0);
    t_warn(!$inside, 'Datenverzeichnis liegt außerhalb des Webroots (sonst schützt nur die .htaccess)');
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (isset($_SERVER['HTTP_X_FORWARDED_PROTO']) && $_SERVER['HTTP_X_FORWARDED_PROTO'] === 'https');
    t_warn($https, 'Diese Seite wurde per HTTPS aufgerufen');
    t_ok(is_file(__DIR__ . '/.htaccess') && is_file(__DIR__ . '/lib/.htaccess'), '.htaccess-Dateien hochgeladen (auch versteckte Dateien!)');
    t_warn(!empty($settings['publicUrl']) && strpos((string)$settings['publicUrl'], 'https://') === 0, 'publicUrl in settings.php ist gesetzt und beginnt mit https://');
    $defDeps = array('Elektrotechnik', 'Metalltechnik', 'Hauswirtschaft', 'Kaufmännisch', 'Sonstige');
    t_warn(!(isset($settings['departments']) && $settings['departments'] === $defDeps), 'Abteilungen in settings.php wurden angepasst (noch Platzhalter?)');
    $t0 = microtime(true);
    $kd = isset($settings['kdf']['iterations']) ? (int)$settings['kdf']['iterations'] : 600000;
    hash_pbkdf2('sha256', 'test', 'salzsalzsalzsalz', $kd, 32, true);
    $ms = (int)round((microtime(true) - $t0) * 1000);
    t_warn($ms < 1500, 'Passwort-Prüfung dauert ' . $ms . ' ms (unter 1500 ms ist gut; sonst kdf.iterations senken)');

    /* ---------------------------------------------------------------- Funktionstests (temporäres Verzeichnis) */
    t_head('2. Funktionstests (temporäre Daten)');
    $tmp = rtrim(sys_get_temp_dir(), '/\\') . '/essen_selbsttest_' . bin2hex(random_bytes(4));
    if (!@mkdir($tmp, 0700, true)) {
        $tmp = __DIR__ . '/_selbsttest_' . bin2hex(random_bytes(4));
        @mkdir($tmp, 0700, true);
    }
    $ts = array_merge($settings, array(
        'kdf' => array('iterations' => 1000), 'meldungRetentionWeeks' => 1, 'departments' => array('Elektrotechnik', 'Metalltechnik'),
        'registration' => array('weekday' => 5, 'time' => '12:00', 'lock' => true), 'locations' => array('Kley', 'Oespel'),
        'weekdays' => array('Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag'), 'timezone' => 'Europe/Berlin',
        'departmentTargets' => array(), 'kuechenPasswortNeusetzen' => '',
        'startKueche' => array('username' => 'kueche', 'passwordHash' => t_hash('Kuechenpass1'))
    ));
    $E = new Essen($ts, $tmp, '2026-11-10T09:00:00Z');   // Dienstag => Folgewoche = 2026-11-16

    $pub = t_call($E, 'GET', 'public');
    $pubJson = json_encode($pub[1]);
    t_ok($pub[0] === 200 && strpos($pubJson, 'pbkdf2') === false && strpos($pubJson, 'passwordHash') === false, '/public enthält keine Zugangsdaten');
    t_ok(t_call($E, 'PUT', 'plan', array(), array('plan' => t_plan('2026-11-16', true)))[0] === 401, 'Plan ändern ohne Login: 401');
    t_ok(t_call($E, 'GET', 'config')[0] === 401 && t_call($E, 'GET', 'logs')[0] === 401, 'Küchen-Endpunkte ohne Login: 401');
    t_ok(t_call($E, 'POST', 'login', array(), array('name' => 'kueche', 'password' => 'falsch'))[0] === 401, 'Falsches Küchenpasswort abgelehnt');

    $L = t_call($E, 'POST', 'login', array(), array('name' => 'kueche', 'password' => 'Kuechenpass1'));
    $K = isset($L[1]['token']) ? $L[1]['token'] : '';
    t_ok($L[0] === 200 && $K !== '' && $L[1]['role'] === 'kitchen', 'Küchen-Login');
    $p1 = t_call($E, 'PUT', 'plan', array(), array('plan' => t_plan('2026-11-16', true)), $K);
    t_ok($p1[0] === 200 && $p1[1]['plan']['rev'] === 1 && $p1[1]['plan']['days'][0]['dishes'][0]['allergens'] === array('a', 'g'), 'Speiseplan anlegen (Allergene bereinigt)', $p1[1]);
    t_ok(t_call($E, 'PUT', 'plan', array(), array('plan' => t_plan('2026-11-17', true)), $K)[0] === 400, 'Plan ohne Montag abgelehnt');
    t_ok(t_call($E, 'PUT', 'plan', array(), array('plan' => t_plan('2026-11-16', true)), $K)[0] === 409, 'Zweiter Plan für dieselbe Woche abgelehnt');
    $stale = $p1[1]['plan'];
    $stale['rev'] = 0;
    t_ok(t_call($E, 'PUT', 'plan', array(), array('plan' => $stale), $K)[0] === 409, 'Veraltete Planversion (Lost-Update) abgelehnt');
    $draft = $p1[1]['plan'];
    $draft['published'] = false;
    $p2 = t_call($E, 'PUT', 'plan', array(), array('plan' => $draft), $K);
    t_ok($p2[0] === 200 && $p2[1]['plan']['rev'] === 2, 'Plan zurückziehen erhöht Revision');
    t_ok(count(t_call($E, 'GET', 'public')[1]['plans']) === 0, 'Entwurf ist öffentlich nicht sichtbar');
    $pub2 = $p2[1]['plan'];
    $pub2['published'] = true;
    t_call($E, 'PUT', 'plan', array(), array('plan' => $pub2), $K);
    t_ok(count(t_call($E, 'GET', 'public')[1]['plans']) === 1, 'Veröffentlichen macht den Plan sichtbar');

    $inv = t_call($E, 'POST', 'invites', array(), array('dept' => 'Elektrotechnik', 'count' => 3), $K);
    $codes = isset($inv[1]['codes']) ? $inv[1]['codes'] : array();
    t_ok($inv[0] === 200 && count($codes) === 3 && preg_match('/^[A-Z2-9]{4}-[A-Z2-9]{4}$/', $codes[0]) === 1, 'Einladungscodes erzeugen', $inv[1]);
    t_ok(t_call($E, 'POST', 'invites', array(), array('dept' => 'Unbekannt', 'count' => 1), $K)[0] === 400, 'Ungültige Abteilung abgelehnt');

    t_head('3. Registrierung und Teilnehmer');
    t_ok(t_call($E, 'POST', 'register', array(), array('code' => 'XXXX-XXXX', 'password' => 'Passwort123'))[0] === 400, 'Ungültiger Code abgelehnt');
    t_ok(t_call($E, 'POST', 'register', array(), array('code' => $codes[0], 'password' => 'kurz'))[0] === 400, 'Zu kurzes Passwort abgelehnt');
    $r1 = t_call($E, 'POST', 'register', array(), array('code' => strtolower(str_replace('-', ' ', $codes[0])), 'password' => 'Passwort123'));
    t_ok($r1[0] === 200 && preg_match('/^\d{5}$/', (string)$r1[1]['id']) === 1 && $r1[1]['dept'] === 'Elektrotechnik', 'Registrierung mit Code (Schreibweise egal), 5-stellige ID, Abteilung', $r1[1]);
    t_ok(t_call($E, 'POST', 'register', array(), array('code' => $codes[0], 'password' => 'Anderes12345'))[0] === 400, 'Derselbe Code ein zweites Mal: abgelehnt (keine Doppelanmeldung)');
    $r2 = t_call($E, 'POST', 'register', array(), array('code' => $codes[1], 'password' => 'Passwort123'));
    t_ok($r2[0] === 200 && $r2[1]['id'] !== $r1[1]['id'], 'Zweite Registrierung bekommt eine andere ID');
    $blocked = 0;
    for ($i = 0; $i < 14; $i++) {
        if (t_call($E, 'POST', 'register', array(), array('code' => 'AAAA-' . $i, 'password' => 'Passwort123'))[0] === 429) { $blocked++; }
    }
    t_ok($blocked > 0, 'Code-Raten wird per Rate-Limit gebremst');

    $U = $r1[1]['token'];
    $uid = (string)$r1[1]['id'];
    t_ok(t_call($E, 'POST', 'plogin', array(), array('role' => 'user', 'name' => $uid, 'password' => 'falsch'))[0] === 401, 'Login mit falschem Passwort: 401');
    $lg = t_call($E, 'POST', 'plogin', array(), array('role' => 'user', 'name' => $uid, 'password' => 'Passwort123'));
    t_ok($lg[0] === 200 && !empty($lg[1]['token']), 'Login mit ID + Passwort');
    $my = t_call($E, 'GET', 'my', array(), array(), $U);
    t_ok($my[0] === 200 && $my[1]['state']['week'] === '2026-11-16' && $my[1]['state']['locked'] === false, 'Zeitlogik: Dienstag => Folgewoche offen', isset($my[1]['state']) ? $my[1]['state'] : $my);
    $mk = function ($g, $ort) {
        $d = array();
        for ($i = 0; $i < 5; $i++) { $d[] = ($i === 2) ? array('g' => 0, 'ort' => '') : array('g' => $g, 'ort' => $ort); }
        return $d;
    };
    t_ok(t_call($E, 'PUT', 'my', array(), array('week' => '2026-11-16', 'days' => $mk(1, '')), $U)[0] === 400, 'Gericht ohne Ort abgelehnt');
    $noDish = $mk(1, 'Kley');
    $noDish[2] = array('g' => 1, 'ort' => 'Kley');
    t_ok(t_call($E, 'PUT', 'my', array(), array('week' => '2026-11-16', 'days' => $noDish), $U)[0] === 400, 'Gericht an Tag ohne Speiseplan (Feiertag) abgelehnt');
    t_ok(t_call($E, 'PUT', 'my', array(), array('week' => '2026-11-09', 'days' => $mk(1, 'Kley')), $U)[0] === 400, 'Falsche Woche abgelehnt');
    t_ok(t_call($E, 'PUT', 'my', array(), array('week' => '2026-11-16', 'days' => $mk(3, 'Kley')), $U)[0] === 200, 'Ungültige Gerichtsnummer wird zu "kein Gericht"');
    $st0 = t_call($E, 'GET', 'my', array(), array(), $U)[1]['mine']['2026-11-16'];
    t_ok($st0['days'][0]['g'] === 0, 'Ungültige Gerichtsnummer wurde nicht gespeichert');
    t_ok(t_call($E, 'PUT', 'my', array(), array('week' => '2026-11-16', 'days' => $mk(1, 'Kley')), $U)[0] === 200, 'Meldung speichern');
    t_call($E, 'PUT', 'my', array(), array('week' => '2026-11-16', 'days' => $mk(2, 'Oespel')), $U);
    $mine = t_call($E, 'GET', 'my', array(), array(), $U)[1]['mine']['2026-11-16'];
    t_ok($mine['days'][0]['g'] === 2 && $mine['days'][0]['ort'] === 'Oespel', 'Erneutes Speichern überschreibt (genau 1 Datensatz je Woche)');

    t_head('4. Auswertung und Rollen');
    $a = t_call($E, 'GET', 'auswertung', array('week' => '2026-11-16'), array(), $K);
    $sum = 0; $allOk = true;
    foreach ($a[1]['rows'] as $r) { $sum += $r['anzahl']; if ($r['ort'] !== 'Oespel' || $r['gericht'] !== 2 || $r['abteilung'] !== 'Elektrotechnik') { $allOk = false; } }
    t_ok($a[0] === 200 && $sum === 4 && $allOk, 'Auswertung Tag × Ort × Gericht', $a[1]['rows']);
    $q = $a[1]['abteilungen']['Elektrotechnik'];
    t_ok($q['total'] === 3 && $q['gemeldet'] === 1 && $q['teilnehmer'] === 1, 'Meldequote: Soll 3 (2 Konten + 1 offener Code), 1 gemeldet', $q);
    t_ok(t_call($E, 'GET', 'auswertung', array(), array(), $U)[0] === 403, 'Teilnehmer darf keine Auswertung sehen');
    t_ok(t_call($E, 'POST', 'accounts', array(), array('role' => 'trainer', 'username' => 'ausbilder.elektro', 'password' => 'Ausbilder123', 'dept' => 'Elektrotechnik'), $K)[0] === 200, 'Ausbilder-Konto anlegen');
    t_ok(t_call($E, 'POST', 'accounts', array(), array('role' => 'trainer', 'username' => 'ausbilder.elektro', 'password' => 'Ausbilder123', 'dept' => 'Elektrotechnik'), $K)[0] === 409, 'Doppelter Benutzername abgelehnt');
    $T = t_call($E, 'POST', 'login', array(), array('name' => 'ausbilder.elektro', 'password' => 'Ausbilder123'))[1]['token'];
    $ta = t_call($E, 'GET', 'auswertung', array('week' => '2026-11-16', 'dept' => 'Metalltechnik'), array(), $T);
    t_ok($ta[0] === 200 && array_keys($ta[1]['abteilungen']) === array('Elektrotechnik'), 'Ausbilder sieht nur die eigene Abteilung (Parameter ignoriert)');
    t_ok(t_call($E, 'POST', 'invites', array(), array('dept' => 'Metalltechnik', 'count' => 1), $T)[1]['dept'] === 'Elektrotechnik', 'Ausbilder erzeugt Codes nur für die eigene Abteilung');
    t_ok(t_call($E, 'PUT', 'plan', array(), array('plan' => t_plan('2026-11-23', true)), $T)[0] === 403 && t_call($E, 'GET', 'logs', array(), array(), $T)[0] === 403, 'Ausbilder darf weder Pläne ändern noch Logs lesen');
    $tl = t_call($E, 'GET', 'teilnehmer', array(), array(), $T)[1]['teilnehmer'];
    $kl = t_call($E, 'GET', 'teilnehmer', array(), array(), $K)[1]['teilnehmer'];
    $hasMeld = false; $kitchenSees = false;
    foreach ($tl as $x) { if ($x['id'] === $uid && isset($x['gemeldet']) && $x['gemeldet'] === true) { $hasMeld = true; } }
    foreach ($kl as $x) { if (isset($x['gemeldet'])) { $kitchenSees = true; } }
    t_ok(count($tl) === 2 && $hasMeld && !$kitchenSees, 'Meldestatus nur für Ausbilder, nicht für die Küche');

    t_head('5. Passwort-Reset, QR-Zugang, Löschen');
    $rs = t_call($E, 'POST', 'teilnehmer/reset', array(), array('id' => $uid), $T);
    t_ok($rs[0] === 200 && strlen($rs[1]['password']) === 10, 'Ausbilder setzt Passwort zurück');
    t_ok(t_call($E, 'GET', 'my', array(), array(), $U)[0] === 401, 'Alter Token nach Reset ungültig');
    t_ok(t_call($E, 'POST', 'plogin', array(), array('role' => 'user', 'name' => $uid, 'password' => $rs[1]['password']))[0] === 200, 'Login mit Initialpasswort');
    $cd = t_call($E, 'POST', 'codes', array(), array('dept' => 'Metalltechnik', 'count' => 2), $K);
    $cid = $cd[1]['codes'][0];
    $ql = t_call($E, 'POST', 'plogin', array(), array('role' => 'code', 'name' => $cid));
    t_ok($ql[0] === 200 && $ql[1]['name'] === 'Abteilung Metalltechnik', 'QR-Zugang (anonym)');
    t_ok(t_call($E, 'POST', 'plogin', array(), array('role' => 'user', 'name' => $cid, 'password' => 'x'))[0] === 401, 'QR-Zugang nicht per Passwort-Login nutzbar');
    t_ok(t_call($E, 'POST', 'teilnehmer/delete', array(), array('id' => $cid), $T)[0] === 404, 'Ausbilder kann fremde Abteilung nicht löschen');
    t_ok(t_call($E, 'POST', 'teilnehmer/delete', array(), array('id' => $cid), $K)[0] === 200 && t_call($E, 'POST', 'plogin', array(), array('role' => 'code', 'name' => $cid))[0] === 401, 'Code sperren/löschen (Küche)');
    $pwc = t_call($E, 'POST', 'staff/password', array(), array('old' => 'Ausbilder123', 'new' => 'NeuesPasswort1'), $T);
    t_ok($pwc[0] === 200 && t_call($E, 'GET', 'invites', array(), array(), $T)[0] === 401 && t_call($E, 'GET', 'invites', array(), array(), $pwc[1]['token'])[0] === 200, 'Passwortwechsel Ausbilder: alter Token ungültig, neuer gültig');
    t_ok(t_call($E, 'POST', 'accounts/delete', array(), array('username' => 'kueche'), $K)[0] === 400, 'Eigenes/letztes Küchenkonto nicht löschbar');

    t_head('6. Protokoll, Sperre, Archiv');
    $logs = t_call($E, 'GET', 'logs', array(), array(), $K)[1]['logs'];
    $evs = array();
    foreach ($logs as $l) { $evs[$l['ev']] = true; }
    t_ok(isset($evs['login_fail']) && isset($evs['register']) && strpos(json_encode($logs), 'Passwort123') === false, 'Protokoll enthält Ereignisse, keine Passwörter');
    $codes429 = array();
    for ($i = 0; $i < 7; $i++) { $codes429[] = t_call($E, 'POST', 'login', array(), array('name' => 'kueche', 'password' => 'x' . $i))[0]; }
    t_ok(in_array(429, $codes429, true), 'Brute-Force-Sperre Küchen-Login', $codes429);

    @unlink($tmp . '/ratelimit.json');   // Anmeldesperren zurücksetzen (simuliert einen späteren Zeitpunkt)
    $E2 = new Essen($ts, $tmp, '2026-11-13T12:05:00Z');   // Freitag nach 12:00
    $k2 = t_call($E2, 'POST', 'login', array(), array('name' => 'kueche', 'password' => 'Kuechenpass1'));
    $t2 = t_call($E2, 'POST', 'plogin', array(), array('role' => 'user', 'name' => $uid, 'password' => $rs[1]['password']));
    $st = t_call($E2, 'GET', 'my', array(), array(), $t2[1]['token'])[1]['state'];
    t_ok($st['locked'] === true && $st['passed'] === true, 'Freitag 12:05: Anmeldung gesperrt', $st);
    t_ok(t_call($E2, 'PUT', 'my', array(), array('week' => $st['week'], 'days' => $mk(1, 'Kley')), $t2[1]['token'])[0] === 403, 'Meldung nach Fristende abgelehnt');
    $E2->tick(true);
    $kt2 = isset($k2[1]['token']) ? $k2[1]['token'] : '';
    $wk = t_call($E2, 'GET', 'archiv', array(), array(), $kt2)[1]['weeks'];
    t_ok(in_array('2026-11-16', $wk, true), 'Wochenarchiv automatisch angelegt', $wk);
    $csv = t_call($E2, 'GET', 'archiv/datei', array('week' => '2026-11-16', 'fmt' => 'csv'), array(), $kt2);
    t_ok($csv[0] === 200 && strpos($csv[1]['raw'], 'Woche;Tag;Ort;Gericht;Abteilung;Anzahl') !== false && strpos($csv[1]['raw'], 'Elektrotechnik') !== false && strpos($csv[1]['raw'], $uid) === false, 'CSV-Archiv ohne Namen/IDs');
    t_ok(t_call($E2, 'GET', 'archiv/datei', array('week' => '../../config', 'fmt' => 'csv'), array(), $kt2)[0] === 400, 'Archiv-Pfad-Manipulation abgewiesen');
    t_ok(is_dir($tmp . '/backup/' . $E2->today()), 'Tägliches Backup angelegt');
} catch (Throwable $e) {
    $fail++;
    $lines[] = '<li class="bad">✘ Unerwarteter Fehler: ' . htmlspecialchars($e->getMessage()) . ' (Zeile ' . (int)$e->getLine() . ' in ' . htmlspecialchars(basename($e->getFile())) . ')</li>';
}
if ($tmp !== '') { t_rmrf($tmp); }
?><!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Selbsttest – Digitaler Essensplan</title>
<style>body{font-family:system-ui,Arial,sans-serif;max-width:860px;margin:20px auto;padding:0 14px;line-height:1.5;color:#222}h1{color:#006B99}h2{margin:22px 0 6px;font-size:1.1rem;color:#0b3a4f}ul{list-style:none;padding:0;margin:0}li{padding:3px 0}.ok{color:#166534}.bad{color:#b91c1c;font-weight:700}.warn{color:#92400e}.box{padding:12px 16px;border-radius:8px;margin:14px 0;font-weight:700}.good{background:#dcfce7;color:#166534}.err{background:#fee2e2;color:#991b1b}.wn{background:#fef3c7;color:#92400e}code{background:#f1f5f9;padding:1px 5px;border-radius:4px}</style></head>
<body><h1>Selbsttest – Digitaler Essensplan</h1>
<div class="box <?php echo $fail > 0 ? 'err' : ($warn > 0 ? 'wn' : 'good'); ?>"><?php echo (int)$pass; ?> bestanden · <?php echo (int)$fail; ?> fehlgeschlagen · <?php echo (int)$warn; ?> Hinweise<?php echo $fail > 0 ? ' – bitte Meldungen unten beachten (Screenshot an den Support schicken).' : ($warn > 0 ? ' – die Hinweise (⚠) bitte vor dem Echtbetrieb klären.' : ' – alles in Ordnung.'); ?></div>
<?php echo implode("\n", array_map(function ($l) { return (strpos($l, '<h2>') === 0) ? '</ul>' . $l . '<ul>' : $l; }, $lines)); ?></ul>
<p><b>Danach:</b> In <code>settings.php</code> den <code>selbsttestKey</code> wieder auf <code>''</code> setzen und <code>selbsttest.php</code> vom Server löschen.</p>
</body></html>
