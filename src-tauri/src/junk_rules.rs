//! AI Agent / AI IDE 产生的垃圾文件规则
//!   risk: safe —— 纯缓存/日志，默认勾选；caution —— 会话记录、历史、大型下载物，默认不勾选
//!   age: true —— 受「保留最近 N 天」设置影响
use crate::util::{children, children_deep, home};
use std::path::{Path, PathBuf};

pub enum Target { Kids(PathBuf), Whole(PathBuf), Deep(PathBuf, usize) }
use Target::*;
impl Target {
    pub fn paths(&self) -> Vec<PathBuf> {
        match self { Kids(p) => children(p), Whole(p) => vec![p.clone()], Deep(p, n) => children_deep(p, *n) }
    }
}
pub struct Rule { pub id: String, pub tool: String, pub name: String, pub desc: String, pub safe: bool, pub age: bool, pub targets: Vec<Target> }

fn env(k: &str) -> Option<PathBuf> { std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from) }
fn j(p: &Path, parts: &[&str]) -> PathBuf { let mut p = p.to_path_buf(); for x in parts { p.push(x); } p }

const ELECTRON_IDES: &[(&str, &str)] = &[("cursor", "Cursor"), ("windsurf", "Windsurf"), ("trae", "Trae"), ("trae-cn", "Trae CN"), ("kiro", "Kiro"), ("qoder", "Qoder"),
    // 国内版的应用数据目录名没有官方说明，常见的两种写法都检查（不存在的目录会被跳过）
    ("qoder-cn", "Qoder CN"), ("qodercn", "QoderCN"), ("codebuddy", "CodeBuddy"), ("codebuddy-cn", "CodeBuddy CN"), ("codebuddycn", "CodeBuddyCN"),
    ("lingma", "Lingma"), ("zcode", "ZCode"), ("workbuddy", "WorkBuddy"), ("vscode", "Code")];
const ELECTRON_CACHE_DIRS: &[&str] = &["Cache", "CachedData", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache",
    "CachedExtensionVSIXs", "CachedProfilesData", "Crashpad/completed", "logs", "Service Worker/CacheStorage"];

pub fn build_rules() -> Vec<Rule> {
    let home = home();
    let (app_data, local, caches, logs) = if cfg!(target_os = "macos") {
        let l = home.join("Library");
        (l.join("Application Support"), l.join("Application Support"), l.join("Caches"), l.join("Logs"))
    } else if cfg!(windows) {
        let local = env("LOCALAPPDATA").unwrap_or_else(|| j(&home, &["AppData", "Local"]));
        (env("APPDATA").unwrap_or_else(|| j(&home, &["AppData", "Roaming"])), local.clone(), local.clone(), local)
    } else {
        let c = env("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config"));
        let k = env("XDG_CACHE_HOME").unwrap_or_else(|| home.join(".cache"));
        (c.clone(), c, k.clone(), k)
    };
    let mut rules: Vec<Rule> = vec![];
    let mut add = |id: &str, tool: &str, name: &str, safe: bool, age: bool, desc: &str, targets: Vec<Target>| rules.push(Rule {
        id: id.into(), tool: tool.into(), name: name.into(), desc: desc.into(), safe, age, targets });
    let kids = |b: &Path, p: &[&str]| Kids(j(b, p));
    let (safe, caution, aged, always) = (true, false, true, false);

    // ---- Claude Code CLI ----
    let c = home.join(".claude");
    let t = "Claude Code";
    add("cc-shell", t, "Shell 快照", safe, always, "~/.claude/shell-snapshots，每次会话生成的 shell 环境快照", vec![kids(&c, &["shell-snapshots"])]);
    add("cc-todos", t, "Todo 临时文件", safe, aged, "~/.claude/todos，历史会话的任务列表", vec![kids(&c, &["todos"])]);
    add("cc-debug", t, "调试日志", safe, aged, "~/.claude/debug", vec![kids(&c, &["debug"])]);
    add("cc-statsig", t, "遥测/特性开关缓存", safe, always, "~/.claude/statsig", vec![kids(&c, &["statsig"])]);
    add("cc-session-env", t, "会话环境残留", safe, aged, "~/.claude/session-env", vec![kids(&c, &["session-env"])]);
    let mut mcp = vec![kids(&caches, &["claude-cli-nodejs"])];
    if cfg!(windows) { mcp.push(kids(&local, &["claude-cli-nodejs", "Cache"])); }
    add("cc-mcp-logs", t, "MCP 服务日志", safe, aged, "claude-cli-nodejs 缓存目录下的 MCP 日志", mcp);
    add("cc-transcripts", t, "会话记录 (transcripts)", caution, aged, "~/.claude/projects/*/*.jsonl，删除后无法 --resume 这些旧会话", vec![Deep(c.join("projects"), 2)]);
    add("cc-file-history", t, "文件编辑历史 (rewind)", caution, aged, "~/.claude/file-history，用于回滚会话中的文件修改", vec![kids(&c, &["file-history"])]);
    add("cc-backups", t, "配置备份", caution, aged, "~/.claude/backups", vec![kids(&c, &["backups"])]);

    // ---- Claude Desktop ----
    let cd = app_data.join("Claude");
    let t = "Claude Desktop";
    add("cd-cache", t, "应用缓存", safe, always, "Cache / Code Cache / GPUCache 等 Chromium 缓存",
        ["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "GraphiteDawnCache", "GPUPersistentCache", "Shared Dictionary"].iter().map(|d| Whole(cd.join(d))).collect());
    add("cd-logs", t, "日志", safe, aged, "Claude Desktop 日志文件", vec![kids(&logs, &["Claude"]), kids(&cd, &["logs"])]);
    add("cd-scratch", t, "临时工作区 (scratch-workspaces)", caution, aged, "Agent 运行时创建的临时工作目录", vec![kids(&cd, &["scratch-workspaces"])]);
    add("cd-vm", t, "虚拟机镜像 (vm_bundles)", caution, always, "本地 Agent 沙箱镜像，体积很大；删除后下次使用会重新下载", vec![kids(&cd, &["vm_bundles"])]);

    // ---- Codex / Gemini / Qwen ----
    let x = home.join(".codex");
    add("codex-log", "Codex CLI", "日志", safe, aged, "~/.codex/log", vec![kids(&x, &["log"])]);
    add("codex-sessions", "Codex CLI", "会话记录", caution, aged, "~/.codex/sessions 与 archived_sessions", vec![Deep(x.join("sessions"), 3), kids(&x, &["archived_sessions"])]);
    add("gemini-tmp", "Gemini CLI", "临时文件与检查点", safe, aged, "~/.gemini/tmp", vec![kids(&home, &[".gemini", "tmp"])]);
    add("qwen-tmp", "Qwen Code", "临时文件", safe, aged, "~/.qwen/tmp", vec![kids(&home, &[".qwen", "tmp"])]);

    // ---- DeepSeek Harness：~/.dsh，可用 DSH_HOME 修改 ----
    let d = env("DSH_HOME").unwrap_or_else(|| home.join(".dsh"));
    let ud = d.join("electron-user-data");
    let t = "DeepSeek Harness";
    add("dsh-logs", t, "日志", safe, aged, "~/.dsh/logs", vec![kids(&d, &["logs"])]);
    add("dsh-cache", t, "桌面版缓存", safe, always, "~/.dsh/electron-user-data 下的 Cache、Code Cache、GPUCache 等 Chromium 缓存，以及已下载的更新包",
        ["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "GraphiteDawnCache", "Shared Dictionary", "next-updates"].iter().map(|x| Whole(ud.join(x))).collect());
    add("dsh-recovery", t, "崩溃恢复记录", caution, aged, "~/.dsh/recovery，异常退出时保存的恢复数据", vec![kids(&d, &["recovery"])]);
    add("dsh-sessions", t, "会话记录", caution, aged, "~/.dsh/sessions/<项目>/<会话>，删除后无法恢复这些旧会话", vec![Deep(d.join("sessions"), 2)]);

    // ---- 智谱 ZCode：~/.zcode，可用 ZCODE_DATA_BASE_DIR 修改 ----
    let z = env("ZCODE_DATA_BASE_DIR").unwrap_or_else(|| home.clone()).join(".zcode");
    let mut zl: Vec<Target> = env("ZCODE_LOG_DIR").map(Kids).into_iter().collect();
    zl.extend([kids(&z, &["logs"]), kids(&z, &["cli", "logs"]), kids(&z, &["v2", "logs"])]);
    add("zcode-logs", "ZCode", "日志", safe, aged, "ZCode 的调试日志和模型请求日志", zl);
    add("zcode-plugin-cache", "ZCode", "插件安装缓存", caution, always, "~/.zcode/cli/plugins/cache，已安装插件的各个版本；删除后需要重新安装插件", vec![kids(&z, &["cli", "plugins", "cache"])]);
    let db = env("ZCODE_SESSION_DB_PATH").and_then(|p| p.parent().map(|x| x.to_path_buf())).unwrap_or_else(|| j(&z, &["cli", "db"]));
    add("zcode-sessions", "ZCode", "会话数据库", caution, always, "~/.zcode/cli/db，全部 CLI 会话记录；删除后无法恢复任何旧会话", vec![Whole(db)]);

    // ---- 腾讯 WorkBuddy ----
    for (dir, label) in [(".workbuddy", "WorkBuddy"), (".workbuddy-ai", "WorkBuddy（海外版）")] {
        add(&format!("{}-logs", &dir[1..]), label, "日志与缓存", safe, aged, &format!("~/{dir} 下的日志、缓存和临时文件"),
            vec![kids(&home, &[dir, "logs"]), kids(&home, &[dir, "cache"]), kids(&home, &[dir, "tmp"])]);
    }
    add("workbuddy-tasks", "WorkBuddy", "任务工作目录", caution, aged, "~/WorkBuddy，没有指定工作目录时每个任务自动创建的文件夹，里面有任务的产出文件", vec![kids(&home, &["WorkBuddy"])]);

    // ---- 腾讯 CodeBuddy Code：~/.codebuddy，可用 CODEBUDDY_CONFIG_DIR 修改 ----
    let b = env("CODEBUDDY_CONFIG_DIR").unwrap_or_else(|| home.join(".codebuddy"));
    let t = "CodeBuddy Code";
    let mut bl = vec![kids(&b, &["logs"]), kids(&b, &["traces"]), kids(&b, &["diagnostics"]), kids(&b, &["debug"])];
    bl.extend(env("CODEBUDDY_CODE_DEBUG_LOGS_DIR").map(Kids));
    add("cbc-logs", t, "日志与诊断数据", safe, aged, "~/.codebuddy 下的 logs、traces、diagnostics、debug", bl);
    add("cbc-shell", t, "Shell 快照", safe, always, "~/.codebuddy/shell-snapshots，每次会话生成的 shell 环境快照", vec![kids(&b, &["shell-snapshots"])]);
    add("cbc-sessions", t, "会话记录", caution, aged, "~/.codebuddy/projects 下各项目的会话记录和工具输出，删除后无法 /resume 这些旧会话", vec![Deep(b.join("projects"), 2)]);
    add("cbc-file-history", t, "文件编辑历史 (rewind)", caution, aged, "~/.codebuddy/file-history，用于回滚会话中的文件修改", vec![kids(&b, &["file-history"])]);
    add("cbc-blobs", t, "会话图片", caution, aged, "~/.codebuddy/blobs，会话中的图片和截图", vec![kids(&b, &["blobs"])]);

    // ---- Qoder CLI / iFlow CLI ----
    let q = env("QODER_CONFIG_DIR").unwrap_or_else(|| home.join(".qoder"));
    add("qoder-cli-logs", "Qoder CLI", "诊断日志", safe, aged, "~/.qoder/logs 下的运行日志和会话日志", vec![kids(&q, &["logs", "runs"]), kids(&q, &["logs", "sessions"])]);
    add("iflow-tmp", "iFlow CLI", "临时文件与检查点", safe, aged, "~/.iflow/tmp", vec![kids(&home, &[".iflow", "tmp"])]);

    // ---- AI IDE（Electron 系） ----
    for (id, dir) in ELECTRON_IDES {
        let bs = app_data.join(dir);
        let label = if *dir == "Code" { "VS Code" } else { dir };
        add(&format!("{id}-cache"), label, "缓存与日志", safe, always, &format!("{dir}/ 下的 Cache、CachedData、logs 等"), ELECTRON_CACHE_DIRS.iter().map(|d| Whole(bs.join(d))).collect());
        add(&format!("{id}-ws"), label, "工作区存储 (workspaceStorage)", caution, aged, "每个打开过的项目一份，包含 AI 聊天记录与索引；旧项目的可以清理", vec![kids(&bs, &["User", "workspaceStorage"])]);
        // Cline / Roo Code 等插件的任务记录（含截图、完整上下文，通常很大）
        for (ext, n) in [("saoudrizwan.claude-dev", "Cline"), ("rooveterinaryinc.roo-cline", "Roo Code"), ("kilocode.kilo-code", "Kilo Code")] {
            add(&format!("{id}-{n}"), label, &format!("{n} 任务记录"), caution, aged, &format!("{n} 插件保存的任务上下文与截图"), vec![kids(&bs, &["User", "globalStorage", ext, "tasks"])]);
        }
    }
    add("cursor-home-logs", "Cursor", "扩展日志", safe, aged, "~/.cursor 下的日志", vec![kids(&home, &[".cursor", "logs"])]);
    add("codeium-logs", "Windsurf", "Codeium 日志/缓存", safe, aged, "~/.codeium 下的日志与语言服务缓存", vec![kids(&home, &[".codeium", "logs"]), kids(&home, &[".codeium", "windsurf", "logs"])]);

    // ---- MCP / Agent 依赖缓存 ----
    let t = "MCP 依赖";
    add("npx-cache", t, "npx 临时包缓存", safe, always, "MCP Server 常用 npx 启动，会缓存大量包（~/.npm/_npx）", vec![if cfg!(windows) { kids(&local, &["npm-cache", "_npx"]) } else { kids(&home, &[".npm", "_npx"]) }]);
    add("uv-cache", t, "uv/uvx 缓存", caution, always, "Python 版 MCP Server 用 uvx 启动时的缓存，删除后需重新下载", vec![Whole(if cfg!(windows) { j(&local, &["uv", "cache"]) } else { j(&home, &[".cache", "uv"]) })]);
    add("playwright", t, "Playwright 浏览器", caution, always, "Playwright MCP / 浏览器 Agent 下载的 Chromium/Firefox/WebKit，删除后需重新下载", vec![kids(&caches, &["ms-playwright"])]);
    add("puppeteer", t, "Puppeteer 浏览器", caution, always, "~/.cache/puppeteer", vec![kids(&home, &[".cache", "puppeteer"])]);
    rules
}

// ---- 项目目录扫描 ----
pub struct Pattern { pub id: &'static str, pub name: &'static str, pub safe: bool, pub dir: bool }
pub const PATTERNS: &[Pattern] = &[
    Pattern { id: "aider", name: "Aider 历史/缓存", safe: true, dir: false },
    Pattern { id: "cc-worktrees", name: "Claude Code worktrees", safe: false, dir: true },
    Pattern { id: "specstory", name: "SpecStory AI 对话记录", safe: false, dir: true },
    Pattern { id: "pycache", name: "Python 缓存 (__pycache__ 等)", safe: true, dir: true },
    Pattern { id: "ds-store", name: "系统垃圾 (.DS_Store / Thumbs.db)", safe: true, dir: false },
    Pattern { id: "orig-rej", name: "补丁残留 (*.orig / *.rej / *.bak)", safe: false, dir: false },
    Pattern { id: "node-modules", name: "node_modules（可重新安装）", safe: false, dir: true },
];
pub fn match_pattern(name: &str, parent: &str, is_dir: bool) -> Option<usize> {
    let id = if is_dir {
        match name {
            "worktrees" if parent == ".claude" => "cc-worktrees",
            ".specstory" => "specstory",
            "__pycache__" | ".pytest_cache" | ".mypy_cache" | ".ruff_cache" => "pycache",
            "node_modules" => "node-modules",
            _ => return None,
        }
    } else {
        let tags = name.strip_prefix(".aider.tags.cache.v").is_some_and(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()));
        match name {
            ".aider.chat.history.md" | ".aider.input.history" | ".aider.llm.history" => "aider",
            _ if tags => "aider",
            ".DS_Store" | "Thumbs.db" => "ds-store",
            _ if [".orig", ".rej", ".bak"].iter().any(|x| name.ends_with(x)) => "orig-rej",
            _ => return None,
        }
    };
    PATTERNS.iter().position(|p| p.id == id)
}
pub const SKIP_DIRS: &[&str] = &[".git", "node_modules", ".venv", "venv", "Library", ".Trash", "AppData"];
