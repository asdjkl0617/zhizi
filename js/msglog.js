// 智子：訊息時間表（後製重做聊天室畫面用）
//
// 每台演員裝置在訊息「出現在自己畫面上」的那一刻，記下它在自己檔案的第幾秒，
// 再傳給導演。時間由錄影的那台自己量，不受兩台時鐘或網路延遲影響。
//
// 演員 → 導演：{ t:'msgpos', role, m:訊息編號, from, text, ts, id:鏡頭編號, sc, tn, ms, part, pms, f }
//   ms：從這一鏡開錄算起（毫秒，跟「_聲音」檔對得上）；part、pms、f：在第幾段檔案的第幾毫秒、檔名
// 導演存在 zhizi.msgs.<房間>；清空聊天室不會影響這份紀錄。

import { storage, cleanText, cleanNumber } from './util.js';
import { cleanMessage } from './chat.js';
import { VERDICTS } from './takelog.js';

const KEEP = 3000;
const ID = /^[a-z0-9]{6,24}$/;

/** 演員端：記住自己標過的時間，導演重新連上或停錄時補送 */
export function createMsgMarks(room, role, net) {
  const key = `zhizi.msgmarks.${room}.${role}`;
  const saved = storage.get(key, []);
  let marks = Array.isArray(saved) ? saved : [];
  const later = (list, uuid) => list.forEach((m, i) => setTimeout(() => net.send(m, uuid), 40 * i));
  return {
    add(mark) {
      marks = [...marks, { t: 'msgpos', role, ...mark }].slice(-300);
      storage.set(key, marks);
      net.send(marks.at(-1));
    },
    resendTake(id) { later(marks.filter((m) => m.id === id)); },
    resendTo(uuid) { later(marks.slice(-120), uuid); },
  };
}

/** 導演端：收下兩台的時間，合併成一份 */
export function createMsgLog(room) {
  const key = `zhizi.msgs.${room}`;
  const saved = storage.get(key, []);
  let list = Array.isArray(saved) ? saved : [];
  const target = new EventTarget();
  return {
    addEventListener: (...a) => target.addEventListener(...a),
    list: () => list,
    count: (id) => list.reduce((n, e) => n + (e.id === id ? 1 : 0), 0),
    /** 來自網路，全部先清理 */
    receive(d) {
      if (!ID.test(d.m) || !ID.test(d.id) || (d.from !== 'a' && d.from !== 'b') || (d.role !== 'a' && d.role !== 'b')) return;
      const text = cleanMessage(d.text);
      if (!text) return;
      const pos = { ms: cleanNumber(d.ms, 0, 86_400_000), part: cleanNumber(d.part, 1, 999), pms: cleanNumber(d.pms, 0, 86_400_000), f: cleanText(d.f, 80) };
      const i = list.findIndex((e) => e.m === d.m && e.id === d.id);
      if (i >= 0 && list[i].pos[d.role]) return; // 補送的，已經有了
      if (i >= 0) list[i] = { ...list[i], pos: { ...list[i].pos, [d.role]: pos } };
      else {
        list = [...list, {
          m: d.m, id: d.id, from: d.from, text, ts: cleanNumber(d.ts, 0, 1e14),
          sc: cleanText(d.sc, 6), tn: cleanNumber(d.tn, 0, 999), pos: { [d.role]: pos },
        }].slice(-KEEP);
      }
      storage.set(key, list);
      target.dispatchEvent(new Event('change'));
    },
  };
}

/** 毫秒 → 01:12.4 */
export function fmtPos(ms) {
  const t = Math.floor(ms / 100);
  return `${String(Math.floor(t / 600)).padStart(2, '0')}:${String(Math.floor(t / 10) % 60).padStart(2, '0')}.${t % 10}`;
}

/** 產生可以直接讀的文字檔 */
export function toText(list, takes, names, title) {
  const two = (n) => String(n).padStart(2, '0');
  const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`; };
  const verdicts = Object.fromEntries(VERDICTS);
  const groups = new Map();
  for (const e of list) groups.set(e.id, [...(groups.get(e.id) || []), e]);
  const blocks = [...groups].map(([id, rows]) => {
    const take = takes.find((t) => t.id === id);
    return { id, rows, take, at: take?.start || Math.min(...rows.map((r) => r.ts)) };
  }).sort((x, y) => x.at - y.at);
  const where = (p) => {
    if (!p) return '沒有記到';
    // 換過鏡頭的檔案會分段：整鏡時間後面再寫這一段檔案裡的時間
    return p.part > 1 ? `${fmtPos(p.ms)}（_${p.part} 檔 ${fmtPos(p.pms)}）` : fmtPos(p.ms);
  };
  const lines = [
    `${title} 訊息時間表`,
    '',
    '時間是「分:秒」，從那台開始錄的時候算起，訊息出現在那台畫面上的時間。',
    '換過鏡頭的檔案會分段，括號裡是那一段檔案裡的時間。',
  ];
  for (const { rows, take, at } of blocks) {
    const first = rows[0];
    const verdict = take?.verdict ? `　${verdicts[take.verdict] || ''}` : '';
    lines.push('', '', `場 ${take?.scene ?? first.sc}　鏡 ${take?.takeNo ?? first.tn}　${stamp(at)}${verdict}`);
    for (const r of ['a', 'b']) {
      const files = take?.files?.[r]?.length ? take.files[r] : [...new Set(rows.map((e) => e.pos[r]?.f).filter(Boolean))];
      if (files.length) lines.push(`${names[r]}的檔案：${files.join('、')}`);
    }
    if (take?.note) lines.push(`備註：${take.note}`);
    const order = (e) => e.pos[e.from]?.ms ?? e.pos.a?.ms ?? e.pos.b?.ms ?? 0;
    for (const e of rows.slice().sort((x, y) => order(x) - order(y))) {
      lines.push('', `${names[e.from]}：${e.text.replace(/\n/g, '\n　　')}`, `　　${names.a}檔 ${where(e.pos.a)}　${names.b}檔 ${where(e.pos.b)}`);
    }
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}
