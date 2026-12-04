// 智子：素材儲存（IndexedDB）
//
// 錄影時每 10 秒存一段到瀏覽器的儲存空間（IndexedDB），而不是全部放在記憶體。
// 好處：長鏡頭不會讓手機記憶體爆掉；就算頁面當掉或重新整理，已經存下來的段落都還在。
//
// 兩個資料表：
//   takes  每一顆鏡頭的資訊 { id, name, mime, startedAt, stoppedAt, bytes, chunks, status }
//          status: 'recording' | 'done' | 'interrupted'
//   chunks 影片片段，鍵是 [takeId, 序號]，值是 Blob

const DB_NAME = 'zhizi';
const DB_VERSION = 1;
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('這個瀏覽器不支援本機儲存')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('takes')) db.createObjectStore('takes', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = null; reject(req.error || new Error('無法開啟本機儲存')); };
    req.onblocked = () => reject(new Error('本機儲存被另一個分頁佔用，請關掉其他智子分頁'));
  });
  return dbPromise;
}

/** 包一個交易，回傳 Promise */
async function tx(stores, mode, work) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error || new Error('本機儲存寫入失敗'));
    t.onabort = () => reject(t.error || new Error('本機儲存寫入中斷（空間可能不夠）'));
    result = work(t);
  });
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putTake(take) {
  await tx(['takes'], 'readwrite', (t) => t.objectStore('takes').put(take));
}

export async function getTake(id) {
  const db = await openDb();
  return reqToPromise(db.transaction('takes').objectStore('takes').get(id));
}

/** 所有鏡頭，新的在前 */
export async function listTakes() {
  const db = await openDb();
  const all = await reqToPromise(db.transaction('takes').objectStore('takes').getAll());
  return (all || []).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
}

export async function addChunk(takeId, seq, blob) {
  await tx(['chunks'], 'readwrite', (t) => t.objectStore('chunks').put(blob, [takeId, seq]));
}

/** 依序取出某顆鏡頭的所有片段 */
export async function getChunks(takeId) {
  const db = await openDb();
  const range = IDBKeyRange.bound([takeId, 0], [takeId, Number.MAX_SAFE_INTEGER]);
  return reqToPromise(db.transaction('chunks').objectStore('chunks').getAll(range));
}

export async function deleteTake(takeId) {
  const range = IDBKeyRange.bound([takeId, 0], [takeId, Number.MAX_SAFE_INTEGER]);
  await tx(['takes', 'chunks'], 'readwrite', (t) => {
    t.objectStore('chunks').delete(range);
    t.objectStore('takes').delete(takeId);
  });
}

/**
 * 頁面重新開啟時：上次還標著「錄影中」的鏡頭，代表當時頁面被關掉或當掉，
 * 改標成「中斷」，已經存下的片段仍然可以存檔。
 */
export async function markInterrupted() {
  const takes = await listTakes();
  const stuck = takes.filter((t) => t.status === 'recording');
  for (const take of stuck) await putTake({ ...take, status: 'interrupted', stoppedAt: take.stoppedAt || take.lastChunkAt || take.startedAt });
  return stuck.length;
}

/**
 * 這台裝置在智子裡存了幾顆鏡頭、共多少位元組。
 * 不顯示「剩餘空間」：瀏覽器為了隱私不會告訴網頁硬碟真正剩多少，
 * navigator.storage.estimate() 給的是瀏覽器自訂的額度，常常跟實際差很多。
 */
export async function storedSummary() {
  try {
    const takes = await listTakes();
    const bytes = takes.reduce((sum, t) => sum + (Number(t.bytes) || 0), 0);
    return { count: takes.length, bytes };
  } catch {
    return { count: 0, bytes: 0 };
  }
}

/** 請瀏覽器不要自動清掉我們的素材（不一定會被同意） */
export async function askPersist() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}
