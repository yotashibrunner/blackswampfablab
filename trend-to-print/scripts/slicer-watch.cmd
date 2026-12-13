@echo off
REM Run on the always-on PC: watches your Bambu export folder and pushes print time/grams into the database.
REM Edit the folder path, then double-click (or add to Task Scheduler "At log on").
cd /d %~dp0..
node --env-file=.env src/cli.js slicer:watch "%USERPROFILE%\Documents\FabLab\sliced"
