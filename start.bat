@echo off
rem Digitaler Essensplan - startet den Server und startet ihn nach einem Absturz automatisch neu.
cd /d "%~dp0"
title Digitaler Essensplan - Server
:loop
node server.js
echo.
echo Server wurde beendet (%date% %time%). Neustart in 5 Sekunden - zum Abbrechen Strg+C druecken.
timeout /t 5 /nobreak >nul
goto loop
