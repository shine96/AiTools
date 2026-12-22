// 圣诞主题的特效：下雪、积雪、铲雪车、圣诞老人。只用 CSS 动画（样式在 style.css 末尾），都画在内容下面，不影响点击
(() => {
  const deer = (x, y, nose) => `<g transform="translate(${x} ${y})"><g class="leg"><path d="M-7 3-12 10M-5 4-6 11M7 3 13 9M5 4 8 11"/></g>
    <ellipse cx="0" cy="0" rx="10" ry="4.6"/><path class="neck" d="M7-1 13-9"/><ellipse cx="15.5" cy="-10" rx="4" ry="2.5" transform="rotate(18 15.5 -10)"/>
    <path class="horn" d="M13-12 10-19M11.4-16 7.5-17.5M14.5-12.5 15-19M14.8-16 18-18"/><path class="horn" d="M-9.5-1.5-12.5-4"/>${nose ? '<circle class="red" cx="19.4" cy="-8.8" r="1.6"/>' : ''}</g>`;
  const santa = `<div class="santa"><svg viewBox="0 0 176 46" width="176" height="46">
    <g class="deer">${deer(104, 27)}${deer(144, 22, true)}</g>
    <path class="rein" d="M50 21Q76 28 111 20T151 15"/>
    <path class="gold-l" d="M8 42h48q9 0 9-8M20 42v-6M48 42v-6"/>
    <circle class="sack" cx="23" cy="17" r="9.5"/><path class="sack" d="M20 9l-3-5h8l-2 5z"/>
    <path class="red" d="M34 28q0-13 8-13t9 13z"/><path class="red-l" d="M44 20l7 2"/>
    <circle class="skin" cx="43.5" cy="11" r="4.2"/><path class="white" d="M40 11.5q3.5 2 8 .3-.5 6.200-4.200 6.200T40 11.500z"/>
    <path class="red" d="M39 8.500q3-7.500 9-.500zM41 5q-5-1.500-7 2.500l1 1.500q3-2.500 6-1.500z"/><path class="white-l" d="M38.800 8.600 48 8.200"/><circle class="white" cx="34" cy="8.500" r="1.900"/>
    <path class="red" d="M8 18q-3-4 1-5t5 4q1 7 8 7h22q9 0 13-7 3 6-1 13-3 6-10 6H22Q9 36 8 18z"/><path class="gold-l" d="M15 28h40"/>
  </svg></div>`;
  const plow = `<div class="plow"><svg viewBox="0 0 92 44" width="92" height="44">
    <path class="steel" d="M4 14h34l-4 16H8z"/><path class="white" d="M7 14q4-6 9-4 4-5 10-1 6-2 9 5z"/>
    <path class="gold" d="M40 33V9q0-3 3-3h12q3 0 4 3l4 10h7q3 0 3 3v11z"/><path class="glass" d="M45 10h9l4 9H45z"/><rect class="steel" x="4" y="30" width="69" height="4" rx="1"/>
    <path class="arm" d="M72 31h9M72 26l9 5"/><path class="red" d="M81 17q-4 12 3 25h7q-9-10-7-25z"/>
    <g class="wheel"><circle cx="16" cy="36" r="6.500"/><circle cx="30" cy="36" r="6.500"/><circle cx="60" cy="36" r="6.500"/></g><g class="hub"><circle cx="16" cy="36" r="2.200"/><circle cx="30" cy="36" r="2.200"/><circle cx="60" cy="36" r="2.200"/></g>
  </svg><b class="beacon"></b><span class="spray"><i></i><i></i><i></i><i></i><i></i></span></div>`;
  const drift = '<div class="pack"><div class="hold"><svg class="drift" viewBox="0 0 1000 20" preserveAspectRatio="none"><path d="M0 20V8C70 2 120 3 190 8S330 12 400 7 530 2 610 7 740 12 810 7 930 3 1000 8V20z"/></svg></div></div>';

  window.xmasScene = (on) => {
    const old = document.getElementById('snow');
    if (!on) { if (old) old.remove(); return; }
    if (old || !document.body) return;
    const box = document.createElement('div');
    box.id = 'snow'; box.setAttribute('aria-hidden', 'true');
    box.innerHTML = `<div class="stage">${santa}${drift}<div class="lane">${plow}</div></div>`;
    for (let i = 0; i < 44; i++) {
      const f = document.createElement('i'), size = 2 + (i % 4);
      f.className = 'flake';
      // 大的雪花更近：更亮、落得更快
      Object.assign(f.style, { left: ((i * 61.8) % 100) + '%', width: size + 'px', height: size + 'px', opacity: 0.16 + (i % 4) * 0.09,
        animationDuration: 19 - (i % 4) * 2.5 + ((i * 7) % 5) + 's', animationDelay: -((i * 11) % 23) + 's' });
      box.append(f);
    }
    document.body.prepend(box);
  };
})();
