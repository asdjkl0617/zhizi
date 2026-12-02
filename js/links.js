// 智子：場次與邀請連結
//
// 所有連線資訊都放在網址 # 後面（hash），這部分不會送到網站伺服器。
// 連結格式：
//   導演 #/d?r=房間&p=密碼&k=導演金鑰&s=場次名稱&na=戶外演員&nb=房間演員
//   演員 #/a 或 #/b?r=房間&p=密碼&h=導演金鑰的雜湊&s=...&na=...&nb=...
//   組員 #/c?r=房間&p=密碼&s=...&na=...&nb=...
// 演員只拿到導演金鑰的雜湊，用來驗證「這個指令真的來自導演」；組員什麼都拿不到，所以只能看。

import { ROLE, STORE } from './config.js';
import { randomId, sha256Hex, storage } from './util.js';

/** 建立新場次 */
export async function createSession({ name, nameA, nameB }) {
  const session = {
    id: randomId(8),
    name: (name || '').trim() || '未命名場次',
    nameA: (nameA || '').trim() || '戶外',
    nameB: (nameB || '').trim() || '房間',
    room: `zhizi_${randomId(10)}`,
    password: randomId(14),
    key: randomId(20),
    created: Date.now(),
  };
  session.keyHash = (await sha256Hex(session.key)).slice(0, 24);
  const list = listSessions();
  list.unshift(session);
  storage.set(STORE.sessions, list.slice(0, 20));
  return session;
}

/** 這台電腦建立過的場次（新的在前） */
export function listSessions() {
  const list = storage.get(STORE.sessions, []);
  return Array.isArray(list) ? list : [];
}

export function getSession(id) {
  return listSessions().find((s) => s.id === id) || null;
}

export function deleteSession(id) {
  storage.set(STORE.sessions, listSessions().filter((s) => s.id !== id));
}

/** 智子本身的網址（不含 #） */
function baseUrl() {
  return `${location.origin}${location.pathname}`;
}

/** 產生四種角色的連結 */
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
    [ROLE.CREW]: make(ROLE.CREW, {}),
  };
}

/**
 * 解析目前網址。
 * 回傳 { view: 'home' | 'a' | 'b' | 'd' | 'c', params, error }
 */
export function parseRoute(hash = location.hash) {
  const match = /^#\/([abdc])\?(.*)$/.exec(hash || '');
  if (!match) return { view: 'home', params: {} };
  const role = match[1];
  const q = new URLSearchParams(match[2]);
  const params = {
    room: q.get('r') || '',
    password: q.get('p') || '',
    key: q.get('k') || '',
    keyHash: q.get('h') || '',
    name: q.get('s') || '',
    nameA: q.get('na') || '戶外',
    nameB: q.get('nb') || '房間',
    mock: q.get('mock') === '1',
    debug: q.get('debug') === '1',
  };
  // 房間代碼只能是英數字和底線，避免被亂改的網址
  if (!/^[A-Za-z0-9_]{6,64}$/.test(params.room) || params.password.length < 6) {
    return { view: role, params, error: '這條連結不完整。請跟導演重新要一次連結。' };
  }
  if (role === ROLE.DIRECTOR && params.key.length < 10) {
    return { view: role, params, error: '這條導演連結少了導演金鑰，請從建立場次的電腦重新開啟。' };
  }
  return { view: role, params };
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
