@echo off
chcp 65001 >nul
title Darkroom-Helfer
cd /d "%~dp0"
fc /b requirements.txt python\fertig.txt >nul 2>&1
if not errorlevel 1 goto start
echo.
echo   Darkroom-Helfer: erste Einrichtung
echo.
echo   Einmalig werden die Rechenbibliotheken von NVIDIA geladen (rund 2 GB).
echo   Je nach Internetverbindung dauert das einige Minuten. Bitte warten ...
echo.
python\python.exe -I -m pip install --disable-pip-version-check --no-warn-script-location --no-cache-dir -r requirements.txt
if errorlevel 1 goto fehler
copy /y requirements.txt python\fertig.txt >nul
:start
start "" python\pythonw.exe -I helper.py %*
exit /b 0
:fehler
echo.
echo   Das hat nicht geklappt. Bitte die Internetverbindung und den freien Speicherplatz
echo   (etwa 5 GB) pruefen und die Datei noch einmal starten.
echo.
pause
exit /b 1
