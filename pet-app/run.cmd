@echo off
setlocal
cd /d "%~dp0"
if not exist "dist\Pet.exe" (
    echo [dsh-standalone-pet] dist\Pet.exe not found.
    echo Run: powershell -ExecutionPolicy Bypass -File build.ps1
    exit /b 1
)
start "" "dist\Pet.exe" %*
exit /b 0
