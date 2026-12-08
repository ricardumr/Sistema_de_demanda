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
set FALTA=
if not exist node_modules\@libsql\client set FALTA=1
if not exist node_modules\nodemailer set FALTA=1
if not exist node_modules\web-push set FALTA=1
if defined FALTA (
  echo Instalando o que o sistema precisa...
  call npm install --omit=dev
  if errorlevel 1 (
    echo Nao foi possivel instalar. Verifique a internet e rode este arquivo de novo.
    pause
    exit /b 1
  )
)
rem Configuracoes opcionais (ex.: envio de email) ficam no arquivo .env desta pasta
if exist .env (
  node --env-file=.env server.js --abrir
) else (
  node server.js --abrir
)
pause
