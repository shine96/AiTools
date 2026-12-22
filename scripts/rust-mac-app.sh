#!/bin/bash
# 把 Rust 程序打包成 AiTools.app（ad-hoc 签名）
# 用法：scripts/rust-mac-app.sh <x64|arm64|universal> <输出目录>
# 应用名、应用 ID 与 Electron 版相同，旧版可以直接升级上来
set -euo pipefail
cd "$(dirname "$0")/.."
arch=$1; out=$2
case $arch in x64) targets=x86_64-apple-darwin ;; arm64) targets=aarch64-apple-darwin ;; universal) targets='x86_64-apple-darwin aarch64-apple-darwin' ;; *) echo "未知架构 ${arch}"; exit 1 ;; esac
version=$(node -p "require('./package.json').version")
export MACOSX_DEPLOYMENT_TARGET=11.0
bins=()
for target in $targets; do
  (cd src-tauri && cargo build --release --bin aitools --features tauri/custom-protocol --target "$target")
  bins+=("src-tauri/target/$target/release/aitools")
done
app="$out/AiTools.app"
rm -rf "$app"; mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
lipo -create "${bins[@]}" -output "$app/Contents/MacOS/AiTools"
set=$(mktemp -d)/icon.iconset; mkdir -p "$set"
for n in 16 32 128 256 512; do
  sips -z $n $n build/icon.png --out "$set/icon_${n}x${n}.png" >/dev/null
  sips -z $((n*2)) $((n*2)) build/icon.png --out "$set/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns "$set" -o "$app/Contents/Resources/icon.icns"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleDisplayName</key><string>AiTools</string>
<key>CFBundleName</key><string>AiTools</string>
<key>CFBundleExecutable</key><string>AiTools</string>
<key>CFBundleIdentifier</key><string>com.local.aicleaner</string>
<key>CFBundleIconFile</key><string>icon.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
<key>LSMinimumSystemVersion</key><string>11.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSLocalNetworkUsageDescription</key><string>AiTools scans your local network to find and add network printers.</string>
<key>NSBonjourServices</key><array><string>_ipp._tcp</string><string>_ipps._tcp</string><string>_pdl-datastream._tcp</string><string>_printer._tcp</string></array>
</dict></plist>
PLIST
printf 'APPL????' > "$app/Contents/PkgInfo"
codesign --force --deep --sign - "$app"
echo "已生成 ${app}（v${version}，$(du -sh "$app" | cut -f1)）"
