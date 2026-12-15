@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Bot arenda stolov
node --no-warnings --env-file=.env src/bot.js
pause
