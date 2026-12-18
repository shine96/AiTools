// 软件分类：按名称、应用自己声明的类别（macOS Info.plist / Linux .desktop）和发行商判断软件类型
//
// 判断顺序：
//   1. AI 工具、运行库、驱动：名称特征明显，而且应用声明的类别往往不准（如 AI 应用常声明为「效率」）
//   2. 应用自己声明的类别（macOS 的 LSApplicationCategoryType、Linux 的 Categories）
//   3. 名称关键字
//   4. 发行商
//   5. 系统应用归入「系统应用」，其余归入「其它」

const CATEGORIES = [
  { id: 'ai', name: 'AI 工具' },
  { id: 'dev', name: '开发工具' },
  { id: 'browser', name: '浏览器' },
  { id: 'office', name: '办公与效率' },
  { id: 'chat', name: '聊天与社交' },
  { id: 'media', name: '影音娱乐' },
  { id: 'design', name: '图形与设计' },
  { id: 'game', name: '游戏' },
  { id: 'net', name: '网络与下载' },
  { id: 'util', name: '系统与安全工具' },
  { id: 'driver', name: '驱动与硬件' },
  { id: 'runtime', name: '运行库与组件' },
  { id: 'system', name: '系统应用' },
  { id: 'other', name: '其它' },
];

// 英文关键字按单词匹配，中文按包含匹配
const w = (...words) => new RegExp('(^|[^a-z0-9])(' + words.join('|') + ')($|[^a-z0-9])', 'i');
const zh = (...words) => new RegExp(words.join('|'));

// 第一轮：特征明显的类别
const STRONG = [
  ['ai', w('claude', 'chatgpt', 'openai', 'copilot', 'cursor', 'windsurf', 'codeium', 'ollama', 'lm ?studio', 'gpt4all', 'chatbox', 'cherry ?studio', 'anythingllm', 'msty',
    'perplexity', 'gemini', 'deepseek', 'kimi', 'doubao', 'trae', 'kiro', 'codex', 'tabnine', 'stable ?diffusion', 'comfyui', 'midjourney', 'poe', 'qwen', 'tongyi', 'ai ?tools', 'lingma', 'zed ai', 'cline', 'aider', 'warp terminal'),
    zh('豆包', '通义', '文心', '智谱', '讯飞星火', '元宝', '秘塔', '天工', '海螺')],
  ['runtime', w('redistributable', 'redist', 'runtime', 'runtimes', '\\.net', 'net framework', 'dotnet', 'directx', 'vc\\+\\+', 'visual c\\+\\+', 'webview2', 'java\\(tm\\)', 'jre', 'openjdk runtime',
    'microsoft xna', 'openal', 'physx', 'vcredist', 'windows sdk', 'sdk addon', 'windows app ?sdk', 'windows app runtime', 'microsoft ui xaml', 'vclibs', 'net native', 'desktop runtime',
    'asp\\.net core', 'access database engine', 'sql server .*(native client|clr types|odbc)', 'odbc driver', 'msxml', 'xna framework', 'gdr', 'java \\d+ update', 'update for', 'hotfix', 'security update'),
    zh('运行库', '运行时')],
  ['driver', w('driver', 'drivers', 'chipset', 'nvidia', 'geforce', 'realtek', 'intel\\(r\\)', 'amd software', 'radeon', 'catalyst', 'synaptics', 'elan', 'logitech', 'logi options\\+?', 'g hub',
    'razer', 'corsair', 'steelseries', 'bluetooth', 'wacom', 'thunderbolt', 'firmware', 'bios', 'management engine', 'rapid storage', 'optane', 'hd audio', 'audio console', 'dolby',
    'waves maxxaudio', 'printer', 'scanner', 'canon', 'epson', 'brother', 'hp smart', 'hp support', 'lenovo vantage', 'dell (update|command|supportassist)', 'asus', 'armoury crate',
    'msi center', 'dragon center', 'gigabyte', 'samsung magician', 'crucial', 'kingston', 'wd dashboard', 'karabiner', 'usb', 'touchpad', 'precision touch'),
    zh('驱动', '声卡', '显卡', '打印机', '扫描仪', '芯片组', '蓝牙')],
  // 名称明确的开发工具：不少终端、编辑器把自己声明为「效率」类
  ['dev', w('iterm2?', 'xcode', 'visual studio( code)?', 'vs ?code', 'vscodium', 'intellij( idea)?', 'pycharm', 'webstorm', 'goland', 'clion', 'rider', 'phpstorm', 'datagrip', 'android studio',
    'jetbrains toolbox', 'sublime (text|merge)', 'docker( desktop)?', 'orbstack', 'postman', 'insomnia', 'github desktop', 'sourcetree', 'gitkraken', 'wezterm', 'alacritty', 'ghostty',
    'windows terminal', 'tabby', 'termius', 'xshell', 'mobaxterm', 'securecrt', 'putty', 'dbeaver', 'navicat( premium)?', 'tableplus', 'hbuilderx?', 'wechatwebdevtools')],
  // 代理、VPN 和远程控制：很多这类软件把自己声明为「开发工具」或「工具」
  ['net', w('clash', 'clash verge', 'clashx', 'v2ray', 'v2rayn', 'v2rayu', 'shadowsocks', 'shadowrocket', 'surge', 'quantumult', 'mihomo', 'sing-box', 'hiddify', 'nekoray', 'flclash',
    'wireguard', 'openvpn', 'openvpn connect', 'tailscale', 'zerotier', 'cloudflare warp', 'expressvpn', 'nordvpn', 'astrill', 'teamviewer', 'anydesk', 'rustdesk', 'todesk',
    'sunlogin', 'uuremote', 'uu remote', 'parsec'),
    zh('向日葵', '加速器', '远程控制')],
];

// 第三轮：名称关键字
const KEYWORDS = [
  ['dev', w('visual studio', 'vs ?code', 'code', 'xcode', 'android studio', 'intellij', 'pycharm', 'webstorm', 'goland', 'clion', 'rider', 'phpstorm', 'rubymine', 'datagrip', 'fleet', 'jetbrains',
    'toolbox', 'sublime', 'atom', 'notepad\\+\\+', 'vim', 'neovim', 'emacs', 'zed', 'nova', 'bbedit', 'git', 'github', 'gitkraken', 'sourcetree', 'fork', 'tower', 'docker', 'podman',
    'orbstack', 'kubernetes', 'lens', 'postman', 'insomnia', 'bruno', 'apifox', 'charles', 'fiddler', 'proxyman', 'wireshark', 'iterm2?', 'terminal', 'windows terminal', 'hyper',
    'alacritty', 'kitty', 'wezterm', 'tabby', 'termius', 'putty', 'xshell', 'xftp', 'mobaxterm', 'securecrt', 'winscp', 'filezilla', 'node\\.?js', 'python', 'anaconda', 'miniconda',
    'go programming', 'golang', 'rust', 'ruby', 'perl', 'php', 'java', 'jdk', 'openjdk', 'temurin', 'zulu', 'cmake', 'msys2', 'mingw', 'cygwin', 'llvm', 'unity hub', 'unity',
    'unreal', 'godot', 'dbeaver', 'navicat', 'tableplus', 'sequel', 'mysql', 'postgresql', 'pgadmin', 'mongodb', 'redis', 'sqlite', 'heidisql', 'hbuilder', 'wechat devtools',
    'android sdk', 'platform-tools', 'flutter', 'dash', 'devtoys', 'he3', 'beyond compare', 'meld', 'kaleidoscope', 'ida', 'ghidra', 'x64dbg', 'dnspy', 'qt creator', 'eclipse', 'netbeans'),
    zh('开发者工具', '微信开发者')],
  ['browser', w('chrome', 'chromium', 'firefox', 'safari', 'edge', 'opera', 'brave', 'vivaldi', 'arc', 'tor browser', 'waterfox', 'librewolf', 'zen browser', 'orion', 'yandex', 'thorium', 'sidekick'),
    zh('浏览器')],
  ['chat', w('wechat', 'weixin', 'qq', 'tim', 'telegram', 'whatsapp', 'discord', 'slack', 'teams', 'zoom', 'skype', 'signal', 'kakaotalk', 'messenger', 'dingtalk', 'lark', 'feishu',
    'wecom', 'wxwork', 'webex', 'tencent meeting', 'voov', 'element', 'mattermost', 'rocket\\.chat', 'thunderbird', 'outlook', 'spark', 'mail', 'airmail', 'foxmail', 'mailspring', 'twitter', 'weibo'),
    zh('微信', '企业微信', '钉钉', '飞书', '腾讯会议', '邮箱', '邮件', '微博', '陌陌', '小红书')],
  ['office', w('office', 'word', 'excel', 'powerpoint', 'onenote', 'microsoft access', 'microsoft publisher', 'visio', 'microsoft project', 'wps', 'libreoffice', 'openoffice', 'onlyoffice', 'pages', 'numbers', 'keynote',
    'notion', 'obsidian', 'evernote', 'joplin', 'logseq', 'typora', 'marktext', 'bear', 'craft', 'ulysses', 'scrivener', 'todoist', 'things', 'ticktick', 'omnifocus', 'trello', 'asana',
    'clickup', 'linear', 'jira', 'confluence', 'xmind', 'mindnode', 'mindmanager', 'adobe acrobat', 'acrobat reader', 'foxit', 'pdf', 'pdf expert', 'pdfelement', 'zotero', 'mendeley',
    'endnote', 'calibre', 'kindle', 'dropbox', 'onedrive', 'google drive', 'icloud', 'nutstore', 'baidunetdisk', 'raycast', 'alfred', 'everything', 'listary', 'utools', 'powertoys',
    'snipaste', 'sharex', 'cleanshot', 'shottr', 'calendar', 'fantastical', 'translate', 'deepl', 'eudic', 'bob', 'grammarly', 'quicker', '1password', 'bitwarden', 'keepass(xc)?', 'lastpass', 'enpass', 'dashlane'),
    zh('办公', '文档', '表格', '笔记', '有道', '词典', '翻译', '幕布', '石墨', '语雀', '腾讯文档', '印象笔记', '坚果云', '百度网盘', '阿里云盘', '夸克', '网盘', '截图', '思维导图')],
  ['media', w('vlc', 'iina', 'mpv', 'potplayer', 'kmplayer', 'mpc-hc', 'mpc-be', 'infuse', 'plex', 'kodi', 'jellyfin', 'emby', 'spotify', 'music', 'itunes', 'foobar2000', 'aimp', 'audacious',
    'musicbee', 'winamp', 'netflix', 'youtube', 'bilibili', 'iqiyi', 'youku', 'tencent video', 'podcasts', 'tv', 'quicktime', 'handbrake', 'obs', 'obs studio', 'streamlabs', 'audacity',
    'garageband', 'logic pro', 'final cut', 'davinci resolve', 'premiere', 'after effects', 'audition', 'capcut', 'jianying', 'shotcut', 'kdenlive', 'openshot', 'camtasia', 'filmora',
    'screenflow', 'reaper', 'ableton', 'fl studio', 'cubase', 'format factory', 'ffmpeg', 'shazam'),
    zh('音乐', '视频', '影音', '播放器', '网易云', '酷狗', '酷我', 'QQ音乐', '爱奇艺', '优酷', '腾讯视频', '芒果', '哔哩哔哩', '剪映', '录屏', '直播')],
  ['design', w('photoshop', 'lightroom', 'illustrator', 'indesign', 'xd', 'creative cloud', 'figma', 'sketch', 'affinity', 'pixelmator', 'gimp', 'inkscape', 'krita', 'blender', 'cinema 4d',
    'maya', '3ds max', 'zbrush', 'houdini', 'substance', 'sketchup', 'autocad', 'revit', 'rhino', 'fusion 360', 'solidworks', 'freecad', 'coreldraw', 'canva', 'procreate', 'paint\\.net',
    'irfanview', 'xnview', 'faststone', 'acdsee', 'honeyview', 'imageglass', 'photos', 'preview', 'darktable', 'rawtherapee', 'capture one', 'lunacy', 'penpot', 'principle', 'framer', 'drawio', 'draw\\.io', 'excalidraw', 'mastergo', 'pixso', 'jsdesign'),
    zh('美图', '看图', '图片', '设计', '绘图', '修图', '即时设计', '稿定')],
  ['game', w('steam', 'epic games', 'gog galaxy', 'battle\\.net', 'origin', 'ea app', 'ubisoft connect', 'uplay', 'riot', 'league of legends', 'valorant', 'minecraft', 'roblox',
    'genshin', 'honkai', 'xbox', 'game ?pass', 'wegame', 'playnite', 'heroic', 'crossover', 'whisky', 'parsec', 'moonlight', 'geforce now', 'retroarch', 'dolphin emulator', 'pcsx2', 'yuzu', 'ryujinx', 'citra'),
    zh('游戏', '原神', '王者', '英雄联盟', '网易大神', '雷电模拟器', '夜神', 'MuMu', '逍遥')],
  ['net', w('clash', 'v2ray', 'v2rayn', 'shadowsocks', 'surge', 'quantumult', 'stash', 'mihomo', 'sing-box', 'hiddify', 'nekoray', 'wireguard', 'openvpn', 'tailscale', 'zerotier', 'cloudflare warp',
    'expressvpn', 'nordvpn', 'astrill', 'teamviewer', 'anydesk', 'rustdesk', 'todesk', 'sunlogin', 'parsec', 'remote desktop', 'vnc', 'qbittorrent', 'transmission', 'utorrent', 'bittorrent',
    'motrix', 'aria2', 'idm', 'internet download manager', 'free download manager', 'jdownloader', 'downie', 'thunder', 'xunlei', 'localsend', 'airdroid', 'synergy', 'barrier', 'nas'),
    zh('迅雷', '向日葵', '加速器', '下载', '远程', '传输', '代理')],
  ['util', w('ccleaner', 'cleanmymac', 'appcleaner', 'app cleaner', 'revo', 'geek uninstaller', 'bulk crap', 'iobit', 'advanced systemcare', 'driver booster', 'malwarebytes', 'kaspersky',
    'avast', 'avg', 'norton', 'mcafee', 'bitdefender', 'eset', 'sophos', 'windows defender', 'huorong', 'little snitch', 'lulu', 'blockblock', 'knockknock', '7-?zip', 'winrar', 'bandizip',
    'peazip', 'the unarchiver', 'keka', 'betterzip', 'cpu-?z', 'gpu-?z', 'hwinfo', 'hwmonitor', 'aida64', 'crystaldiskinfo', 'crystaldiskmark', 'speccy', 'istat menus',
    'bartender', 'hidden bar', 'rectangle', 'magnet', 'moom', 'bettertouchtool', 'karabiner', 'amphetamine', 'caffeine', 'macs fan control', 'coconutbattery', 'disk drill',
    'diskgenius', 'partition', 'aomei', 'easeus', 'macrium', 'acronis', 'veeam', 'rufus', 'ventoy', 'etcher', 'balenaetcher', 'virtualbox', 'vmware', 'parallels', 'utm', 'hyper-v',
    'process explorer', 'process lasso', 'autoruns', 'sysinternals', 'wiztree', 'treesize', 'windirstat', 'daisydisk', 'grandperspective', 'dism\\+\\+', 'teracopy', 'fastcopy',
    'unlocker', 'lockhunter', 'f\\.lux', 'monitorcontrol', 'lunar', 'displaylink', 'ditto', 'maccy', 'paste', 'clipy', 'keyboard maestro', 'hazel', 'automator', 'shortcuts', 'console',
    'activity monitor', 'disk utility', 'system information', 'task manager', 'control panel', 'settings', 'system preferences', 'system settings', 'backup', 'time machine', 'onyx', 'tencent pc manager'),
    zh('电脑管家', '安全卫士', '杀毒', '火绒', '金山毒霸', '鲁大师', '压缩', '解压', '清理', '卸载', '优化', '分区', '备份', '数据恢复', '虚拟机', '系统工具', '360')],
];

// 应用自己声明的类别
const MAC_HINT = {
  'developer-tools': 'dev', 'productivity': 'office', 'business': 'office', 'finance': 'office', 'education': 'office', 'reference': 'office',
  'social-networking': 'chat', 'music': 'media', 'video': 'media', 'entertainment': 'media', 'photography': 'design', 'graphics-design': 'design',
  'utilities': 'util', 'games': 'game',
};
function hintCategory(hint) {
  const h = String(hint || '').toLowerCase();
  if (!h) return '';
  const m = h.match(/^public\.app-category\.([a-z-]+)$/);
  if (m) return m[1].endsWith('-games') || m[1] === 'games' ? 'game' : MAC_HINT[m[1]] || '';
  // Linux .desktop Categories：先看细分类别，再看主类别
  const c = new Set(h.split(/[;,]/).map((x) => x.trim()).filter(Boolean));
  const any = (...xs) => xs.some((x) => c.has(x));
  if (any('webbrowser')) return 'browser';
  if (any('instantmessaging', 'chat', 'email', 'videoconference', 'ircclient', 'telephony')) return 'chat';
  if (any('filetransfer', 'p2p', 'remoteaccess')) return 'net';
  if (any('ide', 'debugger', 'revisioncontrol', 'guidesigner', 'profiling', 'translation') || c.has('development')) return 'dev';
  if (any('game')) return 'game';
  if (any('audiovideo', 'audio', 'video', 'player', 'recorder', 'music', 'tv')) return 'media';
  if (any('graphics', '2dgraphics', '3dgraphics', 'rastergraphics', 'vectorgraphics', 'photography', 'scanning')) return 'design';
  if (any('office', 'wordprocessor', 'spreadsheet', 'presentation', 'calendar', 'contactmanagement', 'projectmanagement', 'education', 'science', 'dictionary', 'viewer', 'finance')) return 'office';
  if (any('security', 'monitor', 'archiving', 'compression', 'filesystem', 'packagemanager', 'emulator', 'terminalemulator')) return c.has('terminalemulator') ? 'dev' : 'util';
  if (any('network')) return 'net';
  if (any('system', 'settings', 'utility', 'filemanager', 'accessibility')) return 'util';
  return '';
}

const PUBLISHER = [
  ['driver', /nvidia|realtek|intel corporation|advanced micro devices|^amd\b|synaptics|elan micro|logitech|razer|corsair|steelseries|wacom|dolby|conexant|qualcomm|broadcom|mediatek|creative tech|asmedia|via tech|hewlett|^hp\b|canon|epson|brother|lexmark|ricoh|xerox|kyocera|asustek|lenovo|dell|acer|gigabyte|micro-star/i],
  ['game', /valve|epic games|riot games|blizzard|electronic arts|ubisoft|mihoyo|hoyoverse|rockstar|bethesda|cd projekt|bandai namco|square enix|capcom|sega|krafton|nexon/i],
  ['design', /adobe|autodesk|corel|serif|maxon|blender|figma|bohemian/i],
  ['dev', /jetbrains|github|docker|python software|oracle|eclipse|git development|node\.js|postman|anaconda/i],
  ['util', /piriform|iobit|kaspersky|avast|norton|mcafee|eset|bitdefender|malwarebytes|huorong|qihu|360\.cn|igor pavlov|win\.rar|rarlab|bandisoft|vmware|parallels|oracle vm|sysinternals/i],
  ['chat', /tencent.*wechat|zoom video|slack|discord|telegram|bytedance.*(lark|feishu)|alibaba.*dingtalk/i],
];

const test = (rule, s) => rule.some((r) => r.test(s));

// 名称里同时带有多个类别关键字、容易判断错的软件
const EXACT = [
  [/qq音乐|酷狗|酷我|qq影音/i, 'media'], [/qq游戏|腾讯游戏|wegame/i, 'game'], [/qq浏览器|uc浏览器/i, 'browser'], [/金山毒霸|360安全卫士|360杀毒/, 'util'],
  [/^(command line tools|xcode command line)/i, 'dev'],
];

function categorize(app) {
  const name = String(app.name || '');
  for (const [re, id] of EXACT) if (re.test(name)) return id;
  const text = [name, app.bundleId || ''].join(' ');
  const pub = String(app.publisher || '');
  for (const [id, ...rules] of STRONG) if (test(rules, name) || (id === 'ai' && test(rules, String(app.bundleId || '').replace(/[.\-_]/g, ' ')))) return id;
  // Microsoft 的「Windows/Microsoft xxx 组件」一类，名称带 KB 号的更新
  if (/\bKB\d{6,}\b/i.test(name)) return 'runtime';
  const hinted = hintCategory(app.catHint);
  if (hinted) return hinted;
  for (const [id, ...rules] of KEYWORDS) if (test(rules, text)) return id;
  for (const [id, re] of PUBLISHER) if (re.test(pub)) return id;
  if (app.system) return 'system';
  return 'other';
}

module.exports = { CATEGORIES, categorize, _test: { hintCategory } };
