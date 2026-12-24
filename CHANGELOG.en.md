# Changelog

**English** · [Simplified Chinese](CHANGELOG.md) · [Japanese](CHANGELOG.ja.md)

Every release adds a `## version - date` section at the top of all three changelogs: [CHANGELOG.md](CHANGELOG.md) (Chinese), this file (English) and [CHANGELOG.ja.md](CHANGELOG.ja.md) (Japanese). The release build fails if any of them is missing the section.

## 1.18.0 - 2026-12-24

- New: **Network Tools**. If you forgot which port a service uses, enter the device's IP address to list its open TCP ports and see what is running on each one, such as web services, SSH, MySQL, PostgreSQL, Redis and Remote Desktop.
- Scan all ports, the common ones, or the ports you choose. Open ports appear as soon as they are found, web services open with one click, and you can stop at any time.

## 1.17.2 - 2026-12-24

- Improved: less empty space around the titles at the top, so the menu and page content sit higher.
- Improved: on macOS, the **AiTools** name is now on the same line as the window buttons in the top-left corner, and you can drag the window by the name.

## 1.17.1 - 2026-12-23

- Improved: the **AiTools** title and the page titles sit higher, without the extra space at the top. The difference is larger on Windows and Linux.
- Improved: the **New version** badge moved from the top right to just above **Settings** at the bottom left.

## 1.17.0 - 2026-12-23

- New: six more themes. Light: **Warm Paper**, **Sakura** and **Mint**. Dark: **Midnight Blue**, **Dusk Purple** and **Mocha**.
- New: a settings page, opened from **Settings** in the bottom-left corner. It shows the current version and system, and a preview of every theme that you can click to switch.
- Improved: **Check for Updates** and **Update source** moved from the bottom-left corner to the settings page, for a cleaner sidebar.

## 1.16.1 - 2026-12-23

- Fixed: on Windows, the taskbar and desktop shortcut kept showing the old icon after an update. The app now refreshes the icons by itself the first time you open this version.

## 1.16.0 - 2026-12-22

- New: themes. Switch between **System**, **Light** and **Dark** in the bottom-left corner. The default follows your system; until now the app was always dark.
- New: a **limited Christmas theme**, available until December 31. After that, the app goes back to your previous theme by itself. Snow falls and slowly piles up, a snowplow drives by to clear it, and Santa flies across the top in his sleigh. These animations are hidden if your system is set to reduce motion.
- Improved: a redesigned, simpler interface. Extra borders, color blocks and gradients are gone in favor of white space and thin lines, and color is only used for warnings and status.
- Improved: a new app icon and new icons throughout the interface. The macOS menu bar icon is now monochrome and adapts to a light or dark menu bar.

## 1.15.0 - 2026-12-22

- New: quick updates for the Rust version. An update downloads only the program itself (about 4 MB) and doesn't run an installer. The app restarts by itself afterwards.
  - The installed Windows version replaces its program file directly, with no installer window. If it is installed in Program Files, the installer is still used.
  - On Linux, the deb, rpm, pacman and AppImage versions can all update inside the app without an administrator password. The AppImage no longer downloads the full file of about 80 MB.
  - The update package is digitally signed, so it can't be tampered with, even when downloaded through a mirror.
  - If the new version can't start, the app goes back to the previous version by itself and uses the installer for that update.
  - Available from this version on: install this version with the installer once, and later versions can use quick updates.
  - Nothing changes for macOS and portable Windows, where a full update is only about 5 MB and already replaces the app by itself.
- New: Linux packages in rpm format (Fedora, openSUSE and others, x64 and ARM64) and pacman format (Arch Linux and Manjaro, x64).

## 1.14.0 - 2026-12-22

- **Linux users, read this first:** from this version on, Linux needs Ubuntu 22.04, Debian 12 or a similarly recent system. On an older system, stay on v1.13.1 and don't update, because the new version won't start.
- Improved: the app has been rewritten in Rust and no longer ships a whole browser (Electron), so the downloads are much smaller. The interface and features are the same.
  - The Windows x64 installer goes from about 122 MB to about 4 MB, and the macOS download from about 118 MB to about 5 MB. The Linux deb package is about 5 MB. The AppImage has to include the interface components, so it is about 80 MB.
  - You can update from older versions inside the app, and your settings are kept. If you installed the deb package, download and install the new deb.
  - After a successful update, the browser caches left by the old version are removed automatically.
- Changed: on Windows, the interface uses Microsoft's WebView2, which is included in Windows 11. If it is missing, the app asks first and then downloads and installs it.
- Changed: quick updates are gone. Every update now downloads the full package.
- Changed: in **Software**, the grouping choice and folded groups go back to the defaults, so you need to set them once more.
- Fixed: on Linux, hardware info showed only a network card's interface name. It now shows the maker and model.
- Fixed: on Windows, app sizes counted cloud-only files (such as OneDrive) and compressed files at their full size. They now count only the space actually used.

## 1.13.1 - 2026-12-18

- Improved: this is the first version delivered as a quick update. Updating from v1.13.0 downloads only about 500 KB, with nothing to reinstall. There are no feature changes in this version.

## 1.13.0 - 2026-12-18

- New: quick updates. When a new version only changes the app's own code, **Update Now** downloads an update package of about 500 KB instead of the full installer. Nothing is reinstalled; the app restarts by itself into the new version.
  - The update package is digitally signed and checked against a public key built into the app, so it can't be tampered with, even when downloaded through a mirror. Its SHA-256 checksum is verified too.
  - When a new version changes Electron or how the app is packaged, the full installer is used automatically.
  - If the new version can't start after a quick update, the app goes back to the previous version by itself, explains what happened, and offers the installer for that version.
  - Works on Windows (installer and portable), macOS and Linux (AppImage and deb). Versions installed from the deb package can now update inside the app too.
  - Available from this version on: install this version with the installer once, and later small versions can use quick updates.

## 1.12.1 - 2026-12-18

- New: **Software** now groups apps by type: AI tools, developer tools, browsers, office and productivity, chat and social, audio and video, graphics and design, games, network and downloads, system and security tools, drivers and hardware, runtimes and components, system apps, and other.
  - The type comes from the app's name, the category the app declares itself (macOS and Linux) and its publisher.
  - Each group shows its app count and total size. Click a group header to fold or unfold it, and tick it to select every app in the group that can be uninstalled.
  - A new **Group by type / No grouping** switch sits next to the sort option. The choice and which groups are folded are remembered.
  - Search also matches type names, so typing "developer" finds all developer tools.

## 1.12.0 - 2026-12-18

- New: thorough cleanup after uninstalling. Once an app is uninstalled, AiTools looks for everything it left behind and lists it for you to confirm before removing anything:
  - Windows: registry entries (the app's and its publisher's settings, the stale uninstall entry, startup entries, program paths and the app's own file types), shortcuts in the Start Menu, on the desktop and in the Startup folder, data folders (AppData, ProgramData, Program Files, the temp folder, the hidden `.name` folder in your user folder and the install folder), scheduled tasks and services.
  - Items are grouped by type, and each one says why it was found. Items that need administrator rights are marked, and you approve them all at once.
  - Registry entries are backed up before they are deleted, and you can open the backup afterwards. Files and shortcuts go to the Recycle Bin, so you can restore them.
  - Safeguards: anything named after another installed app is skipped. A publisher's folder or registry key is removed only when no other app from that publisher is installed. System file types are never deleted. A same-named folder in Documents may hold your own files, so it starts unticked.
  - macOS and Linux now also list leftovers after the uninstall for you to confirm. On Linux, autostart entries and desktop shortcuts are found too.
- Improved: the uninstall confirmation has a new option, **Find and clean leftovers after uninstalling**, on by default.

## 1.11.1 - 2026-12-15

- Fixed: on Windows, reading the S.M.A.R.T. details in **Disk Health** failed with "Cannot convert value NVMe to type System.Int32". NVMe SSDs showed no remaining life, and other drives got no details either.
- Improved: the detailed read now reads each part separately, so one failure no longer stops the rest.
- Improved: when the NVMe health log can't be read, the drive card says why (for example, a driver such as Intel RST that doesn't support it) and Windows' reliability data is used instead.

## 1.11.0 - 2026-12-15

- New: disk health check. **Hardware Info** has a new **Disk Health** view that tells NVMe SSDs, SATA SSDs and hard drives apart and judges each by its own data:
  - NVMe SSD: reads the drive's NVMe health log for remaining life, available spare, critical warnings (such as read-only mode or degraded reliability), data integrity errors, temperature, total data written and read, and unexpected shutdowns.
  - SATA SSD: reads S.M.A.R.T. for remaining life (wear indicator), bad blocks, uncorrectable errors, temperature and power-on hours.
  - Hard drive: reads S.M.A.R.T. for bad sectors (reallocated, pending, uncorrectable), values below the maker's threshold, spin-up retries, cable errors, temperature and age.
  - Each drive shows a Good, Caution, Danger or Unknown status and, for SSDs, the remaining life. Problems come with an explanation and advice. The full S.M.A.R.T. table can be expanded, and the results can be copied in one click.
  - Windows: the quick check needs no administrator rights. Reading the S.M.A.R.T. details asks once and only reads. When the NVMe health log can't be read (for example in Intel RST mode), Windows' reliability data is used instead.
  - macOS: shows the drive type, protocol and overall S.M.A.R.T. status.

## 1.10.1 - 2026-12-15

- Fixed: on Windows, **Blue Screen** diagnosis showed an error and couldn't run after clicking **Start Diagnosis**.
- Fixed: when a system command failed, its error message was shown as garbled text. It is now readable.

## 1.10.0 - 2026-12-15

- New: blue screen diagnosis (Windows). **System Repair** has a new **Blue Screen** view that finds out why the computer shows a blue screen, restarts by itself or freezes:
  - It lists every blue screen in the last 60 days with the time, stop code and name (for example `0x00000116 VIDEO_TDR_FAILURE`), a plain explanation of the cause and the dump file. About 50 common stop codes are explained.
  - It also checks restarts without a stop code (freezes or power loss), hardware errors (WHEA), disk and file system errors, the Windows Memory Diagnostic result, drivers installed before the first blue screen, and whether crash dumps are turned off.
  - From all of this it names the most likely causes (graphics driver, other drivers, memory, disk, system files, hardware, sleep and power) with concrete advice.
  - With WinDbg installed, **Deep Analysis** examines the latest five dump files and names the driver behind each crash, for example `nvlddmkm.sys (NVIDIA graphics driver)`. Without it, one click opens WinDbg in the Microsoft Store.
  - As recommended, it can turn on crash dumps, check the disk (chkdsk), repair system files (DISM, SFC) and test memory (Windows Memory Diagnostic).
  - **Export Blue Screen Files** copies the dump files and the diagnosis to the desktop, ready to send to someone who can help.

## 1.9.0 - 2026-12-09

- New: System Repair (Windows). A new **System Repair** page checks common Windows problems and fixes them. You can first pick the problem you see (Microsoft Store won't open or crashes, Store can't download or update apps, Windows Update fails, no internet, damaged system files) or run a full check.
  - Microsoft Store: whether it is installed, whether its package or the components it depends on are damaged, recent crashes, and group policies that disable it.
  - Network: whether the Store can use a system proxy on this computer (Clash, V2Ray and similar), whether TLS 1.2 is on, whether the hosts file blocks Microsoft's servers, and whether the Store's servers can be reached.
  - System: services the Store and Windows Update need that have been disabled, the system clock, updates waiting for a restart, and free space on the system drive.
  - Fixes are ticked based on what the check finds: re-register the Store, clear its cache, reinstall it, restore disabled services, remove policies that disable the Store, let the Store use a local proxy, turn on TLS 1.2, remove blocking hosts entries (backed up first), sync the clock, clear the DNS cache, reset Winsock, reset Windows Update components, repair the system image with DISM and check system files with SFC. Fixes that need administrator rights ask only once.
- The license changed from MIT to the Apache License 2.0.

## 1.8.0 - 2026-12-08

- New: shared printer repair (Windows). The **Printers** page has a new **Shared Printer Repair** view for printers shared from another computer (`\\host\printer`) that won't connect or show an error:
  - Enter the shared printer's address (or leave it empty to check only this computer), and optionally pick the error you see, such as 0x0000011b, 0x00000709, 0x00000bcb, 0x0000007e, 0x80070035 or print jobs that are stuck.
  - It checks the print spooler and the network sharing services, stuck print jobs, and connected shared printers that are offline. For the host it checks whether it can be found and reached (ports 445 and 135), whether its shares can be opened (access denied, wrong password, guest access blocked and so on), and which printers it shares.
  - When this computer shares printers with others, it also checks the Server service, the firewall's File and Printer Sharing rules and the network type.
  - Tick the fixes and run them in one go, with a single administrator prompt: restart the print spooler, clear stuck print jobs, connect to shared printers over named pipes (fixes 0x0000011b and 0x00000709), fix setting the default printer, start the network sharing services, allow sharing through the firewall, and set the network to private.
  - Fixes that lower security (installing drivers from the host, guest access, turning off the print RPC encryption requirement) are labeled and explained. They are only ticked when the check calls for them, and you confirm them again before they run.
  - Connect to a printer the host shares, or reconnect a shared printer that is offline. If connecting fails, AiTools shows the error code and its cause, and can check again with that code filled in.

## 1.7.0 - 2026-12-05

- New: tray icon and background running. AiTools shows an icon in the Windows notification area, the macOS menu bar or the Linux system tray.
  - Closing the window hides AiTools to the tray, and it keeps running in the background. The first time, a notification tells you where to find it.
  - Tray menu: **Show AiTools**, **Check for Updates**, **Minimize to tray on close** (untick it to quit when the window closes) and **Quit AiTools**.
  - On Windows and Linux, click the tray icon to open the window. Opening AiTools again or clicking its Dock icon also brings back the window.
  - While running in the background, AiTools checks for updates every 6 hours and sends a notification when a new version is available. Click the notification to open AiTools.
  - Installing an update, shutting down and logging off still quit the app normally.

## 1.6.1 - 2026-12-05

- Improved: **Update source** is now a dropdown at the bottom left that you set directly, instead of a dialog. The options are:
  - **Auto** (default): GitHub first, the gh-proxy.com mirror when GitHub can't be reached.
  - **GitHub only**: never uses a mirror.
  - **Mirror**: always checks and downloads through gh-proxy.com.
  - **Custom mirror**: enter a mirror address below the dropdown, then press **Save** or Enter. An invalid address shows an error, and Esc goes back to the previous choice.
- If you changed the mirror address in 1.6.0, the update switches you to **Custom mirror** with that address.

## 1.6.0 - 2026-12-05

- New: update source. A new **Update source** item below **Check for Updates** at the bottom left lets you choose where updates are checked and downloaded from:
  - **Auto** (default): GitHub first, a mirror when GitHub can't be reached, times out or a download stalls.
  - **GitHub only**: never uses a mirror.
  - **Mirror**: always checks and downloads through a mirror.
  - The mirror address can be changed (default `https://gh-proxy.com/`). It is put in front of the GitHub link, so other mirrors of the same kind work too. Downloads are still checked against the SHA-256, and the update window shows which mirror is in use.
- Fixed: clicking the app icon several times on Windows opened several AiTools windows. Only one AiTools runs now; opening it again brings the existing window to the front.

## 1.5.2 - 2026-12-05

- Fixed: when a printer needed a separately installed driver, clicking **Next** in the driver installer made AiTools report that no driver was found. Many driver installers are only launchers that unpack and start the real installer, then exit, so AiTools thought the installation was over.
  - Windows: AiTools waits until the installer and every program it starts (including the installer that asks for administrator rights) have exited, then checks for the new driver. If Windows hasn't registered the driver yet, it keeps checking for up to 60 seconds.
  - If the installer leaves a program running, such as a printer status monitor, AiTools continues once it finds a matching new driver instead of waiting forever.
  - macOS and Linux: AiTools keeps checking for a new driver and continues when one appears.
  - While waiting, it shows which installer is running and how long it has waited, with **I've finished installing** (check now) and **Cancel** buttons.

## 1.5.1 - 2026-12-04

- Fixed: after you clicked **Update Now**, the app quit and installed silently in the background with no progress shown ([#1](https://github.com/shine96/AiTools/issues/1)).
  - macOS, Windows portable and Linux AppImage: the new version is unpacked or copied before the app quits, with progress in the update window. After quitting, only the file swap is left and the new version opens right away.
  - Windows installer: the installer shows its progress window, then closes and opens the new version on its own, without asking you to click **Finish**.
  - The new version says "Updated to vX" when it opens. If the update didn't go through, it tells you why and offers a manual download.
  - Note: updating from 1.5.0 or earlier to 1.5.1 is still installed by the old version, so this one update still shows no install progress. Updates from 1.5.1 on show it.

## 1.5.0 - 2026-12-04

- New: AI junk cleanup supports agents popular in China:
  - **DeepSeek Harness:** logs, desktop app cache and downloaded updates, crash recovery records, session history (`~/.dsh`, follows `DSH_HOME`).
  - **ZCode (Zhipu):** logs, installed plugin cache, session database, desktop app cache (`~/.zcode`, follows `ZCODE_DATA_BASE_DIR`).
  - **WorkBuddy (Tencent):** logs and caches (`~/.workbuddy`, overseas edition `~/.workbuddy-ai`), desktop app cache, task folders it creates on its own (`~/WorkBuddy`).
  - **CodeBuddy (Tencent):** cache, logs and per-project storage of the IDE, including the China edition. For the CodeBuddy Code command-line tool: logs and diagnostics, shell snapshots, session history, file edit history and session images (`~/.codebuddy`, follows `CODEBUDDY_CONFIG_DIR`).
  - **Qoder CN and Qoder CLI (Alibaba):** cache, logs and per-project storage of the China edition IDE; diagnostic logs of Qoder CLI (`~/.qoder`, follows `QODER_CONFIG_DIR`).
  - **Lingma (Tongyi):** cache, logs and per-project storage. **iFlow CLI:** temp files and checkpoints.
- Improved: memory cleanup marks the processes of these agents as AI-related.

## 1.4.0 - 2026-12-04

- New: Linux support (x64 and ARM64), as a deb package and a portable AppImage. The AppImage version updates itself in the app.
  - Software manager: lists the apps in the app menu (deb, rpm and pacman packages, Flatpak, Snap, AppImage), uninstalls them with the matching package manager, and cleans leftovers in `~/.config`, `~/.local/share`, `~/.cache` and similar folders. Desktop environment components can't be uninstalled.
  - Memory cleanup: shows memory use, lists processes by app, and clears the system file cache (asks for an administrator password).
  - Hardware info: device, processor, memory modules, drives, graphics, displays, network adapters, battery and sound.
  - Printers: scans the local network for printers and adds them through CUPS, including driverless printing.
- New: GitHub Actions workflows **Linux Build** (builds only the Linux packages) and **Single-file Build** (Windows portable exe, a macOS universal dmg and Linux AppImage files).

## 1.3.0 - 2026-12-04

- New: Printers. Scans the local network for network printers using the IP address and subnet mask of your network adapter, or a range you enter (IP address and subnet mask). Shows each printer's model, address, protocols, whether it supports driverless printing, and whether it's already added.
- New: add a network printer in one click. Printers that support driverless printing are added directly. Otherwise AiTools uses a matching driver already on the computer. If there is none, it finds and downloads one from DriverSky (Windows), shows you the file details and digital signature before running it, and adds the printer once the driver is installed.

## 1.2.0 - 2026-12-04

- New: Hardware info. Lists this computer's processor, memory, drives, graphics, displays, network adapters, battery, sound and more, down to models and specs (for example CPU model and core count, the model and speed of each memory module, drive interface and health, display size and resolution). Copy everything in one click.
- Improved: the AI junk scan, project folder scan, software scan and hardware scan show percentage progress and what is being processed.
- Docs: the English and Japanese READMEs no longer contain Chinese.

## 1.1.1 - 2026-12-04

- Renamed: the app is now called **AiTools**, and the GitHub repository moved to https://github.com/shine96/AiTools (the old address redirects). Package names now start with `AiTools-<version>-…`.
- In-app updates replace the old version: the Windows installer removes the old "AI Cleaner" shortcuts, and on macOS updates from this version on rename `AI Cleaner.app` to `AiTools.app`.

## 1.1.0 - 2026-12-04

- New: Memory cleanup. Shows live memory use (used, cached, free, swap) and frees memory in one click. On macOS it clears the system disk cache and asks for an administrator password. On Windows it trims the memory of all processes and clears the system standby cache, which needs administrator rights.
- New: lists the processes using memory, grouped by app, and marks AI-related ones such as MCP servers and agent CLIs, plus "possible leftover" processes still running after their tool quit. Tick them to end them in one go. System processes and AiTools itself are protected.

## 1.0.5 - 2026-12-03

- Fixed: on Windows, apps you installed yourself were listed as system apps. Now only system components published by Microsoft and built-in Windows apps count as system apps.
- Fixed: on Windows, some apps showed only a GUID instead of a name. Names are now read from the app package manifest and resource files. Internal Windows components whose names can't be read are no longer listed.
- Improved: on Windows, system apps that can be removed can now be ticked for uninstalling, with a red warning in the confirmation window. Components Windows doesn't allow removing still can't be ticked, and the reason is shown.
- Improved: selecting all under **All** doesn't tick system apps. Switch to **System apps** to select them.
- Improved: apps that only provide a silent uninstall command can now be uninstalled.

## 1.0.4 - 2026-12-03

- Fixed: on Windows, an app still showed as uninstalled after you clicked **Cancel** in its uninstaller. AiTools now waits for the uninstaller to finish and checks that the app is really gone. When you cancel, it shows **Canceled** and leaves the leftover files alone.
- Fixed: clicking **No** in the UAC prompt, or **Cancel** in the macOS password dialog, now shows **Canceled** instead of **Failed**.
- Fixed: the 32-bit version didn't find 64-bit apps on 64-bit Windows.

## 1.0.3 - 2026-12-03

- New: update check. At launch AiTools checks GitHub for the latest version and shows its changelog. You can also click **Check for Updates** at the bottom left.
- New: after you click **Later**, a **New version** badge appears at the top right of the title bar. Click it to open the update window again.
- New: in-app updates. **Update Now** downloads the right package for your system and chip (with progress, cancelable, SHA-256 verified), installs it and reopens the app.

## 1.0.2 - 2026-12-03

- New: cleaning shows a progress bar with the percentage, items processed, space freed, failed items and the current file.
- Improved: the Windows title bar is now dark to match the app.
- Docs: the README explains what to do when "SmartScreen can't be reached right now" appears.

## 1.0.1 - 2026-12-03

- First public release: AI junk cleanup, software manager (including system apps), one-click uninstall with leftover cleanup.
- Runs on Windows x64, x86 and ARM64, and on macOS with Intel or Apple Silicon.
