@echo off
title Claude Bridge Setup
cd /d "%~dp0"
echo.
echo  Claude Bridge — one-click setup
echo  ================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup_windows.ps1" %*
echo.
if errorlevel 1 (
  echo Setup finished with errors. See messages above.
) else (
  echo Setup finished.
)
echo.
pause
