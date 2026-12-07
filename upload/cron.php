<?php
/* Optional: Zeitgesteuerter Aufruf (Cronjob im Hetzner-Verwaltungsbereich) für Wochenarchiv, Backup und Aufräumen.
 * Ohne Cronjob läuft dieselbe Arbeit automatisch bei der ersten Anfrage nach Fristende - der Cronjob macht es nur zuverlässiger.
 * Aufruf per PHP-CLI:  php cron.php      oder per URL:  https://IHRE-DOMAIN/cron.php?key=IHR_CRONKEY  (cronKey in settings.php) */
define('ESSEN', 1);
require __DIR__ . '/lib/Essen.php';
$settings = require __DIR__ . '/settings.php';
if (php_sapi_name() !== 'cli') {
    $key = isset($settings['cronKey']) ? (string)$settings['cronKey'] : '';
    if ($key === '' || !isset($_GET['key']) || !hash_equals($key, (string)$_GET['key'])) { http_response_code(403); echo 'Forbidden'; exit; }
}
try {
    $E = new Essen($settings, Essen::dataDir($settings));
    $E->tick(true);
    echo "OK\n";
} catch (Throwable $e) {
    http_response_code(500);
    error_log('Essensplan cron: ' . $e->getMessage());
    echo "Fehler\n";
}
