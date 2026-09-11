@echo off
cd /d "%~dp0"
if not exist "node_modules\word-extractor" (
  echo 首次运行：正在安装 Word/PDF 解析依赖，请稍候...
  call npm install --no-audit --no-fund
)
start "" http://localhost:8787
node server.js
pause
