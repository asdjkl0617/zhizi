// 智子：在線名單（導演室）
//
// 記住房間裡每個人的狀態：在不在線、網路好不好、多久沒回報。
// 離線的人會留在名單上，導演才看得出「誰不見了」。
//
// 監看畫面和右邊的小畫面也用同一份資料畫訊號格（signal.js）。

import { el } from '../util.js';
import { roleOfStream, displayName } from '../meet.js';
import { signalBars, LEVEL_TEXT } from './signal.js';
import { cleanNetReport, NET_SILENT_MS, NET_GONE_MS } from '../netstat.js';

/**
 * @param {object} o
 * @param {{a:string,b:string}} o.names 演員名字
 * @param {(sid:string, state:object) => void} o.onUpdate 每秒對每個人呼叫一次，讓監看畫面更新訊號格
 */
export function createOnlinePanel({ net, room, names, onUpdate, onCount, onClose }) {
  const people = new Map(); // streamID → { role, name, state, net, at, since }
  let mine = null; // 自己（導演）的網路
  let unknown = 0;

  const close = el('button', { type: 'button', class: 'btn small ghost' }, '關閉');
  const actorList = el('ul', { class: 'online-list' });
  const crewList = el('ul', { class: 'online-list' });
  const selfList = el('ul', { class: 'online-list' });
  const warn = el('p', { class: 'danger-text', hidden: true });
  const root = el('aside', { class: 'side-panel', hidden: true, 'aria-label': '在線名單' },
    el('header', {}, el('h2', {}, '在線名單'), close),
    el('div', { class: 'side-body' }, warn, el('h3', {}, '演員'), actorList, el('h3', {}, '組員'), crewList, el('h3', {}, '你這台'), selfList),
  );
  close.addEventListener('click', () => { root.hidden = true; onClose?.(); });

  const ensure = (sid) => {
    const role = roleOfStream(room, sid);
    if (role !== 'a' && role !== 'b' && role !== 'c') return null;
    if (!people.has(sid)) {
      people.set(sid, { role, name: names[role] || '組員', state: 'waiting', net: null, at: 0, since: Date.now(), row: createRow() });
    }
    return people.get(sid);
  };
  // 兩位演員一開始就列出來：還沒連上也要看得到「還沒連線」
  ensure(`${room}_a`);
  ensure(`${room}_b`);

  net.addEventListener('discovered', (e) => { ensure(e.detail.streamID); render(); });
  net.addEventListener('remoteState', (e) => {
    const p = ensure(e.detail.streamID);
    if (!p) return;
    const next = e.detail.state;
    // 斷線後系統會重新要畫面（waiting），那段時間還是離線，不要變回「還沒連線」
    if (next === 'waiting' && (p.state === 'lost' || p.state === 'live')) return;
    if (next !== p.state) { p.state = next; p.since = Date.now(); }
    render();
  });
  net.addEventListener('left', (e) => {
    const p = people.get(e.detail.streamID);
    if (p) { p.state = 'lost'; p.since = Date.now(); render(); }
  });
  net.addEventListener('label', (e) => {
    const p = ensure(e.detail.streamID);
    const name = displayName(e.detail.label);
    if (p && p.role === 'c' && name) { p.name = name; render(); }
  });
  net.addEventListener('data', (e) => {
    if (e.detail.data?.t !== 'net' || !e.detail.streamID) return;
    const report = cleanNetReport(e.detail.data);
    const p = report && ensure(e.detail.streamID);
    if (!p) return;
    p.net = report;
    p.at = Date.now();
    // 收得到回報就是在線：畫面還沒接回來也算
    if (p.state !== 'live') { p.state = 'live'; p.since = Date.now(); }
    render();
  });

  /** 這個人現在的狀態 → { online, level, text } */
  function stateOf(p, now = Date.now()) {
    const quiet = p.at ? now - p.at : 0;
    if (p.state === 'waiting') return { online: false, level: null, text: '還沒連線' };
    if (p.state === 'lost') return { online: false, level: 0, text: `離線，${ago(now - p.since)}` };
    if (p.at && quiet > NET_GONE_MS) return { online: false, level: 0, text: `離線，${ago(quiet)}` };
    if (p.at && quiet > NET_SILENT_MS) return { online: true, level: 0, silent: Math.round(quiet / 1000), text: `${Math.round(quiet / 1000)} 秒沒有回報，可能斷線了` };
    return { online: true, level: p.net?.l ?? null, text: netText(p.net) };
  }

  function render() {
    const now = Date.now();
    let online = 0;
    const rows = { a: [], b: [], c: [] };
    for (const [sid, p] of people) {
      const s = stateOf(p, now);
      if (s.online) online += 1;
      p.row.set(p.name, s);
      rows[p.role].push([p, s]);
      onUpdate?.(sid, s);
    }
    onCount?.({ online, unknown });
    if (root.hidden) return;
    place(actorList, [...rows.a, ...rows.b].map(([p]) => p.row.root));
    // 在線的排前面，離線的留在下面
    const crew = rows.c.sort((x, y) => Number(y[1].online) - Number(x[1].online) || x[0].name.localeCompare(y[0].name, 'zh-Hant'));
    place(crewList, crew.length ? crew.map(([p]) => p.row.root) : [emptyRow]);
    selfRow.set('導演', mine ? { online: true, level: mine.l, text: netText(mine) } : { online: true, level: null, text: '還沒有人連線，量不到' });
    place(selfList, [selfRow.root]);
    warn.hidden = !unknown;
    warn.textContent = unknown ? `有 ${unknown} 個不明的連線在看畫面，必要時建立新的拍攝房間。` : '';
  }
  const emptyRow = el('li', { class: 'note' }, '目前沒有組員連線');
  const selfRow = createRow();
  const timer = setInterval(render, 1000);
  render();

  return {
    root,
    get isOpen() { return !root.hidden; },
    toggle() { root.hidden = !root.hidden; if (!root.hidden) render(); return !root.hidden; },
    close() { root.hidden = true; },
    setMine(s) { mine = s; },
    setUnknown(n) { unknown = n; render(); },
    destroy() { clearInterval(timer); },
  };
}

function createRow() {
  const bars = signalBars();
  const name = el('strong', {});
  const text = el('span', {});
  const root = el('li', { class: 'online-row' }, bars.root, el('div', {}, name, text));
  return {
    root,
    set(who, s) {
      if (name.textContent !== who) name.textContent = who;
      if (text.textContent !== s.text) text.textContent = s.text;
      root.dataset.online = s.online ? '1' : '';
      bars.set(s.level, s.text);
    },
  };
}

/** 順序有變才重排，避免每秒重畫 */
function place(list, nodes) {
  if (list.children.length === nodes.length && nodes.every((n, i) => list.children[i] === n)) return;
  list.replaceChildren(...nodes);
}

function netText(n) {
  if (!n) return '已連線';
  const parts = [`網路${LEVEL_TEXT[n.l]}`];
  if (n.r > 0) parts.push(`延遲 ${n.r} ms`);
  if (n.p >= 1) parts.push(`掉包 ${Math.round(n.p)}%`);
  return parts.join('，');
}

function ago(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} 秒前斷的` : `${Math.round(s / 60)} 分鐘前斷的`;
}
