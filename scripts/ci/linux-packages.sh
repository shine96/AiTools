#!/bin/bash
# 在各发行版的容器里检查软件包：安装 → 启动界面 → 覆盖安装 → 卸载
# 用法：linux-packages.sh <版本> <amd64|arm64>          在主机上运行，同时启动各个容器
#       linux-packages.sh inside <deb|rpm|zypper|pacman> <文件>   在容器里运行
set -uo pipefail
if [ "$1" != inside ]; then
  ver=$1; r=x86_64; [ "$2" = arm64 ] && r=aarch64
  list="fedora:latest|rpm|linux-$r.rpm opensuse/tumbleweed:latest|zypper|linux-$r.rpm debian:12|deb|linux-$2.deb"
  [ "$2" = amd64 ] && list="$list archlinux:latest|pacman|linux-x86_64.pacman"
  tmp=$(mktemp -d); n=0
  for x in $list; do
    IFS='|' read -r image kind file <<< "$x"; n=$((n + 1))
    ( timeout 900 docker run --rm -v "$PWD:/w:ro" "$image" bash /w/scripts/ci/linux-packages.sh inside "$kind" "/w/dist/AiTools-$ver-$file" > "$tmp/$n" 2>&1; echo $? > "$tmp/$n.rc"; echo "$image" > "$tmp/$n.name" ) &
  done
  wait; bad=0
  for i in $(seq $n); do
    echo "== $(cat "$tmp/$i.name")"
    if [ "$(cat "$tmp/$i.rc")" = 0 ]; then grep -E '^(OK|FAIL)' "$tmp/$i"; else bad=$((bad + 1)); tail -45 "$tmp/$i"; fi
  done
  echo "$bad 个系统失败"; [ $bad = 0 ]; exit
fi
kind=$2; f=$3; bad=0
check() { if [ "$2" = 0 ]; then echo "OK   $1  ${3:-}"; else echo "FAIL $1  ${3:-}"; bad=$((bad + 1)); fi; }
case $kind in
  deb) export DEBIAN_FRONTEND=noninteractive; apt-get update -q && apt-get install -yq xvfb dbus "$f"; rc=$?
       again() { apt-get install -yq --reinstall "$f"; }; remove() { apt-get purge -yq aitools; } ;;
  rpm) dnf install -y xorg-x11-server-Xvfb dbus-daemon "$f"; rc=$?
       again() { rpm -U --replacepkgs --force "$f"; }; remove() { dnf remove -y aitools; } ;;
  zypper) zypper -n --no-gpg-checks install --allow-unsigned-rpm xorg-x11-server-Xvfb dbus-1 "$f"; rc=$?
       again() { rpm -U --replacepkgs --force "$f"; }; remove() { zypper -n remove aitools; } ;;
  pacman) box=; pacman --help -S 2>/dev/null | grep -q -- '--disable-sandbox ' && box=--disable-sandbox
       pacman -Syu --noconfirm $box xorg-server-xvfb dbus && pacman -U --noconfirm $box "$f"; rc=$?
       again() { pacman -U --noconfirm $box "$f"; }; remove() { pacman -Rns --noconfirm $box aitools; } ;;
esac
check "安装" $rc
[ -x "$(readlink -f /usr/bin/aitools)" ]; check "命令 aitools 可用" $?
[ -f /usr/share/applications/aitools.desktop ]; check "应用菜单" $?
miss=$(ldd /opt/AiTools/aitools | grep 'not found'); [ -z "$miss" ]; check "依赖齐全" $? "$miss"
Xvfb :9 -screen 0 1280x860x24 >/dev/null 2>&1 & export DISPLAY=:9 HOME=/root; sleep 2
d=$HOME/.config/AiTools; mkdir -p "$d"
echo "{\"from\":\"1.0.0\",\"to\":\"1.0.1\",\"at\":$(date +%s000)}" > "$d/update-pending.json"
run=; command -v dbus-run-session >/dev/null && run=dbus-run-session
$run aitools > /tmp/app.log 2>&1 & pid=$!
for _ in $(seq 60); do [ -f "$d/update-pending.json" ] || break; sleep 1; done
[ ! -f "$d/update-pending.json" ]; rc=$?; check "界面启动" $rc; [ $rc = 0 ] || tail -20 /tmp/app.log
kill $pid 2>/dev/null
again > /tmp/again.log 2>&1; [ -x "$(readlink -f /usr/bin/aitools)" ]; check "覆盖安装后命令仍可用" $? "$(tail -2 /tmp/again.log | tr '\n' ' ')"
remove > /tmp/remove.log 2>&1; [ ! -e /opt/AiTools/aitools ] && [ ! -L /usr/bin/aitools ]; check "卸载干净" $? "$(ls -l /usr/bin/aitools 2>/dev/null)"
[ $bad = 0 ]
