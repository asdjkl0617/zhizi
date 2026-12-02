// 智子：進入點與路由
// 依網址 # 後面的路徑決定要畫哪個畫面；切換路徑時先清掉上一個畫面的連線。

import { ROLE, APP } from './config.js';
import { parseRoute } from './links.js';
import { el, mount, toast } from './util.js';
import { renderHome } from './views/home.js';
import { renderDirector } from './views/director.js';
import { renderCrew } from './views/crew.js';
import { renderActor } from './views/actor.js';

const app = document.getElementById('app');
let cleanup = null;

/** 智子是不是被別的網站用 iframe 包起來（點擊劫持） */
function isFramed() {
  try { return window.top !== window.self; } catch { return true; }
}

function route() {
  try { cleanup?.(); } catch { /* 上一個畫面已經清掉 */ }
  cleanup = null;

  const { view, params, error } = parseRoute();
  if (error) return renderError(error);
  // 被別的網站包在框架裡時，不開相機、不連線（模擬模式除外，給本機測試用）
  if (isFramed() && !params.mock && view !== 'home') {
    return renderError('智子不能在其他網頁裡面開啟。請直接用瀏覽器打開導演給的連結。');
  }

  try {
    switch (view) {
      case ROLE.DIRECTOR: cleanup = renderDirector(app, params); break;
      case ROLE.CREW: cleanup = renderCrew(app, params); break;
      case ROLE.A:
      case ROLE.B: cleanup = renderActor(app, params, view); break;
      default: {
        const sessionId = new URLSearchParams((location.hash.split('?')[1]) || '').get('s');
        renderHome(app, { sessionId });
      }
    }
  } catch (err) {
    console.error(err);
    renderError(`畫面載入失敗：${err.message}`);
  }
}

function renderError(message) {
  document.body.dataset.theme = 'sophon';
  mount(app, el('div', { class: 'error-page' },
    el('div', { class: 'mark', 'aria-hidden': 'true' }, el('span', { class: 'mark-dot' })),
    el('p', {}, message),
    el('a', { class: 'btn ghost', href: '#/' }, '回到首頁'),
  ));
}

// 不是 https 也不是 localhost 時，相機一定開不了，先講清楚
if (!window.isSecureContext) {
  toast('這個網址不是 https，相機和麥克風會無法使用。', { tone: 'error', ms: 8000 });
}

// 任何沒抓到的錯誤都顯示出來，方便在現場回報問題
window.addEventListener('error', (e) => toast(`發生錯誤：${e.message}`, { tone: 'error', ms: 6000 }));
window.addEventListener('unhandledrejection', (e) => toast(`發生錯誤：${e.reason?.message || e.reason}`, { tone: 'error', ms: 6000 }));

window.addEventListener('hashchange', route);
document.documentElement.dataset.version = APP.version;
route();
