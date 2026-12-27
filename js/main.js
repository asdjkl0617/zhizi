// 智子：進入點與路由
// 依網址 # 後面的路徑決定要畫哪個畫面；切換路徑時先清掉上一個畫面的連線。

import { ROLE, APP } from './config.js';
import { parseRoute, rememberRoom, recallRoom, adoptSession, currentSession, buildLinks, JOIN } from './links.js';
import { el, mount, toast } from './util.js';
import { renderHome } from './views/home.js';
import { renderPicker } from './views/picker.js';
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

  // 直接打開智子（網址後面什麼都沒有），或按「換身分」（#/who）：這台知道房間就去選身分。
  // 首頁（管理房間、分享連結）的網址是 #/，不會被帶走
  if (!location.hash || location.hash === '#' || location.hash === '#/who') {
    const session = currentSession();
    const hash = recallRoom()?.hash || (session && `#${buildLinks(session)[JOIN].split('#')[1]}`);
    history.replaceState(null, '', hash || '#/');
  }

  const { view, params, error } = parseRoute();
  if (error) return renderError(error);
  // 被別的網站包在框架裡時，不開相機、不連線（模擬模式除外，給本機測試用）
  if (isFramed() && !params.mock && view !== 'home') {
    return renderError('智子不能在其他網頁裡面開啟。請直接用瀏覽器打開導演給的連結。');
  }

  if (view !== 'home' && !params.mock) {
    if (view === ROLE.DIRECTOR) {
      adoptSession(params)
        .then((session) => rememberRoom(view, { ...params, keyHash: session.keyHash }))
        .catch(() => { /* 存不了也不影響進導演室 */ });
    } else if (params.keyHash) { // 很舊的組員連結沒有雜湊，不記
      rememberRoom(view, params);
      if (view === JOIN && params.key) adoptSession(params).catch(() => { /* 存不了就只有這次能選導演 */ });
    }
  }

  try {
    switch (view) {
      case ROLE.DIRECTOR: cleanup = renderDirector(app, params); break;
      case JOIN: cleanup = renderPicker(app, params); break;
      case ROLE.CREW: cleanup = renderCrew(app, params); break;
      case ROLE.A:
      case ROLE.B: cleanup = renderActor(app, params, view); break;
      default: {
        const sessionId = new URLSearchParams((location.hash.split('?')[1]) || '').get('s');
        renderHome(app, { sessionId, create: location.hash === '#/new' });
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

// ── 自動更新 ──
// GitHub Pages 會讓瀏覽器把程式快取約 10 分鐘，剛改版時有些裝置還在跑舊版。
// 打開頁面時比對 version.json：版本不同就重新下載所有檔案、重新載入一次。
// 只在剛打開的 8 秒內自動更新；之後（可能已經在通話或錄影）只提醒，不打斷。
const loadedAt = Date.now();
async function checkUpdate() {
  if (location.protocol === 'file:') return;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) return;
    const info = await res.json();
    const latest = typeof info?.version === 'string' ? info.version.slice(0, 20) : '';
    if (!latest || latest === APP.version) return;
    if (Date.now() - loadedAt > 8000) {
      toast(`有新版本 ${latest}，這次結束後重新整理就會更新`, { ms: 6000 });
      return;
    }
    // 同一個版本只自動試一次，避免一直重新載入
    let tried = '';
    try { tried = sessionStorage.getItem('zhizi.updateTried') || ''; } catch { /* 無痕模式 */ }
    if (tried === latest) {
      toast('有新版本，但自動更新沒有成功。請強制重新整理：Mac 按 Cmd+Shift+R，Windows 按 Ctrl+F5。', { tone: 'error', ms: 10000 });
      return;
    }
    try { sessionStorage.setItem('zhizi.updateTried', latest); } catch { /* 無痕模式 */ }
    mount(app, el('div', { class: 'error-page' },
      el('div', { class: 'mark', 'aria-hidden': 'true' }, el('span', { class: 'mark-dot' })),
      el('p', {}, `更新到 ${latest}…`),
    ));
    // 只重新下載本站的檔案（路徑只能是英數、底線、斜線、點、橫線）
    const files = (Array.isArray(info.files) ? info.files : [])
      .filter((f) => typeof f === 'string' && /^[A-Za-z0-9_./-]{1,80}$/.test(f) && !f.includes('..'))
      .slice(0, 80);
    await Promise.all(files.map((f) => fetch(f, { cache: 'reload' }).catch(() => {})));
    location.reload();
  } catch {
    /* 網路不通或逾時：照舊使用目前版本 */
  } finally {
    clearTimeout(timer);
  }
}

window.addEventListener('hashchange', route);
document.documentElement.dataset.version = APP.version;
route();
checkUpdate();
