// 编译 Rust 版并打包
// 用法：node scripts/rust-dist.js <win|mac|linux> <x64|ia32|arm64|universal> [目标格式…]（universal 只用于 mac）
//
// 安装包仍由 electron-builder 生成（--prepackaged：只打包，不放入 Electron），这样应用 ID、安装位置、
// 安装参数、文件名都和 Electron 版相同，旧版本可以在应用内直接升级上来。
// Linux 的 AppImage 要带上 WebKitGTK，由 Tauri 的打包工具生成，再改成同样的文件名。
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const pkg = require('../package.json');
const [platform, arch, ...only] = process.argv.slice(2);
const TRIPLE = {
  win: { x64: 'x86_64-pc-windows-msvc', ia32: 'i686-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' },
  mac: { x64: 'x86_64-apple-darwin', arm64: 'aarch64-apple-darwin', universal: 'universal' },
  linux: { x64: 'x86_64-unknown-linux-gnu', arm64: 'aarch64-unknown-linux-gnu' },
}[platform]?.[arch];
if (!TRIPLE) { console.error('用法：node scripts/rust-dist.js <win|mac|linux> <x64|ia32|arm64> [目标格式…]'); process.exit(1); }
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...opts });
const targets = only.length ? only : { win: ['nsis', 'portable'], mac: ['dmg', 'zip'], linux: ['AppImage', 'deb'] }[platform];
const stage = path.join(ROOT, 'dist', `rust-${platform}-${arch}`);
const bin = path.join(ROOT, 'src-tauri', 'target', TRIPLE, 'release', platform === 'win' ? 'aitools.exe' : 'aitools');

(async () => {
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  let packed = stage;
  if (platform === 'mac') {
    run('bash', ['scripts/rust-mac-app.sh', arch, stage]);
    packed = path.join(stage, 'AiTools.app');
  } else {
    // AITOOLS_SKIP_BUILD：只测试打包时使用已编译好的程序
    if (!process.env.AITOOLS_SKIP_BUILD) run('cargo', ['build', '--release', '--bin', 'aitools', '--features', 'tauri/custom-protocol', '--target', TRIPLE], { cwd: path.join(ROOT, 'src-tauri') });
    fs.copyFileSync(bin, path.join(stage, platform === 'win' ? 'AiTools.exe' : 'aitools'));
    if (platform === 'linux') {
      fs.chmodSync(path.join(stage, 'aitools'), 0o755);
      fs.mkdirSync(path.join(stage, 'resources')); // 打包 deb 时会往这里写文件
    }
  }
  const eb = targets.filter((t) => t !== 'AppImage');
  if (eb.length) {
    const { build, Platform, Arch } = require('electron-builder');
    const P = { win: Platform.WINDOWS, mac: Platform.MAC, linux: Platform.LINUX }[platform];
    const config = { ...pkg.build, publish: null };
    // 不放入 elevate.exe：只有 electron-updater 会用到，而且便携版没有关闭它的选项
    require('app-builder-lib/out/targets/nsis/nsisUtil').CopyElevateHelper.prototype.addToArchive = async () => {};
    if (platform === 'linux') {
      config.deb = { ...config.deb, depends: ['libwebkit2gtk-4.1-0', 'libgtk-3-0 | libgtk-3-0t64', 'libayatana-appindicator3-1'], afterInstall: 'build/linux-after-install.sh' };
    }
    await build({ targets: P.createTarget(eb, Arch[arch]), prepackaged: packed, config, publish: 'never' });
  }
  if (targets.includes('AppImage')) {
    run('npx', ['--yes', '@tauri-apps/cli@2', 'build', '--bundles', 'appimage', '--target', TRIPLE], { env: { ...process.env, NO_STRIP: 'true', APPIMAGE_EXTRACT_AND_RUN: '1' } });
    const dir = path.join(ROOT, 'src-tauri', 'target', TRIPLE, 'release', 'bundle', 'appimage');
    const f = fs.readdirSync(dir).find((n) => n.endsWith('.AppImage'));
    fs.copyFileSync(path.join(dir, f), path.join(ROOT, 'dist', `AiTools-${pkg.version}-linux-${arch === 'x64' ? 'x86_64' : 'arm64'}.AppImage`));
  }
  fs.rmSync(stage, { recursive: true, force: true });
  for (const n of fs.readdirSync(path.join(ROOT, 'dist'))) if (n.startsWith(`AiTools-${pkg.version}-${platform}-`)) console.log('  ' + n, (fs.statSync(path.join(ROOT, 'dist', n)).size / 1048576).toFixed(1) + ' MB');
})().catch((e) => { console.error(e); process.exit(1); });
