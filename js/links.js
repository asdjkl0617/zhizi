// 智子：拍攝房間與邀請連結
//
// 所有連線資訊都放在網址 # 後面（hash），這部分不會送到網站伺服器。
// 連結格式：
//   導演 #/d?r=房間&p=密碼&k=導演金鑰&s=房間名稱&na=戶外演員&nb=房間演員
//   演員 #/a 或 #/b?r=房間&p=密碼&h=導演金鑰的雜湊&s=...&na=...&nb=...
//   組員 #/c?r=房間&p=密碼&h=導演金鑰的雜湊&s=...&na=...&nb=...
//   共用 #/j?r=房間&p=密碼&h=導演金鑰的雜湊&k=導演金鑰&s=...&na=...&nb=...（打開後選身分，平常只要分享這一條）
// 共用連結含導演金鑰：劇組人少，誰都可以選導演（12/27 Egg 決定）。所以這條只能給劇組，外流就建新房間。
// 進到演員、組員的畫面後，網址只剩導演金鑰的雜湊，用來驗證「這個指令真的來自導演」；雜湊推不回金鑰，所以沒辦法冒充導演。
// 組員收到的導演指令只有現場口令（Action、CUT），不能開關錄影。

import { ROLE, STORE } from './config.js';
import { randomId, sha256Hex, storage, cleanText } from './util.js';

/** 大家共用的連結：打開後選自己的身分 */
export const JOIN = 'j';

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

/**
 * 記住這台裝置在哪一間房間：打開過任何一條有效的連結，之後直接打開智子就會看到「選身分」。
 * 只存在這台裝置的瀏覽器裡。導演金鑰另外存在房間清單（adoptSession），這裡不重複存。
 */
export function rememberRoom(view, params) {
  const last = view === JOIN ? recallRoom()?.last || '' : view;
  const q = new URLSearchParams({ r: params.room, p: params.password, h: params.keyHash, s: params.name, na: params.nameA, nb: params.nameB });
  storage.set(STORE.me, { hash: `#/${JOIN}?${q}`, last });
}

/** 這台裝置知道的房間；沒有或已經壞掉就回傳 null。回傳 { hash, params, last } */
export function recallRoom() {
  const me = storage.get(STORE.me, null);
  if (typeof me?.hash !== 'string' || me.hash.length > 1000) return null;
  const { view, params, error } = parseRoute(me.hash);
  return error || view !== JOIN ? null : { hash: me.hash, params, last: typeof me.last === 'string' ? me.last : '' };
}

export function forgetRoom() { storage.set(STORE.me, null); }

/** 選身分之後要去的網址。導演要這台有金鑰才行，沒有就回傳 null */
export function roleHash(role, params) {
  const q = { r: params.room, p: params.password, s: params.name, na: params.nameA, nb: params.nameB };
  if (role === ROLE.DIRECTOR) {
    const session = listSessions().find((x) => x.room === params.room);
    const key = params.key || session?.key;
    return key ? `#/${role}?${new URLSearchParams({ ...q, k: key })}` : null;
  }
  return `#/${role}?${new URLSearchParams({ ...q, h: params.keyHash })}`;
}

/**
 * 用共用連結或導演連結打開時，把房間也存進這台。
 * 這樣 Mac 建立的房間，在 iPad 首頁一樣看得到、一樣能分享連結，不會又去建一間新的。
 */
export async function adoptSession(params) {
  const known = () => listSessions().find((s) => s.room === params.room);
  if (known()) return known();
  const session = {
    id: randomId(8), name: params.name || '未命名的拍攝房間', nameA: params.nameA, nameB: params.nameB,
    room: params.room, password: params.password, key: params.key, created: Date.now(),
    keyHash: (await sha256Hex(params.key)).slice(0, 24),
  };
  if (known()) return known();
  storage.set(STORE.sessions, [session, ...listSessions()].slice(0, 20));
  return session;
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
  const common = { r: session.room, p: session.password, s: session.name, na: session.nameA, nb: session.nameB };
  const make = (role, extra) => {
    const params = new URLSearchParams({ ...common, ...extra });
    return `${baseUrl()}#/${role}?${params.toString()}`;
  };
  return {
    [ROLE.DIRECTOR]: make(ROLE.DIRECTOR, { k: session.key }),
    [ROLE.A]: make(ROLE.A, { h: session.keyHash }),
    [ROLE.B]: make(ROLE.B, { h: session.keyHash }),
    [ROLE.CREW]: make(ROLE.CREW, { h: session.keyHash }),
    [JOIN]: make(JOIN, { h: session.keyHash, k: session.key }),
  };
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
  // 組員：舊連結沒有 h 也能看，只是收不到 CUT、Action；有 h 就一定要是正確格式
  if (role === ROLE.CREW && params.keyHash && !/^[0-9a-f]{24}$/.test(params.keyHash)) {
    return { view: role, params, error: '這條組員連結不完整。請跟導演重新要一次連結。' };
  }
  if (role === JOIN && (!/^[0-9a-f]{24}$/.test(params.keyHash) || (params.key && (params.key.length < 16 || params.key.length > 64)))) {
    return { view: role, params, error: '這條連結不完整。請跟導演重新要一次連結。' };
  }
  if ((role === ROLE.A || role === ROLE.B) && !/^[0-9a-f]{24}$/.test(params.keyHash)) {
    return { view: role, params, error: '這條演員連結不完整。請跟導演重新要一次連結。' };
  }
  if (role === ROLE.DIRECTOR && (params.key.length < 16 || params.key.length > 64)) {
    return { view: role, params, error: '這條導演連結少了導演金鑰，請從建立拍攝房間的電腦重新開啟。' };
  }
  return { view: role, params };
}

/**
 * 演員端：判斷一個指令能不能執行。
 * 1. 導演金鑰的雜湊要對
 * 2. 指令時間要在前後兩分鐘內（各裝置時鐘有些微誤差）
 * 3. 同一個指令編號（n）只接受一次，防止有人把舊指令重送
 */
const COMMAND_WINDOW_MS = 2 * 60 * 1000;
export async function acceptDirectorCommand(cmd, keyHash, seenNonces) {
  if (typeof cmd.c !== 'string' || typeof cmd.n !== 'string' || cmd.n.length < 8 || cmd.n.length > 40) return false;
  const at = Number(cmd.at);
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > COMMAND_WINDOW_MS) return false;
  if (seenNonces.has(cmd.n)) return false;
  if (!(await verifyDirectorKey(cmd.k, keyHash))) return false;
  seenNonces.add(cmd.n);
  if (seenNonces.size > 500) seenNonces.delete(seenNonces.values().next().value);
  return true;
}

/** 導演端：組出一個指令 */
export function makeDirectorCommand(key, c, extra = {}) {
  return { t: 'cmd', c, k: key, at: Date.now(), n: randomId(16), ...extra };
}

/** 驗證導演金鑰（演員端用） */
export async function verifyDirectorKey(key, keyHash) {
  if (!key || !keyHash) return false;
  try {
    return (await sha256Hex(key)).slice(0, 24) === keyHash;
  } catch {
    return false;
  }
}
