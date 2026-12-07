<?php
/* Digitaler Essensplan - Schnittstelle (wird von der Oberfläche per fetch aufgerufen: api.php?r=ROUTE) */
define('ESSEN', 1);
error_reporting(E_ALL);
ini_set('display_errors', '0');   // keine Fehlertexte an Besucher ausgeben
ini_set('log_errors', '1');
ob_start();   // fängt versehentliche Ausgaben ab (z. B. unsichtbares Zeichen am Anfang von settings.php)

function corsHeaders()
{
    header('Access-Control-Allow-Origin: *');
    header('Access-Control-Allow-Methods: GET, POST, PUT, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type, X-Auth-Token, Authorization');
    header('Access-Control-Max-Age: 86400');
}

function out($status, $payload)
{
    while (ob_get_level() > 0) { ob_end_clean(); }
    http_response_code($status);
    corsHeaders();
    header('X-Content-Type-Options: nosniff');
    header('Cache-Control: no-store');
    if ($status === 204) { exit; }
    if (is_array($payload) && isset($payload['raw'])) {
        header('Content-Type: ' . $payload['type'] . '; charset=utf-8');
        header('Content-Disposition: attachment; filename="' . $payload['filename'] . '"');
        echo $payload['raw'];
        exit;
    }
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR);
    exit;
}

try {
    $method = isset($_SERVER['REQUEST_METHOD']) ? strtoupper($_SERVER['REQUEST_METHOD']) : 'GET';
    if ($method === 'OPTIONS') { out(204, null); }

    require __DIR__ . '/lib/Essen.php';
    $settings = require __DIR__ . '/settings.php';
    $E = new Essen($settings, Essen::dataDir($settings));

    if ($method === 'POST' && isset($_GET['m']) && $_GET['m'] === 'PUT') { $method = 'PUT'; }   // PUT wird als POST getunnelt
    $route = isset($_GET['r']) ? (string)$_GET['r'] : '';
    $q = $_GET;
    unset($q['r'], $q['m']);

    $body = array();
    if ($method === 'POST' || $method === 'PUT') {
        $len = isset($_SERVER['CONTENT_LENGTH']) ? (int)$_SERVER['CONTENT_LENGTH'] : 0;
        if ($len > 200000) { out(413, array('error' => 'Anfrage zu groß.')); }
        $raw = file_get_contents('php://input');
        if ($raw !== false && $raw !== '') {
            $body = json_decode($raw, true);
            if (!is_array($body)) { out(400, array('error' => 'Ungültiges JSON.')); }
        }
    }

    // Anmelde-Token kommt im Header X-Auth-Token oder Authorization: Bearer ...
    $h = array();
    if (function_exists('getallheaders')) {
        foreach (getallheaders() as $k => $v) {
            $kl = strtolower((string)$k);
            if ($kl === 'x-auth-token' || $kl === 'authorization') { $h[$kl] = (string)$v; }
        }
    }
    $names = array('HTTP_X_AUTH_TOKEN' => 'x-auth-token', 'HTTP_AUTHORIZATION' => 'authorization', 'REDIRECT_HTTP_AUTHORIZATION' => 'authorization');
    foreach ($names as $k => $n) {
        if (!empty($_SERVER[$k]) && !isset($h[$n])) { $h[$n] = (string)$_SERVER[$k]; }
    }

    $res = $E->handle($method, $route, $q, $body, $h, Essen::clientIp($settings));
    try { $E->tick(); } catch (Throwable $e) { error_log('Essensplan tick: ' . $e->getMessage()); }
    out($res[0], $res[1]);
} catch (Throwable $e) {
    error_log('Essensplan: ' . $e->getMessage());
    out(500, array('error' => 'Interner Serverfehler.'));
}
