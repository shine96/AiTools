<div align="center">

<img src="build/icon.png" width="112" alt="AiTools 图标" />

# AiTools

**清理 AI 编程工具留下的垃圾文件，一键卸载软件。**

macOS · Windows · Linux

[English](README.md) · **简体中文** · [日本語](README.ja.md)

[![Release](https://img.shields.io/github/v/release/shine96/AiTools?label=下载)](https://github.com/shine96/AiTools/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

## 为什么需要它

Claude Code、Codex、Cursor、Windsurf、Trae、Cline 这类 AI Agent 和 AI IDE 会往磁盘里写很多东西：会话记录、Shell 快照、日志、Chromium 缓存、虚拟机镜像、MCP 下载的浏览器、npx/uv 包缓存等等。这些文件都不会自动清理，用上几个月就可能堆到几十 GB。

AiTools 会找出这些文件，说明每一项是什么，由你决定删哪些。它还带一个软件管理器：列出本机所有已安装的软件，可以一键卸载选中的软件，连残留文件一起清掉。

## 功能

### AI 垃圾清理

- **知道 AI 工具把数据放在哪。** 内置了这些工具的规则：Claude Code、Claude Desktop、Codex CLI、Gemini CLI、Qwen Code、Cursor、Windsurf、Trae、Kiro、Qoder、VS Code、Cline、Roo Code、Kilo Code，以及 MCP Server 用到的各类缓存。也支持国内的 Agent：WorkBuddy、ZCode、DeepSeek Harness、CodeBuddy（IDE 和 CodeBuddy Code 命令行）、Qoder CN 和 Qoder CLI、通义灵码（Lingma）、心流 iFlow CLI 和 Trae CN。
- **按风险分两级。**
  - **安全**：缓存和日志，删掉后工具会自己重建，默认勾选。
  - **谨慎**：会话记录、虚拟机镜像、大体积下载物，永远不会默认勾选。
- **保留最近 N 天。** 最近的会话和日志会跳过，不会误删工具正在用的文件。
- **扫描项目目录。** 选一个文件夹，它会找出 `.aider*`、Claude Code worktrees、`.specstory`、`__pycache__`、`.DS_Store`、`*.orig/*.rej`、`node_modules` 等文件。
- **默认可恢复。** 删除的文件会进废纸篓或回收站。彻底删除是单独的选项，要手动打开。

### 软件管理

- **列出所有已安装软件，包括系统应用。**
  - macOS：覆盖 `/Applications`、`~/Applications`、`/System/Applications` 和 CoreServices。
  - Windows：覆盖注册表里的桌面程序，以及应用商店 / UWP 应用。
- **显示每个软件的来源**：系统、App Store、Homebrew、应用商店、运行库等，同时显示真实图标和占用空间。
- **批量卸载。** 选中多个软件，一键全部卸载。
  - macOS：Homebrew 安装的软件用 `brew uninstall --cask` 卸载，其他软件移到废纸篓。需要管理员权限时，Finder 会弹窗要你输入密码。
  - Windows：MSI、Inno Setup、NSIS 安装的程序会静默卸载，商店应用用 `Remove-AppxPackage` 卸载。需要权限时会弹出 UAC 确认。
- **清理残留。** 找出软件卸载后留下的配置、缓存、支持目录，列出来让你勾选要删的。
- **谨慎对待系统应用。** macOS 受 SIP 保护的应用、Windows 不允许删除的组件会显示在列表里，但不能卸载；其他 Windows 系统应用可以卸载，卸载前会有醒目的提醒。

### 内存清理

- **实时查看内存占用**：已使用、缓存、空闲和交换空间，每 2 秒刷新。
- **一键释放内存。**
  - macOS：运行系统自带的 `purge` 清空磁盘缓存，需要输入管理员密码。
  - Windows：整理所有进程的内存并清空系统备用缓存，会弹出 UAC 确认；如果拒绝，只整理当前用户的进程。
- **找出 AI 工具留在后台的进程。** 进程按应用分组，MCP 服务、Agent CLI 等 AI 相关进程会单独标出；启动它们的工具已经退出、却还在运行的，标为「可能残留」。
- **结束不需要的进程。** 系统进程和本应用受保护，不能结束。

### 硬件信息

- **列出这台电脑的硬件，具体到型号和参数**：
  - 设备：型号、序列号、主板、BIOS / 固件、系统版本。
  - 处理器：型号、核心 / 线程数（Apple 芯片分性能核和能效核）、频率、各级缓存。
  - 内存：总容量、类型，每根内存条的厂商、型号、容量和频率。
  - 硬盘：型号、容量、接口（NVMe / SATA / USB）、固件、健康状态、各分区剩余空间。
  - 显卡：型号、显存、驱动版本；显示器：型号、尺寸、分辨率、刷新率、连接方式。
  - 网卡：无线、有线、蓝牙的芯片型号、速率、MAC 地址；以及电池健康度、声卡。
- **一键复制全部信息**，方便发给别人或贴到 Issue 里。

### 打印机

- **扫描局域网里的网络打印机**：自动填好网卡的 IP 和子网掩码；也可以输入任意 IP 和子网掩码（如 `255.255.255.0` 或 `/24`）扫描其它网段，最多 4094 个地址。
- **显示每台打印机的型号**、地址、协议（IPP、RAW 9100、LPD）、位置、是否彩色和双面，以及是否已经添加过。
- **一键添加**：支持免驱打印（AirPrint、IPP Everywhere、Mopria）的打印机不用装驱动；否则使用电脑上已安装的匹配驱动。
- **缺少驱动时从驱动天空下载**（drvsky.com，只提供 Windows 驱动）。驱动由你选择，运行前会显示文件名、大小、来源、SHA-256 和数字签名；安装完成后自动用新驱动添加打印机。

## 下载

到 [**Releases 页面**](https://github.com/shine96/AiTools/releases/latest) 下载最新版本。

| 系统 | 安装版 | 免安装 / 压缩包 |
|---|---|---|
| Windows 64 位（Intel / AMD） | `AiTools-<版本>-win-x64-setup.exe` | `AiTools-<版本>-win-x64-portable.exe` |
| Windows 32 位（x86） | `AiTools-<版本>-win-ia32-setup.exe` | `AiTools-<版本>-win-ia32-portable.exe` |
| Windows ARM64 | `AiTools-<版本>-win-arm64-setup.exe` | `AiTools-<版本>-win-arm64-portable.exe` |
| macOS Apple 芯片（M1–M4） | `AiTools-<版本>-mac-arm64.dmg` | `AiTools-<版本>-mac-arm64.zip` |
| macOS Intel 芯片 | `AiTools-<版本>-mac-x64.dmg` | `AiTools-<版本>-mac-x64.zip` |
| Linux x64 | `AiTools-<版本>-linux-amd64.deb` | `AiTools-<版本>-linux-x86_64.AppImage` |
| Linux ARM64 | `AiTools-<版本>-linux-arm64.deb` | `AiTools-<版本>-linux-arm64.AppImage` |

### 首次打开

安装包没有用付费的开发者证书签名，第一次打开时系统可能会拦一下：

- **Windows**：如果 SmartScreen 提示「Windows 已保护你的电脑」，点「更多信息」，再点「仍要运行」。
- **Windows**：如果提示「目前无法访问 SmartScreen」（文字里有时还会出现 `@@FileType@@`），说明 Windows 没连上 Microsoft 的服务器来检查文件，常见于开着代理或 VPN 时。安装包本身没有问题，任选一种办法即可：
  - 在弹窗里直接点「运行」。
  - 右键安装包，选「属性」，在「常规」页底部勾上「解除锁定」，点「确定」，再重新运行。也可以在 PowerShell 里运行 `Unblock-File .\AiTools-<版本>-win-x64-setup.exe`，效果一样。
  - 关掉代理或 VPN，再打开安装包。
- **macOS**：如果提示应用「已损坏」或「来自身份不明的开发者」，在终端运行下面这条命令，然后重新打开：

  ```bash
  xattr -cr "/Applications/AiTools.app"
  ```

  也可以在「系统设置 → 隐私与安全性」里点「仍要打开」。

### Linux

- **deb**（Debian、Ubuntu、Linux Mint、深度 Deepin、统信 UOS 等）：用 `sudo apt install ./AiTools-<版本>-linux-amd64.deb` 安装，然后在应用菜单里打开 **AiTools**。
- **AppImage**（任意发行版）：加上可执行权限后直接运行。AppImage 版可以在应用内自动更新。

  ```bash
  chmod +x AiTools-<版本>-linux-x86_64.AppImage
  ./AiTools-<版本>-linux-x86_64.AppImage
  ```

- 如果在 Ubuntu 24.04 及以上版本中 AppImage 打不开、并提示 sandbox，请改用 deb 包，或加上 `--no-sandbox` 参数启动。较老的系统可能还需要安装 `libfuse2`（`sudo apt install libfuse2`）。
- 卸载软件包、释放内存、添加打印机等会改动系统的操作，会通过系统的授权窗口（polkit）请你输入密码。
- Linux 上：
  - 软件管理列出应用菜单中的应用，包括 deb / rpm / pacman 软件包、Flatpak、Snap 和 AppImage。
  - 桌面环境的核心组件不能卸载。
  - 释放内存会清空系统的文件缓存。
  - 添加打印机需要 CUPS（`sudo apt install cups`）。驱动天空没有 Linux 驱动，请使用免驱方式或系统里已安装的驱动。

## 使用方法

### 清理 AI 垃圾

1. 打开 AiTools，在左侧选择「AI 垃圾清理」。
2. 按需设置「保留最近 N 天」：这么多天内改动过的会话和日志会跳过，默认 7 天。
3. 点「开始扫描」。结果按工具分组，每一项都显示占用空间。
4. 点某一行展开，可以看到具体文件。可以按整个工具、单项或单个文件勾选。
   - 「安全」项（缓存和日志）会自动勾选。
   - 「谨慎」项（会话记录、虚拟机镜像、大体积下载物）不会自动勾选，确定不再需要时再手动勾选。
5. 想顺便清理代码目录，点「扫描项目目录…」并选择文件夹。
6. 点「清理选中」并确认。文件会移到废纸篓或回收站，想恢复可以从那里放回原处。

提示：清理前先退出相关的 AI 工具，免得文件正被占用。

### 卸载软件

1. 在左侧选择「软件管理」，第一次进入会自动扫描。之后想刷新列表，点「扫描软件」。
2. 可以按「全部」「用户安装」「系统应用」筛选，也可以按名称搜索、按大小排序。
3. 单个卸载点该行的「卸载」；批量卸载就勾选多个，再点「一键卸载选中」。
4. 确认窗口会列出每个软件的残留文件，取消勾选想保留的，然后确认。
   - Windows 上建议保持「静默卸载」勾选，可以跳过各个卸载程序的向导。
5. 每个软件卸载完会显示结果。macOS 上软件会移到废纸篓；Windows 上会运行软件自带的卸载程序。

系统应用会显示在列表里，方便你看到所有已安装的软件。标着「不可卸载」的软件无法勾选，把鼠标移到上面可以看到原因。Windows 上可以删除的系统应用能勾选卸载，确认窗口会先显示红色提醒。在「全部」里全选不会选中系统应用，需要切换到「系统应用」再选。

### 清理内存

1. 在左侧选择「内存清理」，上方会显示当前的内存占用。
2. 点「释放内存」，按提示输入密码（macOS）或在 UAC 窗口点「是」（Windows）。完成后会显示释放了多少内存。
3. 下方列出占用内存的进程，可以切换「我的进程」「AI 相关」「可能残留」「全部」。
4. 点某一行的「结束」，或勾选多个后点「结束选中进程」。程序会先被要求正常退出，3 秒后仍未退出的会被强制结束，没有保存的内容会丢失。

释放的缓存会被系统按需重新建立，这是正常现象。想长期降低内存占用，结束不用的程序和残留的 AI 后台进程更有效。

### 查看硬件信息

1. 在左侧选择「硬件信息」，第一次进入会自动读取，几秒后显示结果。
2. 上方是概览，点任意一项会跳到对应的详细信息。
3. 点「复制全部」把所有信息复制成文本；硬件有变化时点「重新扫描」。

### 添加网络打印机

1. 在左侧选择「打印机」，会自动填好这台电脑网卡的 IP 和子网掩码。想扫描其它网段，直接输入 IP 和子网掩码（如 `255.255.255.0` 或 `/24`）。
2. 点「扫描打印机」，会显示百分比进度，普通办公网络几秒就能扫完。
3. 在打印机右边点「添加」，可以先修改打印机名称。
4. 电脑上没有驱动时，AiTools 会到驱动天空查找，列出适合你系统的驱动。选一个，确认文件信息后点「运行安装程序」；也可以改用电脑上已安装的驱动或通用驱动。

macOS 上第一次扫描时，需要允许 AiTools 访问「本地网络」（系统设置 → 隐私与安全性 → 本地网络）。驱动天空主要提供 Windows 驱动，Mac 上建议使用免驱方式或打印机厂商的 macOS 驱动。

### 托盘和后台运行

AiTools 会在 Windows 任务栏右下角的通知区域（可能在 ^ 里）、macOS 菜单栏或 Linux 系统托盘显示图标。

- 关闭窗口时，AiTools 隐藏到托盘，继续在后台运行。Windows 和 Linux 上单击托盘图标打开窗口；也可以再次打开 AiTools。
- 右键托盘图标（macOS 上单击）打开菜单：显示 AiTools、检查更新、关闭窗口时最小化到托盘、退出 AiTools。
- 想关闭窗口就退出，取消勾选「关闭窗口时最小化到托盘」。
- 在后台运行时，每 6 小时检查一次更新，有新版本会发通知。

### 更新

每次启动时，AiTools 会去 GitHub 检查有没有新版本。有新版本时，会弹窗显示版本号和更新日志。

- 点「立即更新」：AiTools 会自动下载适合你的系统和芯片的安装包，并显示下载进度，随时可以取消。下载完会校验文件的 SHA-256，然后自动安装并重新打开。
  - macOS 上需要应用放在「应用程序」文件夹里才能自动安装。否则按钮会变成「前往下载」，改为在浏览器中下载。
- 点「稍后」：关闭弹窗。窗口右上角会保留一个「新版本」小提示，点它可以再次打开更新窗口。
- 想手动检查，点左下角的「检查更新」。
- 连不上 GitHub：在左下角的「更新源」下拉框中选择。「自动」（默认）先连 GitHub，连不上时改用镜像站 `https://gh-proxy.com/`；「仅 GitHub」不使用镜像站；「镜像站」始终通过 gh-proxy.com 检查和下载；「自定义镜像站」会在下方显示输入框，填入镜像地址后点「保存」或按回车。镜像地址会加在 GitHub 链接前面使用，同类镜像站都可以。下载的安装包仍会校验 SHA-256。

每个版本改了什么，见[更新日志](CHANGELOG.md)（[English](CHANGELOG.en.md) · [日本語](CHANGELOG.ja.md)）。

## 安全说明

- 除非勾选「彻底删除」，所有文件都会进废纸篓或回收站。
- 只会删除自己最近一次扫描出来的路径。用户主目录、系统目录等顶层路径会直接拒绝删除。
- 会话记录这类删了没法重建的文件，都标为「谨慎」，不会自动勾选。
- 不收集任何数据。只会访问 GitHub 检查新版本；只有在你要求查找打印机驱动时才会访问驱动天空（发送打印机型号）。打印机扫描只在局域网内进行。不会发送任何关于你或你的文件的信息。

## 问题反馈

遇到问题，或者希望支持更多 AI 工具？请[提交 Issue](https://github.com/shine96/AiTools/issues/new)。提交前先搜一下[已有的 Issue](https://github.com/shine96/AiTools/issues)，避免重复。

标题请以下面的标签开头：

| 标签 | 用途 |
|---|---|
| `[Bug]` | 功能出错或结果不对 |
| `[Feature]` | 新想法或改进建议 |
| `[New Tool]` | 希望支持某个 AI 工具（AiTools 还找不到它的文件） |

### Bug 反馈

请使用 [**Bug 反馈表单**](https://github.com/shine96/AiTools/issues/new?template=bug_report.yml) 提交，表单会列出排查问题需要的所有信息。

提交说明：

1. **先搜索**：已经有人提过同样的问题时，在那个 Issue 里补充信息或点 👍，不用重复提交。
2. **先更新**：点左下角「检查更新」升级到最新版本再试一次，很多问题在新版本里已经修复。
3. **标题写清楚问题**，例如「[Bug] Windows 上卸载软件后残留没有清理」，不要只写「出错了」。
4. **填写版本和系统**：版本号在应用左下角（例如 `macOS · v1.5.0`）；同时写上系统版本、芯片（Intel / Apple 芯片 / x64 / ARM64）和安装方式（安装版 / 便携版 / dmg / deb / AppImage）。
5. **写出复现步骤**、期望的结果和实际发生了什么；和某个软件、AI 工具或打印机有关时，写出它的名称和型号。
6. **粘贴报错文字**：弹窗里的错误、卸载日志直接粘贴成文字；截图可以直接拖进表单。
7. **去掉隐私信息**：截图和日志中的用户名、项目名、文件内容、序列号、IP 地址等请先打码或替换。

### 功能建议

```markdown
标题：[Feature] 一句话描述想法

**想做什么：**

**希望怎么实现：**
```

### 支持新的 AI 工具

```markdown
标题：[New Tool] 工具名称

**工具：** 名称和链接
**系统：** macOS / Windows / Linux
**文件存放位置：** 例如 ~/.toolname/cache、%APPDATA%\ToolName\logs
**这些文件是什么：** 缓存 / 日志 / 会话记录 / ...
**能否安全删除：** 删掉后工具会不会自己重建？
```

附截图或路径前，请先去掉隐私信息，比如用户名、项目名、文件内容。

## 开源协议

[MIT](LICENSE) © 2026 shine96
