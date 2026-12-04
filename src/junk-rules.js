// AI Agent / AI IDE 产生的垃圾文件规则
//
// 每条规则：
//   id, tool(所属工具), name, desc
//   risk: 'safe'    —— 纯缓存/日志，删除后会自动重建，默认勾选
//         'caution' —— 会话记录/历史/大型下载物，删除后不可恢复（或需重新下载），默认不勾选
//   ageFilter: true —— 受“保留最近 N 天”设置影响
//   targets(ctx): 返回 Promise<string[]> 待清理的路径（可以是整个目录，也可以是目录下的子项）
const path = require('path');
const os = require('os');
const { children, childrenDeep } = require('./fsutil');

function makeCtx() {
  const home = os.homedir();
  const platform = process.platform;
  const env = process.env;
  let appData, localAppData, caches, logs;
  if (platform === 'darwin') {
    appData = path.join(home, 'Library', 'Application Support');
    localAppData = appData;
    caches = path.join(home, 'Library', 'Caches');
    logs = path.join(home, 'Library', 'Logs');
  } else if (platform === 'win32') {
    appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    caches = localAppData;
    logs = localAppData;
  } else {
    appData = env.XDG_CONFIG_HOME || path.join(home, '.config');
    localAppData = appData;
    caches = env.XDG_CACHE_HOME || path.join(home, '.cache');
    logs = caches;
  }
  return { home, platform, appData, localAppData, caches, logs };
}

const j = path.join;
const kids = (dir) => () => children(dir);
const whole = (...ps) => async () => ps;

// 基于 VS Code / Electron 的 AI IDE，缓存目录结构相同
const ELECTRON_IDES = [
  ['cursor', 'Cursor'],
  ['windsurf', 'Windsurf'],
  ['trae', 'Trae'],
  ['trae-cn', 'Trae CN'],
  ['kiro', 'Kiro'],
  ['qoder', 'Qoder'],
  // 国内版的应用数据目录名没有官方说明，常见的两种写法都检查（不存在的目录会被跳过）
  ['qoder-cn', 'Qoder CN'],
  ['qodercn', 'QoderCN'],
  ['codebuddy', 'CodeBuddy'],
  ['codebuddy-cn', 'CodeBuddy CN'],
  ['codebuddycn', 'CodeBuddyCN'],
  ['lingma', 'Lingma'],
  ['zcode', 'ZCode'],
  ['workbuddy', 'WorkBuddy'],
  ['vscode', 'Code'],
];
const ELECTRON_CACHE_DIRS = ['Cache', 'CachedData', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'CachedExtensionVSIXs', 'CachedProfilesData', 'Crashpad/completed', 'logs', 'Service Worker/CacheStorage'];

function buildRules(ctx) {
  const { home, appData, localAppData, caches, logs, platform } = ctx;
  const rules = [];
  const add = (r) => rules.push(r);

  // ---------------- Claude Code CLI ----------------
  const claude = j(home, '.claude');
  add({ id: 'cc-shell', tool: 'Claude Code', name: 'Shell 快照', risk: 'safe',
    desc: '~/.claude/shell-snapshots，每次会话生成的 shell 环境快照', targets: kids(j(claude, 'shell-snapshots')) });
  add({ id: 'cc-todos', tool: 'Claude Code', name: 'Todo 临时文件', risk: 'safe', ageFilter: true,
    desc: '~/.claude/todos，历史会话的任务列表', targets: kids(j(claude, 'todos')) });
  add({ id: 'cc-debug', tool: 'Claude Code', name: '调试日志', risk: 'safe', ageFilter: true,
    desc: '~/.claude/debug', targets: kids(j(claude, 'debug')) });
  add({ id: 'cc-statsig', tool: 'Claude Code', name: '遥测/特性开关缓存', risk: 'safe',
    desc: '~/.claude/statsig', targets: kids(j(claude, 'statsig')) });
  add({ id: 'cc-session-env', tool: 'Claude Code', name: '会话环境残留', risk: 'safe', ageFilter: true,
    desc: '~/.claude/session-env', targets: kids(j(claude, 'session-env')) });
  add({ id: 'cc-mcp-logs', tool: 'Claude Code', name: 'MCP 服务日志', risk: 'safe', ageFilter: true,
    desc: 'claude-cli-nodejs 缓存目录下的 MCP 日志',
    targets: async () => [
      ...(await children(j(caches, 'claude-cli-nodejs'))),
      ...(platform === 'win32' ? await children(j(localAppData, 'claude-cli-nodejs', 'Cache')) : []),
    ] });
  add({ id: 'cc-transcripts', tool: 'Claude Code', name: '会话记录 (transcripts)', risk: 'caution', ageFilter: true,
    desc: '~/.claude/projects/*/*.jsonl，删除后无法 --resume 这些旧会话',
    targets: () => childrenDeep(j(claude, 'projects'), 2) });
  add({ id: 'cc-file-history', tool: 'Claude Code', name: '文件编辑历史 (rewind)', risk: 'caution', ageFilter: true,
    desc: '~/.claude/file-history，用于回滚会话中的文件修改', targets: kids(j(claude, 'file-history')) });
  add({ id: 'cc-backups', tool: 'Claude Code', name: '配置备份', risk: 'caution', ageFilter: true,
    desc: '~/.claude/backups', targets: kids(j(claude, 'backups')) });

  // ---------------- Claude Desktop ----------------
  const cd = j(appData, 'Claude');
  add({ id: 'cd-cache', tool: 'Claude Desktop', name: '应用缓存', risk: 'safe',
    desc: 'Cache / Code Cache / GPUCache 等 Chromium 缓存',
    targets: whole(...['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'GPUPersistentCache', 'Shared Dictionary'].map((d) => j(cd, d))) });
  add({ id: 'cd-logs', tool: 'Claude Desktop', name: '日志', risk: 'safe', ageFilter: true,
    desc: 'Claude Desktop 日志文件',
    targets: async () => [...(await children(j(logs, 'Claude'))), ...(await children(j(cd, 'logs')))] });
  add({ id: 'cd-scratch', tool: 'Claude Desktop', name: '临时工作区 (scratch-workspaces)', risk: 'caution', ageFilter: true,
    desc: 'Agent 运行时创建的临时工作目录', targets: kids(j(cd, 'scratch-workspaces')) });
  add({ id: 'cd-vm', tool: 'Claude Desktop', name: '虚拟机镜像 (vm_bundles)', risk: 'caution',
    desc: '本地 Agent 沙箱镜像，体积很大；删除后下次使用会重新下载', targets: kids(j(cd, 'vm_bundles')) });

  // ---------------- OpenAI Codex CLI ----------------
  const codex = j(home, '.codex');
  add({ id: 'codex-log', tool: 'Codex CLI', name: '日志', risk: 'safe', ageFilter: true,
    desc: '~/.codex/log', targets: kids(j(codex, 'log')) });
  add({ id: 'codex-sessions', tool: 'Codex CLI', name: '会话记录', risk: 'caution', ageFilter: true,
    desc: '~/.codex/sessions 与 archived_sessions',
    targets: async () => [...(await childrenDeep(j(codex, 'sessions'), 3)), ...(await children(j(codex, 'archived_sessions')))] });

  // ---------------- Gemini CLI / Qwen Code ----------------
  add({ id: 'gemini-tmp', tool: 'Gemini CLI', name: '临时文件与检查点', risk: 'safe', ageFilter: true,
    desc: '~/.gemini/tmp', targets: kids(j(home, '.gemini', 'tmp')) });
  add({ id: 'qwen-tmp', tool: 'Qwen Code', name: '临时文件', risk: 'safe', ageFilter: true,
    desc: '~/.qwen/tmp', targets: kids(j(home, '.qwen', 'tmp')) });

  // ---------------- 国内 Agent ----------------
  // DeepSeek Harness（dsh）：数据目录 ~/.dsh，可用 DSH_HOME 修改
  const dsh = process.env.DSH_HOME || j(home, '.dsh');
  const dshUd = j(dsh, 'electron-user-data');
  add({ id: 'dsh-logs', tool: 'DeepSeek Harness', name: '日志', risk: 'safe', ageFilter: true,
    desc: '~/.dsh/logs', targets: kids(j(dsh, 'logs')) });
  add({ id: 'dsh-cache', tool: 'DeepSeek Harness', name: '桌面版缓存', risk: 'safe',
    desc: '~/.dsh/electron-user-data 下的 Cache、Code Cache、GPUCache 等 Chromium 缓存，以及已下载的更新包',
    targets: whole(...['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'Shared Dictionary', 'next-updates'].map((d) => j(dshUd, d))) });
  add({ id: 'dsh-recovery', tool: 'DeepSeek Harness', name: '崩溃恢复记录', risk: 'caution', ageFilter: true,
    desc: '~/.dsh/recovery，异常退出时保存的恢复数据', targets: kids(j(dsh, 'recovery')) });
  add({ id: 'dsh-sessions', tool: 'DeepSeek Harness', name: '会话记录', risk: 'caution', ageFilter: true,
    desc: '~/.dsh/sessions/<项目>/<会话>，删除后无法恢复这些旧会话', targets: () => childrenDeep(j(dsh, 'sessions'), 2) });

  // 智谱 ZCode：数据目录 ~/.zcode，可用 ZCODE_DATA_BASE_DIR 修改（数据写在它下面的 .zcode/）
  const zcode = j(process.env.ZCODE_DATA_BASE_DIR || home, '.zcode');
  add({ id: 'zcode-logs', tool: 'ZCode', name: '日志', risk: 'safe', ageFilter: true,
    desc: 'ZCode 的调试日志和模型请求日志',
    targets: async () => [
      ...(process.env.ZCODE_LOG_DIR ? await children(process.env.ZCODE_LOG_DIR) : []),
      ...(await children(j(zcode, 'logs'))), ...(await children(j(zcode, 'cli', 'logs'))), ...(await children(j(zcode, 'v2', 'logs'))),
    ] });
  add({ id: 'zcode-plugin-cache', tool: 'ZCode', name: '插件安装缓存', risk: 'caution',
    desc: '~/.zcode/cli/plugins/cache，已安装插件的各个版本；删除后需要重新安装插件', targets: kids(j(zcode, 'cli', 'plugins', 'cache')) });
  add({ id: 'zcode-sessions', tool: 'ZCode', name: '会话数据库', risk: 'caution',
    desc: '~/.zcode/cli/db，全部 CLI 会话记录；删除后无法恢复任何旧会话',
    targets: whole(process.env.ZCODE_SESSION_DB_PATH ? path.dirname(process.env.ZCODE_SESSION_DB_PATH) : j(zcode, 'cli', 'db')) });

  // 腾讯 WorkBuddy：配置目录 ~/.workbuddy（海外版 ~/.workbuddy-ai），默认工作空间 ~/WorkBuddy
  for (const [dir, label] of [['.workbuddy', 'WorkBuddy'], ['.workbuddy-ai', 'WorkBuddy（海外版）']]) {
    add({ id: `${dir.slice(1)}-logs`, tool: label, name: '日志与缓存', risk: 'safe', ageFilter: true,
      desc: `~/${dir} 下的日志、缓存和临时文件`,
      targets: async () => [...(await children(j(home, dir, 'logs'))), ...(await children(j(home, dir, 'cache'))), ...(await children(j(home, dir, 'tmp')))] });
  }
  add({ id: 'workbuddy-tasks', tool: 'WorkBuddy', name: '任务工作目录', risk: 'caution', ageFilter: true,
    desc: '~/WorkBuddy，没有指定工作目录时每个任务自动创建的文件夹，里面有任务的产出文件',
    targets: kids(j(home, 'WorkBuddy')) });

  // 腾讯 CodeBuddy Code（CLI）：~/.codebuddy，可用 CODEBUDDY_CONFIG_DIR 修改
  const cb = process.env.CODEBUDDY_CONFIG_DIR || j(home, '.codebuddy');
  add({ id: 'cbc-logs', tool: 'CodeBuddy Code', name: '日志与诊断数据', risk: 'safe', ageFilter: true,
    desc: '~/.codebuddy 下的 logs、traces、diagnostics、debug',
    targets: async () => [...(await children(j(cb, 'logs'))), ...(await children(j(cb, 'traces'))), ...(await children(j(cb, 'diagnostics'))),
      ...(await children(j(cb, 'debug'))), ...(process.env.CODEBUDDY_CODE_DEBUG_LOGS_DIR ? await children(process.env.CODEBUDDY_CODE_DEBUG_LOGS_DIR) : [])] });
  add({ id: 'cbc-shell', tool: 'CodeBuddy Code', name: 'Shell 快照', risk: 'safe',
    desc: '~/.codebuddy/shell-snapshots，每次会话生成的 shell 环境快照', targets: kids(j(cb, 'shell-snapshots')) });
  add({ id: 'cbc-sessions', tool: 'CodeBuddy Code', name: '会话记录', risk: 'caution', ageFilter: true,
    desc: '~/.codebuddy/projects 下各项目的会话记录和工具输出，删除后无法 /resume 这些旧会话', targets: () => childrenDeep(j(cb, 'projects'), 2) });
  add({ id: 'cbc-file-history', tool: 'CodeBuddy Code', name: '文件编辑历史 (rewind)', risk: 'caution', ageFilter: true,
    desc: '~/.codebuddy/file-history，用于回滚会话中的文件修改', targets: kids(j(cb, 'file-history')) });
  add({ id: 'cbc-blobs', tool: 'CodeBuddy Code', name: '会话图片', risk: 'caution', ageFilter: true,
    desc: '~/.codebuddy/blobs，会话中的图片和截图', targets: kids(j(cb, 'blobs')) });

  // 阿里 Qoder CLI：~/.qoder，可用 QODER_CONFIG_DIR 修改
  const qoder = process.env.QODER_CONFIG_DIR || j(home, '.qoder');
  add({ id: 'qoder-cli-logs', tool: 'Qoder CLI', name: '诊断日志', risk: 'safe', ageFilter: true,
    desc: '~/.qoder/logs 下的运行日志和会话日志',
    targets: async () => [...(await children(j(qoder, 'logs', 'runs'))), ...(await children(j(qoder, 'logs', 'sessions')))] });

  // 心流 iFlow CLI（基于 Gemini CLI，目录结构相同）
  add({ id: 'iflow-tmp', tool: 'iFlow CLI', name: '临时文件与检查点', risk: 'safe', ageFilter: true,
    desc: '~/.iflow/tmp', targets: kids(j(home, '.iflow', 'tmp')) });

  // ---------------- AI IDE（Electron 系） ----------------
  for (const [id, dir] of ELECTRON_IDES) {
    const base = j(appData, dir);
    const label = dir === 'Code' ? 'VS Code' : dir;
    add({ id: `${id}-cache`, tool: label, name: '缓存与日志', risk: 'safe',
      desc: `${dir}/ 下的 Cache、CachedData、logs 等`, targets: whole(...ELECTRON_CACHE_DIRS.map((d) => j(base, d))) });
    add({ id: `${id}-ws`, tool: label, name: '工作区存储 (workspaceStorage)', risk: 'caution', ageFilter: true,
      desc: '每个打开过的项目一份，包含 AI 聊天记录与索引；旧项目的可以清理',
      targets: kids(j(base, 'User', 'workspaceStorage')) });
    // Cline / Roo Code 等插件的任务记录（含截图、完整上下文，通常很大）
    for (const [ext, extName] of [['saoudrizwan.claude-dev', 'Cline'], ['rooveterinaryinc.roo-cline', 'Roo Code'], ['kilocode.kilo-code', 'Kilo Code']]) {
      add({ id: `${id}-${extName}`, tool: label, name: `${extName} 任务记录`, risk: 'caution', ageFilter: true,
        desc: `${extName} 插件保存的任务上下文与截图`,
        targets: kids(j(base, 'User', 'globalStorage', ext, 'tasks')) });
    }
  }
  add({ id: 'cursor-home-logs', tool: 'Cursor', name: '扩展日志', risk: 'safe', ageFilter: true,
    desc: '~/.cursor 下的日志', targets: kids(j(home, '.cursor', 'logs')) });
  add({ id: 'codeium-logs', tool: 'Windsurf', name: 'Codeium 日志/缓存', risk: 'safe', ageFilter: true,
    desc: '~/.codeium 下的日志与语言服务缓存',
    targets: async () => [...(await children(j(home, '.codeium', 'logs'))), ...(await children(j(home, '.codeium', 'windsurf', 'logs')))] });

  // ---------------- MCP / Agent 依赖缓存 ----------------
  add({ id: 'npx-cache', tool: 'MCP 依赖', name: 'npx 临时包缓存', risk: 'safe',
    desc: 'MCP Server 常用 npx 启动，会缓存大量包（~/.npm/_npx）',
    targets: kids(platform === 'win32' ? j(localAppData, 'npm-cache', '_npx') : j(home, '.npm', '_npx')) });
  add({ id: 'uv-cache', tool: 'MCP 依赖', name: 'uv/uvx 缓存', risk: 'caution',
    desc: 'Python 版 MCP Server 用 uvx 启动时的缓存，删除后需重新下载',
    targets: whole(platform === 'win32' ? j(localAppData, 'uv', 'cache') : j(home, '.cache', 'uv')) });
  add({ id: 'playwright', tool: 'MCP 依赖', name: 'Playwright 浏览器', risk: 'caution',
    desc: 'Playwright MCP / 浏览器 Agent 下载的 Chromium/Firefox/WebKit，删除后需重新下载',
    targets: kids(platform === 'darwin' ? j(caches, 'ms-playwright') : platform === 'win32' ? j(localAppData, 'ms-playwright') : j(caches, 'ms-playwright')) });
  add({ id: 'puppeteer', tool: 'MCP 依赖', name: 'Puppeteer 浏览器', risk: 'caution',
    desc: '~/.cache/puppeteer', targets: kids(j(home, '.cache', 'puppeteer')) });

  return rules;
}

// ---------------- 项目目录扫描（用户选择目录后递归查找） ----------------
// match(name, isDir) → 返回 { id, name, risk } 或 null
const PROJECT_PATTERNS = [
  { id: 'aider', name: 'Aider 历史/缓存', risk: 'safe', test: (n) => /^\.aider\.(chat\.history\.md|input\.history|llm\.history|tags\.cache\.v\d+)$/.test(n) },
  { id: 'cc-worktrees', name: 'Claude Code worktrees', risk: 'caution', dir: true, test: (n, p) => n === 'worktrees' && path.basename(path.dirname(p)) === '.claude' },
  { id: 'specstory', name: 'SpecStory AI 对话记录', risk: 'caution', dir: true, test: (n) => n === '.specstory' },
  { id: 'pycache', name: 'Python 缓存 (__pycache__ 等)', risk: 'safe', dir: true, test: (n) => ['__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache'].includes(n) },
  { id: 'ds-store', name: '系统垃圾 (.DS_Store / Thumbs.db)', risk: 'safe', test: (n) => n === '.DS_Store' || n === 'Thumbs.db' },
  { id: 'orig-rej', name: '补丁残留 (*.orig / *.rej / *.bak)', risk: 'caution', test: (n) => /\.(orig|rej|bak)$/.test(n) },
  { id: 'node-modules', name: 'node_modules（可重新安装）', risk: 'caution', dir: true, test: (n) => n === 'node_modules' },
];
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', 'Library', '.Trash', 'AppData']);

module.exports = { makeCtx, buildRules, PROJECT_PATTERNS, SKIP_DIRS };
