@echo off
rem The command line of MattCut from the project folder, for PowerShell and cmd. The words after -- are never read as switches.
setlocal EnableExtensions DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE="
set "MATTCUT_LINE="
set "electron=%~dp0..\node_modules\electron\dist\electron.exe"
set "own=%ComSpec% /c ""%~0""
setlocal EnableDelayedExpansion
rem PowerShell starts this file through a cmd of its own, which reads &, ^, %% and line breaks in the words as its own signs.
rem So the program gets the whole line and takes the words from there.
set "line=!CMDCMDLINE!"
for /f "delims=" %%P in ("!own!") do if not "!line:%%P=!"=="!line!" set "MATTCUT_LINE=!line:%%P=!"
if defined MATTCUT_LINE (
  "!electron!" "%~dp0.." --log-level=3 --cli --
  rem Ends that cmd too, so that it does not run what follows an & in the words.
  exit !errorlevel!
)
endlocal
"%electron%" "%~dp0.." --log-level=3 --cli -- %*
exit /b %errorlevel%
