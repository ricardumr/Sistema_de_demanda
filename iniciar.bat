@echo off
rem Inicia o sistema de demandas e abre o navegador.
rem Deixe esta janela aberta enquanto estiverem usando o sistema.
chcp 65001 >nul
cd /d "%~dp0"
title Demandas - servidor
where node >nul 2>nul
if errorlevel 1 (
  echo O Node.js nao esta instalado. Baixe a versao LTS em https://nodejs.org e rode este arquivo de novo.
  pause
  exit /b 1
)
node --disable-warning=ExperimentalWarning server.js --abrir
pause
