@echo off
cd /d "%~dp0"
echo ========================================
echo  Apex Browser - Install and Build
echo ========================================
echo.
echo Step 1: npm install ho raha hai, 2-3 minute rukiye...
call npm install
echo.
echo Step 2: Windows exe ban raha hai, 5-10 minute rukiye...
call npm run build:win
echo.
echo ========================================
echo  Ho gaya! dist folder me exe milega.
echo  Apex Browser-1.3.0-setup-x64.exe
echo ========================================
pause
