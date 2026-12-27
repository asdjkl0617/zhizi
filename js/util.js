// 智子：共用小工具（建立元素、提示訊息、複製、亂數、雜湊）

/**
 * 建立元素的捷徑。
 * el('button', { class: 'x', onclick: fn }, '文字', childEl)
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** 清空容器再放入新內容 */
export function mount(container, ...children) {
  container.replaceChildren(...children.flat().filter(Boolean));
}

let toastTimer = null;
/** 畫面下方的短暫提示 */
export function toast(message, { tone = 'info', ms = 2600 } = {}) {
  const box = document.getElementById('toast');
  if (!box) return;
  box.textContent = message;
  box.dataset.tone = tone;
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), ms);
}

/** 複製文字到剪貼簿；不支援 Clipboard API 的瀏覽器改用舊方法 */
/**
 * 分享一條連結：iPad、iPhone、Mac 會跳出系統的分享選單，可以直接 AirDrop。
 * 瀏覽器不支援分享時改成複製。回傳 'shared' | 'copied' | 'cancelled' | 'failed'。
 */
export async function shareLink({ title, url }) {
  if (navigator.share) {
    try {
      await navigator.share({ title, url });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled'; // 自己關掉分享選單
      // 其他錯誤（例如不允許）就改用複製
    }
  }
  return (await copyText(url)) ? 'copied' : 'failed';
}

/** 分享結果 → 提示字 */
export function shareToast(result, who) {
  if (result === 'copied') toast(`這台不能直接分享，已複製「${who}」的連結`);
  else if (result === 'failed') toast('分享和複製都失敗了，請長按連結手動複製', { tone: 'error' });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = el('textarea', { style: { position: 'absolute', left: '-9999px' } }, text);
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

/** 產生亂數字串（小寫英文加數字，避開容易看錯的 0、o、1、l） */
export function randomId(length = 10) {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

/** SHA-256，回傳十六進位字串（需要 HTTPS 或 localhost） */
export async function sha256Hex(text) {
  if (!crypto?.subtle) throw new Error('這個網址不是 https，無法驗證導演金鑰');
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 安全地讀寫 localStorage（無痕模式或被封鎖時不會讓整支程式停掉） */
export const storage = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  },
};

/**
 * 清理來自網址或其他裝置的文字：去掉控制字元、限制長度。
 * 畫面上一律用 textContent 顯示，這裡是第二層保險。
 */
export function cleanText(value, max = 40) {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '')
    .trim()
    .slice(0, max);
}

/** 把來自其他裝置的數字限制在合理範圍，不合理就回傳 0 */
export function cleanNumber(value, min, max) {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : 0;
}

/** 時鐘字串 HH:MM:SS */
export function clock(date = new Date()) {
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((n) => String(n).padStart(2, '0')).join(':');
}

/** 是否為觸控為主的手機 */
export function isPhone() {
  return /iPhone|iPod|Android.+Mobile/i.test(navigator.userAgent);
}

/**
 * 影片是直的還是橫的，寫到 target 的 data-<key>（portrait／landscape），畫面方向改變時跟著更新。
 * 電腦的版面靠它決定比例，不把直的切成橫的。
 */
export function watchShape(video, target, key) {
  const update = () => {
    const { videoWidth: w, videoHeight: h } = video;
    if (w && h) target.dataset[key] = h > w ? 'portrait' : 'landscape';
  };
  video.addEventListener('loadedmetadata', update);
  video.addEventListener('resize', update);
  update();
}

/** 取得文字的第一個字（頭像用） */
export function initial(name) {
  return (name || '？').trim().charAt(0) || '？';
}

/** 用 qrcode-generator 產生 SVG；元件沒載入就回傳 null */
export function makeQr(text) {
  if (typeof window.qrcode !== 'function') return null;
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  } catch {
    return null;
  }
}
