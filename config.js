/* Konfiguration Digitaler Essensplan - wird vom Server automatisch geschrieben (nicht öffentlich erreichbar) */
window.APP_CONFIG = {
  "revision": 1,
  "settings": {
    "appName": "Digitaler Essensplan",
    "organization": "CJD",
    "weekdays": ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag"],
    "minPasswordLength": 8,
    "logRetentionDays": 14,
    "liveRefreshSeconds": 20,
    "kdf": { "algorithm": "PBKDF2-SHA-256", "iterations": 600000, "saltBytes": 16 },
    "locations": ["Kley", "Oespel"],
    "departments": ["Elektrotechnik", "Metalltechnik", "Hauswirtschaft", "Kaufmännisch", "Sonstige"],
    "meatDays": ["Montag", "Donnerstag"],
    "menuNames": ["Normal", "Vegetarisch"],
    "timezone": "Europe/Berlin",
    "registration": { "weekday": 5, "time": "12:00", "lock": true },
    "meldungRetentionWeeks": 8,
    "backupKeepDays": 14,
    "departmentTargets": {},
    "trustProxy": false,
    "publicUrl": null
  },
  "kitchenAccounts": [
    {
      "username": "kueche",
      "passwordHash": "pbkdf2-sha256$600000$EwD+RhoyBSd+eia3ZKf96w==$Y5N22jU0Rx1oB9zlU/tue4K9Q9jmUyBUAIMLuHI9ao8=",
      "createdAt": "2026-09-29T13:19:21.000Z"
    }
  ],
  "trainerAccounts": [],
  "plans": []
};
