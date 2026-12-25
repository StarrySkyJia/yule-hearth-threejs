@echo off
chcp 65001 >nul
title Yule Hearth - Three.js
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 未检测到 Node.js。请先安装 Node.js 18 或更新版本，然后重新双击本文件。
  echo 也可以把 threejs 文件夹交给任意静态网页服务器托管。
  pause
  exit /b 1
)
echo 正在点亮极光雪夜，浏览器将自动打开...
node "%~dp0serve.mjs" 8788
if errorlevel 1 pause
