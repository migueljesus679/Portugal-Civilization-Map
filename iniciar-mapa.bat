@echo off
rem Abre o mapa com o servidor local (Windows). Deixa esta janela aberta enquanto usas o mapa.
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  py tools\servidor.py
  goto fim
)
python --version >nul 2>nul
if %errorlevel%==0 (
  python tools\servidor.py
  goto fim
)
echo.
echo  Nao encontrei o Python 3 neste computador.
echo  Instala-o em https://www.python.org/downloads/ (marca "Add python.exe to PATH")
echo  e volta a fazer duplo clique neste ficheiro.
echo.
:fim
pause
