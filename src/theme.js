// 主题：在页面显示之前执行，避免先闪一下别的颜色。选择保存在 app-settings.json（由后端写入 window.__aitoolsTheme）
(() => {
  const XMAS_END = new Date(2027, 0, 1).getTime(); // 圣诞主题限定到 2026 年 12 月 31 日
  const PLAIN = ['auto', 'light', 'dark', 'paper', 'sakura', 'mint', 'midnight', 'dusk', 'mocha']; // 长期可用的主题
  if (navigator.userAgent.includes('Mac OS')) document.documentElement.dataset.os = 'mac';
  const saved = window.__aitoolsTheme || {};
  const plain = (t) => (PLAIN.includes(t) ? t : 'auto');
  // base 是圣诞主题结束后要恢复的主题
  let base = plain(saved.base ?? saved.theme), theme = saved.theme === 'xmas' ? 'xmas' : plain(saved.theme);
  const sysDark = matchMedia('(prefers-color-scheme: dark)');
  const xmasOn = () => Date.now() < XMAS_END;

  function apply() {
    document.documentElement.dataset.theme = theme === 'auto' ? (sysDark.matches ? 'dark' : 'light') : theme;
    window.xmasScene(theme === 'xmas');
    for (const b of document.querySelectorAll('#themes button')) {
      const on = b.dataset.t === theme;
      b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1;
      if (b.dataset.t === 'xmas') b.hidden = !xmasOn();
    }
  }
  function set(t) {
    if (t === 'xmas' && !xmasOn()) return;
    theme = t; if (t !== 'xmas') base = t;
    apply();
    window.api?.setTheme(theme, base).catch(() => {});
  }
  // 活动结束后恢复之前的主题；应用可能一直在后台运行，所以定时检查
  function expire() { if (theme === 'xmas' && !xmasOn()) set(base); else apply(); }
  sysDark.addEventListener('change', apply);
  setInterval(expire, 60_000);
  if (theme === 'xmas' && !xmasOn()) theme = base;
  apply();
  addEventListener('DOMContentLoaded', () => {
    const box = document.getElementById('themes');
    box.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b || b.dataset.t === theme) return;
      set(b.dataset.t);
      if (theme === 'xmas') window.toast?.('圣诞快乐！圣诞主题限定到 12 月 31 日，之后会自动恢复原来的主题', 5000);
    });
    box.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return;
      e.preventDefault();
      const l = [...box.querySelectorAll('button:not([hidden])')], n = l[(l.findIndex((x) => x.dataset.t === theme) + d + l.length) % l.length];
      n.focus(); n.click();
    });
    expire();
  });
})();
