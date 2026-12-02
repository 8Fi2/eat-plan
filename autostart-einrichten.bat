@echo off
rem Richtet den automatischen Start des Servers beim Hochfahren des Rechners ein (als Administrator ausfuehren).
cd /d "%~dp0"
net session >nul 2>&1
if errorlevel 1 ( echo Bitte als Administrator ausfuehren: Rechtsklick - "Als Administrator ausfuehren". & pause & exit /b 1 )
schtasks /create /tn "Digitaler Essensplan" /tr "\"%~dp0start.bat\"" /sc onstart /ru SYSTEM /rl HIGHEST /f
if errorlevel 1 ( echo Einrichtung fehlgeschlagen. ) else ( echo Fertig: Der Server startet ab jetzt automatisch beim Hochfahren. Zum Entfernen: schtasks /delete /tn "Digitaler Essensplan" /f )
pause
