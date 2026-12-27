// 智子：拍攝房間與邀請連結
//
// 所有連線資訊都放在網址 # 後面（hash），這部分不會送到網站伺服器。
// 平常只分享一條共用連結，打開後選身分：
//   共用 #/j?r=房間&p=密碼&s=房間名稱&na=戶外演員&nb=房間演員
//   選好之後：#/a、#/b 演員，#/c 組員，#/d 導演，參數一樣
//
// 進得了房間就能選任何身分（12/27 Egg 決定，劇組人少、裝置會一直換）。
// 導演的指令用「從房間密碼算出來的驗證碼」（roomAuth）證明是房間裡的人送的，
// 不看是哪一台、當初用哪條連結進來。沒有連結的人不知道密碼，算不出來。
// 0.10.0 以前的連結另外帶導演金鑰（k）或它的雜湊（h），還是能用。

import { ROLE, STORE } from './config.js';
import { randomId, sha256Hex, storage, cleanText } from './util.js';

/** 大家共用的連結：打開後選自己的身分 */
export const JOIN = 'j';

/** 房間代碼的最後四碼：每台顯示的都一樣，就是在同一間 */
export const roomCode = (room) => String(room || '').slice(-4).toUpperCase();

/** 從房間和密碼算出導演指令的驗證碼；知道密碼的裝置算出來都一樣，驗證碼推不回密碼 */
const authCache = new Map();
export function roomAuth({ room, password }) {
  const id = `${room}|${password}`;
  if (!authCache.has(id)) authCache.set(id, sha256Hex(`zhizi.director|${id}`).then((h) => h.slice(0, 32)));
  return authCache.get(id);
}

/** 建立新的拍攝房間 */
export async function createSession({ name, nameA, nameB }) {
  const session = {
    id: randomId(8),
    name: cleanText(name, 40) || '未命名的拍攝房間',
    nameA: cleanText(nameA, 12) || '戶外',
    nameB: cleanText(nameB, 12) || '房間',
    // 亂數長度：房間 12 碼（約 60 位元）、密碼 20 碼（約 100 位元）、導演金鑰 24 碼（約 120 位元）
    // 字元集 32 種，每碼 5 位元；以現在的運算能力不可能用猜的猜中
    room: `zhizi_${randomId(12)}`,
    password: randomId(20),
    key: randomId(24),
    created: Date.now(),
  };
  session.keyHash = (await sha256Hex(session.key)).slice(0, 24);
  const list = listSessions();
  list.unshift(session);
  storage.set(STORE.sessions, list.slice(0, 20));
  // 建了新的就換成新的，不然直接打開智子還會進到舊房間
  rememberRoom(JOIN, session);
  return session;
}

/** 這台電腦建立過的拍攝房間（新的在前） */
export function listSessions() {
  const list = storage.get(STORE.sessions, []);
  return Array.isArray(list) ? list : [];
}

export function getSession(id) {
  return listSessions().find((s) => s.id === id) || null;
}

/** 組出 # 後面的網址；空的參數不放 */
function hashFor(role, x) {
  const q = new URLSearchParams();
  const all = { r: x.room, p: x.password, s: x.name, na: x.nameA, nb: x.nameB, ...(role === ROLE.DIRECTOR ? { k: x.key } : role === JOIN ? {} : { h: x.keyHash }) };
  for (const [k, v] of Object.entries(all)) if (v) q.set(k, v);
  return `#/${role}?${q}`;
}

/**
 * 記住這台裝置在哪一間房間：打開過任何一條有效的連結，之後直接打開智子就會看到「選身分」。
 * 只存在這台裝置的瀏覽器裡。
 */
export function rememberRoom(view, params) {
  storage.set(STORE.me, { hash: hashFor(JOIN, params), last: view === JOIN ? recallRoom()?.last || '' : view });
}

/** 這台裝置知道的房間；沒有或已經壞掉就回傳 null。回傳 { hash, params, last } */
export function recallRoom() {
  const me = storage.get(STORE.me, null);
  if (typeof me?.hash !== 'string' || me.hash.length > 1000) return null;
  const { view, params, error } = parseRoute(me.hash);
  return error || view !== JOIN ? null : { hash: me.hash, params, last: typeof me.last === 'string' ? me.last : '' };
}

export function forgetRoom() { storage.set(STORE.me, null); }

/** 選身分之後要去的網址：哪一種身分都可以 */
export function roleHash(role, params) {
  const saved = listSessions().find((x) => x.room === params.room);
  return hashFor(role, { ...params, key: params.key || saved?.key, keyHash: params.keyHash || saved?.keyHash });
}

/** 把打開過的房間也存進這台：每一台的首頁都看得到同一間、都能分享連結，不會又去建一間新的 */
export function adoptSession(params) {
  const list = listSessions();
  const known = list.find((s) => s.room === params.room);
  if (known) {
    // 之前用沒帶金鑰的連結進來過，現在補上（給還在跑舊版的裝置用）
    if ((!known.key && params.key) || (!known.keyHash && params.keyHash)) {
      storage.set(STORE.sessions, list.map((s) => (s === known ? { ...s, key: s.key || params.key, keyHash: s.keyHash || params.keyHash } : s)));
    }
    return;
  }
  storage.set(STORE.sessions, [{
    id: randomId(8), name: params.name || '未命名的拍攝房間', nameA: params.nameA, nameB: params.nameB,
    room: params.room, password: params.password, key: params.key || '', keyHash: params.keyHash || '', created: Date.now(),
  }, ...list].slice(0, 20));
}

/** 目前在用的房間：上次進去的那一間，沒有的話就是最新建立的 */
export function currentSession() {
  const list = listSessions();
  const room = recallRoom()?.params.room;
  return list.find((s) => s.room === room) || list[0] || null;
}

export function deleteSession(id) {
  if (getSession(id)?.room === recallRoom()?.params.room) forgetRoom();
  storage.set(STORE.sessions, listSessions().filter((s) => s.id !== id));
}

/** 智子本身的網址（不含 #） */
function baseUrl() {
  return `${location.origin}${location.pathname}`;
}

/** 產生共用連結和各角色的連結 */
export function buildLinks(session) {
  return Object.fromEntries([JOIN, ROLE.A, ROLE.B, ROLE.CREW, ROLE.DIRECTOR].map((role) => [role, `${baseUrl()}${hashFor(role, session)}`]));
}

/**
 * 解析目前網址。
 * 回傳 { view: 'home' | 'a' | 'b' | 'd' | 'c' | 'j', params, error }
 */
export function parseRoute(hash = location.hash) {
  const match = /^#\/([abdcj])\?(.*)$/.exec(hash || '');
  if (!match) return { view: 'home', params: {} };
  const role = match[1];
  const q = new URLSearchParams(match[2]);
  const params = {
    room: q.get('r') || '',
    password: q.get('p') || '',
    key: q.get('k') || '',
    keyHash: q.get('h') || '',
    // 網址可能被亂改，名字一律清理並限制長度
    name: cleanText(q.get('s'), 40),
    nameA: cleanText(q.get('na'), 12) || '戶外',
    nameB: cleanText(q.get('nb'), 12) || '房間',
    mock: q.get('mock') === '1',
    debug: q.get('debug') === '1',
  };
  // 房間代碼只能是英數字和底線，避免被亂改的網址
  if (!/^[A-Za-z0-9_]{6,64}$/.test(params.room) || params.password.length < 12 || params.password.length > 64) {
    return { view: role, params, error: '這條連結不完整。請跟導演重新要一次連結。' };
  }
  // 舊連結才有的導演金鑰和雜湊：沒有沒關係，有就要是正確格式
  if ((params.keyHash && !/^[0-9a-f]{24}$/.test(params.keyHash)) || (params.key && (params.key.length < 16 || params.key.length > 64))) {
    return { view: role, params, error: '這條連結不完整。請跟導演重新要一次連結。' };
  }
  return { view: role, params };
}

/**
 * 演員、組員端：判斷一個指令能不能執行。
 * 1. 驗證碼要跟這間房間算出來的一樣（或舊版的導演金鑰雜湊要對）
 * 2. 指令時間要在前後兩分鐘內（各裝置時鐘有些微誤差）
 * 3. 同一個指令編號（n）只接受一次，防止有人把舊指令重送
 */
const COMMAND_WINDOW_MS = 2 * 60 * 1000;
export async function acceptDirectorCommand(cmd, params, seenNonces) {
  if (typeof cmd.c !== 'string' || typeof cmd.n !== 'string' || cmd.n.length < 8 || cmd.n.length > 40) return false;
  const at = Number(cmd.at);
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > COMMAND_WINDOW_MS) return false;
  if (seenNonces.has(cmd.n)) return false;
  const fromRoom = typeof cmd.r === 'string' && !!params.password && cmd.r === await roomAuth(params);
  if (!fromRoom && !(await verifyDirectorKey(cmd.k, params.keyHash))) return false;
  seenNonces.add(cmd.n);
  if (seenNonces.size > 500) seenNonces.delete(seenNonces.values().next().value);
  return true;
}

/** 導演端：組出一個指令。auth = { room: roomAuth 的結果, key: 舊版用的導演金鑰（可以沒有） } */
export function makeDirectorCommand(auth, c, extra = {}) {
  return { t: 'cmd', c, r: auth.room || '', k: auth.key || '', at: Date.now(), n: randomId(16), ...extra };
}

/** 驗證舊版的導演金鑰 */
export async function verifyDirectorKey(key, keyHash) {
  if (!key || !keyHash) return false;
  try {
    return (await sha256Hex(key)).slice(0, 24) === keyHash;
  } catch {
    return false;
  }
}
