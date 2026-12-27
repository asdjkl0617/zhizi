// 智子：螢幕補光
//
// 現場很暗、手電筒又朝外照的時候，把演員的通話畫面縮小，四周變成亮的，用螢幕照亮演員的臉。
// - 導演在「錄影設定」最上面調整，馬上生效，錄影中也能調，不用等停錄
// - 指令 light.set { v: { l, c } }；演員在狀態回報裡帶 lt，導演看到一致才停止重送
// - 翻到後鏡頭時自動關掉（那時拍的是外面，螢幕太亮會映在玻璃上）
// 網頁沒辦法控制螢幕亮度，開拍前要手動調到最亮。

import { storage } from './util.js';

export const LIGHT_LEVELS = [[0, '關'], [1, '弱'], [2, '中'], [3, '強']];
export const LIGHT_COLORS = [['w', '白', '#FFFFFF'], ['c', '偏冷', '#DCE9FF'], ['m', '偏暖', '#FFE6C4']];

/** 戶外的手機預設開「中」，房間的 Mac 預設關 */
const DEFAULTS = { a: { l: 2, c: 'w' }, b: { l: 0, c: 'w' } };

export function sanitizeLight(v, fallback = DEFAULTS.b) {
  return {
    l: LIGHT_LEVELS.some(([l]) => l === v?.l) ? v.l : fallback.l,
    c: LIGHT_COLORS.some(([c]) => c === v?.c) ? v.c : fallback.c,
  };
}
export const lightHex = (c) => (LIGHT_COLORS.find(([k]) => k === c) || LIGHT_COLORS[0])[2];
export const sameLight = (x, y) => !!x && !!y && x.l === y.l && x.c === y.c;

export const loadLight = (room, role) => sanitizeLight(storage.get(`zhizi.light.${room}.${role}`, null), DEFAULTS[role]);
export const saveLight = (room, role, v) => storage.set(`zhizi.light.${room}.${role}`, v);
