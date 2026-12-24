@echo off
title IronQuest
cd /d "%~dp0"
python tools\serve.py --open
if errorlevel 1 pause
