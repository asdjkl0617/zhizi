// 智子：場記（每一鏡的紀錄）
//
// 存在導演電腦的 localStorage（zhizi.log.<房間>），每一鏡：
// { id, scene, takeNo, start, stop, result:{a,b}, verdict:'ok'|'ng'|'keep'|'', note, marks:[毫秒], files:{a:[], b:[]} }
// 可以匯出成 CSV（Excel、Google 試算表都能開）。

import { storage, cleanText } from './util.js';

export const VERDICTS = [
  ['ok', '好'],
  ['ng', 'NG'],
  ['keep', '保留'],
];

export function createTakeLog(room) {
  const key = `zhizi.log.${room}`;
  const read = () => {
    const list = storage.get(key, []);
    return Array.isArray(list) ? list : [];
  };
  const write = (list) => storage.set(key, list.slice(-500));
  const target = new EventTarget();
  const changed = () => target.dispatchEvent(new Event('change'));

  return {
    addEventListener: (...a) => target.addEventListener(...a),
    list: read,
    get(id) { return read().find((e) => e.id === id) || null; },
    /** 新增或更新一鏡 */
    upsert(entry) {
      const list = read();
      const i = list.findIndex((e) => e.id === entry.id);
      const base = { verdict: '', note: '', marks: [], files: { a: [], b: [] }, result: {} };
      if (i >= 0) list[i] = { ...base, ...list[i], ...entry };
      else list.push({ ...base, ...entry });
      write(list);
      changed();
    },
    update(id, patch) {
      const list = read();
      const i = list.findIndex((e) => e.id === id);
      if (i < 0) return;
      list[i] = { ...list[i], ...patch };
      write(list);
      changed();
    },
    /** 記下某位演員這一鏡實際錄出的規格；找不到這一鏡回傳 false */
    setSpec(id, role, text) {
      const list = read();
      const i = list.findIndex((e) => e.id === id);
      if (i < 0) return false;
      list[i].specs = { ...(list[i].specs || {}), [role]: cleanText(text, 80) };
      write(list);
      changed();
      return true;
    },
    /** 記下演員存好的檔名（同一鏡分段時會有好幾個） */
    addFile(id, role, name) {
      const list = read();
      const i = list.findIndex((e) => e.id === id);
      if (i < 0) return false;
      const files = { a: [], b: [], ...(list[i].files || {}) };
      const clean = cleanText(name, 80);
      if (clean && !files[role].includes(clean)) files[role] = [...files[role], clean];
      list[i] = { ...list[i], files };
      write(list);
      changed();
      return true;
    },
  };
}

/** 毫秒 → 00:00 */
export function fmtMs(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

/** 產生 CSV（開頭加 BOM，Excel 才不會亂碼） */
export function toCSV(entries, names) {
  const verdictText = Object.fromEntries(VERDICTS);
  const header = ['場', '鏡', '開始時間', '長度', '判定', '打點', '備註', `${names.a} 檔案`, `${names.b} 檔案`, `${names.a} 錄影`, `${names.b} 錄影`, `${names.a} 實際規格`, `${names.b} 實際規格`];
  const rows = entries.map((e) => {
    const start = new Date(e.start);
    const startText = `${start.getFullYear()}/${start.getMonth() + 1}/${start.getDate()} ${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}:${String(start.getSeconds()).padStart(2, '0')}`;
    const okText = (r) => (r === 'ok' ? '有' : r === 'failed' ? '沒有回應' : '');
    return [
      e.scene, e.takeNo, startText, fmtMs((e.stop || e.start) - e.start),
      verdictText[e.verdict] || '', (e.marks || []).map(fmtMs).join(' '), e.note || '',
      (e.files?.a || []).join(' '), (e.files?.b || []).join(' '),
      okText(e.result?.a), okText(e.result?.b),
      e.specs?.a || '', e.specs?.b || '',
    ];
  });
  const esc = (v) => {
    const s = String(v ?? '');
    // 防止 Excel 把開頭是 = + - @ 的內容當成公式執行
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return `﻿${[header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n')}`;
}
