<div align="center">

<img src="build/icon.png" width="112" alt="AI Cleaner icon" />

# AI Cleaner

**Clean up the junk AI coding agents leave behind, and uninstall apps in one click.**

macOS · Windows

**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

[![Release](https://img.shields.io/github/v/release/shine96/ai-cleaner?label=download)](https://github.com/shine96/ai-cleaner/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

## Why

AI agents and AI IDEs such as Claude Code, Codex, Cursor, Windsurf, Trae and Cline save a lot to your disk. That includes session transcripts, shell snapshots, logs, Chromium caches, VM images, browsers downloaded for MCP servers, and npx/uv package caches. None of it is cleaned up automatically. After a few months it can grow to tens of gigabytes.

AI Cleaner finds these files, explains what each one is, and lets you choose what to remove. It also has a software manager that lists every installed app and uninstalls the ones you pick, including the files they leave behind.

## Features

### AI junk cleanup

- **Knows where AI tools keep their data.** It has built-in rules for Claude Code, Claude Desktop, Codex CLI, Gemini CLI, Qwen Code, Cursor, Windsurf, Trae, Kiro, Qoder, VS Code, Cline, Roo Code, Kilo Code, and the caches MCP servers use.
- **Groups files by risk.**
  - **Safe** items are caches and logs, which the tools rebuild on their own. They are selected by default.
  - **Caution** items are session history, VM images and large downloads. They are never selected by default.
- **Keep last N days.** Recent sessions and logs are skipped, so you don't delete anything a tool is still using.
- **Project scan.** Pick a folder and it finds `.aider*` files, Claude Code worktrees, `.specstory`, `__pycache__`, `.DS_Store`, `*.orig/*.rej`, `node_modules` and similar files.
- **Recoverable by default.** Items are moved to the Trash or Recycle Bin. Permanent deletion is a separate option you have to turn on.

### Software manager

- **Lists every installed app, system apps included.**
  - On macOS it covers `/Applications`, `~/Applications`, `/System/Applications` and CoreServices.
  - On Windows it covers desktop programs from the registry and Store/UWP apps.
- **Shows where each app came from:** System, App Store, Homebrew, Store, Runtime and so on. It also shows real icons and the size on disk.
- **Batch uninstall.** Select several apps and remove them all with one click.
  - macOS: Homebrew apps go through `brew uninstall --cask`. Other apps go to the Trash, and Finder asks for your password when admin rights are needed.
  - Windows: MSI, Inno Setup and NSIS installers run silently. Store apps are removed with `Remove-AppxPackage`. UAC asks for confirmation when needed.
- **Leftover cleanup.** It finds the preferences, caches and support folders an app leaves behind and lists them so you can choose what to remove.
- **System apps are handled with care.** macOS apps protected by SIP and Windows components that Windows doesn't allow to be removed are listed but can't be uninstalled. Other Windows system apps can be uninstalled after a clear warning.

### Memory cleanup

- **Live memory usage.** Shows used memory, cache, free memory and swap, refreshed every 2 seconds.
- **Free up memory in one click.**
  - macOS: runs the built-in `purge` command to clear the disk cache. It asks for your administrator password.
  - Windows: trims the memory of all processes and clears the system standby cache. It asks for UAC approval. If you decline, only your own processes are trimmed.
- **Finds processes AI tools leave running.** Processes are grouped by app. MCP servers, agent CLIs and other AI-related processes are tagged. Ones still running after the tool that started them has quit are marked **可能残留** (Possible leftover).
- **Ends processes you don't need.** System processes and AI Cleaner itself are protected.

## Download

Get the latest version from the [**Releases page**](https://github.com/shine96/ai-cleaner/releases/latest).

| System | Installer | Portable / archive |
|---|---|---|
| Windows 64-bit (Intel / AMD) | `AI-Cleaner-<ver>-win-x64-setup.exe` | `AI-Cleaner-<ver>-win-x64-portable.exe` |
| Windows 32-bit (x86) | `AI-Cleaner-<ver>-win-ia32-setup.exe` | `AI-Cleaner-<ver>-win-ia32-portable.exe` |
| Windows ARM64 | `AI-Cleaner-<ver>-win-arm64-setup.exe` | `AI-Cleaner-<ver>-win-arm64-portable.exe` |
| macOS Apple Silicon (M1–M4) | `AI-Cleaner-<ver>-mac-arm64.dmg` | `AI-Cleaner-<ver>-mac-arm64.zip` |
| macOS Intel | `AI-Cleaner-<ver>-mac-x64.dmg` | `AI-Cleaner-<ver>-mac-x64.zip` |

### First launch

The builds are not signed with a paid developer certificate, so the system may warn you the first time you open the app:

- **Windows:** if SmartScreen shows "Windows protected your PC", click **More info** and then **Run anyway**.
- **Windows:** if you see "SmartScreen can't be reached right now" (sometimes with a stray `@@FileType@@` in the text), Windows couldn't contact Microsoft's servers to check the file. This usually happens behind a proxy or VPN. The installer is fine. Do any one of these:
  - Click **Run** in that dialog.
  - Right-click the installer, choose **Properties**, tick **Unblock** at the bottom of the **General** tab, click **OK**, then run it again. In PowerShell, `Unblock-File .\AI-Cleaner-<ver>-win-x64-setup.exe` does the same.
  - Turn off the proxy or VPN and open the installer again.
- **macOS:** if the app is reported as "damaged" or "from an unidentified developer", run this command and then open the app again:

  ```bash
  xattr -cr "/Applications/AI Cleaner.app"
  ```

  You can also allow it in **System Settings → Privacy & Security → Open Anyway**.

## How to use

The app's interface is currently in Chinese. Below, each label is shown as it appears on screen, followed by its English meaning in brackets.

### Clean AI junk

1. Open AI Cleaner and choose **AI 垃圾清理** (AI Junk Cleanup) in the sidebar.
2. Set **保留最近 N 天** (keep last N days) if you like. Sessions and logs changed in that many days are skipped. The default is 7.
3. Click **开始扫描** (Start Scan). The results are grouped by tool, with the size of each item.
4. Click a row to expand it and see the exact files. Tick or untick whole tools, single items or single files.
   - **安全** (Safe) items, caches and logs, are ticked for you.
   - **谨慎** (Caution) items, such as session history, VM images and large downloads, are never ticked for you. Tick them only if you no longer need them.
5. To clean a code folder too, click **扫描项目目录…** (Scan Project Folder) and pick the folder.
6. Click **清理选中** (Clean Selected) and confirm. The files go to the Trash or Recycle Bin. To restore something, put it back from there.

Tip: quit the AI tools whose files you are cleaning first, so no files are in use.

### Uninstall apps

1. Choose **软件管理** (Software) in the sidebar. The first scan starts on its own. Click **扫描软件** (Scan Apps) to refresh the list later.
2. Filter by **全部** (All), **用户安装** (User Installed) or **系统应用** (System Apps), search by name, or sort by size.
3. Click **卸载** (Uninstall) on one app, or tick several and click **一键卸载选中** (Uninstall Selected).
4. The confirmation window lists the files each app leaves behind. Untick any you want to keep, then confirm.
   - On Windows, keep **静默卸载** (Silent uninstall) on to skip each uninstaller's wizard.
5. The status of each app is shown when it finishes. On macOS, apps go to the Trash. On Windows, the app's own uninstaller runs.

System apps are listed so you can see everything installed. Apps marked **不可卸载** (Can't uninstall) are locked; hover over the label to see why. On Windows, removable system apps can be ticked and uninstalled, and the confirmation window shows a red warning first. **全部** (All) select-all never ticks system apps; switch to **系统应用** (System Apps) to select them.

### Free up memory

1. Choose **内存清理** (Memory Cleanup) on the left. Current memory usage is shown at the top.
2. Click **释放内存** (Free Up Memory). Enter your password (macOS) or click **Yes** in the UAC window (Windows). The app then shows how much memory was freed.
3. The list below shows processes using memory. Switch between **我的进程** (My Processes), **AI 相关** (AI-related), **可能残留** (Possible leftovers) and **全部** (All).
4. Click **结束** (End) on a row, or tick several and click **结束选中进程** (End Selected). Each program is asked to quit first; any still running after 3 seconds is forced to quit. Unsaved work is lost.

The system rebuilds its cache as needed, so freed cache fills up again over time. This is normal. Ending programs you don't use and leftover AI processes lowers memory use for longer.

### Updates

AI Cleaner checks GitHub for a new version each time it starts. When one is found, it shows the version number and the changelog.

- Click **立即更新** (Update Now). AI Cleaner downloads the right package for your system and chip, showing the progress. You can cancel the download at any time. The file's SHA-256 checksum is verified. The app then installs the update and reopens by itself.
  - On macOS this works when the app is in your **Applications** folder. If it isn't, the button changes to **前往下载** (Go to Download) and opens the download in your browser.
- Click **稍后** (Later) to dismiss the window. A small **新版本** (New version) badge then stays at the top right of the window; click it to open the update window again.
- To check by hand, click **检查更新** (Check for Updates) at the bottom left.

You can find every version's changes in [CHANGELOG.md](CHANGELOG.md).

## Safety

- Everything goes to the Trash or Recycle Bin unless you tick **彻底删除** (Delete permanently).
- The app only deletes paths from its own latest scan. It refuses your home folder, system folders and other top-level paths.
- Files you can't rebuild, such as session history, are marked **谨慎** (Caution) and are never ticked for you.
- The app collects no data. Its only network request is to GitHub, to check for a new version. Nothing about you or your files is sent.

## Feedback

Found a bug or want support for another AI tool? [Open an issue](https://github.com/shine96/ai-cleaner/issues/new). Search [existing issues](https://github.com/shine96/ai-cleaner/issues) first to avoid duplicates.

Start the title with one of these tags:

| Tag | Use it for |
|---|---|
| `[Bug]` | Something doesn't work or gives a wrong result |
| `[Feature]` | An idea or improvement |
| `[New Tool]` | An AI tool whose files AI Cleaner doesn't find yet |

### Bug report

```markdown
Title: [Bug] Short description of the problem

**System:** macOS 15.2 (Apple Silicon) / Windows 11 x64 / ...
**AI Cleaner version:** v1.0.1
**Page:** AI Junk Cleanup / Software

**What happened:**

**Steps to reproduce:**
1.
2.
3.

**What you expected:**

**Screenshots or error messages:**
```

### Feature request

```markdown
Title: [Feature] Short description of the idea

**What you want to do:**

**How it could work:**
```

### New AI tool

```markdown
Title: [New Tool] Tool name

**Tool:** name and link
**System:** macOS / Windows
**Where it stores files:** e.g. ~/.toolname/cache, %APPDATA%\ToolName\logs
**What those files are:** cache / logs / session history / ...
**Safe to delete?** Does the tool rebuild them on its own?
```

Before attaching screenshots or paths, remove anything private, such as your user name, project names or file contents.

## License

[MIT](LICENSE) © 2026 shine96
