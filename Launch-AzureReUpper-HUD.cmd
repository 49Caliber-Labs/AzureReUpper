@echo off
start "" powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0Launch-AzureReUpper-HUD.ps1" -InstallDesktopShortcut
