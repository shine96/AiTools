#!/bin/bash
# deb / rpm / pacman 安装后运行（Rust 版不需要 Electron 的沙盒和 AppArmor 配置）
if type update-alternatives >/dev/null 2>&1; then
    if [ -L '/usr/bin/aitools' ] && [ -e '/usr/bin/aitools' ] && [ "$(readlink '/usr/bin/aitools')" != '/etc/alternatives/aitools' ]; then
        rm -f '/usr/bin/aitools'
    fi
    update-alternatives --install '/usr/bin/aitools' 'aitools' '/opt/AiTools/aitools' 100 || ln -sf '/opt/AiTools/aitools' '/usr/bin/aitools'
else
    ln -sf '/opt/AiTools/aitools' '/usr/bin/aitools'
fi
# 从 Electron 版升级上来时，删除旧版安装的 AppArmor 配置
if [ -f /etc/apparmor.d/aitools ]; then
    if hash apparmor_parser 2>/dev/null; then apparmor_parser --remove /etc/apparmor.d/aitools >/dev/null 2>&1 || true; fi
    rm -f /etc/apparmor.d/aitools
fi
if hash update-desktop-database 2>/dev/null; then update-desktop-database /usr/share/applications || true; fi
exit 0
