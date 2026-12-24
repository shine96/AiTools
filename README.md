<div align="center">

<img src="packaging/icon.png" width="112" alt="AiTools icon" />

# AiTools

**Clean up the junk AI coding agents leave behind, and uninstall apps in one click.**

macOS · Windows · Linux

**English** · [Simplified Chinese](README.zh-CN.md) · [Japanese](README.ja.md)

[![Release](https://img.shields.io/github/v/release/shine96/AiTools?label=download)](https://github.com/shine96/AiTools/releases/latest)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)

</div>

---

## Why

AI agents and AI IDEs such as Claude Code, Codex, Cursor, Windsurf, Trae and Cline save a lot to your disk. That includes session transcripts, shell snapshots, logs, Chromium caches, VM images, browsers downloaded for MCP servers, and npx/uv package caches. None of it is cleaned up automatically. After a few months it can grow to tens of gigabytes.

AiTools finds these files, explains what each one is, and lets you choose what to remove. It also has a software manager that lists every installed app and uninstalls the ones you pick, including the files they leave behind.

## Features

### AI junk cleanup

- **Knows where AI tools keep their data.** It has built-in rules for Claude Code, Claude Desktop, Codex CLI, Gemini CLI, Qwen Code, Cursor, Windsurf, Trae, Kiro, Qoder, VS Code, Cline, Roo Code, Kilo Code, and the caches MCP servers use. It also covers agents popular in China: WorkBuddy, ZCode, DeepSeek Harness, CodeBuddy (IDE and CodeBuddy Code CLI), Qoder CN and Qoder CLI, Lingma, iFlow CLI and Trae CN.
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
- **Groups apps by type:** AI tools, developer tools, browsers, office and productivity, chat and social, audio and video, drivers and hardware, runtimes and components, and more. Each group shows its app count and total size, can be folded, and can be selected as a whole.
- **Batch uninstall.** Select several apps and remove them all with one click.
  - macOS: Homebrew apps go through `brew uninstall --cask`. Other apps go to the Trash, and Finder asks for your password when admin rights are needed.
  - Windows: MSI, Inno Setup and NSIS installers run silently. Store apps are removed with `Remove-AppxPackage`. UAC asks for confirmation when needed.
- **Thorough leftover cleanup.** After the uninstall, it finds the preferences, caches and data folders an app leaves behind, and on Windows also its registry entries, shortcuts, scheduled tasks and services. You choose what to remove. Registry entries are backed up first, and files go to the Recycle Bin.
- **System apps are handled with care.** macOS apps protected by SIP and Windows components that Windows doesn't allow to be removed are listed but can't be uninstalled. Other Windows system apps can be uninstalled after a clear warning.

### Memory cleanup

- **Live memory usage.** Shows used memory, cache, free memory and swap, refreshed every 2 seconds.
- **Free up memory in one click.**
  - macOS: runs the built-in `purge` command to clear the disk cache. It asks for your administrator password.
  - Windows: trims the memory of all processes and clears the system standby cache. It asks for UAC approval. If you decline, only your own processes are trimmed.
- **Finds processes AI tools leave running.** Processes are grouped by app. MCP servers, agent CLIs and other AI-related processes are tagged. Ones still running after the tool that started them has quit are marked **Possible leftover**.
- **Ends processes you don't need.** System processes and AiTools itself are protected.

### Hardware info

- **Lists this computer's hardware, down to model numbers and specs:**
  - Device: model, serial number, motherboard, BIOS or firmware, OS version.
  - Processor: model, cores and threads (performance and efficiency cores on Apple silicon), clock speed, caches.
  - Memory: total size and type, plus the maker, part number, size and speed of each module.
  - Drives: model, capacity, interface (NVMe, SATA or USB), firmware, health, and free space on each volume.
  - Graphics: model, video memory and driver version. Displays: model, size, resolution, refresh rate and connection.
  - Network: chip model, speed and MAC address for Wi-Fi, Ethernet and Bluetooth. Also battery health and audio devices.
- **Copy everything in one click**, ready to send to someone or paste into an issue.
- **Checks drive health**, telling NVMe SSDs, SATA SSDs and hard drives apart: remaining life and critical warnings from the NVMe health log, wear and bad blocks on SATA SSDs, bad sectors and age on hard drives, plus temperature and error records. Each drive gets a Good, Caution or Danger status with advice. On Windows, reading the S.M.A.R.T. details asks for administrator rights once and only reads; macOS shows the overall S.M.A.R.T. status.

### Printers

- **Find network printers on your local network.** AiTools fills in the IP address and subnet mask of your network adapter. You can also enter any IP address and subnet mask (for example `255.255.255.0` or `/24`) to scan another range, up to 4,094 addresses.
- **Shows each printer's model**, address, protocols (IPP, RAW 9100, LPD), location, color and duplex support, and whether it is already added to this computer.
- **Adds the printer in one click.** Printers that support driverless printing (AirPrint, IPP Everywhere, Mopria) are added without installing anything. Otherwise AiTools uses a matching driver that is already installed.
- **Downloads a missing driver from DriverSky** (drvsky.com, a Chinese driver site; Windows drivers only). You choose the driver, and before anything runs you see the file name, size, source, SHA-256 and digital signature. After the installer finishes, AiTools adds the printer with the new driver.
- **Repairs shared printers on Windows.** For printers shared from another computer (`\\host\printer`), AiTools checks the print spooler, the connection to the host (ports 445 and 135, share access, guest access) and the settings behind common errors such as 0x0000011b, 0x00000709 and 0x00000bcb. It then applies the fixes you tick with one administrator prompt, and can connect or reconnect the printer.

### Network tools

- **Find the port a service is running on.** If you forgot which port you set up, enter the device's IP address and AiTools lists every open TCP port. Scan all 65,535 ports, the common ones, or the ports you choose.
- **See what is running on each port**: web services (with the page title and a button to open them), SSH, MySQL, PostgreSQL, Redis, MongoDB, Remote Desktop, VNC, MQTT, SOCKS5 proxies and more. If a service doesn't identify itself, AiTools guesses from the port number and says so.
- **Gentle on your devices.** AiTools only connects and identifies. It never tries to sign in, and it sends nothing to printer or industrial control ports.

### System repair (Windows)

- **Finds why the Microsoft Store won't open or download**: a damaged Store package, recent crashes, disabling policies, disabled services, a local proxy (Clash, V2Ray and similar) the Store can't use, TLS 1.2 turned off, hosts entries that block Microsoft, or Store servers that can't be reached.
- **Checks the system**: the clock, updates waiting for a restart, and free space on the system drive.
- **Fixes what it finds** with the fixes you tick: re-register or reset the Store, restore services, allow the local proxy, sync the clock, reset networking or Windows Update, and repair system files with DISM and SFC. Fixes that need administrator rights ask only once.
- **Diagnoses blue screens**: lists every blue screen of the last 60 days with its stop code explained, checks hardware, disk and memory errors and recently installed drivers, and names the most likely cause with advice. With WinDbg installed it finds the driver behind each crash. The dump files and the diagnosis can be exported to the desktop.

## Download

Get the latest version from the [**Releases page**](https://github.com/shine96/AiTools/releases/latest).

| System | Installer | Portable / archive |
|---|---|---|
| Windows 64-bit (Intel / AMD) | `AiTools-<ver>-win-x64-setup.exe` | `AiTools-<ver>-win-x64-portable.exe` |
| Windows 32-bit (x86) | `AiTools-<ver>-win-ia32-setup.exe` | `AiTools-<ver>-win-ia32-portable.exe` |
| Windows ARM64 | `AiTools-<ver>-win-arm64-setup.exe` | `AiTools-<ver>-win-arm64-portable.exe` |
| macOS Apple Silicon (M1–M4) | `AiTools-<ver>-mac-arm64.dmg` | `AiTools-<ver>-mac-arm64.zip` |
| macOS Intel | `AiTools-<ver>-mac-x64.dmg` | `AiTools-<ver>-mac-x64.zip` |
| Linux x64 | `AiTools-<ver>-linux-amd64.deb`<br>`AiTools-<ver>-linux-x86_64.rpm`<br>`AiTools-<ver>-linux-x86_64.pacman` | `AiTools-<ver>-linux-x86_64.AppImage` |
| Linux ARM64 | `AiTools-<ver>-linux-arm64.deb`<br>`AiTools-<ver>-linux-aarch64.rpm` | `AiTools-<ver>-linux-arm64.AppImage` |

### First launch

The builds are not signed with a paid developer certificate, so the system may warn you the first time you open the app:

- **Windows:** if SmartScreen shows "Windows protected your PC", click **More info** and then **Run anyway**.
- **Windows:** if you see "SmartScreen can't be reached right now" (sometimes with a stray `@@FileType@@` in the text), Windows couldn't contact Microsoft's servers to check the file. This usually happens behind a proxy or VPN. The installer is fine. Do any one of these:
  - Click **Run** in that dialog.
  - Right-click the installer, choose **Properties**, tick **Unblock** at the bottom of the **General** tab, click **OK**, then run it again. In PowerShell, `Unblock-File .\AiTools-<ver>-win-x64-setup.exe` does the same.
  - Turn off the proxy or VPN and open the installer again.
- **Windows:** the interface uses Microsoft's WebView2, which is included in Windows 11. If it is missing, AiTools asks first and then downloads and installs it.
- **macOS:** if the app is reported as "damaged" or "from an unidentified developer", run this command and then open the app again:

  ```bash
  xattr -cr "/Applications/AiTools.app"
  ```

  You can also allow it in **System Settings → Privacy & Security → Open Anyway**.

### Linux

- AiTools needs Ubuntu 22.04, Debian 12 or a similarly recent system. On an older system, use [v1.13.1](https://github.com/shine96/AiTools/releases/tag/v1.13.1) and don't update.
- **deb** (Debian, Ubuntu, Linux Mint, deepin, UOS and others): install it with `sudo apt install ./AiTools-<ver>-linux-amd64.deb`, then open **AiTools** from the app menu.
- **rpm** (Fedora, openSUSE and others): run `sudo dnf install ./AiTools-<ver>-linux-x86_64.rpm`. On openSUSE, use `sudo zypper install --allow-unsigned-rpm ./AiTools-<ver>-linux-x86_64.rpm`.
- **pacman** (Arch Linux, Manjaro): run `sudo pacman -U ./AiTools-<ver>-linux-x86_64.pacman`.
- **AppImage** (any distribution): make it executable and run it. The AppImage version updates itself in the app.

  ```bash
  chmod +x AiTools-<ver>-linux-x86_64.AppImage
  ./AiTools-<ver>-linux-x86_64.AppImage
  ```

- If the AppImage doesn't start, use the deb package. Some systems also need `libfuse2` (`sudo apt install libfuse2`).
- Actions that change the system (uninstalling packages, freeing memory, adding printers) ask for your password through the system's authorization window (polkit).
- On Linux:
  - The software manager lists the apps in your app menu: deb, rpm and pacman packages, Flatpak, Snap and AppImage.
  - Desktop environment components can't be uninstalled.
  - Freeing memory clears the system's file cache.
  - Adding printers needs CUPS (`sudo apt install cups`). DriverSky has no Linux drivers, so use driverless printing or a driver installed on the system.

## How to use

The app's interface is currently in Chinese. The button and menu names below are English translations of the on-screen labels.

### Clean AI junk

1. Open AiTools and choose **AI Junk Cleanup** in the sidebar.
2. Set **Keep last N days** if you like. Sessions and logs changed in that many days are skipped. The default is 7.
3. Click **Start Scan**. The results are grouped by tool, with the size of each item.
4. Click a row to expand it and see the exact files. Tick or untick whole tools, single items or single files.
   - **Safe** items, caches and logs, are ticked for you.
   - **Caution** items, such as session history, VM images and large downloads, are never ticked for you. Tick them only if you no longer need them.
5. To clean a code folder too, click **Scan Project Folder** and pick the folder.
6. Click **Clean Selected** and confirm. The files go to the Trash or Recycle Bin. To restore something, put it back from there.

Tip: quit the AI tools whose files you are cleaning first, so no files are in use.

### Uninstall apps

1. Choose **Software** in the sidebar. The first scan starts on its own. Click **Scan Apps** to refresh the list later.
2. Filter by **All**, **User Installed** or **System Apps**, search by name, or sort by size.
   - The list is grouped by type by default. Click a group header to fold or unfold it, or tick it to select every app in the group that can be uninstalled. Switch to **No grouping** at the top right for a flat list.
3. Click **Uninstall** on one app, or tick several and click **Uninstall Selected**.
4. Click **Uninstall** in the confirmation window.
   - Keep **Find and clean leftovers after uninstalling** on to look for leftovers once the uninstall is done.
   - On Windows, keep **Silent uninstall** on to skip each uninstaller's wizard.
5. The status of each app is shown when it finishes. On macOS, apps go to the Trash. On Windows, the app's own uninstaller runs.
6. The **Clean Leftovers** window then lists what was found, grouped by type, with the reason for each item. Untick anything you want to keep and click **Clean Selected**.
   - Files and shortcuts go to the Recycle Bin (the Trash on macOS). On Windows, registry entries are backed up before they are deleted. Click **Open Registry Backup** afterwards to see the backup.
   - Items marked **Needs admin** are approved together in a single UAC prompt.
   - Items that couldn't be removed show a ✕. Hover over it to see why.

System apps are listed so you can see everything installed. Apps marked **Can't uninstall** are locked; hover over the label to see why. On Windows, removable system apps can be ticked and uninstalled, and the confirmation window shows a red warning first. Select-all under **All** never ticks system apps; switch to **System Apps** to select them.

### Free up memory

1. Choose **Memory Cleanup** on the left. Current memory usage is shown at the top.
2. Click **Free Up Memory**. Enter your password (macOS) or click **Yes** in the UAC window (Windows). The app then shows how much memory was freed.
3. The list below shows processes using memory. Switch between **My Processes**, **AI-related**, **Possible leftovers** and **All**.
4. Click **End** on a row, or tick several and click **End Selected**. Each program is asked to quit first; any still running after 3 seconds is forced to quit. Unsaved work is lost.

The system rebuilds its cache as needed, so freed cache fills up again over time. This is normal. Ending programs you don't use and leftover AI processes lowers memory use for longer.

### View hardware info

1. Choose **Hardware Info** on the left. The first visit reads the hardware automatically; results appear after a few seconds.
2. The overview at the top summarizes the main parts. Click one to jump to its details.
3. Click **Copy All** to copy everything as text. Click **Rescan** after changing hardware.

### Check drive health

1. Choose **Hardware Info** on the left, then **Disk Health** at the top. Click **Start Check**.
2. Each drive is listed with its type (NVMe SSD, SATA SSD or hard drive) and status. On Windows this first check uses what Windows reports.
3. On Windows, click **Read S.M.A.R.T. Details** and allow the administrator prompt to see remaining life, bad sectors, temperature and power-on hours. Nothing on the drive is changed.
4. Expand **S.M.A.R.T. details** under a drive to see every attribute. Click **Copy Results** to copy everything as text.

### Add a network printer

1. Choose **Printers** on the left. The adapter, IP address and subnet mask of this computer are filled in. To scan another range, type an IP address and a subnet mask.
2. Click **Scan Printers**. The scan shows a percentage and takes a few seconds for a typical office network.
3. Click **Add** next to a printer. You can change its name before adding it.
4. If the computer has no driver for it, AiTools searches DriverSky and lists the drivers that match your system. Pick one, check the file details, and click **Run Installer**. You can also pick a driver that is already installed, or a generic driver, instead.

On macOS, allow AiTools to use the **Local Network** the first time you scan (**System Settings → Privacy & Security → Local Network**). DriverSky mostly offers Windows drivers, so on a Mac use driverless printing or the printer maker's macOS driver.

### Repair a shared printer (Windows)

1. Choose **Printers** on the left, then **Shared Printer Repair** at the top.
2. Enter the shared printer's address, for example `\\192.168.1.5\HP`. Leave it empty to check only this computer, for example when this computer shares a printer with others.
3. If Windows showed an error code, pick it under **Error**. Then click **Start Check**.
4. Recommended fixes are already ticked. Click **Fix Selected** and allow the administrator prompt. Fixes labeled **Lowers security** are only for trusted office or home networks.
5. Click **Connect** next to one of the host's printers, or **Reconnect** next to a shared printer that is offline.

If the host asks for a password, click **Open Host** and sign in with an account **on the host**, ticking **Remember my credentials**.

### Find a forgotten port

1. Choose **Network Tools** on the left and enter the device's IP address. To check this computer's own ports, click **Use This Computer**.
2. Choose a port range. All ports are scanned by default. Click **Start Scan**. Open ports appear as soon as they are found, and you can click **Stop** at any time.
3. For a web service, click **Open** to view it in your browser. For other services, click **Copy Address**.

A device on your local network usually takes from about ten seconds to a minute. Devices on the internet or behind a firewall can take a few minutes. With a VPN or a proxy app in TUN mode turned on, every port of an internet address can look open, so turn it off first. On macOS, allow AiTools to access the **Local Network** to scan devices on your network. Only scan devices that you own or have permission to scan.

### Repair Windows problems

1. Choose **System Repair** on the left.
2. Pick the problem you see, for example **Microsoft Store won't open or crashes**, or leave it on the full check. Click **Start Check**.
3. Recommended fixes are already ticked. Click **Fix Selected** and allow the administrator prompt. DISM and SFC can take 10 to 40 minutes; don't shut down the computer while they run.
4. AiTools checks again when it is done. Restart the computer if it suggests so.

### Diagnose blue screens

1. Choose **System Repair** on the left, then **Blue Screen** at the top. Click **Start Diagnosis**.
2. Each blue screen of the last 60 days is listed with its stop code and what it usually means. Below are other findings and the most likely causes, with advice.
3. To find the driver behind each crash, click **Deep Analysis** and allow the administrator prompt. It needs WinDbg; if it isn't installed, the button opens it in the Microsoft Store. The first analysis downloads symbol files from Microsoft and can take a few minutes.
4. Tick the recommended checks (crash dumps, chkdsk, DISM, SFC, memory test) and click **Run Selected**.
5. To get help from someone else, click **Export Blue Screen Files**. A folder with the dump files and the diagnosis opens on the desktop.

### Change the theme

Click **Settings** at the bottom left and pick a theme: follow the system (default), light, dark, warm paper, sakura, mint, midnight blue, dusk purple or mocha. A limited Christmas theme is available until December 31, 2026. After that, AiTools goes back to your previous theme by itself.

### Tray and background running

AiTools shows an icon in the Windows notification area (it may be under the ^ arrow), the macOS menu bar or the Linux system tray.

- Closing the window hides AiTools to the tray, and it keeps running in the background. On Windows and Linux, click the tray icon to open the window. Opening AiTools again works too.
- Right-click the tray icon (click it on macOS) for the menu: **Show AiTools**, **Check for Updates**, **Minimize to tray on close** and **Quit AiTools**.
- To quit when the window closes, untick **Minimize to tray on close**.
- While running in the background, AiTools checks for updates every 6 hours and sends a notification when a new version is available.

### Updates

AiTools checks GitHub for a new version each time it starts. When one is found, it shows the version number and the changelog.

- Click **Update Now**. AiTools downloads the right package for your system and chip, showing the progress. You can cancel the download at any time. The file's SHA-256 checksum is verified. The app then installs the update and reopens by itself.
  - **Quick updates**: on Linux and the installed Windows version, only the program itself (about 4 MB) is downloaded and no installer runs. The package is digitally signed, so it can't be tampered with, even through a mirror. If the new version can't start, the app goes back to the previous one by itself. When a quick update isn't possible, the full package is used instead.
  - On macOS this works when the app is in your **Applications** folder. If it isn't, the button changes to **Go to Download** and opens the download in your browser.
- Click **Later** to dismiss the window. A small **New version** badge then stays at the bottom left of the window; click it to open the update window again.
- To check by hand, open **Settings** at the bottom left and click **Check for Updates**.
- Can't reach GitHub? Use the **Update source** dropdown in **Settings**. **Auto** (the default) tries GitHub first and switches to the mirror `https://gh-proxy.com/` when GitHub can't be reached. **GitHub only** never uses a mirror. **Mirror** always uses gh-proxy.com. **Custom mirror** shows a box for your own mirror address; press **Save** or Enter. The address is put in front of the GitHub link, so any mirror of that kind works. Downloads are still checked against the release's SHA-256.

You can find every version's changes in the [changelog](CHANGELOG.en.md).

## Safety

- Everything goes to the Trash or Recycle Bin unless you tick **Delete permanently**.
- The app only deletes paths from its own latest scan. It refuses your home folder, system folders and other top-level paths.
- Files you can't rebuild, such as session history, are marked **Caution** and are never ticked for you.
- The app collects no data. It contacts GitHub (or the update mirror you choose) to check for a new version, DriverSky only when you ask it to find a printer driver (it sends the printer model), Microsoft's servers when System Repair checks whether the Microsoft Store can connect, and Microsoft's symbol server when WinDbg runs a deep blue screen analysis. Printer scans stay on your local network. Port scans connect only to the device you enter. Nothing about you or your files is sent.

## Feedback

Found a bug or want support for another AI tool? [Open an issue](https://github.com/shine96/AiTools/issues/new). Search [existing issues](https://github.com/shine96/AiTools/issues) first to avoid duplicates.

Start the title with one of these tags:

| Tag | Use it for |
|---|---|
| `[Bug]` | Something doesn't work or gives a wrong result |
| `[Feature]` | An idea or improvement |
| `[New Tool]` | An AI tool whose files AiTools doesn't find yet |

### Bug report

Use the [**bug report form**](https://github.com/shine96/AiTools/issues/new?template=bug_report.yml). It asks for everything needed to track the problem down. The form's labels are in Chinese and English.

How to submit a useful report:

1. **Search first.** If someone already reported the same problem, add your details or a thumbs-up there instead of opening a new issue.
2. **Update first.** Click **Check for Updates** in **Settings** and try again. Many problems are already fixed in the latest version.
3. **Write a clear title**, for example `[Bug] Leftovers are not removed after uninstalling an app on Windows`, not just "It doesn't work".
4. **Fill in the version and system.** The version is shown in **Settings**, for example `v1.5.0`. Also give the OS version and chip (Intel, Apple Silicon, x64, ARM64) and how you installed AiTools (installer, portable, dmg, deb or AppImage).
5. **Describe the steps** that make the problem happen again, what you expected, and what happened instead. Name the app, AI tool or printer model involved.
6. **Paste error text** from the dialog or the uninstall log as text, and drag screenshots into the form.
7. **Remove private information** first: user names, project names, file contents, serial numbers and IP addresses.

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
**System:** macOS / Windows / Linux
**Where it stores files:** e.g. ~/.toolname/cache, %APPDATA%\ToolName\logs
**What those files are:** cache / logs / session history / ...
**Safe to delete?** Does the tool rebuild them on its own?
```

Before attaching screenshots or paths, remove anything private, such as your user name, project names or file contents.

## License

[Apache License 2.0](LICENSE) © 2026 shine96
