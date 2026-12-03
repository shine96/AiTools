# AI Cleaner

AI Cleaner is a desktop app for macOS and Windows, built with Electron. It does two things:

- **AI junk cleanup.** It finds caches, logs, session files and temporary files left by AI agent tools.
- **Software management.** It lists every installed app, system apps included, and can uninstall the ones you select in one click. It also removes the files those apps leave behind.

## Run and package

```bash
npm install
npm start            # run in development
npm run check        # read-only self-test (scans only, deletes nothing)
npm run dist:mac     # build the macOS .dmg / .zip
npm run dist:win     # build the Windows installer and portable .exe (best built on Windows or in CI)
```

## Automated builds and releases (GitHub Actions)

`.github/workflows/release.yml` builds six versions in parallel:

| Build | Files |
|---|---|
| Windows x64 (Intel / AMD) | `AI-Cleaner-<ver>-win-x64-setup.exe`, `-portable.exe` |
| Windows x86 (32-bit, built with Electron 43, the last version with 32-bit Windows support) | `AI-Cleaner-<ver>-win-ia32-setup.exe`, `-portable.exe` |
| Windows ARM64 | `AI-Cleaner-<ver>-win-arm64-setup.exe`, `-portable.exe` |
| macOS Intel | `AI-Cleaner-<ver>-mac-x64.dmg`, `.zip` |
| macOS Apple Silicon (M chips) | `AI-Cleaner-<ver>-mac-arm64.dmg`, `.zip` |

To publish a release, push a version tag. The version number comes from the tag, so you don't need to edit `package.json`:

```bash
git tag v1.0.0
git push origin v1.0.0
```

The workflow then creates a Release on GitHub with all the installers attached. You can also run it by hand from the Actions page (Run workflow). That only builds the files; download them from that run's Artifacts.

The installers aren't signed with a paid certificate. On macOS, if the app is reported as "damaged", run `xattr -cr "/Applications/AI Cleaner.app"`. On Windows SmartScreen, click "More info" and then "Run anyway".

## AI junk cleanup

| Tool | What it cleans |
|---|---|
| Claude Code | shell-snapshots, todos, debug, statsig, session-env, MCP logs; transcripts, file-history, backups (caution) |
| Claude Desktop | Chromium caches, logs; scratch-workspaces, vm_bundles (caution) |
| Codex CLI / Gemini CLI / Qwen Code | logs, tmp; session history (caution) |
| Cursor / Windsurf / Trae / Trae CN / Kiro / Qoder / VS Code | Cache, CachedData, logs; workspaceStorage (caution) |
| Cline / Roo Code / Kilo Code | task history and screenshots (caution) |
| MCP dependencies | npx cache; uv cache, Playwright and Puppeteer browsers (caution) |
| Project folders (you pick the folder) | `.aider*`, `__pycache__` and other Python caches, `.DS_Store`; Claude Code worktrees, `.specstory`, `*.orig/*.rej/*.bak`, `node_modules` (caution) |

- **Safe** items are only caches and logs, which the tools rebuild. They are selected by default.
- **Caution** items are session history, VM images and other large downloads. They are not selected by default.
- **Keep last N days.** Session and log items modified in the last N days are skipped. The default is 7.
- **Trash by default.** Deleted items go to the Trash or Recycle Bin and can be restored. Permanent deletion is a separate option you have to tick.
- **Safety checks.** The app only deletes paths that came from the latest scan. It refuses the home folder, system folders and other paths that are too shallow.

## Software management

- **macOS** scans `/Applications`, `~/Applications`, `/System/Applications` and `/System/Library/CoreServices`.
  - Each app is tagged by source: System, App Store, Homebrew or Manual install.
  - Apps under `/System` or protected by SIP (`restricted` flag) are listed but can't be uninstalled.
  - Uninstalling first quits the app. Homebrew apps go through `brew uninstall --cask`. Other apps are moved to the Trash. If an app needs admin rights, Finder deletes it and asks for your password.
  - Leftovers are searched for under `~/Library` (Application Support, Caches, Preferences, Containers, Saved Application State and others), matched by bundle ID.
- **Windows** reads the registry Uninstall keys (HKLM, WOW6432Node and HKCU) and runs `Get-AppxPackage`, so it lists both desktop programs and Store/UWP apps.
  - System components and non-removable system apps are tagged and can't be uninstalled.
  - MSI installs are removed with `msiexec /x {GUID} /qb`. Inno Setup and NSIS installers get silent flags added. Other uninstallers use the command from the registry.
  - Apps installed for all users go through `Start-Process -Verb RunAs`, which shows a UAC prompt.
  - Leftovers are searched for in `%APPDATA%`, `%LOCALAPPDATA%`, `%ProgramData%` and `Packages`.

## Code layout

```
main.js            main process, IPC (re-checks every path the window asks to delete)
preload.js         API exposed to the window
src/junk-rules.js  AI junk rules (add new tools here)
src/junk.js        scanning and deletion
src/apps-mac.js    macOS app scan and uninstall
src/apps-win.js    Windows app scan and uninstall
renderer/          UI (plain HTML/CSS/JS, SVG icons)
build/icon.svg     app icon source (icon.png is rendered from it)
```
