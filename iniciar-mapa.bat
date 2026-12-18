@echo off
rem Abre o mapa com o servidor local (Windows). Precisa do Python 3: https://www.python.org/downloads/
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  py tools\servidor.py
) else (
  python tools\servidor.py
)
pause