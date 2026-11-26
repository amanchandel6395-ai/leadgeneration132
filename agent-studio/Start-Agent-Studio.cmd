@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 24 LTS from https://nodejs.org/ and run this file again.
  pause
  exit /b 1
)
node -e "process.exit(Number(process.versions.node.split('.')[0]) < 24 ? 1 : 0)"
if errorlevel 1 (
  echo Update to Node.js 24 LTS from https://nodejs.org/ and run this file again.
  pause
  exit /b 1
)
call npm ci --no-audit --no-fund
if errorlevel 1 goto failed
if not defined CHROMIUM_PATH (
  call npx --no-install playwright install chromium
  if errorlevel 1 goto failed
)
set "AGENT_STUDIO_HOST=127.0.0.1"
set "PORT=8787"
echo Keep this window open. Open http://127.0.0.1:8787/ after the server starts.
call npm start
if errorlevel 1 goto failed
exit /b 0
:failed
echo Agent Studio could not start. See the error above.
pause
exit /b 1
