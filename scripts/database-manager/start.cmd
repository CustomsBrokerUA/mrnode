@echo off
if "%~1"=="" (
  echo Usage: start.cmd ^<owner-private-config.dpapi^> [--initialize]
  exit /b 2
)
node "%~dp0start.mjs" "%~1" %2 %3
