// 智子：錄影設定（Phase 3b）
//
// 導演在「錄影設定」面板調整，推送給演員機。每位演員各自一份設定
// （戶外手機常是直式 9:16，房間的 Mac 是橫式 16:9）。
// 演員機收到後：沒在錄影就馬上套用；錄影中就等這一鏡停了再套用。
// 套用之後回報「實際值」，因為瀏覽器不一定照要求做（例如要 1080p 卻只給 720p）。
//
// 12/5 起手機和電腦是主鏡頭（沒有備份），預設值改成「最原始、最高規格」：
// 解析度用這台最高、格率鎖在相機上（不換算）、位元率最高、收音處理全關（演員戴耳機）。

import { cleanText, storage } from './util.js';

/** 每個欄位的選項與預設值 */
export const FIELDS = {
  fps: { label: '格率（相機直接拍，不換算）', options: [[24, '24'], [23.976, '23.976'], [25, '25'], [30, '30']], def: 24 },
  res: { label: '解析度', options: [['max', '這台最高'], [2160, '4K'], [1440, '1440p'], [1080, '1080p'], [720, '720p']], def: 'max' },
  ar: {
    label: '畫面比例',
    options: [['full', '相機原比例'], ['16:9', '16:9'], ['9:16', '9:16'], ['4:3', '4:3'], ['1:1', '1:1'], ['1.85:1', '1.85:1'], ['2.39:1', '2.39:1']],
    def: 'full',
  },
  mode: { label: '比例處理', options: [['guides', '錄全幅，只顯示框線'], ['crop', '依比例裁切後錄製']], def: 'guides' },
  br: { label: '位元率', options: [[16, '16 Mbps'], [24, '24 Mbps'], [40, '40 Mbps'], [60, '60 Mbps']], def: 60 },
  sl: { label: '每幾秒存一段', options: [[5, '5 秒'], [10, '10 秒'], [30, '30 秒']], def: 10 },
  mir: { label: '錄影也左右鏡像', def: false },
  ec: { label: '回音消除（沒戴耳機才要開）', def: false },
  ns: { label: '降噪', def: false },
  agc: { label: '自動增益', def: false },
};

export const DEFAULT_SETTINGS = Object.fromEntries(Object.entries(FIELDS).map(([k, f]) => [k, f.def]));

/** 把收到的設定清理成合法值；不認得的值一律用預設 */
export function sanitizeSettings(input) {
  const out = { ...DEFAULT_SETTINGS };
  if (!input || typeof input !== 'object') return out;
  for (const [key, field] of Object.entries(FIELDS)) {
    const v = input[key];
    if (field.options) {
      const hit = field.options.find(([value]) => value === v);
      if (hit) out[key] = hit[0];
    } else if (typeof v === 'boolean') {
      out[key] = v;
    }
  }
  return out;
}

/** 比例字串 → 寬除以高；'full' 回傳 0 */
export function ratioOf(ar) {
  if (!ar || ar === 'full') return 0;
  const [w, h] = String(ar).split(':').map(Number);
  return w > 0 && h > 0 ? w / h : 0;
}

/** 這次改變需不需要重開相機或麥克風 */
export function needsNewCapture(prev, next) {
  return {
    video: prev.res !== next.res || prev.fps !== next.fps,
    audio: prev.ec !== next.ec || prev.ns !== next.ns || prev.agc !== next.agc,
  };
}

/** 給錄影器用的參數 */
export function recorderOptions(settings) {
  return {
    fps: settings.fps,
    videoBitsPerSecond: settings.br * 1_000_000,
    sliceMs: settings.sl * 1000,
    // 畫布照相機實際給的大小，不縮小（這台最高時不設上限）
    maxLongEdge: { max: 8192, 2160: 3840, 1440: 2560, 1080: 1920, 720: 1280 }[settings.res] || 1920,
    cropRatio: settings.mode === 'crop' ? ratioOf(settings.ar) : 0,
    mirror: settings.mir,
  };
}

/** 依位元率估算每分鐘大約幾 MB（影像位元率加上 192 kbps 的聲音） */
export function mbPerMinute(s) {
  const bitsPerSecond = (Number(s?.br) || 8) * 1_000_000 + 192_000;
  return Math.round((bitsPerSecond * 60) / 8 / 1024 / 1024);
}

/** 一行摘要：1080p，24 格，9:16 裁切，8 Mbps */
export function describeSettings(s) {
  const parts = [s.res === 'max' ? '這台最高' : s.res === 2160 ? '4K' : `${s.res}p`, `${s.fps} 格`];
  if (s.ar !== 'full') parts.push(`${s.ar}${s.mode === 'crop' ? ' 裁切' : ' 框線'}`);
  parts.push(`${s.br} Mbps`);
  if (s.mir) parts.push('鏡像');
  parts.push(`每分鐘約 ${mbPerMinute(s)} MB`);
  return parts.join('，');
}

/** 演員機上存下來的設定（重新整理後沿用） */
export function loadSettings(room, role) {
  return sanitizeSettings(storage.get(`zhizi.rec2.${room}.${role}`, null));
}
export function saveSettings(room, role, settings) {
  storage.set(`zhizi.rec2.${room}.${role}`, sanitizeSettings(settings));
}

/** CUT 之後再多錄幾秒才真的停錄（把最後的表演完整錄進去） */
export const CUT_TAILS = [1, 2, 3, 5];
const DEFAULT_CUT_TAIL = 1; // 12/24 Egg 指定多錄 1 秒（之前預設 3 秒）
const FLOW_VERSION = 2; // 1 版存下來的 3 秒是舊預設值，不是自己選的，所以改用新預設

/** 導演端的現場選項：自動同步、無聲倒數、CUT 後多錄幾秒 */
function sanitizeFlow(v) {
  return {
    autoSync: v?.autoSync !== false,
    countdown: v?.countdown !== false,
    cutTail: v?.fv === FLOW_VERSION && CUT_TAILS.includes(v?.cutTail) ? v.cutTail : DEFAULT_CUT_TAIL,
    fv: FLOW_VERSION,
  };
}

/** 導演端記住上次推送的設定 */
export function loadDirectorSettings(room) {
  const saved = storage.get(`zhizi.dset2.${room}`, null);
  return {
    a: sanitizeSettings(saved?.a),
    b: sanitizeSettings(saved?.b),
    ...sanitizeFlow(saved),
  };
}
export function saveDirectorSettings(room, value) {
  storage.set(`zhizi.dset2.${room}`, {
    a: sanitizeSettings(value.a),
    b: sanitizeSettings(value.b),
    ...sanitizeFlow(value),
  });
}

export { cleanText };
