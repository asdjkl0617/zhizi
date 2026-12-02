// 智子：訊息畫面
//
// createActorChat：演員用，SkyTalk 風格的聊天室（全螢幕蓋在通話上，相機和錄影照常進行）
// createChatViewer：導演、組員用，只能看，導演可以清空

import { el } from '../util.js';
import { msgTime } from '../chat.js';

/** 一則訊息泡泡 */
function bubble(msg, { mine, showName, names }) {
  const lines = msg.text.split('\n');
  const text = el('p', { class: 'bubble-text' });
  lines.forEach((line, i) => { if (i) text.append(el('br')); text.append(line); });
  return el('li', { class: `msg${mine ? ' mine' : ''} from-${msg.from}` },
    showName ? el('span', { class: 'msg-name' }, names[msg.from]) : null,
    el('div', { class: 'msg-row' },
      el('div', { class: 'bubble' }, text),
      el('time', { class: 'msg-time', datetime: new Date(msg.ts).toISOString() }, msgTime(msg.ts)),
    ),
  );
}

/**
 * 演員的聊天室
 * @param {ChatBook} book
 * @param {{ partner: string, onClose: Function }} o
 */
export function createActorChat(book, { partner, onClose }) {
  const list = el('ol', { class: 'chat-list', 'aria-live': 'polite' });
  const input = el('textarea', { class: 'chat-input', rows: 1, maxlength: 500, 'aria-label': '訊息', enterkeyhint: 'send' });
  const send = el('button', { type: 'button', class: 'chat-send', 'aria-label': '傳送' }, sendIcon());
  const back = el('button', { type: 'button', class: 'chat-back', 'aria-label': '返回通話' }, backIcon());
  const root = el('section', { class: 'chat-screen', hidden: true, 'aria-label': `和${partner}的訊息` },
    el('header', { class: 'chat-head' }, back, el('strong', {}, partner)),
    list,
    el('div', { class: 'chat-compose' }, input, send),
  );

  const names = { a: '', b: '' };
  const render = () => {
    list.replaceChildren(...book.messages.map((m) => bubble(m, { mine: m.from === book.myRole, showName: false, names })));
    scrollEnd();
  };
  const scrollEnd = () => requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });

  // 輸入框隨內容長高（最多四行）
  const grow = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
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
  back.addEventListener('click', () => { root.hidden = true; onClose?.(); });

  book.addEventListener('message', (e) => {
    if (root.hidden) return;
    list.append(bubble(e.detail.msg, { mine: e.detail.mine, showName: false, names }));
    scrollEnd();
  });
  book.addEventListener('clear', render);

  return {
    root,
    get isOpen() { return !root.hidden; },
    open() { root.hidden = false; render(); setTimeout(() => input.focus(), 50); },
    close() { root.hidden = true; },
  };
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

function sendIcon() { return svg('<path d="M4 12l16-8-6 16-2-6z"/><path d="M12 14l8-10"/>'); }
function backIcon() { return svg('<path d="M15 5l-7 7 7 7"/>'); }
function svg(path) {
  const wrap = document.createElement('span');
  wrap.className = 'icon';
  wrap.setAttribute('aria-hidden', 'true');
  wrap.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
  return wrap;
}
