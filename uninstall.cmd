@echo off
rem Takes Housecall off this PC. Your chats and password stay until you delete their folders.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Remove %*
if errorlevel 1 pause
