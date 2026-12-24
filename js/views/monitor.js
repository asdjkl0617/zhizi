// 智子：監看畫面元件（導演端、組員端共用）

import { el } from '../util.js';
import { createLevelMeter } from '../media.js';
import { signalBars } from './signal.js';

const STATE_TEXT = {
  waiting: '等待連線',
  live: '',
  lost: '畫面中斷，重新連線中',
};

/**
 * 建立一個監看畫面。
 * @param {object} o
 * @param {string} o.name 演員名字
 * @param {'portrait'|'landscape'} o.shape 預設形狀（收到畫面後會依實際比例調整）
 * @param {boolean} o.meter 是否顯示音量表
 * @param {boolean} o.signal 是否顯示網路訊號格（導演室）
 */
export function createMonitor({ name, shape = 'landscape', meter = true, signal = false }) {
  const video = el('video', { autoplay: true, playsinline: true, 'aria-label': `${name}的畫面` });
  video.muted = true; // 先靜音，等使用者按「開啟聲音」再打開，避免瀏覽器擋掉自動播放
  const stateBox = el('div', { class: 'mon-state' }, el('span', { class: 'mon-state-dot', 'aria-hidden': 'true' }), el('span', { class: 'mon-state-text' }, STATE_TEXT.waiting));
  const meterBar = el('span', { class: 'mon-meter-bar' });
  const meterBox = meter ? el('div', { class: 'mon-meter', 'aria-hidden': 'true' }, meterBar) : null;
  const info = el('span', { class: 'mon-info' });
  const recBadge = el('span', { class: 'mon-rec' });
  const alertBox = el('div', { class: 'mon-alert', role: 'status', hidden: true });
  // 畫面比例框線：框外變暗，框內就是錄影會留下的範圍
  const guide = el('div', { class: 'mon-guide', 'aria-hidden': 'true', hidden: true });
  const sig = signal ? signalBars() : null;
  const label = el('div', { class: 'mon-label' }, el('span', { class: 'mon-rec-dot', 'aria-hidden': 'true' }), sig?.root, el('span', { class: 'mon-name' }, name), recBadge, info);

  const root = el('figure', { class: `monitor shape-${shape}`, dataset: { state: 'waiting', rec: 'off' } },
    el('div', { class: 'mon-frame' }, video, guide, stateBox, meterBox, label, alertBox),
  );

  let levelMeter = null;
  let guideRatio = 0;
  const frame = root.querySelector('.mon-frame');
  // 依畫面實際顯示的位置（object-fit: contain）算出框線
  const placeGuide = () => {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const W = frame.clientWidth;
    const H = frame.clientHeight;
    if (!guideRatio || !vw || !vh || !W || !H) { guide.hidden = true; return; }
    const s = Math.min(W / vw, H / vh);
    const dw = vw * s;
    const dh = vh * s;
    let gw = dw;
    let gh = dw / guideRatio;
    if (gh > dh) { gh = dh; gw = dh * guideRatio; }
    guide.hidden = false;
    guide.style.width = `${gw}px`;
    guide.style.height = `${gh}px`;
    guide.style.left = `${(W - gw) / 2}px`;
    guide.style.top = `${(H - gh) / 2}px`;
  };
  if ('ResizeObserver' in window) new ResizeObserver(placeGuide).observe(frame);
  let raf = 0;
  const tickMeter = () => {
    if (levelMeter && meterBar) {
      const v = levelMeter.level();
      meterBar.style.transform = `scaleY(${Math.max(0.02, v).toFixed(3)})`;
      meterBar.dataset.hot = v > 0.85 ? '1' : '';
    }
    raf = requestAnimationFrame(tickMeter);
  };

  const api = {
    root,
    video,
    /** 放入新的串流 */
    setStream(stream) {
      if (video.srcObject !== stream) video.srcObject = stream;
      video.play().catch(() => { /* 靜音播放幾乎不會被擋；擋了也會在使用者點擊後重試 */ });
      if (meter && stream.getAudioTracks().length) {
        levelMeter?.stop();
        levelMeter = createLevelMeter(stream);
        if (!raf) raf = requestAnimationFrame(tickMeter);
      }
    },
    /** 'waiting' | 'live' | 'lost' */
    setState(state) {
      root.dataset.state = state;
      stateBox.querySelector('.mon-state-text').textContent = STATE_TEXT[state] ?? '';
    },
    /** 網路訊號格：3 良好、2 普通、1 很弱、0 沒有訊號、null 還不知道 */
    setSignal(level, text) { sig?.set(level, text); },
    /** 顯示演員回報的規格 */
    setInfo(text) { info.textContent = text || ''; },
    /**
     * 錄影狀態：'off' 沒在錄、'on' 錄影中、'missing' 導演在錄但這台沒在錄、'saved' 剛存好
     * text 是要顯示在名字旁邊的短字（例如經過時間）
     */
    setRec(state, text = '') {
      root.dataset.rec = state;
      recBadge.textContent = text;
    },
    /** 顯示比例框線；ratio 是寬除以高，0 代表不顯示 */
    setGuide(ratio) {
      if (ratio === guideRatio) return;
      guideRatio = ratio || 0;
      placeGuide();
    },
    /** 畫面下方的警告（空字串就隱藏） */
    setAlert(text) {
      alertBox.textContent = text || '';
      alertBox.hidden = !text;
    },
    /** 依實際畫面比例切換直式或橫式外框 */
    setShape(next) {
      root.classList.remove('shape-portrait', 'shape-landscape');
      root.classList.add(`shape-${next}`);
    },
    /** 開關聲音；回傳是否成功播放 */
    async setAudio(on) {
      video.muted = !on;
      try { await video.play(); return true; } catch { video.muted = true; return false; }
    },
    destroy() {
      cancelAnimationFrame(raf);
      levelMeter?.stop();
      video.srcObject = null;
    },
  };

  // 收到畫面的實際尺寸後，自動決定直式或橫式
  video.addEventListener('loadedmetadata', () => {
    if (video.videoWidth && video.videoHeight) api.setShape(video.videoHeight > video.videoWidth ? 'portrait' : 'landscape');
    placeGuide();
  });
  video.addEventListener('resize', () => {
    if (video.videoWidth && video.videoHeight) api.setShape(video.videoHeight > video.videoWidth ? 'portrait' : 'landscape');
    placeGuide();
  });
  return api;
}

/** 把演員回報的狀態變成一行簡短文字 */
export function describeStatus(s) {
  if (!s) return '';
  const parts = [];
  if (s.w && s.h) parts.push(`${s.w}×${s.h}`);
  if (s.fps) parts.push(`${Math.round(s.fps * 100) / 100} 格`);
  if (s.mic === false) parts.push('麥克風關閉');
  if (Number.isFinite(s.used) && s.used > 0) parts.push(`已存 ${s.used >= 1024 ? `${(s.used / 1024).toFixed(1)} GB` : `${s.used} MB`}`);
  return parts.join('，');
}
