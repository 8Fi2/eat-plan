<?php
/*
 * Digitaler Essensplan - PHP-Kern (für Hetzner Webhosting: Apache + PHP 7.4 oder neuer, keine Shell nötig).
 * Speicherung in JSON-Dateien (Verzeichnis außerhalb des Webroots, falls möglich). Keine Datenbank, keine Zusatzpakete.
 */
if (!defined('ESSEN')) { http_response_code(403); exit; }

class EssenHttp extends Exception
{
    public $status;
    public function __construct($status, $msg)
    {
        parent::__construct($msg);
        $this->status = $status;
    }
}

class Essen
{
    const PREFIX = 'pbkdf2-sha256$';
    const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const ALLERGENS = 'abcdefghijklmn';

    public $S;
    public $dir;
    private $nowOverride;
    private $cache = array();
    private $secretVal = null;

    /* ------------------------------------------------------------ Aufbau */
    public static function defaults()
    {
        return array(
            'appName' => 'Digitaler Essensplan', 'organization' => '',
            'weekdays' => array('Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag'),
            'minPasswordLength' => 8, 'logRetentionDays' => 14, 'liveRefreshSeconds' => 20,
            'kdf' => array('iterations' => 600000, 'saltBytes' => 16),
            'locations' => array('Kley', 'Oespel'), 'blockedDishesByLocation' => array('Kley' => array(2)), 'departments' => array(),
            'meatDays' => array('Montag', 'Donnerstag'), 'menuNames' => array('Normal', 'Vegetarisch'),
            'timezone' => 'Europe/Berlin', 'registration' => array('weekday' => 5, 'time' => '12:00', 'lock' => true),
            'meldungRetentionWeeks' => 8, 'backupKeepDays' => 14, 'departmentTargets' => array(),
            'trustProxy' => false, 'publicUrl' => null, 'kuechenPasswortNeusetzen' => '', 'startKueche' => null
        );
    }

    /* Datenverzeichnis: bevorzugt neben dem Webroot (public_html), sonst geschützt im App-Ordner */
    public static function dataDir($settings)
    {
        $env = getenv('ESSEN_DATA_DIR');
        if ($env) { return rtrim($env, '/\\'); }
        if (!empty($settings['dataDir'])) { return rtrim($settings['dataDir'], '/\\'); }
        $app = str_replace('\\', '/', dirname(__DIR__));
        $p = $app;
        $found = false;
        $names = array('public_html', 'htdocs', 'httpdocs', 'www', 'html', 'web');
        for ($i = 0; $i < 8; $i++) {
            if (in_array(basename($p), $names, true)) { $found = true; break; }
            $np = dirname($p);
            if ($np === $p) { break; }
            $p = $np;
        }
        if ($found) {
            $parent = dirname($p);
            $cand = $parent . '/essensplan_daten';
            if (is_dir($cand)) {
                if (is_writable($cand)) { return $cand; }
            } elseif (is_writable($parent) && @mkdir($cand, 0700, true)) {
                return $cand;
            }
        }
        return $app . '/_daten';
    }

    public static function clientIp($settings)
    {
        $ip = isset($_SERVER['REMOTE_ADDR']) ? (string)$_SERVER['REMOTE_ADDR'] : '';
        if (!empty($settings['trustProxy']) && !empty($_SERVER['HTTP_X_FORWARDED_FOR'])) {
            $parts = explode(',', (string)$_SERVER['HTTP_X_FORWARDED_FOR']);
            $f = trim($parts[0]);
            if ($f !== '') { $ip = $f; }
        }
        return $ip;
    }

    public function __construct($settings, $dir, $nowOverride = null)
    {
        $d = self::defaults();
        $settings = is_array($settings) ? $settings : array();
        $s = array_merge($d, $settings);
        foreach (array('registration', 'kdf') as $k) {
            $s[$k] = array_merge($d[$k], (isset($settings[$k]) && is_array($settings[$k])) ? $settings[$k] : array());
        }
        $this->S = $s;
        $this->dir = rtrim($dir, '/\\');
        $this->nowOverride = $nowOverride;
        date_default_timezone_set($this->S['timezone']);
        foreach (array('', '/logs', '/archiv', '/backup') as $sub) {
            if (!is_dir($this->dir . $sub)) { @mkdir($this->dir . $sub, 0700, true); }
        }
        if (!is_dir($this->dir) || !is_writable($this->dir)) {
            throw new Exception('Das Datenverzeichnis ist nicht beschreibbar.');
        }
        $ht = $this->dir . '/.htaccess';
        if (!is_file($ht)) {
            @file_put_contents($ht, "<IfModule mod_authz_core.c>\nRequire all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\nOrder allow,deny\nDeny from all\n</IfModule>\n");
        }
        $this->initConfig();
    }

    /* ------------------------------------------------------------ Speicherung (JSON-Dateien, atomar schreiben, globale Sperre) */
    private function path($f) { return $this->dir . '/' . $f; }

    private function rd($f, $default)
    {
        if (array_key_exists($f, $this->cache)) { return $this->cache[$f]; }
        $p = $this->path($f);
        $raw = is_file($p) ? file_get_contents($p) : false;
        $v = ($raw === false) ? null : json_decode($raw, true);
        if ($v === null) { $v = $default; }
        $this->cache[$f] = $v;
        return $v;
    }

    private function wr($f, $data)
    {
        $p = $this->path($f);
        $tmp = $p . '.tmp' . getmypid();
        $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($json === false || file_put_contents($tmp, $json) === false) {
            @unlink($tmp);
            throw new Exception('Schreiben fehlgeschlagen.');
        }
        if (!rename($tmp, $p)) {
            @unlink($tmp);
            throw new Exception('Schreiben fehlgeschlagen.');
        }
        $this->cache[$f] = $data;
    }

    /* Exklusiver Zugriff für Lesen-Ändern-Schreiben (nicht verschachteln!) */
    private function locked($fn)
    {
        $fh = fopen($this->path('lock'), 'c');
        if ($fh === false) { throw new Exception('Sperrdatei nicht verfügbar.'); }
        flock($fh, LOCK_EX);
        $this->cache = array();
        try {
            return $fn();
        } finally {
            flock($fh, LOCK_UN);
            fclose($fh);
        }
    }

    /* ------------------------------------------------------------ Konfiguration (Konten, Pläne) */
    private function cfg()
    {
        $c = $this->rd('config.json', array());
        if (!is_array($c)) { $c = array(); }
        foreach (array('kitchenAccounts', 'trainerAccounts', 'plans') as $k) {
            if (!isset($c[$k]) || !is_array($c[$k])) { $c[$k] = array(); }
        }
        if (!isset($c['revision'])) { $c['revision'] = 1; }
        return $c;
    }

    private function saveCfg($c)
    {
        $c['revision'] = (int)$c['revision'] + 1;
        foreach (array('kitchenAccounts', 'trainerAccounts', 'plans') as $k) { $c[$k] = array_values($c[$k]); }
        $this->wr('config.json', $c);
    }

    private function initConfig()
    {
        $cfg = $this->rd('config.json', null);
        if (!is_array($cfg)) {
            $start = is_array($this->S['startKueche']) ? $this->S['startKueche'] : array();
            $acc = array();
            if (!empty($start['username']) && !empty($start['passwordHash'])) {
                $acc[] = array('username' => (string)$start['username'], 'passwordHash' => (string)$start['passwordHash'], 'createdAt' => gmdate('c'));
            }
            $this->wr('config.json', array('revision' => 1, 'kitchenAccounts' => $acc, 'trainerAccounts' => array(), 'plans' => array(), 'resetMarker' => ''));
        }
        // Notfall: Küchen-Passwort per settings.php neu setzen (einmalig je Wert; danach den Wert wieder leeren)
        $pw = (string)$this->S['kuechenPasswortNeusetzen'];
        if ($pw !== '' && strlen($pw) >= (int)$this->S['minPasswordLength'] && strlen($pw) <= 200) {
            $marker = hash_hmac('sha256', $pw, $this->secret());
            $cur = $this->cfg();
            if (!isset($cur['resetMarker']) || $cur['resetMarker'] !== $marker) {
                $hash = $this->hashPw($pw);
                $this->locked(function () use ($hash, $marker) {
                    $c = $this->cfg();
                    $found = false;
                    foreach ($c['kitchenAccounts'] as $i => $a) {
                        if ($a['username'] === 'kueche') { $c['kitchenAccounts'][$i]['passwordHash'] = $hash; $found = true; }
                    }
                    if (!$found) { $c['kitchenAccounts'][] = array('username' => 'kueche', 'passwordHash' => $hash, 'createdAt' => gmdate('c')); }
                    $c['resetMarker'] = $marker;
                    $this->saveCfg($c);
                });
                $this->log('kuechen_passwort_neu_gesetzt', array());
            }
        }
    }

    public function publicSettings()
    {
        $s = $this->S;
        $o = array();
        foreach (array('appName', 'organization', 'weekdays', 'minPasswordLength', 'liveRefreshSeconds', 'locations', 'blockedDishesByLocation', 'departments', 'meatDays', 'menuNames', 'timezone', 'registration', 'publicUrl') as $k) {
            $o[$k] = $s[$k];
        }
        foreach (array('weekdays', 'locations', 'departments', 'meatDays', 'menuNames') as $k) { $o[$k] = array_values($o[$k]); }
        $bd = array();
        if (isset($o['blockedDishesByLocation']) && is_array($o['blockedDishesByLocation'])) {
            foreach ($o['blockedDishesByLocation'] as $loc => $nums) {
                if (is_string($loc) && is_array($nums)) { $bd[$loc] = array_values(array_map('intval', $nums)); }
            }
        }
        $o['blockedDishesByLocation'] = (object)$bd;
        if (empty($o['publicUrl'])) { $o['publicUrl'] = null; }
        return $o;
    }

    /* ------------------------------------------------------------ Hilfsfunktionen: Text, Zeit */
    public function str($s, $n)
    {
        if (!is_scalar($s)) { return ''; }
        $s = trim((string)$s);
        $t = @preg_replace('/\s+/u', ' ', $s);
        if ($t !== null) { $s = $t; }
        return function_exists('mb_substr') ? mb_substr($s, 0, $n, 'UTF-8') : substr($s, 0, $n);
    }

    private function b($req, $k, $d = null) { return isset($req['b'][$k]) ? $req['b'][$k] : $d; }
    private function q($req, $k, $d = null) { return (isset($req['q'][$k]) && is_string($req['q'][$k])) ? $req['q'][$k] : $d; }

    private function nowParts()
    {
        $tz = new DateTimeZone($this->S['timezone']);
        if ($this->nowOverride) {
            $d = new DateTime($this->nowOverride, new DateTimeZone('UTC'));
            $d->setTimezone($tz);
        } else {
            $d = new DateTime('now', $tz);
        }
        return array('iso' => $d->format('Y-m-d'), 'dow' => (int)$d->format('N'), 'hm' => $d->format('H:i'));
    }

    public function today() { $n = $this->nowParts(); return $n['iso']; }

    private function add($iso, $n)
    {
        $d = new DateTime($iso . ' 00:00:00', new DateTimeZone('UTC'));
        $d->modify(($n >= 0 ? '+' : '') . $n . ' days');
        return $d->format('Y-m-d');
    }

    private function isDate($iso)
    {
        if (!is_string($iso) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $iso)) { return false; }
        $d = DateTime::createFromFormat('!Y-m-d', $iso, new DateTimeZone('UTC'));
        return $d && $d->format('Y-m-d') === $iso;
    }

    private function isMonday($iso)
    {
        if (!$this->isDate($iso)) { return false; }
        $d = DateTime::createFromFormat('!Y-m-d', $iso, new DateTimeZone('UTC'));
        return $d->format('N') === '1';
    }

    /* Anmeldung für die Folgewoche bis zum Stichtag (Standard: Freitag 12:00) */
    public function state()
    {
        $n = $this->nowParts();
        $r = $this->S['registration'];
        $wd = (int)$r['weekday'];
        $current = $this->add($n['iso'], 1 - $n['dow']);
        $passed = ($n['dow'] > $wd) || ($n['dow'] === $wd && strcmp($n['hm'], (string)$r['time']) >= 0);
        $names = $this->S['weekdays'];
        return array(
            'current' => $current, 'week' => $this->add($current, 7), 'passed' => $passed,
            'locked' => (!empty($r['lock']) && $passed),
            'deadline' => (isset($names[$wd - 1]) ? $names[$wd - 1] : '') . ' ' . $r['time'] . ' Uhr'
        );
    }

    /* ------------------------------------------------------------ Kryptografie, Token, Sperren, Log */
    private function tooShort($pw)
    {
        return !is_string($pw) || strlen($pw) < (int)$this->S['minPasswordLength'] || strlen($pw) > 200;
    }

    public function hashPw($pw)
    {
        $it = (int)$this->S['kdf']['iterations'];
        $salt = random_bytes((int)$this->S['kdf']['saltBytes']);
        $h = hash_pbkdf2('sha256', $pw, $salt, $it, 32, true);
        return self::PREFIX . $it . '$' . base64_encode($salt) . '$' . base64_encode($h);
    }

    public function check($pw, $stored)
    {
        if (!is_string($pw) || strlen($pw) > 200 || !is_string($stored) || strpos($stored, self::PREFIX) !== 0) { return false; }
        $p = explode('$', $stored);
        if (count($p) !== 4) { return false; }
        $it = (int)$p[1];
        $salt = base64_decode($p[2], true);
        $exp = base64_decode($p[3], true);
        if ($salt === false || $exp === false || $it < 1 || $it > 5000000 || strlen($exp) < 1) { return false; }
        $got = hash_pbkdf2('sha256', $pw, $salt, $it, strlen($exp), true);
        return hash_equals($exp, $got);
    }

    private function dummyHash()
    {
        return self::PREFIX . (int)$this->S['kdf']['iterations'] . '$' . base64_encode(str_repeat("\0", 16)) . '$' . base64_encode(str_repeat("\0", 32));
    }

    private function b64u($s) { return rtrim(strtr(base64_encode($s), '+/', '-_'), '='); }

    private function secret()
    {
        if ($this->secretVal === null) {
            $f = $this->path('secret.txt');
            $v = is_file($f) ? trim((string)file_get_contents($f)) : '';
            if ($v === '') {
                $v = bin2hex(random_bytes(32));
                file_put_contents($f, $v);
                @chmod($f, 0600);
            }
            $this->secretVal = $v;
        }
        return $this->secretVal;
    }

    private function sig($s) { return $this->b64u(hash_hmac('sha256', $s, $this->secret(), true)); }

    private function sign($payload, $ttl)
    {
        $payload['exp'] = time() + $ttl;
        $b = $this->b64u(json_encode($payload));
        return $b . '.' . $this->sig($b);
    }

    private function unsign($t)
    {
        if (!is_string($t) || strpos($t, '.') === false) { return null; }
        $parts = explode('.', $t);
        if (count($parts) !== 2 || $parts[0] === '' || $parts[1] === '') { return null; }
        if (!hash_equals($this->sig($parts[0]), $parts[1])) { return null; }
        $raw = base64_decode(strtr($parts[0], '-_', '+/'), true);
        $o = ($raw === false) ? null : json_decode($raw, true);
        if (!is_array($o) || !isset($o['exp']) || (int)$o['exp'] <= time()) { return null; }
        return $o;
    }

    /* Passwortversion: Passwortwechsel/-Reset macht alte Anmeldungen sofort ungültig */
    private function pv($hash)
    {
        if (!is_string($hash) || $hash === '') { return ''; }
        return substr($this->b64u(hash('sha256', $hash, true)), 0, 10);
    }

    private function rlTooMany($key, $max, $win)
    {
        $h = $this->rd('ratelimit.json', array());
        if (!is_array($h) || !isset($h[$key]) || !is_array($h[$key])) { return false; }
        $n = 0;
        $t = time();
        foreach ($h[$key] as $ts) { if ($t - (int)$ts < $win) { $n++; } }
        return $n >= $max;
    }

    private function rlHit($key)
    {
        $this->locked(function () use ($key) {
            $h = $this->rd('ratelimit.json', array());
            $t = time();
            $out = array();
            if (is_array($h)) {
                foreach ($h as $k => $list) {
                    if (!is_array($list)) { continue; }
                    $keep = array();
                    foreach ($list as $ts) { if ($t - (int)$ts < 3600) { $keep[] = (int)$ts; } }
                    if (count($keep) > 0) { $out[(string)$k] = $keep; }
                }
            }
            if (!isset($out[$key])) { $out[$key] = array(); }
            $out[$key][] = $t;
            $this->wr('ratelimit.json', $out);
        });
    }

    public function log($ev, $f = array())
    {
        $line = json_encode(array_merge(array('t' => gmdate('c'), 'ev' => $ev), $f), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        @file_put_contents($this->dir . '/logs/' . gmdate('Y-m-d') . '.log', $line . "\n", FILE_APPEND | LOCK_EX);
    }

    private function readLogs($limit)
    {
        $files = array();
        $dh = @opendir($this->dir . '/logs');
        if ($dh) {
            while (($f = readdir($dh)) !== false) { if (preg_match('/^\d{4}-\d{2}-\d{2}\.log$/', $f)) { $files[] = $f; } }
            closedir($dh);
        }
        rsort($files);
        $out = array();
        foreach ($files as $f) {
            $lines = file($this->dir . '/logs/' . $f, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
            if (!is_array($lines)) { continue; }
            foreach (array_reverse($lines) as $l) {
                $o = json_decode($l, true);
                if (is_array($o)) { $out[] = $o; }
                if (count($out) >= $limit) { return $out; }
            }
        }
        return $out;
    }

    /* ------------------------------------------------------------ Anfrage-Verteiler */
    public function handle($method, $route, $q, $body, $h, $ip)
    {
        $map = array(
            'GET ping' => 'rPing', 'GET public' => 'rPublic', 'GET state' => 'rState', 'GET config' => 'rConfig', 'GET logs' => 'rLogs',
            'POST auth' => 'rAuth', 'GET me' => 'rMe', 'GET essen' => 'rEssenGet', 'PUT essen' => 'rMyPut', 'GET sync' => 'rSync',
            'POST login' => 'rLogin', 'POST staff/password' => 'rStaffPassword',
            'PUT plan' => 'rPlanPut', 'POST plan/delete' => 'rPlanDelete',
            'GET accounts' => 'rAccounts', 'POST accounts' => 'rAccountCreate', 'POST accounts/delete' => 'rAccountDelete', 'POST accounts/reset' => 'rAccountReset',
            'POST register' => 'rRegister', 'POST plogin' => 'rPlogin', 'GET my' => 'rMyGet', 'PUT my' => 'rMyPut', 'POST password' => 'rPassword',
            'GET auswertung' => 'rAuswertung', 'POST invites' => 'rInvitesCreate', 'GET invites' => 'rInvitesList', 'POST invites/revoke' => 'rInviteRevoke',
            'POST codes' => 'rCodes', 'GET teilnehmer' => 'rTeilnehmer', 'POST teilnehmer/reset' => 'rTnReset', 'POST teilnehmer/delete' => 'rTnDelete',
            'GET archiv' => 'rArchivList', 'GET archiv/datei' => 'rArchivFile'
        );
        $key = $method . ' ' . $route;
        if (!isset($map[$key])) { return array(404, array('error' => 'Nicht gefunden.')); }
        $req = array('q' => is_array($q) ? $q : array(), 'b' => is_array($body) ? $body : array(), 'h' => is_array($h) ? $h : array(), 'ip' => (string)$ip);
        try {
            $fn = $map[$key];
            return array(200, $this->{$fn}($req));
        } catch (EssenHttp $e) {
            return array($e->status, array('error' => $e->getMessage()));
        }
    }

    /* ------------------------------------------------------------ Authentifizierung */
    private function authOf($req)
    {
        $t = isset($req['h']['x-auth-token']) ? (string)$req['h']['x-auth-token'] : '';
        if ($t === '' && isset($req['h']['authorization'])) { $t = (string)preg_replace('/^Bearer\s+/i', '', (string)$req['h']['authorization']); }
        $o = $this->unsign($t);
        if (!$o) { return null; }
        $r = isset($o['r']) ? $o['r'] : '';
        $u = isset($o['u']) ? (string)$o['u'] : '';
        $v = isset($o['v']) ? (string)$o['v'] : '';
        if ($r === 'kitchen' || $r === 'trainer') {
            $cfg = $this->cfg();
            $list = ($r === 'kitchen') ? $cfg['kitchenAccounts'] : $cfg['trainerAccounts'];
            foreach ($list as $a) {
                if ($a['username'] === $u && $this->pv($a['passwordHash']) === $v) {
                    return array('role' => $r, 'sub' => $u, 'dept' => isset($a['dept']) ? (string)$a['dept'] : '');
                }
            }
            return null;
        }
        if ($r === 'user') {
            $x = $this->userById($u);
            if ($x && $this->pv(isset($x['hash']) ? $x['hash'] : '') === $v) { return array('role' => 'user', 'sub' => $u, 'user' => $x); }
        }
        return null;
    }

    private function need($req, $roles)
    {
        $a = $this->authOf($req);
        if (!$a) { throw new EssenHttp(401, 'Nicht angemeldet.'); }
        if (!in_array($a['role'], $roles, true)) { throw new EssenHttp(403, 'Keine Berechtigung.'); }
        return $a;
    }

    private function staffToken($role, $name, $hash)
    {
        return $this->sign(array('r' => $role, 'u' => $name, 'v' => $this->pv($hash)), 12 * 3600);
    }

    /* ------------------------------------------------------------ Öffentliche Daten & App-Sync */
    private function rPing($req) { return array('ok' => true, 'version' => 1, 'time' => gmdate('c')); }
    private function rState($req) { return $this->state(); }

    private function rPublic($req)
    {
        $cfg = $this->cfg();
        $plans = array();
        foreach ($cfg['plans'] as $p) { if (!empty($p['published'])) { $plans[] = $p; } }
        return array('revision' => (int)$cfg['revision'], 'settings' => $this->publicSettings(), 'plans' => $plans);
    }

    private function rAuth($req)
    {
        $code = $this->b($req, 'code', null);
        $id = $this->b($req, 'id', null);
        $username = $this->b($req, 'username', null);
        $name = $this->b($req, 'name', null);
        $role = (string)$this->b($req, 'role', '');
        if ($code !== null && $code !== '') {
            $req['b']['role'] = 'code';
            $req['b']['name'] = (string)$code;
            return array_merge(array('ok' => true), $this->rPlogin($req));
        }
        if ($role === 'code') {
            return array_merge(array('ok' => true), $this->rPlogin($req));
        }
        if ($id !== null && $id !== '') {
            $req['b']['role'] = 'user';
            $req['b']['name'] = (string)$id;
            return array_merge(array('ok' => true), $this->rPlogin($req));
        }
        if ($role === 'user') {
            return array_merge(array('ok' => true), $this->rPlogin($req));
        }
        if ($username !== null && $username !== '') {
            $req['b']['name'] = (string)$username;
            return array_merge(array('ok' => true), $this->rLogin($req));
        }
        $n = (string)$name;
        if ($role === '' && preg_match('/^\d{5}$/', $n)) {
            $req['b']['role'] = 'user';
            return array_merge(array('ok' => true), $this->rPlogin($req));
        }
        return array_merge(array('ok' => true), $this->rLogin($req));
    }

    private function rMe($req)
    {
        $a = $this->need($req, array('user', 'kitchen', 'trainer'));
        if ($a['role'] === 'user') {
            $x = $a['user'];
            return array('ok' => true, 'role' => 'user', 'id' => (string)$x['id'], 'name' => $this->label($x), 'dept' => $x['dept'], 'anon' => !empty($x['anon']));
        }
        return array('ok' => true, 'role' => $a['role'], 'name' => $a['sub'], 'dept' => $a['dept']);
    }

    private function rEssenGet($req)
    {
        $a = $this->authOf($req);
        $cfg = $this->cfg();
        $st = $this->state();
        $all = ($a && $a['role'] === 'kitchen' && $this->q($req, 'all', '') === '1');
        $plans = array();
        foreach ($cfg['plans'] as $p) {
            if ($all || !empty($p['published'])) { $plans[] = $p; }
        }
        $week = $this->q($req, 'week', '');
        $target = ($week !== '') ? $week : $st['week'];
        $selected = null;
        foreach ($plans as $p) {
            if ($p['from'] === $target) { $selected = $p; break; }
        }
        return array(
            'ok' => true,
            'revision' => (int)$cfg['revision'],
            'state' => $st,
            'settings' => $this->publicSettings(),
            'plans' => $plans,
            'plan' => $selected
        );
    }

    private function rSync($req)
    {
        $a = $this->authOf($req);
        $cfg = $this->cfg();
        $st = $this->state();
        $isKitchen = ($a && $a['role'] === 'kitchen');
        $plans = array();
        foreach ($cfg['plans'] as $p) {
            if ($isKitchen || !empty($p['published'])) { $plans[] = $p; }
        }
        $out = array(
            'ok' => true,
            'authenticated' => ($a !== null),
            'role' => $a ? $a['role'] : null,
            'serverTime' => gmdate('c'),
            'revision' => (int)$cfg['revision'],
            'settings' => $this->publicSettings(),
            'state' => $st,
            'plans' => $plans
        );
        if (!$a) { return $out; }
        if ($a['role'] === 'user') {
            $my = $this->rMyGet($req);
            $out['me'] = $my['me'];
            $out['mine'] = $my['mine'];
            return $out;
        }
        $out['me'] = array('role' => $a['role'], 'name' => $a['sub'], 'dept' => $a['dept']);
        $tn = $this->rTeilnehmer($req);
        $inv = $this->rInvitesList($req);
        $out['teilnehmer'] = $tn['teilnehmer'];
        $out['invites'] = $inv['invites'];
        if ($isKitchen) {
            $acc = $this->rAccounts($req);
            $out['accounts'] = $acc;
            $out['auswertung'] = $this->compute($st['week']);
        } else {
            $out['auswertung'] = $this->compute($st['week'], $a['dept']);
        }
        return $out;
    }

    private function rConfig($req)
    {
        $this->need($req, array('kitchen'));
        $cfg = $this->cfg();
        return array('revision' => (int)$cfg['revision'], 'settings' => $this->publicSettings(), 'plans' => array_values($cfg['plans']));
    }

    private function rLogs($req)
    {
        $this->need($req, array('kitchen'));
        return array('logs' => $this->readLogs(500), 'days' => (int)$this->S['logRetentionDays']);
    }

    /* ------------------------------------------------------------ Anmeldung Küche / Ausbilder */
    private function rLogin($req)
    {
        $name = $this->str($this->b($req, 'name', ''), 40);
        $pw = $this->b($req, 'password', '');
        $ip = $req['ip'];
        $key = $ip . '|' . strtolower($name);
        if ($this->rlTooMany($key, 5, 600) || $this->rlTooMany('ip|' . $ip, 40, 600)) {
            throw new EssenHttp(429, 'Zu viele Versuche, bitte später erneut versuchen.');
        }
        $cfg = $this->cfg();
        $acc = null;
        $role = '';
        foreach ($cfg['kitchenAccounts'] as $a) { if (strcasecmp($a['username'], $name) === 0) { $acc = $a; $role = 'kitchen'; } }
        if (!$acc) {
            foreach ($cfg['trainerAccounts'] as $a) { if (strcasecmp($a['username'], $name) === 0) { $acc = $a; $role = 'trainer'; } }
        }
        $ok = $this->check($pw, $acc ? $acc['passwordHash'] : $this->dummyHash());
        if (!$acc || !$ok) {
            $this->rlHit($key);
            $this->rlHit('ip|' . $ip);
            $this->log('login_fail', array('role' => 'staff', 'user' => $name, 'ip' => $ip));
            throw new EssenHttp(401, 'Anmeldung fehlgeschlagen.');
        }
        $this->log('login', array('role' => $role, 'user' => $acc['username'], 'ip' => $ip));
        return array('token' => $this->staffToken($role, $acc['username'], $acc['passwordHash']), 'role' => $role, 'name' => $acc['username'], 'dept' => isset($acc['dept']) ? $acc['dept'] : '');
    }

    private function rStaffPassword($req)
    {
        $a = $this->need($req, array('kitchen', 'trainer'));
        $cfg = $this->cfg();
        $list = ($a['role'] === 'kitchen') ? $cfg['kitchenAccounts'] : $cfg['trainerAccounts'];
        $acc = null;
        foreach ($list as $x) { if ($x['username'] === $a['sub']) { $acc = $x; } }
        if (!$acc) { throw new EssenHttp(401, 'Nicht angemeldet.'); }
        if (!$this->check($this->b($req, 'old', ''), $acc['passwordHash'])) { throw new EssenHttp(403, 'Das aktuelle Passwort ist falsch.'); }
        $new = $this->b($req, 'new', '');
        if ($this->tooShort($new)) { throw new EssenHttp(400, 'Mindestens ' . $this->S['minPasswordLength'] . ' Zeichen.'); }
        $hash = $this->hashPw($new);
        $role = $a['role'];
        $sub = $a['sub'];
        $this->locked(function () use ($role, $sub, $hash) {
            $c = $this->cfg();
            $k = ($role === 'kitchen') ? 'kitchenAccounts' : 'trainerAccounts';
            foreach ($c[$k] as $i => $x) { if ($x['username'] === $sub) { $c[$k][$i]['passwordHash'] = $hash; } }
            $this->saveCfg($c);
        });
        $this->log('staff_password', array('user' => $sub));
        return array('ok' => true, 'token' => $this->staffToken($role, $sub, $hash));
    }

    /* ------------------------------------------------------------ Speisepläne (Küche) */
    private function cleanPlan($p, $old)
    {
        $from = $old ? $old['from'] : (isset($p['from']) ? (string)$p['from'] : '');
        if (!$this->isMonday($from)) { throw new EssenHttp(400, 'Der Speiseplan muss an einem Montag beginnen.'); }
        if ($old) {
            $id = $old['id'];
        } else {
            $pid = isset($p['id']) ? (string)$p['id'] : '';
            $id = preg_match('/^[\w-]{1,40}$/', $pid) ? $pid : 'p_' . base_convert((string)time(), 10, 36) . bin2hex(random_bytes(2));
        }
        $days = array();
        foreach (array_values($this->S['weekdays']) as $i => $day) {
            $src = (isset($p['days']) && is_array($p['days']) && isset($p['days'][$i]) && is_array($p['days'][$i])) ? $p['days'][$i] : array();
            $dishes = array();
            for ($g = 0; $g < 2; $g++) {
                $x = (isset($src['dishes']) && is_array($src['dishes']) && isset($src['dishes'][$g]) && is_array($src['dishes'][$g])) ? $src['dishes'][$g] : array();
                $al = (isset($x['allergens']) && is_array($x['allergens'])) ? $x['allergens'] : array();
                $clean = array();
                foreach ($al as $c) {
                    $c = strtolower((string)$c);
                    if (strlen($c) === 1 && strpos(self::ALLERGENS, $c) !== false) { $clean[$c] = $c; }
                }
                ksort($clean);
                $dishes[] = array(
                    'id' => $id . '_' . $i . '_' . $g,
                    'title' => $this->str(isset($x['title']) ? $x['title'] : '', 120),
                    'desc' => $this->str(isset($x['desc']) ? $x['desc'] : '', 300),
                    'allergens' => array_values($clean)
                );
            }
            $days[] = array('day' => $day, 'dishes' => $dishes);
        }
        return array('id' => $id, 'from' => $from, 'to' => $this->add($from, 4), 'published' => !empty($p['published']), 'days' => $days);
    }

    private function rPlanPut($req)
    {
        $a = $this->need($req, array('kitchen'));
        $in = $this->b($req, 'plan', null);
        if (!is_array($in)) { throw new EssenHttp(400, 'Ungültiger Speiseplan.'); }
        $id = isset($in['id']) ? (string)$in['id'] : '';
        return $this->locked(function () use ($a, $in, $id) {
            $cfg = $this->cfg();
            $i = -1;
            foreach ($cfg['plans'] as $k => $p) { if ($id !== '' && $p['id'] === $id) { $i = $k; } }
            $old = ($i >= 0) ? $cfg['plans'][$i] : null;
            $plan = $this->cleanPlan($in, $old);
            foreach ($cfg['plans'] as $p) {
                if ($p['from'] === $plan['from'] && $p['id'] !== $plan['id']) { throw new EssenHttp(409, 'Für diese Woche existiert bereits ein Speiseplan.'); }
            }
            if ($old) {
                $rev = isset($in['rev']) ? (int)$in['rev'] : 0;
                if ($rev !== (int)$old['rev']) { throw new EssenHttp(409, 'Der Speiseplan wurde zwischenzeitlich von jemand anderem geändert. Bitte neu laden.'); }
                $plan['rev'] = (int)$old['rev'] + 1;
                $cfg['plans'][$i] = $plan;
            } else {
                $plan['rev'] = 1;
                $cfg['plans'][] = $plan;
            }
            $this->saveCfg($cfg);
            $this->log('plan_save', array('user' => $a['sub'], 'week' => $plan['from'], 'published' => $plan['published']));
            return array('plan' => $plan);
        });
    }

    private function rPlanDelete($req)
    {
        $a = $this->need($req, array('kitchen'));
        $id = (string)$this->b($req, 'id', '');
        return $this->locked(function () use ($a, $id) {
            $cfg = $this->cfg();
            $i = -1;
            foreach ($cfg['plans'] as $k => $p) { if ($p['id'] === $id) { $i = $k; } }
            if ($i < 0) { throw new EssenHttp(404, 'Speiseplan nicht gefunden.'); }
            $w = $cfg['plans'][$i]['from'];
            unset($cfg['plans'][$i]);
            $this->saveCfg($cfg);
            $this->log('plan_delete', array('user' => $a['sub'], 'week' => $w));
            return array('ok' => true);
        });
    }

    /* ------------------------------------------------------------ Küchen- und Ausbilder-Zugänge */
    private function rAccounts($req)
    {
        $this->need($req, array('kitchen'));
        $cfg = $this->cfg();
        $k = array();
        $t = array();
        foreach ($cfg['kitchenAccounts'] as $a) { $k[] = array('username' => $a['username'], 'createdAt' => isset($a['createdAt']) ? $a['createdAt'] : ''); }
        foreach ($cfg['trainerAccounts'] as $a) { $t[] = array('username' => $a['username'], 'dept' => isset($a['dept']) ? $a['dept'] : '', 'createdAt' => isset($a['createdAt']) ? $a['createdAt'] : ''); }
        return array('kitchen' => $k, 'trainers' => $t);
    }

    private function rAccountCreate($req)
    {
        $a = $this->need($req, array('kitchen'));
        $name = $this->str($this->b($req, 'username', ''), 32);
        $role = ($this->b($req, 'role', '') === 'trainer') ? 'trainer' : 'kitchen';
        $pw = $this->b($req, 'password', '');
        $dept = (string)$this->b($req, 'dept', '');
        if (!preg_match('/^[\w.-]{3,32}$/', $name)) { throw new EssenHttp(400, 'Benutzername: 3-32 Zeichen (Buchstaben, Ziffern, . _ -).'); }
        if ($this->tooShort($pw)) { throw new EssenHttp(400, 'Das Passwort muss mindestens ' . $this->S['minPasswordLength'] . ' Zeichen lang sein.'); }
        if ($role === 'trainer' && !in_array($dept, $this->S['departments'], true)) { throw new EssenHttp(400, 'Abteilung ungültig.'); }
        $hash = $this->hashPw($pw);
        return $this->locked(function () use ($a, $name, $role, $dept, $hash) {
            $c = $this->cfg();
            foreach (array_merge($c['kitchenAccounts'], $c['trainerAccounts']) as $x) {
                if (strcasecmp($x['username'], $name) === 0) { throw new EssenHttp(409, 'Dieser Benutzername existiert bereits.'); }
            }
            $acc = array('username' => $name, 'passwordHash' => $hash, 'createdAt' => gmdate('c'));
            if ($role === 'trainer') { $acc['dept'] = $dept; $c['trainerAccounts'][] = $acc; } else { $c['kitchenAccounts'][] = $acc; }
            $this->saveCfg($c);
            $this->log('account_create', array('user' => $a['sub'], 'account' => $name, 'role' => $role));
            return array('ok' => true);
        });
    }

    private function rAccountDelete($req)
    {
        $a = $this->need($req, array('kitchen'));
        $n = (string)$this->b($req, 'username', '');
        if ($n === $a['sub']) { throw new EssenHttp(400, 'Das eigene Konto kann nicht gelöscht werden.'); }
        return $this->locked(function () use ($a, $n) {
            $c = $this->cfg();
            $done = false;
            foreach ($c['kitchenAccounts'] as $i => $x) {
                if ($x['username'] === $n) {
                    if (count($c['kitchenAccounts']) <= 1) { throw new EssenHttp(400, 'Der letzte Küchen-Zugang kann nicht gelöscht werden.'); }
                    unset($c['kitchenAccounts'][$i]);
                    $done = true;
                }
            }
            if (!$done) {
                foreach ($c['trainerAccounts'] as $i => $x) { if ($x['username'] === $n) { unset($c['trainerAccounts'][$i]); $done = true; } }
            }
            if (!$done) { throw new EssenHttp(404, 'Konto nicht gefunden.'); }
            $this->saveCfg($c);
            $this->log('account_delete', array('user' => $a['sub'], 'account' => $n));
            return array('ok' => true);
        });
    }

    private function rAccountReset($req)
    {
        $a = $this->need($req, array('kitchen'));
        $n = (string)$this->b($req, 'username', '');
        $pw = $this->b($req, 'password', '');
        if ($this->tooShort($pw)) { throw new EssenHttp(400, 'Das Passwort muss mindestens ' . $this->S['minPasswordLength'] . ' Zeichen lang sein.'); }
        $hash = $this->hashPw($pw);
        return $this->locked(function () use ($a, $n, $hash) {
            $c = $this->cfg();
            $done = false;
            foreach (array('kitchenAccounts', 'trainerAccounts') as $k) {
                foreach ($c[$k] as $i => $x) { if ($x['username'] === $n) { $c[$k][$i]['passwordHash'] = $hash; $done = true; } }
            }
            if (!$done) { throw new EssenHttp(404, 'Konto nicht gefunden.'); }
            $this->saveCfg($c);
            $this->log('account_reset', array('user' => $a['sub'], 'account' => $n));
            return array('ok' => true);
        });
    }

    /* ------------------------------------------------------------ Teilnehmer, Einladungscodes */
    private function plist() { $p = $this->rd('teilnehmer.json', array()); return is_array($p) ? array_values($p) : array(); }
    private function mall() { $m = $this->rd('meldungen.json', array()); return is_array($m) ? $m : array(); }
    private function invlist() { $i = $this->rd('einladungen.json', array()); return is_array($i) ? array_values($i) : array(); }

    private function userById($id)
    {
        foreach ($this->plist() as $x) { if ((string)$x['id'] === (string)$id) { return $x; } }
        return null;
    }

    private function mkInvite()
    {
        $s = '';
        for ($i = 0; $i < 8; $i++) { $s .= substr(self::ALPHA, random_int(0, strlen(self::ALPHA) - 1), 1); }
        return substr($s, 0, 4) . '-' . substr($s, 4);
    }

    private function tempPw()
    {
        $s = '';
        for ($i = 0; $i < 10; $i++) { $s .= substr(self::ALPHA, random_int(0, strlen(self::ALPHA) - 1), 1); }
        return $s;
    }

    private function normCode($c) { return preg_replace('/[^A-Z0-9]/', '', strtoupper((string)$c)); }

    private function freeId($plist)
    {
        $ids = array();
        foreach ($plist as $x) { $ids[(string)$x['id']] = true; }
        do { $i = (string)random_int(10000, 99999); } while (isset($ids[$i]));
        return $i;
    }

    private function label($x) { return !empty($x['anon']) ? 'Abteilung ' . $x['dept'] : 'ID ' . $x['id']; }
    private function userToken($x) { return $this->sign(array('r' => 'user', 'u' => (string)$x['id'], 'v' => $this->pv(isset($x['hash']) ? $x['hash'] : '')), 90 * 86400); }
    private function session($x) { return array('role' => 'user', 'token' => $this->userToken($x), 'id' => (string)$x['id'], 'name' => $this->label($x), 'dept' => $x['dept'], 'anon' => !empty($x['anon'])); }

    private function scope($a, $wanted)
    {
        if ($a['role'] === 'trainer') { return $a['dept']; }
        if ($wanted !== null && $wanted !== '' && !in_array($wanted, $this->S['departments'], true)) { throw new EssenHttp(400, 'Abteilung ungültig.'); }
        return ($wanted === null) ? '' : (string)$wanted;
    }

    private function countOf($req)
    {
        $n = (int)$this->b($req, 'count', 0);
        return min(max($n, 1), 200);
    }

    private function rRegister($req)
    {
        $ip = $req['ip'];
        if ($this->rlTooMany('reg|' . $ip, 10, 600)) { throw new EssenHttp(429, 'Zu viele Versuche, bitte später erneut versuchen.'); }
        $code = $this->normCode($this->b($req, 'code', ''));
        $found = false;
        if ($code !== '') { foreach ($this->invlist() as $i) { if ($this->normCode($i['code']) === $code) { $found = true; } } }
        if (!$found) {
            $this->rlHit('reg|' . $ip);
            $this->log('register_fail', array('ip' => $ip));
            throw new EssenHttp(400, 'Der Einladungscode ist ungültig oder wurde bereits verwendet.');
        }
        $pw = $this->b($req, 'password', '');
        if ($this->tooShort($pw)) { throw new EssenHttp(400, 'Das Passwort muss mindestens ' . $this->S['minPasswordLength'] . ' Zeichen lang sein.'); }
        $hash = $this->hashPw($pw);
        return $this->locked(function () use ($code, $hash, $ip) {
            $inv = $this->invlist();
            $at = -1;
            foreach ($inv as $k => $i) { if ($this->normCode($i['code']) === $code) { $at = $k; } }
            if ($at < 0) { throw new EssenHttp(400, 'Der Einladungscode ist ungültig oder wurde bereits verwendet.'); }
            $dept = $inv[$at]['dept'];
            unset($inv[$at]);   // Code verbraucht; keine Verknüpfung zwischen Code und ID gespeichert
            $plist = $this->plist();
            $x = array('id' => $this->freeId($plist), 'dept' => $dept, 'hash' => $hash, 'created' => gmdate('c'));
            $plist[] = $x;
            $this->wr('teilnehmer.json', $plist);
            $this->wr('einladungen.json', array_values($inv));
            $this->log('register', array('id' => $x['id'], 'dept' => $dept, 'ip' => $ip));
            return $this->session($x);
        });
    }

    private function rPlogin($req)
    {
        $rawName = $this->b($req, 'name', null);
        if ($rawName === null || $rawName === '') { $rawName = $this->b($req, 'id', ''); }
        $name = substr((string)$rawName, 0, 40);
        $role = (string)$this->b($req, 'role', 'user');
        $pw = $this->b($req, 'password', '');
        $ip = $req['ip'];
        $key = $ip . '|' . $name;
        if ($this->rlTooMany($key, 5, 600) || $this->rlTooMany('ip|' . $ip, 40, 600)) { throw new EssenHttp(429, 'Zu viele Versuche, bitte später erneut versuchen.'); }
        $x = null;
        foreach ($this->plist() as $p) {
            $anon = !empty($p['anon']);
            if ((string)$p['id'] === $name && ($role === 'code' ? $anon : !$anon)) { $x = $p; }
        }
        if ($x) {
            $ok = !empty($x['anon']) ? true : $this->check($pw, isset($x['hash']) ? $x['hash'] : '');
        } else {
            $this->check($pw, $this->dummyHash());
            $ok = false;
        }
        if (!$ok) {
            $this->rlHit($key);
            $this->rlHit('ip|' . $ip);
            $this->log('login_fail', array('role' => ($role === 'code' ? 'code' : 'user'), 'id' => substr($name, 0, 6), 'ip' => $ip));
            throw new EssenHttp(401, 'ID oder Passwort falsch.');
        }
        $this->log('login', array('role' => !empty($x['anon']) ? 'code' : 'user', 'id' => (string)$x['id'], 'ip' => $ip));
        return $this->session($x);
    }

    private function myWeek($m, $week, $id)
    {
        return (isset($m[$week]) && is_array($m[$week]) && isset($m[$week][$id])) ? $m[$week][$id] : null;
    }

    private function rMyGet($req)
    {
        $a = $this->need($req, array('user'));
        $x = $a['user'];
        $st = $this->state();
        $m = $this->mall();
        $id = (string)$x['id'];
        return array(
            'me' => array('id' => $id, 'name' => $this->label($x), 'dept' => $x['dept'], 'anon' => !empty($x['anon'])),
            'state' => $st,
            'mine' => array($st['current'] => $this->myWeek($m, $st['current'], $id), $st['week'] => $this->myWeek($m, $st['week'], $id))
        );
    }

    private function publishedPlan($w)
    {
        $cfg = $this->cfg();
        foreach ($cfg['plans'] as $p) { if ($p['from'] === $w && !empty($p['published'])) { return $p; } }
        return null;
    }

    private function isDishAllowedAt($g, $ort)
    {
        if (!$g || $ort === '') { return true; }
        $map = (isset($this->S['blockedDishesByLocation']) && is_array($this->S['blockedDishesByLocation'])) ? $this->S['blockedDishesByLocation'] : array();
        if (!isset($map[$ort]) || !is_array($map[$ort])) { return true; }
        return !in_array((int)$g, array_map('intval', $map[$ort]), true);
    }

    private function rMyPut($req)
    {
        $a = $this->need($req, array('user'));
        $x = $a['user'];
        $st = $this->state();
        if ($st['locked']) { throw new EssenHttp(403, 'Die Anmeldung für diese Woche ist geschlossen.'); }
        $week = $this->b($req, 'week', '');
        $bd = $this->b($req, 'days', null);
        $names = array_values($this->S['weekdays']);
        if ($week !== $st['week'] || !is_array($bd) || count($bd) !== count($names)) { throw new EssenHttp(400, 'Ungültige Meldung.'); }
        $plan = $this->publishedPlan($st['week']);
        if (!$plan) { throw new EssenHttp(400, 'Der Speiseplan für diese Woche ist noch nicht veröffentlicht.'); }
        $days = array();
        foreach (array_values($bd) as $i => $d) {
            $g = (is_array($d) && isset($d['g']) && ($d['g'] === 1 || $d['g'] === 2)) ? $d['g'] : 0;
            $ort = (is_array($d) && isset($d['ort']) && is_string($d['ort']) && in_array($d['ort'], $this->S['locations'], true)) ? $d['ort'] : '';
            if ($g) {
                $dish = isset($plan['days'][$i]['dishes'][$g - 1]) ? $plan['days'][$i]['dishes'][$g - 1] : null;
                if (!$dish || $dish['title'] === '') { throw new EssenHttp(400, 'Für ' . $names[$i] . ' gibt es kein Gericht ' . $g . '.'); }
                if ($ort === '') { throw new EssenHttp(400, 'Bitte bei jedem gewählten Gericht den Ort angeben.'); }
                if (!$this->isDishAllowedAt($g, $ort)) {
                    $mn = isset($this->S['menuNames'][$g - 1]) ? $this->S['menuNames'][$g - 1] : ('Gericht ' . $g);
                    throw new EssenHttp(400, 'Für ' . $names[$i] . ': Am Standort ' . $ort . ' ist Gericht ' . $g . ' (' . $mn . ') nicht wählbar.');
                }
            }
            $days[] = array('g' => $g, 'ort' => $g ? $ort : '');
        }
        $id = (string)$x['id'];
        $this->locked(function () use ($st, $id, $days) {
            $m = $this->mall();
            if (!isset($m[$st['week']]) || !is_array($m[$st['week']])) { $m[$st['week']] = array(); }
            $m[$st['week']][$id] = array('days' => $days, 'at' => gmdate('c'));   // je Person und Woche genau ein Datensatz
            $this->wr('meldungen.json', $m);
        });
        return array('ok' => true);
    }

    private function rPassword($req)
    {
        $a = $this->need($req, array('user'));
        $x = $a['user'];
        if (!empty($x['anon'])) { throw new EssenHttp(400, 'QR-Zugänge haben kein Passwort.'); }
        if (!$this->check($this->b($req, 'old', ''), isset($x['hash']) ? $x['hash'] : '')) { throw new EssenHttp(403, 'Das aktuelle Passwort ist falsch.'); }
        $new = $this->b($req, 'new', '');
        if ($this->tooShort($new)) { throw new EssenHttp(400, 'Mindestens ' . $this->S['minPasswordLength'] . ' Zeichen.'); }
        $hash = $this->hashPw($new);
        $id = (string)$x['id'];
        $upd = $this->locked(function () use ($id, $hash) {
            $pl = $this->plist();
            $res = null;
            foreach ($pl as $i => $p) { if ((string)$p['id'] === $id) { $pl[$i]['hash'] = $hash; $res = $pl[$i]; } }
            $this->wr('teilnehmer.json', $pl);
            return $res;
        });
        $this->log('password_change', array('id' => $id));
        return array('ok' => true, 'token' => $this->userToken($upd));
    }

    /* ------------------------------------------------------------ Auswertung: nur Zahlen, anonymisiert bis auf die Abteilung */
    public function compute($week, $only = '')
    {
        $NO = 'Ohne Abteilung';
        $per = array();
        foreach (array_merge(array_values($this->S['departments']), array($NO)) as $d) {
            $per[$d] = array('total' => 0, 'gemeldet' => 0, 'teilnehmer' => 0, 'konten' => 0, 'offeneCodes' => 0);
        }
        $plist = $this->plist();
        $users = array();
        foreach ($plist as $x) {
            $d = isset($per[$x['dept']]) ? $x['dept'] : $NO;
            $per[$d]['konten']++;
            $users[(string)$x['id']] = $d;
        }
        foreach ($this->invlist() as $i) {
            $d = isset($per[$i['dept']]) ? $i['dept'] : $NO;
            $per[$d]['offeneCodes']++;
        }
        $targets = is_array($this->S['departmentTargets']) ? $this->S['departmentTargets'] : array();
        foreach ($per as $d => $v) {
            $t = isset($targets[$d]) ? (int)$targets[$d] : 0;
            $per[$d]['total'] = max($v['konten'] + $v['offeneCodes'], $t);
        }
        $m = $this->mall();
        $w = (isset($m[$week]) && is_array($m[$week])) ? $m[$week] : array();
        $idx = array();
        $names = array_values($this->S['weekdays']);
        foreach ($w as $pid => $r) {
            $pid = (string)$pid;
            if (!isset($users[$pid]) || !isset($r['days']) || !is_array($r['days'])) { continue; }
            $d = $users[$pid];
            $per[$d]['gemeldet']++;
            $any = false;
            foreach (array_values($r['days']) as $i => $v) {
                if (!empty($v['g'])) {
                    $any = true;
                    $k = $i . '|' . $v['ort'] . '|' . $v['g'] . '|' . $d;
                    if (!isset($idx[$k])) {
                        $idx[$k] = array('i' => $i, 'tag' => isset($names[$i]) ? $names[$i] : '', 'ort' => $v['ort'], 'gericht' => (int)$v['g'], 'abteilung' => $d, 'anzahl' => 0);
                    }
                    $idx[$k]['anzahl']++;
                }
            }
            if ($any) { $per[$d]['teilnehmer']++; }
        }
        $rows = array_values($idx);
        if ($only !== '') {
            foreach (array_keys($per) as $d) { if ($d !== $only) { unset($per[$d]); } }
            $rows = array_values(array_filter($rows, function ($r) use ($only) { return $r['abteilung'] === $only; }));
        }
        usort($rows, function ($a, $b) {
            if ($a['i'] !== $b['i']) { return $a['i'] - $b['i']; }
            $c = strcmp($a['ort'], $b['ort']);
            if ($c !== 0) { return $c; }
            if ($a['gericht'] !== $b['gericht']) { return $a['gericht'] - $b['gericht']; }
            return strcmp($a['abteilung'], $b['abteilung']);
        });
        return array('week' => $week, 'abteilungen' => $per, 'rows' => $rows);
    }

    private function csvOf($week, $c)
    {
        $out = "\xEF\xBB\xBFWoche;Tag;Ort;Gericht;Abteilung;Anzahl\n";
        foreach ($c['rows'] as $r) {
            $out .= implode(';', array($week, $r['tag'], $r['ort'], $r['gericht'], str_replace(';', ',', $r['abteilung']), $r['anzahl'])) . "\n";
        }
        return $out;
    }

    private function archive($week)
    {
        $f = $this->dir . '/archiv/' . $week . '.json';
        if (is_file($f)) { return; }
        $c = $this->compute($week);
        $c['gespeichert'] = gmdate('c');
        file_put_contents($f . '.tmp', json_encode($c, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT));
        file_put_contents($this->dir . '/archiv/' . $week . '.csv', $this->csvOf($week, $c));
        rename($f . '.tmp', $f);   // JSON zuletzt: seine Existenz markiert ein vollständiges Archiv
        $this->log('archiv', array('week' => $week));
    }

    private function purge()
    {
        $keep = (int)$this->S['meldungRetentionWeeks'];
        if ($keep < 1) { return; }
        $st = $this->state();
        $limit = $this->add($st['current'], -7 * $keep);
        $m = $this->mall();
        $ch = false;
        foreach (array_keys($m) as $w) {
            if (strcmp((string)$w, $limit) < 0 && is_file($this->dir . '/archiv/' . $w . '.json')) { unset($m[$w]); $ch = true; }
        }
        if ($ch) { $this->wr('meldungen.json', $m); }
    }

    /* Wird bei jeder Anfrage höchstens einmal pro Minute ausgeführt (und optional per cron.php) */
    public function tick($force = false)
    {
        clearstatcache();
        $f = $this->dir . '/lasttick';
        if (!$force && is_file($f) && (time() - filemtime($f)) < 60) { return; }
        @touch($f);
        $s = $this->state();
        $this->locked(function () use ($s) {
            if ($s['passed']) { $this->archive($s['week']); }
            $prev = $this->add($s['week'], -7);
            $m = $this->mall();
            if (isset($m[$prev])) { $this->archive($prev); }
            $this->purge();
        });
        $this->backup();
        $this->pruneLogs();
    }

    private function rmrf($p)
    {
        if (is_dir($p) && !is_link($p)) {
            foreach (scandir($p) as $f) { if ($f !== '.' && $f !== '..') { $this->rmrf($p . '/' . $f); } }
            @rmdir($p);
        } elseif (file_exists($p)) {
            @unlink($p);
        }
    }

    private function copyDir($src, $dst)
    {
        if (!is_dir($dst)) { @mkdir($dst, 0700, true); }
        foreach (scandir($src) as $f) {
            if ($f === '.' || $f === '..') { continue; }
            if (is_dir($src . '/' . $f)) { $this->copyDir($src . '/' . $f, $dst . '/' . $f); } else { @copy($src . '/' . $f, $dst . '/' . $f); }
        }
    }

    private function backup()
    {
        $dest = $this->dir . '/backup/' . $this->today();
        if (is_dir($dest)) { return; }
        @mkdir($dest, 0700, true);
        foreach (scandir($this->dir) as $f) {
            if (preg_match('/^(.+\.json|secret\.txt)$/', $f) && is_file($this->dir . '/' . $f)) { @copy($this->dir . '/' . $f, $dest . '/' . $f); }
        }
        $this->copyDir($this->dir . '/archiv', $dest . '/archiv');
        $limit = $this->add($this->today(), -1 * (int)$this->S['backupKeepDays']);
        foreach (scandir($this->dir . '/backup') as $f) {
            if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $f) && strcmp($f, $limit) < 0) { $this->rmrf($this->dir . '/backup/' . $f); }
        }
        $this->log('backup', array('dest' => $this->today()));
    }

    private function pruneLogs()
    {
        $limit = date('Y-m-d', time() - 86400 * (int)$this->S['logRetentionDays']);
        foreach (scandir($this->dir . '/logs') as $f) {
            if (preg_match('/^(\d{4}-\d{2}-\d{2})\.log$/', $f, $mm) && strcmp($mm[1], $limit) < 0) { @unlink($this->dir . '/logs/' . $f); }
        }
    }

    /* ------------------------------------------------------------ Auswertung, Codes, Teilnehmerverwaltung (Küche/Ausbilder) */
    private function rAuswertung($req)
    {
        $a = $this->need($req, array('kitchen', 'trainer'));
        $st = $this->state();
        $week = $this->q($req, 'week', $st['week']);
        if (!$this->isDate($week)) { throw new EssenHttp(400, 'Ungültige Woche.'); }
        return $this->compute($week, $this->scope($a, $this->q($req, 'dept', null)));
    }

    private function rInvitesCreate($req)
    {
        $a = $this->need($req, array('kitchen', 'trainer'));
        $dept = $this->scope($a, (string)$this->b($req, 'dept', ''));
        if ($dept === '') { throw new EssenHttp(400, 'Abteilung ungültig.'); }
        $n = $this->countOf($req);
        return $this->locked(function () use ($a, $dept, $n) {
            $inv = $this->invlist();
            $existing = array();
            foreach ($inv as $i) { $existing[$i['code']] = true; }
            $codes = array();
            for ($k = 0; $k < $n; $k++) {
                do { $c = $this->mkInvite(); } while (isset($existing[$c]));
                $existing[$c] = true;
                $inv[] = array('code' => $c, 'dept' => $dept, 'created' => gmdate('c'));
                $codes[] = $c;
            }
            $this->wr('einladungen.json', $inv);
            $this->log('invites_create', array('user' => $a['sub'], 'dept' => $dept, 'n' => count($codes)));
            return array('codes' => $codes, 'dept' => $dept);
        });
    }

    private function rInvitesList($req)
    {
        $a = $this->need($req, array('kitchen', 'trainer'));
        $out = array();
        foreach ($this->invlist() as $i) { if ($a['role'] === 'kitchen' || $i['dept'] === $a['dept']) { $out[] = $i; } }
        return array('invites' => $out);
    }

    private function rInviteRevoke($req)
    {
        $a = $this->need($req, array('kitchen', 'trainer'));
        $code = (string)$this->b($req, 'code', '');
        return $this->locked(function () use ($a, $code) {
            $inv = $this->invlist();
            $at = -1;
            foreach ($inv as $k => $i) { if ($i['code'] === $code && ($a['role'] === 'kitchen' || $i['dept'] === $a['dept'])) { $at = $k; } }
            if ($at < 0) { throw new EssenHttp(404, 'Code nicht gefunden.'); }
            unset($inv[$at]);
            $this->wr('einladungen.json', array_values($inv));
            $this->log('invite_revoke', array('user' => $a['sub']));
            return array('ok' => true);
        });
    }

    private function rCodes($req)
    {
        $a = $this->need($req, array('kitchen', 'trainer'));
        $dept = $this->scope($a, (string)$this->b($req, 'dept', ''));
        if ($dept === '') { throw new EssenHttp(400, 'Abteilung ungültig.'); }
        $n = $this->countOf($req);
        return $this->locked(function () use ($a, $dept, $n) {
            $pl = $this->plist();
            $codes = array();
            for ($k = 0; $k < $n; $k++) {
                $id = bin2hex(random_bytes(6));
                $pl[] = array('id' => $id, 'anon' => true, 'dept' => $dept, 'created' => gmdate('c'));
                $codes[] = $id;
            }
            $this->wr('teilnehmer.json', $pl);
            $this->log('codes_create', array('user' => $a['sub'], 'dept' => $dept, 'n' => count($codes)));
            return array('codes' => $codes, 'dept' => $dept);
        });
    }

    private function rTeilnehmer($req)
    {
        $a = $this->need($req, array('kitchen', 'trainer'));
        $nxt = $this->state();
        $m = $this->mall();
        $list = array();
        foreach ($this->plist() as $x) {
            if ($a['role'] !== 'kitchen' && $x['dept'] !== $a['dept']) { continue; }
            $row = array('id' => (string)$x['id'], 'dept' => $x['dept'], 'anon' => !empty($x['anon']), 'created' => isset($x['created']) ? $x['created'] : '');
            if ($a['role'] === 'trainer') { $row['gemeldet'] = ($this->myWeek($m, $nxt['week'], (string)$x['id']) !== null); }   // Meldestatus nur für den Ausbilder
            $list[] = $row;
        }
        usort($list, function ($p, $q) { return strcmp($p['dept'] . $p['id'], $q['dept'] . $q['id']); });
        return array('teilnehmer' => $list);
    }

    private function targetUser($a, $id)
    {
        $x = $this->userById((string)$id);
        if (!$x || ($a['role'] === 'trainer' && $x['dept'] !== $a['dept'])) { throw new EssenHttp(404, 'Teilnehmer nicht gefunden.'); }
        return $x;
    }

    private function rTnReset($req)
    {
        $a = $this->need($req, array('kitchen', 'trainer'));
        $x = $this->targetUser($a, $this->b($req, 'id', ''));
        if (!empty($x['anon'])) { throw new EssenHttp(400, 'QR-Zugänge haben kein Passwort. Bitte löschen und neu ausstellen.'); }
        $pw = $this->tempPw();
        $hash = $this->hashPw($pw);
        $id = (string)$x['id'];
        $this->locked(function () use ($id, $hash) {
            $pl = $this->plist();
            foreach ($pl as $i => $p) { if ((string)$p['id'] === $id) { $pl[$i]['hash'] = $hash; } }
            $this->wr('teilnehmer.json', $pl);
        });
        $this->log('password_reset', array('user' => $a['sub'], 'id' => $id));
        return array('password' => $pw, 'id' => $id);
    }

    private function rTnDelete($req)
    {
        $a = $this->need($req, array('kitchen', 'trainer'));
        $x = $this->targetUser($a, $this->b($req, 'id', ''));
        $id = (string)$x['id'];
        $this->locked(function () use ($id) {
            $pl = array();
            foreach ($this->plist() as $p) { if ((string)$p['id'] !== $id) { $pl[] = $p; } }
            $this->wr('teilnehmer.json', $pl);
            $m = $this->mall();
            foreach (array_keys($m) as $w) { if (is_array($m[$w]) && isset($m[$w][$id])) { unset($m[$w][$id]); } }
            $this->wr('meldungen.json', $m);
        });
        $this->log('participant_delete', array('user' => $a['sub'], 'id' => $id));
        return array('ok' => true);
    }

    private function rArchivList($req)
    {
        $this->need($req, array('kitchen'));
        $weeks = array();
        foreach (scandir($this->dir . '/archiv') as $f) { if (preg_match('/^(\d{4}-\d{2}-\d{2})\.json$/', $f, $mm)) { $weeks[] = $mm[1]; } }
        rsort($weeks);
        return array('weeks' => $weeks);
    }

    private function rArchivFile($req)
    {
        $this->need($req, array('kitchen'));
        $week = $this->q($req, 'week', '');
        $fmt = ($this->q($req, 'fmt', 'json') === 'csv') ? 'csv' : 'json';
        if (!$this->isDate($week)) { throw new EssenHttp(400, 'Ungültige Woche.'); }
        $f = $this->dir . '/archiv/' . $week . '.' . $fmt;
        if (!is_file($f)) { throw new EssenHttp(404, 'Kein Archiv für diese Woche.'); }
        return array('raw' => file_get_contents($f), 'type' => ($fmt === 'csv' ? 'text/csv' : 'application/json'), 'filename' => 'essensplan_' . $week . '.' . $fmt);
    }
}
