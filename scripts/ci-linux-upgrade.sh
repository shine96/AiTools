#!/bin/bash
# 在一次性的 Linux 测试机上运行：安装已发布的 Electron 版 deb，再安装新版 deb，检查能否平滑升级；并检查 AppImage 能否启动
# 用法：ci-linux-upgrade.sh <旧版本> <新版本> <deb 架构 amd64|arm64> <AppImage 架构 x86_64|arm64> <输出目录>
set -uo pipefail
old=$1; new=$2; deb=$3; img=$4; out=$5; bad=0
mkdir -p "$out"
check() { if [ "$2" = 0 ]; then echo "OK   $1  ${3:-}"; else echo "FAIL $1  ${3:-}"; bad=$((bad + 1)); fi; }
data="$HOME/.config/AiTools"
pending() { mkdir -p "$data"; echo "{\"from\":\"$old\",\"to\":\"$new\",\"at\":$(date +%s000)}" > "$data/update-pending.json"; }
# 界面加载后会读取并删除 update-pending.json，据此判断界面和后端都正常
launch() {
  pending
  "$@" > "$out/app.log" 2>&1 & local pid=$!
  for _ in $(seq 60); do [ -f "$data/update-pending.json" ] || break; sleep 1; done
  [ ! -f "$data/update-pending.json" ]; local ok=$?
  sleep 3; import -window root "$out/$shot.png" || true
  kill $pid 2>/dev/null; pkill -x aitools 2>/dev/null; sleep 1
  [ $ok = 0 ] || tail -20 "$out/app.log"
  return $ok
}
curl -fsSL -o /tmp/old.deb "https://github.com/shine96/AiTools/releases/download/v$old/AiTools-$old-linux-$deb.deb" && sudo apt-get install -y /tmp/old.deb > "$out/apt-old.log" 2>&1
check "安装 Electron 版 deb" $? "$(dpkg-query -W -f '${Package} ${Version}' aitools)"
[ -f /opt/AiTools/resources/app.asar ]; check "旧版是 Electron" $?
mkdir -p "$data"; echo '{"source":"github","mirror":""}' > "$data/update-settings.json"
sudo apt-get install -y "$PWD/dist/AiTools-$new-linux-$deb.deb" > "$out/apt-new.log" 2>&1
check "升级 deb" $? "$(dpkg-query -W -f '${Package} ${Version} ${Installed-Size}KB' aitools)"
[ ! -e /opt/AiTools/resources/app.asar ]; check "旧文件已删除" $? "$(ls /opt/AiTools | tr '\n' ' ')"
[ ! -e /etc/apparmor.d/aitools ]; check "旧 AppArmor 配置已删除" $?
[ -x "$(readlink -f /usr/bin/aitools)" ]; check "命令 aitools 可用" $?
cat /usr/share/applications/aitools.desktop
shot=deb launch /usr/bin/aitools; check "deb 版界面启动" $?
grep -q github "$data/update-settings.json"; check "设置保留" $?
chmod +x "dist/AiTools-$new-linux-$img.AppImage"
shot=appimage launch env APPIMAGE_EXTRACT_AND_RUN=1 "dist/AiTools-$new-linux-$img.AppImage"; check "AppImage 界面启动" $?
echo; echo "$bad 项失败"; [ $bad = 0 ]
