<?php
/*
 * EINSTELLUNGEN - Digitaler Essensplan (Hetzner Webhosting)
 * Diese Datei per FTP/SFTP oder im Dateimanager mit einem Texteditor bearbeiten und wieder hochladen.
 * Achtung: Anführungszeichen ' und das Komma am Zeilenende nicht löschen. Nach Änderungen wirkt alles sofort.
 */
return array(

    /* ---- Pflicht: bitte anpassen ---- */
    'organization' => 'CJD',
    // Echte Adresse der Seite, so wie Teilnehmer sie aufrufen (mit https://, ohne "index.html"). Sie steckt in den QR-Codes.
    // Liegt die Seite in einem Unterordner, den Ordner anhängen, z. B. 'https://www.beispiel.de/essen'
    'publicUrl' => '',
    // Ausbildungsabteilungen (die folgenden fünf sind Platzhalter!)
    'departments' => array('Elektrotechnik', 'Metalltechnik', 'Hauswirtschaft', 'Kaufmännisch', 'Sonstige'),

    /* ---- Meldeschluss ---- */
    // weekday: 1 = Montag ... 7 = Sonntag; lock = true sperrt Meldungen nach Fristende
    'registration' => array('weekday' => 5, 'time' => '12:00', 'lock' => true),

    /* ---- Anzeige ---- */
    'appName' => 'Digitaler Essensplan',
    'locations' => array('Kley', 'Oespel'),
    // Pro Standort gesperrte Gerichtsnummern (1 = Gericht 1 / Normal, 2 = Gericht 2 / Vegetarisch)
    'blockedDishesByLocation' => array('Kley' => array(2)),
    'menuNames' => array('Normal', 'Vegetarisch'),         // Gericht 1 / Gericht 2
    'meatDays' => array('Montag', 'Donnerstag'),           // Tage, an denen Gericht 1 als "Fleisch" markiert wird

    /* ---- Optional ---- */
    // Sollzahl je Abteilung für die Meldequote, z. B. array('Elektrotechnik' => 40). Leer = registrierte Konten + offene Codes.
    'departmentTargets' => array(),
    'minPasswordLength' => 8,
    'meldungRetentionWeeks' => 8,   // Einzelmeldungen nach so vielen Wochen löschen (anonymes Archiv bleibt)
    'backupKeepDays' => 14,
    'logRetentionDays' => 14,
    'liveRefreshSeconds' => 20,
    'trustProxy' => false,          // nur true, wenn ein Proxy/CDN vor der Seite steht

    /* ---- Wartung ---- */
    // Notfall: Küchen-Passwort vergessen? Hier ein neues Passwort (mind. 8 Zeichen) eintragen, Seite einmal aufrufen,
    // danach den Wert wieder auf '' setzen. Es wird für den Zugang "kueche" gesetzt (und der Zugang bei Bedarf angelegt).
    'kuechenPasswortNeusetzen' => '',
    // Schlüssel für den Selbsttest (selbsttest.php?key=...). Leer = Selbsttest ist abgeschaltet. Nach dem Test wieder leeren.
    'selbsttestKey' => '',
    // Schlüssel für cron.php per URL (optional). Leer = nur per Kommandozeile (PHP-CLI) aufrufbar.
    'cronKey' => '',
    // Eigener Speicherort für die Daten (optional). Leer = automatisch außerhalb des Webroots (empfohlen).
    'dataDir' => '',

    /* ---- Erst-Einrichtung (nur beim allerersten Aufruf verwendet) ---- */
    // Küchen-Zugang "kueche" mit dem bisherigen Passwort. Danach in der Oberfläche unter "Zugänge" weitere Konten anlegen.
    'startKueche' => array(
        'username' => 'kueche',
        'passwordHash' => 'pbkdf2-sha256$600000$EwD+RhoyBSd+eia3ZKf96w==$Y5N22jU0Rx1oB9zlU/tue4K9Q9jmUyBUAIMLuHI9ao8=',
    ),
);
