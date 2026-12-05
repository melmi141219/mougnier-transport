@echo off
rem MOUGNIER TRANSPORT - reserve C:\MT aux administrateurs, a SYSTEM et a ce compte. Windows demande l'autorisation : repondre Oui.
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','%~dp0proteger-dossier.ps1'"
