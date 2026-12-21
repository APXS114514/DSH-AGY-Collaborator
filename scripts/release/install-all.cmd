@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo [agy-dsh-collab] Node.js ^>= 18 is required: https://nodejs.org & pause & exit /b 1)
node "%~dp0install.mjs" --all %*
echo.
pause
