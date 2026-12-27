// 智子：相機與麥克風

import { CAPTURE } from './config.js';
import { isPhone } from './util.js';

/**
 * 開啟相機與麥克風。
 * 先用理想規格要求，失敗時逐步放寬，盡量不要讓演員卡在「開不了相機」。
 */
export async function openCamera({ videoDeviceId, audioDeviceId, facingMode = 'user', settings = null } = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error('insecure'), { name: 'InsecureContext' });
  }
  const audio = audioConstraints(audioDeviceId, settings);
  return openWith(videoAttempts({ videoDeviceId, facingMode, settings }), { audio });
}

/** 照順序試，第一個開得起來的就用 */
async function openWith(attempts, extra = {}) {
  let lastError = null;
  let noExactFacing = false;
  for (const video of attempts) {
    if (noExactFacing && video.facingMode?.exact) continue;
    try {
      return await landscapeOnMac(await navigator.mediaDevices.getUserMedia({ video, ...extra }));
    } catch (err) {
      lastError = err;
      // 權限被拒或找不到裝置時，放寬規格也沒用，直接丟出
      if (['NotAllowedError', 'SecurityError', 'NotFoundError'].includes(err.name)) break;
      // 這台不認「一定要這顆鏡頭」：不要一輪一輪試，相機關著的時間越短越好
      if (err.constraint === 'facingMode') noExactFacing = true;
    }
  }
  throw lastError;
}

/** 只重開相機（換鏡頭、換設定、從背景回來）；一樣照順序放寬規格 */
export async function openVideo({ videoDeviceId, facingMode = null, settings = null } = {}) {
  return openWith(videoAttempts({ videoDeviceId, facingMode, settings }));
}

/**
 * 電腦的鏡頭一定要是橫的。
 * MacBook 的鏡頭除了 1920×1080，還提供 1080×1920、1552×1552 這些格式；要求 4K 時，Chrome 把寬和高分開算分數，
 * 直式的分數反而比較好，12/15、12/27 兩次實拍都錄成直的。videoAttempts 已經要求 16:9，這裡是最後一道確認。
 */
async function landscapeOnMac(stream) {
  const track = stream.getVideoTracks()[0];
  const s = track?.getSettings?.() || {};
  if (isPhone() || !s.width || !s.height || s.width > s.height) return stream;
  for (const [width, height] of [[1920, 1080], [1280, 720]]) {
    try {
      await track.applyConstraints({ width: { exact: width }, height: { exact: height }, frameRate: s.frameRate ? { ideal: s.frameRate } : undefined });
      const now = track.getSettings();
      if (now.width > now.height) return stream;
    } catch { /* 試下一個 */ }
  }
  return stream;
}

/** 解析度設定 → 要求的寬高（一律用橫的寫法，直拿的手機瀏覽器會自己轉；iOS 26 前鏡頭也要這樣要求） */
const RES_SIZE = {
  max: { width: 3840, height: 2160 }, // 這台最高：要求 4K，瀏覽器給它做得到的最接近的
  2160: { width: 3840, height: 2160 },
  1440: { width: 2560, height: 1440 },
  1080: { width: 1920, height: 1080 },
  720: { width: 1280, height: 720 },
};

/**
 * 開相機的嘗試順序：
 * 1. 指定解析度、格率「鎖死」（exact）：相機直接給 24 格，夜裡光線不夠也不會自己降格
 * 2. 格率改成「盡量」：少數相機不接受鎖死時
 * 3. 只要解析度
 * 4. 什麼都不要求
 */
export function videoAttempts({ videoDeviceId, facingMode = null, settings = null }) {
  const byFacing = facingMode || !videoDeviceId;
  const base = byFacing ? { facingMode: facingMode || 'user' } : { deviceId: { exact: videoDeviceId } };
  const size = RES_SIZE[settings?.res] || (settings ? RES_SIZE[1080] : { width: CAPTURE.width, height: CAPTURE.height });
  const fps = settings ? Number(settings.fps) : CAPTURE.frameRate;
  const dims = { width: { ideal: size.width }, height: { ideal: size.height } };
  if (!isPhone()) dims.aspectRatio = { ideal: 16 / 9 }; // 電腦：不要挑到直式或方形的格式
  const list = (b) => [
    { ...b, ...dims, frameRate: { exact: fps } },
    { ...b, ...dims, frameRate: { ideal: fps } },
    { ...b, ...dims },
    b,
  ];
  // 手機換鏡頭：指定的那一顆一定要是它，不能默默給另一顆；真的都不行才放寬
  return facingMode && isPhone() ? [...list({ facingMode: { exact: facingMode } }), ...list(base)] : list(base);
}

/** 相機能做到的最高規格（給導演看；瀏覽器不支援就回傳 null） */
export function cameraCaps(track) {
  try {
    const c = track?.getCapabilities?.();
    if (!c) return null;
    return { w: c.width?.max || 0, h: c.height?.max || 0, fps: c.frameRate?.max || 0 };
  } catch {
    return null;
  }
}

/** 麥克風的處理設定（回音消除、降噪、自動增益） */
export function audioConstraints(audioDeviceId, settings) {
  return {
    deviceId: audioDeviceId ? { exact: audioDeviceId } : undefined,
    // 演員戴耳機，預設全關，收到最原始的聲音（沒戴耳機時要打開回音消除，不然會回音）
    echoCancellation: settings ? settings.ec : false,
    noiseSuppression: settings ? settings.ns : false,
    autoGainControl: settings ? settings.agc : false,
  };
}

// ── 同步標記用的聲音 ──
let sharedAudio = null;
/** 在使用者點擊時呼叫一次，之後才能出聲（iPhone 需要） */
export function unlockAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!sharedAudio && Ctx) sharedAudio = new Ctx();
    sharedAudio?.resume?.().catch(() => {});
  } catch { sharedAudio = null; }
  return sharedAudio;
}

/** 嗶一聲（1 kHz，0.25 秒）：給 GoPro 和手機的收音對時用 */
export function beep({ freq = 1000, ms = 250, gain = 0.6 } = {}) {
  const ac = sharedAudio || unlockAudio();
  if (!ac) return false;
  try {
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.frequency.value = freq;
    g.gain.value = gain;
    osc.connect(g);
    g.connect(ac.destination);
    const t = ac.currentTime;
    osc.start(t);
    osc.stop(t + ms / 1000);
    return true;
  } catch {
    return false;
  }
}

/** 列出相機與麥克風（要先取得權限，名稱才會出現） */
export async function listDevices() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return {
      cameras: devices.filter((d) => d.kind === 'videoinput'),
      mics: devices.filter((d) => d.kind === 'audioinput'),
    };
  } catch {
    return { cameras: [], mics: [] };
  }
}

/** 把相機錯誤翻成演員看得懂的話 */
export function describeMediaError(err) {
  switch (err?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return '相機或麥克風的權限被關掉了。請到瀏覽器的網站設定裡允許相機和麥克風，再重新整理。';
    case 'NotFoundError':
      return '找不到相機或麥克風。請確認裝置有接好。';
    case 'NotReadableError':
    case 'TrackStartError':
      return '相機正被其他 App 使用。請關掉其他會用到相機的 App（例如視訊軟體），再試一次。';
    case 'OverconstrainedError':
      return '這台相機不支援要求的規格，請換一顆相機試試。';
    case 'InsecureContext':
      return '這個網址不是 https，瀏覽器不允許開相機。請用導演給的正式連結開啟。';
    default:
      return `開不了相機（${err?.name || '未知錯誤'}）。請重新整理再試一次。`;
  }
}

/** 讀取目前影像軌的實際規格 */
export function trackInfo(stream) {
  const track = stream?.getVideoTracks?.()[0];
  if (!track) return null;
  const s = track.getSettings?.() || {};
  return {
    width: s.width || 0,
    height: s.height || 0,
    frameRate: s.frameRate ? Math.round(s.frameRate * 100) / 100 : 0,
    label: track.label || '',
    facingMode: s.facingMode || '',
  };
}

/** 停掉所有軌道 */
export function stopStream(stream) {
  stream?.getTracks?.().forEach((t) => { try { t.stop(); } catch { /* 已經停了 */ } });
}

/**
 * 音量表：回傳 { level() 0~1, stop() }。
 * 用在導演端，確認演員的聲音真的有進來。
 */
export function createLevelMeter(stream) {
  const track = stream?.getAudioTracks?.()[0];
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!track || !Ctx) return { level: () => 0, stop: () => {} };
  let ctx;
  try {
    ctx = new Ctx();
    const source = ctx.createMediaStreamSource(new MediaStream([track]));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    return {
      level() {
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
        return Math.min(1, peak / 100);
      },
      stop() { ctx.close().catch(() => {}); },
    };
  } catch {
    try { ctx?.close(); } catch { /* 忽略 */ }
    return { level: () => 0, stop: () => {} };
  }
}

/**
 * 防止螢幕自動關閉（演員通話中、Phase 2 錄影中都需要）。
 * 切到背景再回來時會自動重新要求。
 */
export function keepScreenOn() {
  let lock = null;
  let active = true;
  const request = async () => {
    if (!active || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try { lock = await navigator.wakeLock.request('screen'); } catch { lock = null; }
  };
  const onVisible = () => { if (document.visibilityState === 'visible') request(); };
  document.addEventListener('visibilitychange', onVisible);
  request();
  return {
    get supported() { return 'wakeLock' in navigator; },
    release() {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
      lock?.release?.().catch(() => {});
    },
  };
}
