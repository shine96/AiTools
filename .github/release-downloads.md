## 下载

| 系统 | 安装版 | 免安装版 |
|---|---|---|
| Windows 64 位（Intel / AMD） | `AiTools-*-win-x64-setup.exe` | `AiTools-*-win-x64-portable.exe` |
| Windows 32 位（x86） | `AiTools-*-win-ia32-setup.exe` | `AiTools-*-win-ia32-portable.exe` |
| Windows ARM64（骁龙等） | `AiTools-*-win-arm64-setup.exe` | `AiTools-*-win-arm64-portable.exe` |
| macOS Apple 芯片（M1/M2/M3/M4…） | `AiTools-*-mac-arm64.dmg` | `AiTools-*-mac-arm64.zip` |
| macOS Intel 芯片 | `AiTools-*-mac-x64.dmg` | `AiTools-*-mac-x64.zip` |
| Linux x64 | `AiTools-*-linux-amd64.deb`（Debian / Ubuntu）<br>`AiTools-*-linux-x86_64.rpm`（Fedora / openSUSE）<br>`AiTools-*-linux-x86_64.pacman`（Arch） | `AiTools-*-linux-x86_64.AppImage` |
| Linux ARM64 | `AiTools-*-linux-arm64.deb`（Debian / Ubuntu）<br>`AiTools-*-linux-aarch64.rpm`（Fedora / openSUSE） | `AiTools-*-linux-arm64.AppImage` |

名称里带 `quick` 的文件由应用内的快速更新使用，不需要手动下载。

## 首次打开提示

安装包没有经过付费证书签名：
- **Windows**：如果出现「Windows 已保护你的电脑」，点「更多信息」→「仍要运行」。如果提示「目前无法访问 SmartScreen」，在弹窗里点「运行」，或右键安装包 →「属性」→ 勾选「解除锁定」后再运行。
- **macOS**：把应用拖进「应用程序」后，如果提示「已损坏」或「无法验证开发者」，在终端运行：
  `xattr -cr "/Applications/AiTools.app"`
  然后再打开；也可以在「系统设置 → 隐私与安全性」里点「仍要打开」。
- **Linux**：deb 包用 `sudo apt install ./AiTools-*.deb` 安装；rpm 包用 `sudo dnf install ./AiTools-*.rpm`（openSUSE 用 `sudo zypper install --allow-unsigned-rpm`）；pacman 包用 `sudo pacman -U ./AiTools-*.pacman`；AppImage 先 `chmod +x` 再运行，打不开时改用 deb 包。需要 Ubuntu 22.04、Debian 12 或同等的较新系统；较旧的系统请使用 [v1.13.1](https://github.com/shine96/AiTools/releases/tag/v1.13.1)，不要更新。
- **Windows 界面组件**：界面需要微软的 WebView2（Windows 11 自带）。没有安装时，AiTools 会询问后自动下载安装。
