// 智子：首頁（導演建立拍攝房間、拿邀請連結）

import { ROLE, APP } from '../config.js';
import { createSession, listSessions, getSession, deleteSession, buildLinks } from '../links.js';
import { el, mount, toast, copyText, shareLink, shareToast } from '../util.js';

export function renderHome(app, { sessionId } = {}) {
  document.body.dataset.theme = 'sophon';
  const session = sessionId ? getSession(sessionId) : null;
  mount(app, el('div', { class: 'home' },
    el('header', { class: 'home-head' },
      el('div', { class: 'mark', 'aria-hidden': 'true' }, el('span', { class: 'mark-dot' })),
      el('h1', {}, '智子'),
    ),
    session ? sessionPanel(session) : createPanel(),
    sessionList(session?.id),
    el('p', { class: 'version note' }, `智子 ${APP.version}`),
  ));
}

/** 建立新拍攝房間的表單 */
function createPanel() {
  const defaultName = '《A0000》';
  const nameInput = el('input', { id: 'f-name', type: 'text', value: defaultName, maxlength: 40, autocomplete: 'off' });
  const aInput = el('input', { id: 'f-a', type: 'text', placeholder: '慧琪', maxlength: 12, autocomplete: 'off' });
  const bInput = el('input', { id: 'f-b', type: 'text', placeholder: '小青', maxlength: 12, autocomplete: 'off' });
  const button = el('button', { type: 'button', class: 'btn primary' }, '建立拍攝房間');

  const submit = async () => {
    button.disabled = true;
    button.textContent = '建立中…';
    try {
      const s = await createSession({
        name: nameInput.value,
        nameA: aInput.value || aInput.placeholder,
        nameB: bInput.value || bInput.placeholder,
      });
      location.hash = `#/?s=${s.id}`;
    } catch (err) {
      toast(`建立失敗：${err.message}`, { tone: 'error' });
      button.disabled = false;
      button.textContent = '建立拍攝房間';
    }
  };
  button.addEventListener('click', submit);
  // Enter 直接建立（不用 form submit，避免在沙盒環境被擋）
  for (const input of [nameInput, aInput, bInput]) {
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  }

  return el('section', { class: 'panel create' },
    el('h2', {}, '新的拍攝房間'),
    el('label', { class: 'field', for: 'f-name' }, el('span', {}, '房間名稱'), nameInput),
    el('div', { class: 'field-row' },
      el('label', { class: 'field', for: 'f-a' }, el('span', {}, '戶外演員（手機）'), aInput),
      el('label', { class: 'field', for: 'f-b' }, el('span', {}, '房間演員（Mac）'), bInput),
    ),
    button,
  );
}

/** 拍攝房間建好之後：四條連結 */
function sessionPanel(session) {
  const links = buildLinks(session);
  const rows = [
    { role: ROLE.A, title: session.nameA, note: '戶外手機，用手機開', link: links[ROLE.A] },
    { role: ROLE.B, title: session.nameB, note: '房間的 Mac，用 Chrome 開', link: links[ROLE.B] },
    { role: ROLE.CREW, title: '組員', note: '四位組員共用這一條，只能看', link: links[ROLE.CREW] },
    { role: ROLE.DIRECTOR, title: '導演', note: '只給自己，含有開錄的權限', link: links[ROLE.DIRECTOR] },
  ];
  return el('section', { class: 'panel links' },
    el('div', { class: 'links-head' },
      el('h2', {}, session.name),
      el('a', { class: 'btn primary', href: links[ROLE.DIRECTOR] }, '進入導演室'),
    ),
    el('ul', { class: 'link-list' }, rows.map(linkRow)),
    el('a', { class: 'btn ghost', href: '#/' }, '建立另一個拍攝房間'),
  );
}

function linkRow({ role, title, note, link }) {
  const qrBox = el('div', { class: 'qr', hidden: true });
  const qrButton = el('button', { type: 'button', class: 'btn small ghost', 'aria-expanded': 'false' }, 'QR Code');
  qrButton.addEventListener('click', () => {
    const open = qrBox.hidden;
    if (open && !qrBox.firstChild) {
      const svg = makeQr(link);
      if (!svg) { toast('QR Code 元件沒有載入，請改用複製連結。', { tone: 'error' }); return; }
      qrBox.innerHTML = svg;
    }
    qrBox.hidden = !open;
    qrButton.setAttribute('aria-expanded', String(open));
  });
  // 分享：iPad 上按下去跳出分享選單，直接 AirDrop 給手機、電腦或組員
  const shareButton = el('button', { type: 'button', class: 'btn small primary' }, '分享');
  shareButton.addEventListener('click', async () => shareToast(await shareLink({ title: `${title}的智子連結`, url: link }), title));
  const copyButton = el('button', { type: 'button', class: 'btn small' }, '複製連結');
  copyButton.addEventListener('click', async () => {
    const ok = await copyText(link);
    toast(ok ? `已複製「${title}」的連結` : '複製失敗，請長按連結手動複製', { tone: ok ? 'info' : 'error' });
  });
  return el('li', { class: `link-row role-${role}` },
    el('div', { class: 'link-meta' },
      el('strong', {}, title),
      el('span', { class: 'note' }, note),
    ),
    // 導演連結含有開錄的權限，不放分享鈕，避免一不小心 AirDrop 給組員
    el('div', { class: 'link-actions' }, role === ROLE.DIRECTOR ? null : shareButton, copyButton, qrButton),
    qrBox,
  );
}

/** 用 qrcode-generator 產生 SVG；元件沒載入就回傳 null */
function makeQr(text) {
  if (typeof window.qrcode !== 'function') return null;
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  } catch {
    return null;
  }
}

/** 這台電腦建立過的拍攝房間 */
function sessionList(currentId) {
  const list = listSessions();
  if (!list.length) return null;
  return el('section', { class: 'panel history' },
    el('h2', {}, '這台電腦建立過的拍攝房間'),
    el('ul', { class: 'session-list' }, list.map((s) => sessionRow(s, s.id === currentId))),
  );
}

function sessionRow(s, current) {
  const date = new Date(s.created);
  const when = `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  const del = el('button', { type: 'button', class: 'btn small ghost danger-text' }, '刪除');
  let armed = false;
  let timer = null;
  del.addEventListener('click', () => {
    if (!armed) {
      armed = true;
      del.textContent = '再按一次刪除';
      timer = setTimeout(() => { armed = false; del.textContent = '刪除'; }, 3000);
      return;
    }
    clearTimeout(timer);
    deleteSession(s.id);
    toast('拍攝房間已刪除');
    if (current) location.hash = '#/';
    else renderHome(document.getElementById('app'), { sessionId: new URLSearchParams(location.hash.split('?')[1] || '').get('s') });
  });
  return el('li', { class: `session-row${current ? ' current' : ''}` },
    el('a', { href: `#/?s=${s.id}` }, el('strong', {}, s.name), el('span', { class: 'note' }, `${s.nameA} 和 ${s.nameB}，${when} 建立`)),
    del,
  );
}
