@echo off
rem Double-click to start DeskDeck on Windows. Needs Node.js 24+ for Windows.
title DeskDeck
node "%~dp0agent\main.ts" %*
if errorlevel 1 pause
