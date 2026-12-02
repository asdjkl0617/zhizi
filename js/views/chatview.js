// 智子：訊息畫面
//
// createActorChat：演員用，透明浮在通話畫面上（看得到對方的臉，相機和錄影照常進行）
// createChatViewer：導演、組員用，只能看，導演可以清空

import { el } from '../util.js';
import { msgTime } from '../chat.js';

/**
 * 一則訊息泡泡
 * nameInside：名字寫在泡泡裡的第一行（像通訊軟體的群組），用在演員的透明聊天
 */
function bubble(msg, { mine, showName, names, nameInside = false }) {
  const lines = msg.text.split('\n');
  const text = el('p', { class: 'bubble-text' });
  lines.forEach((line, i) => { if (i) text.append(el('br')); text.append(line); });
  const name = showName ? el('span', { class: 'msg-name' }, names[msg.from] || '') : null;
  return el('li', { class: `msg${mine ? ' mine' : ''} from-${msg.from}` },
    nameInside ? null : name,
    el('div', { class: 'msg-row' },
      el('div', { class: 'bubble' }, nameInside ? name : null, text),
      el('time', { class: 'msg-time', datetime: new Date(msg.ts).toISOString() }, msgTime(msg.ts)),
    ),
  );
}

/**
 * 演員的聊天室：透明地浮在通話畫面上，打字時還是看得到對方的臉。
 * - 收合時：新訊息從畫面下方浮出，6 秒後淡出
 * - 展開時：顯示最近的訊息和輸入列；輸入列會跟著手機鍵盤往上移
 * @param {ChatBook} book
 * @param {{ partner: string, names: {a: string, b: string}, onOpenChange?: Function }} o
 */
export function createActorChat(book, { partner, names, onOpenChange }) {
  const feed = el('ol', { class: 'float-feed', 'aria-live': 'polite', 'aria-label': `和${partner}的訊息` });
  const input = el('textarea', { class: 'float-input', rows: 1, maxlength: 500, 'aria-label': `傳訊息給${partner}`, enterkeyhint: 'send' });
  const send = el('button', { type: 'button', class: 'float-send', 'aria-label': '傳送' }, sendIcon());
  const close = el('button', { type: 'button', class: 'float-close', 'aria-label': '收起訊息' }, closeIcon());
  const compose = el('div', { class: 'float-compose' }, close, input, send);
  const root = el('section', { class: 'float-chat' }, feed, compose);

  const FADE_MS = 6000;
  let open = false;

  const item = (msg, mine, fresh) => {
    // 每則訊息都寫上傳訊人的名字，像真的通訊軟體
    const li = bubble(msg, { mine, showName: true, names, nameInside: true });
    if (fresh && !open) {
      // 收合時：浮出、6 秒後淡出、再移除
      li.classList.add('fresh');
      setTimeout(() => li.classList.add('fade'), FADE_MS);
      setTimeout(() => { if (!open) li.remove(); }, FADE_MS + 700);
    }
    return li;
  };
  const scrollEnd = () => requestAnimationFrame(() => { feed.scrollTop = feed.scrollHeight; });
  const renderHistory = () => {
    feed.replaceChildren(...book.messages.slice(-30).map((m) => item(m, m.from === book.myRole, false)));
    scrollEnd();
  };

  // 輸入框隨內容長高（最多四行）
  const grow = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 110)}px`;
  };
  const submit = () => {
    if (!input.value.trim()) return;
    book.send(input.value);
    input.value = '';
    grow();
    input.focus();
  };
  input.addEventListener('input', grow);
  // 電腦：Enter 傳送、Shift+Enter 換行；手機用傳送鈕（中文輸入選字時的 Enter 不算）
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) {
      e.preventDefault();
      submit();
    }
  });
  send.addEventListener('click', submit);
  close.addEventListener('click', () => api.close());

  // 手機鍵盤跳出來時，把整塊往上推到鍵盤上方
  const vv = window.visualViewport;
  const onViewport = () => {
    if (!vv) return;
    const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    root.style.setProperty('--kb', `${Math.round(covered)}px`);
  };
  vv?.addEventListener('resize', onViewport);
  vv?.addEventListener('scroll', onViewport);

  book.addEventListener('message', (e) => {
    feed.append(item(e.detail.msg, e.detail.mine, true));
    if (open) scrollEnd();
  });
  book.addEventListener('clear', () => { if (open) renderHistory(); else feed.replaceChildren(); });

  const api = {
    root,
    get isOpen() { return open; },
    open() {
      open = true;
      root.classList.add('open');
      renderHistory();
      onOpenChange?.(true);
      setTimeout(() => input.focus(), 50);
    },
    close() {
      open = false;
      root.classList.remove('open');
      input.blur();
      feed.replaceChildren();
      onOpenChange?.(false);
    },
    destroy() {
      vv?.removeEventListener('resize', onViewport);
      vv?.removeEventListener('scroll', onViewport);
    },
  };
  return api;
}

/**
 * 導演、組員看訊息的面板
 * @param {ChatBook} book
 * @param {{ names: {a,b}, canClear: boolean, onClear?: Function, onClose?: Function }} o
 */
export function createChatViewer(book, { names, canClear = false, onClear, onClose }) {
  const list = el('ol', { class: 'chat-list viewer', 'aria-live': 'polite' });
  const empty = el('p', { class: 'chat-empty' }, '演員還沒有傳訊息');
  const close = el('button', { type: 'button', class: 'btn small ghost' }, '關閉');
  const clear = canClear ? el('button', { type: 'button', class: 'btn small ghost danger-text' }, '清空訊息') : null;
  const root = el('aside', { class: 'chat-viewer', hidden: true, 'aria-label': '演員的訊息' },
    el('header', {}, el('h2', {}, `${names.a} 和 ${names.b} 的訊息`), el('div', { class: 'chat-viewer-actions' }, clear, close)),
    empty,
    list,
  );
  const render = () => {
    list.replaceChildren(...book.messages.map((m) => bubble(m, { mine: m.from === 'b', showName: true, names })));
    empty.hidden = book.messages.length > 0;
    requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
  };
  book.addEventListener('message', () => render());
  book.addEventListener('clear', render);
  close.addEventListener('click', () => { root.hidden = true; onClose?.(); });

  // 清空要按兩次
  if (clear) {
    let armed = false;
    let timer = null;
    clear.addEventListener('click', () => {
      if (!armed) {
        armed = true;
        clear.textContent = '再按一次清空';
        timer = setTimeout(() => { armed = false; clear.textContent = '清空訊息'; }, 3000);
        return;
      }
      clearTimeout(timer);
      armed = false;
      clear.textContent = '清空訊息';
      onClear?.();
    });
  }
  render();
  return {
    root,
    get isOpen() { return !root.hidden; },
    toggle() { root.hidden = !root.hidden; if (!root.hidden) render(); return !root.hidden; },
    close() { root.hidden = true; },
  };
}

function closeIcon() { return svg('<path d="M6 6l12 12M18 6L6 18"/>'); }
function sendIcon() { return svg('<path d="M4 12l16-8-6 16-2-6z"/><path d="M12 14l8-10"/>'); }
function backIcon() { return svg('<path d="M15 5l-7 7 7 7"/>'); }
function svg(path) {
  const wrap = document.createElement('span');
  wrap.className = 'icon';
  wrap.setAttribute('aria-hidden', 'true');
  wrap.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
  return wrap;
}
