#!/bin/bash
# deb / rpm / pacman 卸载后运行。升级时也会调用（deb 传 upgrade，rpm 传剩余的份数 1），这时要保留命令 aitools
case "${1:-}" in upgrade|failed-upgrade|abort-*|1) exit 0 ;; esac
if type update-alternatives >/dev/null 2>&1; then update-alternatives --remove 'aitools' '/opt/AiTools/aitools' >/dev/null 2>&1 || true; fi
if [ -L /usr/bin/aitools ] && [ ! -e /usr/bin/aitools ]; then rm -f /usr/bin/aitools; fi
if hash update-desktop-database 2>/dev/null; then update-desktop-database /usr/share/applications >/dev/null 2>&1 || true; fi
exit 0
