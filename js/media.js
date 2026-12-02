// 智子：相機與麥克風

import { CAPTURE } from './config.js';

/**
 * 開啟相機與麥克風。
 * 先用理想規格要求，失敗時逐步放寬，盡量不要讓演員卡在「開不了相機」。
 */
export async function openCamera({ videoDeviceId, audioDeviceId, facingMode = 'user', settings = null } = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error('insecure'), { name: 'InsecureContext' });
  }
  const audio = audioConstraints(audioDeviceId, settings);
  const size = settings ? (settings.res === 720 ? { width: 1280, height: 720 } : { width: 1920, height: 1080 }) : { width: CAPTURE.width, height: CAPTURE.height };
  const fps = settings ? Math.min(30, Math.round(settings.fps)) : CAPTURE.frameRate;
  const videoBase = videoDeviceId ? { deviceId: { exact: videoDeviceId } } : { facingMode };
  const attempts = [
    { ...videoBase, width: { ideal: size.width }, height: { ideal: size.height }, frameRate: { ideal: fps, max: 30 } },
    { ...videoBase, width: { ideal: size.width }, height: { ideal: size.height } },
    videoBase,
  ];
  let lastError = null;
  for (const video of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video, audio });
    } catch (err) {
      lastError = err;
      // 權限被拒或找不到裝置時，放寬規格也沒用，直接丟出
      if (['NotAllowedError', 'SecurityError', 'NotFoundError'].includes(err.name)) break;
    }
  }
  throw lastError;
}

/** 麥克風的處理設定（回音消除、降噪、自動增益） */
export function audioConstraints(audioDeviceId, settings) {
  return {
    deviceId: audioDeviceId ? { exact: audioDeviceId } : undefined,
    // 演員之間是真的在通話，回音消除預設要開，不然會回音
    echoCancellation: settings ? settings.ec : true,
    noiseSuppression: settings ? settings.ns : false,
    autoGainControl: settings ? settings.agc : false,
  };
}

/** 相機的規格（給重新開相機用） */
export function videoConstraints({ videoDeviceId, facingMode = null, settings }) {
  const size = settings?.res === 720 ? { width: 1280, height: 720 } : { width: 1920, height: 1080 };
  const fps = settings ? Math.min(30, Math.round(settings.fps)) : CAPTURE.frameRate;
  // 指定了鏡頭方向就用方向（手機換前後鏡頭）；否則用演員選的那顆相機
  const base = facingMode || !videoDeviceId ? { facingMode: facingMode || 'user' } : { deviceId: { exact: videoDeviceId } };
  return { ...base, width: { ideal: size.width }, height: { ideal: size.height }, frameRate: { ideal: fps, max: 30 } };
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
