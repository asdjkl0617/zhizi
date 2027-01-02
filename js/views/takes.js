// 智子：演員端的「素材」面板（存檔、刪除錄好的鏡頭）
//
// 手機：「存到檔案」下載到「檔案」App，一小塊一小塊寫，多大都行。
//       「存到相簿」要跳出系統分享選單，Safari 會先把整個檔案讀進記憶體、再複製一份（WebKit 的 ShareDataReader），
//       大檔會超過 iPhone 給網頁的上限，整頁被系統關掉重開。所以只有小檔才給這個按鈕。
// 電腦：直接下載到「下載」資料夾。

import { listTakes, getChunks, deleteTake } from '../store.js';
import { formatElapsed, formatBytes, facingText } from '../recorder.js';
import { el, toast, isPhone } from '../util.js';
import { buildTar } from '../tar.js';

/** 超過這個大小就不走分享選單 */
export const SHARE_MAX_BYTES = 200 * 1024 * 1024;
/** 「全部一起存」的上限：太大的話一失敗就要整個重來，改成一鏡一鏡存 */
const SAVE_ALL_MAX_BYTES = 4 * 1024 ** 3;
const DOWNLOAD_HINT = '跳出詢問時按「下載」。存好前不要關掉這一頁，檔案在「檔案」App 的「下載項目」';
const totalBytes = (takes) => takes.reduce((sum, t) => sum + (Number(t.bytes) || 0), 0);

// 本機儲存寫不進去時，記憶體裡的備援片段：takeId → Blob[]
export const memoryChunks = new Map();

/** 把一顆鏡頭組成檔案 */
export async function buildFile(take) {
  let parts = [];
  try { parts = await getChunks(take.id); } catch { parts = []; }
  const extra = memoryChunks.get(take.id) || [];
  const all = [...parts, ...extra];
  if (!all.length) throw new Error('這顆鏡頭沒有任何畫面資料');
  const type = (take.mime || 'video/mp4').split(';')[0];
  const blob = new Blob(all, { type });
  return new File([blob], `${take.name}.${take.ext || 'mp4'}`, { type, lastModified: take.startedAt || Date.now() });
}

/**
 * 存檔。手機用系統分享選單（可以存到相簿或檔案），電腦直接下載。
 * 回傳 'shared' | 'downloaded' | 'cancelled'
 */
export async function saveTake(take, { preferShare = isPhone() } = {}) {
  const file = await buildFile(take);
  if (preferShare && file.size <= SHARE_MAX_BYTES && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
      // 分享失敗就改用下載
    }
  }
  downloadFile(file);
  return 'downloaded';
}

/** 下載一個檔案：瀏覽器一小塊一小塊寫，不會整個讀進記憶體 */
function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = el('a', { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  // 幾 GB 的檔案可能要讀好幾分鐘，太早收回網址下載會失敗
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
}

/** 建立素材面板（覆蓋在通話畫面上） */
export function createTakesPanel({ onClose, perMinute } = {}) {
  const list = el('ul', { class: 'takes-list' });
  const free = el('p', { class: 'takes-free' });
  const allBox = el('div', { class: 'takes-all' });
  const close = el('button', { type: 'button', class: 'btn ghost' }, '關閉');
  const panel = el('section', { class: 'takes-panel', hidden: true, 'aria-label': '素材' },
    el('header', {}, el('h2', {}, '素材'), close),
    free,
    allBox,
    list,
  );
  close.addEventListener('click', () => { panel.hidden = true; onClose?.(); });

  async function refresh() {
    let takes = [];
    try { takes = await listTakes(); } catch (err) {
      list.replaceChildren(el('li', { class: 'takes-empty' }, `讀不到素材：${err.message}`));
      return;
    }
    // 只寫算得準的：這台存了多少、目前設定每分鐘多大。硬碟真正剩多少，網頁拿不到
    const bytes = takes.reduce((sum, t) => sum + (Number(t.bytes) || 0), 0);
    const lines = [`這台存了 ${takes.length} 顆鏡頭，共 ${formatBytes(bytes)}`];
    const rate = perMinute?.();
    if (rate) lines.push(`目前設定每分鐘約 ${rate} MB`);
    lines.push(isPhone() ? '手機真正的剩餘空間請到「設定」查看' : '電腦真正的剩餘空間請到「系統設定」查看');
    free.replaceChildren(...lines.map((t, i) => (i ? [el('br'), t] : [t])).flat());
    if (!takes.length) {
      allBox.replaceChildren();
      list.replaceChildren(el('li', { class: 'takes-empty' }, '還沒有錄好的鏡頭'));
      return;
    }
    // 手機最上面：全部裝成一個檔案。只有一鏡時，那一鏡自己的按鈕就夠了
    const refs = new Set(takes.map((t) => t.ref || t.id));
    allBox.replaceChildren();
    if (isPhone() && refs.size > 1) {
      if (bytes <= SAVE_ALL_MAX_BYTES) {
        const d = new Date();
        const day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
        const time = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
        allBox.append(saveAllButton([...takes].reverse(), `全部 ${takes.length} 個檔案一起存（${formatBytes(bytes)}）`, `智子素材_${day}_${time}.tar`));
      } else {
        allBox.append(el('p', { class: 'takes-free' }, '全部加起來超過 4 GB，請一鏡一鏡存，比較不會存到一半失敗'));
      }
    }
    // 換過鏡頭的一鏡有好幾個檔案：放在一起，可以一次全部存
    const groups = new Map();
    for (const t of takes) groups.set(t.ref || t.id, [...(groups.get(t.ref || t.id) || []), t]);
    list.replaceChildren(...[...groups.values()].flatMap((g) => {
      if (g.length < 2) return g.map((t) => row(t));
      g.sort((x, y) => (x.kind === 'audio') - (y.kind === 'audio') || (x.part || 1) - (y.part || 1));
      return [groupHead(g), ...g.map((t) => row(t, true))];
    }));
  }

  /** 一次存好幾個檔案：手機裝進一個 .tar（只跳一次詢問，不會漏）；電腦一個一個下載 */
  function saveAllButton(takes, label, tarName) {
    const button = el('button', { type: 'button', class: 'btn star', disabled: takes.some((t) => t.status === 'recording') }, label);
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = '準備中…';
      try {
        if (isPhone()) {
          const files = [];
          const empty = [];
          for (const t of takes) {
            // 空的檔案跳過並說出來，不要讓它害其他檔案都存不了
            try { files.push(await buildFile(t)); } catch { empty.push(t.name); }
          }
          if (!files.length) throw new Error('沒有可以存的檔案');
          downloadFile(buildTar(files, tarName));
          toast(empty.length ? `有 ${empty.length} 個檔案是空的，沒有存進去：${empty.join('、')}` : DOWNLOAD_HINT, { tone: empty.length ? 'error' : undefined, ms: 9000 });
        } else {
          for (const t of takes) await saveTake(t, { preferShare: false });
          toast('已開始下載');
        }
      } catch (err) {
        toast(`沒辦法一次存全部：${err.message}。請用下面的按鈕一個一個存`, { tone: 'error', ms: 7000 });
      } finally {
        button.disabled = false;
        button.textContent = label;
      }
    });
    return button;
  }

  /** 一鏡好幾個檔案的標題列 */
  function groupHead(g) {
    const videos = g.filter((t) => t.kind !== 'audio');
    const size = formatBytes(totalBytes(g));
    return el('li', { class: 'take-group' },
      el('strong', {}, `場 ${g[0].scene}　鏡 ${g[0].takeNo}`),
      el('span', {}, `錄影中換過鏡頭，分成 ${videos.length} 段，每一段都要存`),
      isPhone()
        ? saveAllButton(g, `這一鏡 ${g.length} 個檔案一起存（${size}）`, `${videos[0]?.name || g[0].name}.tar`)
        : saveAllButton(videos, `${videos.length} 段一起下載`),
    );
  }

  function row(take, grouped = false) {
    const dur = take.stoppedAt ? take.stoppedAt - take.startedAt : 0;
    const statusText = take.status === 'recording' ? '錄影中' : take.status === 'interrupted' ? '中斷（已存的部分可以存檔）' : '';
    // 手機主要用「存到檔案」。「存到相簿」只有小的影片才出現（大檔會讓網頁重開；聲音檔進不了相簿）
    const audio = take.kind === 'audio';
    const saveLabel = isPhone() ? '存到檔案' : '下載';
    const save = el('button', { type: 'button', class: 'btn small star' }, saveLabel);
    const album = isPhone() && !audio && (Number(take.bytes) || 0) <= SHARE_MAX_BYTES
      ? el('button', { type: 'button', class: 'btn small' }, '存到相簿') : null;
    const del = el('button', { type: 'button', class: 'btn small ghost' }, '刪除');
    save.disabled = take.status === 'recording';
    if (album) album.disabled = take.status === 'recording';
    const runSave = async (button, label, preferShare) => {
      button.disabled = true;
      button.textContent = '準備中…';
      try {
        const result = await saveTake(take, { preferShare });
        if (result === 'shared') toast('已交給系統存檔，請確認相簿裡看得到');
        else if (result === 'downloaded') toast(isPhone() ? DOWNLOAD_HINT : '已開始下載', { ms: 7000 });
      } catch (err) {
        toast(`存檔失敗：${err.message}${isPhone() ? '。請改按另一個存檔按鈕' : ''}`, { tone: 'error', ms: 7000 });
      } finally {
        button.disabled = false;
        button.textContent = label;
      }
    };
    save.addEventListener('click', () => runSave(save, saveLabel, false));
    album?.addEventListener('click', () => runSave(album, '存到相簿', true));
    // 刪除要按兩次
    let armed = false;
    let timer = null;
    del.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        del.textContent = '再按一次刪除';
        timer = setTimeout(() => { armed = false; del.textContent = '刪除'; }, 3000);
        return;
      }
      clearTimeout(timer);
      try {
        await deleteTake(take.id);
        memoryChunks.delete(take.id);
        toast('已刪除');
        refresh();
      } catch (err) {
        toast(`刪除失敗：${err.message}`, { tone: 'error' });
      }
    });
    const lens = facingText(take.facing);
    return el('li', { class: `take-row status-${take.status}${grouped ? ' grouped' : ''}` },
      el('div', { class: 'take-meta' },
        grouped && !audio ? el('span', { class: 'take-part' }, `第 ${take.part || 1} 段${lens ? `，${lens}` : ''}`) : null,
        el('strong', {}, take.name),
        el('span', {}, [formatElapsed(dur), formatBytes(take.bytes), statusText].filter(Boolean).join('，')),
        audio ? el('span', {}, '整鏡沒斷的聲音，換鏡頭的檔案用它對齊') : null,
        take.width && take.height ? el('span', {}, [
          `${take.width}×${take.height}`,
          take.fps ? `${take.fps} 格` : '',
          take.mbps ? `平均 ${take.mbps} Mbps` : '',
          take.filled ? `補了 ${take.filled} 格（換鏡頭或停格）` : '',
        ].filter(Boolean).join('，')) : null,
      ),
      el('div', { class: 'take-actions' }, save, album, del),
    );
  }

  return {
    root: panel,
    async open() { panel.hidden = false; await refresh(); },
    refresh,
    get isOpen() { return !panel.hidden; },
  };
}
