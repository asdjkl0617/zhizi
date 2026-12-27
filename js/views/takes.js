// 智子：演員端的「素材」面板（存檔、刪除錄好的鏡頭）
//
// 手機：「存到相簿」跳出系統分享選單；「存到檔案」直接下載到「檔案」App（很大的檔案分享選單可能失敗時用）。
// 電腦：直接下載到「下載」資料夾。

import { listTakes, getChunks, deleteTake } from '../store.js';
import { formatElapsed, formatBytes, facingText } from '../recorder.js';
import { el, toast, isPhone } from '../util.js';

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
  return new File([blob], `${take.name}.${take.ext || 'mp4'}`, { type });
}

/**
 * 存檔。手機用系統分享選單（可以存到相簿或檔案），電腦直接下載。
 * 回傳 'shared' | 'downloaded' | 'cancelled'
 */
export async function saveTake(take, { preferShare = isPhone() } = {}) {
  const file = await buildFile(take);
  if (preferShare && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
      // 分享失敗就改用下載
    }
  }
  const url = URL.createObjectURL(file);
  const a = el('a', { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  // 幾 GB 的檔案可能要讀好幾分鐘，太早收回網址下載會失敗
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
  return 'downloaded';
}

/** 建立素材面板（覆蓋在通話畫面上） */
export function createTakesPanel({ onClose, perMinute } = {}) {
  const list = el('ul', { class: 'takes-list' });
  const free = el('p', { class: 'takes-free' });
  const close = el('button', { type: 'button', class: 'btn ghost' }, '關閉');
  const panel = el('section', { class: 'takes-panel', hidden: true, 'aria-label': '素材' },
    el('header', {}, el('h2', {}, '素材'), close),
    free,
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
      list.replaceChildren(el('li', { class: 'takes-empty' }, '還沒有錄好的鏡頭'));
      return;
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

  /** 一鏡好幾個檔案的標題列 */
  function groupHead(g) {
    const videos = g.filter((t) => t.kind !== 'audio');
    const ready = videos.every((t) => t.status !== 'recording');
    const label = isPhone() ? `${videos.length} 段一起存到相簿` : `${videos.length} 段一起下載`;
    const all = el('button', { type: 'button', class: 'btn star', disabled: !ready }, label);
    all.addEventListener('click', async () => {
      all.disabled = true;
      all.textContent = '準備中…';
      try {
        const files = await Promise.all(videos.map(buildFile));
        if (isPhone() && navigator.canShare?.({ files })) {
          await navigator.share({ files });
          toast(`已交給系統存檔，請確認相簿裡有 ${files.length} 段`);
        } else {
          for (const t of videos) await saveTake(t, { preferShare: false });
          toast('已開始下載');
        }
      } catch (err) {
        if (err?.name !== 'AbortError') toast(`沒辦法一次存全部：${err.message}。請用下面的按鈕一段一段存`, { tone: 'error', ms: 7000 });
      } finally {
        all.disabled = false;
        all.textContent = label;
      }
    });
    return el('li', { class: 'take-group' },
      el('strong', {}, `場 ${g[0].scene}　鏡 ${g[0].takeNo}`),
      el('span', {}, `錄影中換過鏡頭，分成 ${videos.length} 段，每一段都要存`),
      all,
    );
  }

  function row(take, grouped = false) {
    const dur = take.stoppedAt ? take.stoppedAt - take.startedAt : 0;
    const statusText = take.status === 'recording' ? '錄影中' : take.status === 'interrupted' ? '中斷（已存的部分可以存檔）' : '';
    // 手機兩種存法：分享選單（存到相簿）和下載到「檔案」App。很大的檔案分享選單可能失敗，就改用下載
    // 聲音檔進不了相簿：手機只給「存到檔案」
    const audio = take.kind === 'audio';
    const save = el('button', { type: 'button', class: 'btn small star' }, isPhone() ? (audio ? '存到檔案' : '存到相簿') : '下載');
    const download = isPhone() && !audio ? el('button', { type: 'button', class: 'btn small' }, '存到檔案') : null;
    const del = el('button', { type: 'button', class: 'btn small ghost' }, '刪除');
    save.disabled = take.status === 'recording';
    if (download) download.disabled = take.status === 'recording';
    const runSave = async (button, label, preferShare) => {
      button.disabled = true;
      button.textContent = '準備中…';
      try {
        const result = await saveTake(take, { preferShare });
        if (result !== 'cancelled') toast(result === 'shared' ? '已交給系統存檔，請確認相簿裡看得到' : '已開始下載，請到「檔案」App 的下載項目確認');
      } catch (err) {
        toast(`存檔失敗：${err.message}${isPhone() ? '。請改按另一個存檔按鈕' : ''}`, { tone: 'error', ms: 7000 });
      } finally {
        button.disabled = false;
        button.textContent = label;
      }
    };
    save.addEventListener('click', () => runSave(save, isPhone() ? (audio ? '存到檔案' : '存到相簿') : '下載', isPhone() && !audio));
    download?.addEventListener('click', () => runSave(download, '存到檔案', false));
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
      el('div', { class: 'take-actions' }, save, download, del),
    );
  }

  return {
    root: panel,
    async open() { panel.hidden = false; await refresh(); },
    refresh,
    get isOpen() { return !panel.hidden; },
  };
}
