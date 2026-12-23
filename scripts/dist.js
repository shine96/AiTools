// 编译并打包
// 用法：node scripts/dist.js <win|mac|linux> <x64|ia32|arm64|universal> [目标格式…]（universal 只用于 mac）
//
// 安装包仍由 electron-builder 生成（--prepackaged：只打包，不会放入 Electron；package.json 里的 electronVersion
// 只是它要求填写的字段）。应用 ID、安装位置、安装参数和文件名不能改，否则旧版本（v1.13.1 及以前是 Electron 版）无法在应用内升级。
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
if (!TRIPLE) { console.error('用法：node scripts/dist.js <win|mac|linux> <x64|ia32|arm64> [目标格式…]'); process.exit(1); }
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...opts });
const targets = only.length ? only : { win: ['nsis', 'portable'], mac: ['dmg', 'zip'], linux: ['AppImage', 'deb', 'rpm', ...(arch === 'x64' ? ['pacman'] : [])] }[platform];
const stage = path.join(ROOT, 'dist', `rust-${platform}-${arch}`);
const bin = path.join(ROOT, 'src-tauri', 'target', TRIPLE, 'release', platform === 'win' ? 'aitools.exe' : 'aitools');

(async () => {
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  let packed = stage;
  if (platform === 'mac') {
    run('bash', ['scripts/mac-app.sh', arch, stage]);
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
  // 快速更新包（macOS 的 zip 已经很小，不需要）；签名在发布时进行，见 quick.js
  if (platform !== 'mac' && !only.length) require('./quick').pack(bin, path.join(ROOT, 'dist'), pkg.version, `${platform}-${arch}`);
  const eb = targets.filter((t) => t !== 'AppImage');
  if (eb.length) {
    const { build, Platform, Arch } = require('electron-builder');
    const P = { win: Platform.WINDOWS, mac: Platform.MAC, linux: Platform.LINUX }[platform];
    const config = { ...pkg.build, publish: null };
    // 不放入 elevate.exe：只有 electron-updater 会用到，而且便携版没有关闭它的选项
    require('app-builder-lib/out/targets/nsis/nsisUtil').CopyElevateHelper.prototype.addToArchive = async () => {};
    if (platform === 'linux') {
      const scripts = { afterInstall: 'packaging/linux-after-install.sh', afterRemove: 'packaging/linux-after-remove.sh' };
      const cpu = arch === 'x64' ? 'x86_64' : 'aarch64';
      config.deb = { ...config.deb, ...scripts, depends: ['libwebkit2gtk-4.1-0', 'libgtk-3-0 | libgtk-3-0t64', 'libayatana-appindicator3-1'] };
      // rpm：Fedora 和 openSUSE 的软件包名称不同，所以按库文件声明依赖
      config.rpm = { ...scripts, depends: ['libwebkit2gtk-4.1.so.0', 'libgtk-3.so.0', 'libayatana-appindicator3.so.1'].map((l) => l + '()(64bit)'), artifactName: `AiTools-\${version}-linux-${cpu}.\${ext}` };
      config.pacman = { ...scripts, depends: ['webkit2gtk-4.1', 'gtk3', 'libayatana-appindicator'], artifactName: `AiTools-\${version}-linux-${cpu}.\${ext}` };
    }
    await build({ targets: P.createTarget(eb, Arch[arch]), prepackaged: packed, config, publish: 'never' });
  }
  if (targets.includes('AppImage')) {
    const dir = path.join(ROOT, 'src-tauri', 'target', TRIPLE, 'release', 'bundle', 'appimage');
    fs.rmSync(dir, { recursive: true, force: true }); // 缓存里可能有旧版本的文件
    // bundle 只打包，直接使用上面编译好的程序（build 会再编译一遍）
    run('npx', ['--yes', '@tauri-apps/cli@2', 'bundle', '--bundles', 'appimage', '--target', TRIPLE], { env: { ...process.env, NO_STRIP: 'true', APPIMAGE_EXTRACT_AND_RUN: '1' } });
    const f = fs.readdirSync(dir).find((n) => n.endsWith('.AppImage'));
    fs.copyFileSync(path.join(dir, f), path.join(ROOT, 'dist', `AiTools-${pkg.version}-linux-${arch === 'x64' ? 'x86_64' : 'arm64'}.AppImage`));
  }
  fs.rmSync(stage, { recursive: true, force: true });
  for (const n of fs.readdirSync(path.join(ROOT, 'dist'))) if (n.startsWith(`AiTools-${pkg.version}-`)) console.log('  ' + n, (fs.statSync(path.join(ROOT, 'dist', n)).size / 1048576).toFixed(1) + ' MB');
})().catch((e) => { console.error(e); process.exit(1); });
