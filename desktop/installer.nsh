# This can go once electron-builder has its own repair of the fault in StdUtils 1.14:
# https://github.com/electron-userland/electron-builder/issues/10721

# StdUtils 1.16, from scripts/stdutils.cjs. makensis takes the plug-in from the folder that is added last.
!macro customHeader
  !addplugindir /x86-unicode "${PROJECT_DIR}\out\stdutils"
!macroend
