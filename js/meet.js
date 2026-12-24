// 智子：會議室功能（像 Google Meet）
//
// SelfMedia：導演、組員自己的鏡頭和麥克風。
//   一進來就發布一個串流，但鏡頭和麥克風預設關閉：
//   影像是「頭像畫面」（名字第一個字），聲音是靜音軌。
//   打開鏡頭或麥克風時，用 replaceTrack 把真的鏡頭換進去，不用重新連線；
//   關掉時換回頭像，並且真的關掉鏡頭（手機上的綠燈會熄滅、省電）。
//
// Roster：房間裡除了演員以外的人（導演、組員），每人一個小畫面。

import { el, initial, cleanText } from './util.js';
import { describeMediaError } from './media.js';
import { signalBars } from './views/signal.js';

// 導演、組員的鏡頭規格：低畫質，把頻寬留給演員
export const PEER_VIDEO = { width: 640, height: 360, frameRate: 15, maxBitrate: 300 };

export class SelfMedia extends EventTarget {
  constructor({ name }) {
    super();
    this.name = name;
    this.camOn = false;
    this.micOn = false;
    this.camTrack = null;
    this.micTrack = null;
    this.net = null;
    this.busy = false;
    this.#makePlaceholders();
    this.stream = new MediaStream([this.placeholderVideo, this.silentAudio].filter(Boolean));
    this.preview = new MediaStream([this.placeholderVideo]);
    // 從背景回來時，檢查鏡頭還在不在
    this.onVisible = () => { if (document.visibilityState === 'visible') setTimeout(() => this.recover(), 1200); };
    document.addEventListener('visibilitychange', this.onVisible);
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  /** 頭像畫面與靜音軌（不需要任何權限） */
  #makePlaceholders() {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    const draw = () => {
      ctx.fillStyle = '#2E3948';
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = '#9DB8D9';
      ctx.beginPath();
      ctx.arc(160, 90, 38, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#13202E';
      ctx.font = '36px "Noto Sans TC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(initial(this.name), 160, 92);
    };
    draw();
    // 每秒送一格就夠了，幾乎不佔頻寬
    let stream = canvas.captureStream(0);
    let track = stream.getVideoTracks()[0];
    if (typeof track?.requestFrame !== 'function') {
      track?.stop();
      stream = canvas.captureStream(1);
      track = stream.getVideoTracks()[0];
    }
    this.placeholderTimer = setInterval(() => { draw(); try { track.requestFrame?.(); } catch { /* 忽略 */ } }, 1000);
    this.placeholderVideo = track;

    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new Ctx();
      this.silentAudio = this.audioCtx.createMediaStreamDestination().stream.getAudioTracks()[0];
    } catch {
      this.silentAudio = null;
    }
  }

  /** 接上連線層（發布之後才能換軌） */
  attach(net) { this.net = net; }

  get videoTrack() { return this.camOn ? this.camTrack : this.placeholderVideo; }
  get audioTrack() { return this.micOn ? this.micTrack : this.silentAudio; }

  async #swap(oldTrack, newTrack) {
    if (!oldTrack || !newTrack || oldTrack === newTrack) return;
    if (this.net) await this.net.replaceTrack(oldTrack, newTrack);
    if (this.stream.getTracks().includes(oldTrack)) this.stream.removeTrack(oldTrack);
    if (!this.stream.getTracks().includes(newTrack)) this.stream.addTrack(newTrack);
  }

  async setCam(on) {
    if (this.busy || on === this.camOn) return this.camOn;
    this.busy = true;
    try {
      if (on) {
        const s = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: PEER_VIDEO.width }, height: { ideal: PEER_VIDEO.height }, frameRate: { ideal: PEER_VIDEO.frameRate, max: 24 } },
        });
        const track = s.getVideoTracks()[0];
        await this.#swap(this.placeholderVideo, track);
        this.camTrack = track;
        this.camOn = true;
        this.preview = new MediaStream([track]);
      } else {
        const track = this.camTrack;
        await this.#swap(track, this.placeholderVideo);
        try { track?.stop(); } catch { /* 忽略 */ }
        this.camTrack = null;
        this.camOn = false;
        this.preview = new MediaStream([this.placeholderVideo]);
      }
    } catch (err) {
      this.emit('error', { message: describeMediaError(err) });
    } finally {
      this.busy = false;
      this.emit('change', { cam: this.camOn, mic: this.micOn });
    }
    return this.camOn;
  }

  async setMic(on) {
    if (this.busy || on === this.micOn) return this.micOn;
    this.busy = true;
    try {
      if (on) {
        const s = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        const track = s.getAudioTracks()[0];
        if (this.silentAudio) await this.#swap(this.silentAudio, track);
        this.micTrack = track;
        this.micOn = true;
      } else {
        const track = this.micTrack;
        if (this.silentAudio) await this.#swap(track, this.silentAudio);
        try { track?.stop(); } catch { /* 忽略 */ }
        this.micTrack = null;
        this.micOn = false;
      }
    } catch (err) {
      this.emit('error', { message: describeMediaError(err) });
    } finally {
      this.busy = false;
      this.emit('change', { cam: this.camOn, mic: this.micOn });
    }
    return this.micOn;
  }

  /** 從背景回來：鏡頭或麥克風被系統停掉了就重新打開 */
  async recover() {
    const dead = (t) => !t || t.readyState === 'ended' || t.muted;
    if (this.camOn && dead(this.camTrack)) {
      const old = this.camTrack;
      this.camOn = false;
      this.camTrack = null;
      this.stream.removeTrack(old);
      this.stream.addTrack(this.placeholderVideo);
      if (this.net) await this.net.replaceTrack(old, this.placeholderVideo).catch(() => {});
      try { old?.stop(); } catch { /* 忽略 */ }
      await this.setCam(true);
    }
    if (this.micOn && dead(this.micTrack)) {
      const old = this.micTrack;
      this.micOn = false;
      this.micTrack = null;
      if (this.silentAudio) {
        this.stream.removeTrack(old);
        this.stream.addTrack(this.silentAudio);
        if (this.net) await this.net.replaceTrack(old, this.silentAudio).catch(() => {});
      }
      try { old?.stop(); } catch { /* 忽略 */ }
      await this.setMic(true);
    }
  }

  stop() {
    clearInterval(this.placeholderTimer);
    document.removeEventListener('visibilitychange', this.onVisible);
    [this.camTrack, this.micTrack, this.placeholderVideo, this.silentAudio].forEach((t) => { try { t?.stop(); } catch { /* 忽略 */ } });
    this.audioCtx?.close?.().catch(() => {});
  }
}

// ───────────────────────── 小畫面 ─────────────────────────

/** 一個參與者的小畫面 */
export function createTile({ name, self = false }) {
  const video = el('video', { autoplay: true, playsinline: true, class: self ? 'mirror' : '' });
  video.muted = true;
  const nameBox = el('span', { class: 'tile-name' }, name);
  const micOff = el('span', { class: 'tile-mic', 'aria-label': '麥克風關閉', hidden: true }, iconMicOff());
  const root = el('figure', { class: `tile${self ? ' self' : ''}`, dataset: { state: 'waiting' } },
    video,
    el('figcaption', {}, micOff, nameBox),
  );
  let wantAudio = false;
  let sig = null; // 訊號格：第一次收到資料才放上去（只有導演室會用）
  return {
    root,
    video,
    setStream(stream) {
      if (video.srcObject !== stream) video.srcObject = stream;
      video.muted = self || !wantAudio;
      video.play().catch(() => { video.muted = true; video.play().catch(() => {}); });
    },
    setName(text) { nameBox.textContent = text; },
    setState(state) { root.dataset.state = state; },
    setMicOff(off) { micOff.hidden = !off; },
    setSignal(level, text) {
      if (!sig) { sig = signalBars(); nameBox.before(sig.root); }
      sig.set(level, text);
    },
    async setAudio(on) {
      wantAudio = on;
      if (self) return true;
      video.muted = !on;
      try { await video.play(); return true; } catch { video.muted = true; return false; }
    },
    destroy() { video.srcObject = null; root.remove(); },
  };
}

/** 依串流 ID 判斷是誰 */
export function roleOfStream(room, sid) {
  if (sid === `${room}_a`) return 'a';
  if (sid === `${room}_b`) return 'b';
  if (sid === `${room}_d`) return 'd';
  if (sid.startsWith(`${room}_c`)) return 'c';
  return '';
}

/** hello 名字 → 畫面上顯示的名字 */
export function displayName(label) {
  if (label === 'director') return '導演';
  if (label?.startsWith('crew:')) return cleanText(label.slice(5), 10) || '組員';
  return '';
}

/**
 * 參與者名單：導演和組員的小畫面（演員的畫面由各頁面自己處理）。
 * self：自己的 SelfMedia（要顯示自己的小畫面時傳入）
 */
export function createRoster({ net, room, container, self = null, selfName = '' }) {
  const tiles = new Map(); // streamID → tile
  let audioOn = false;
  let selfTile = null;

  if (self) {
    selfTile = createTile({ name: `${selfName}（你）`, self: true });
    selfTile.setStream(self.preview);
    selfTile.setState('live');
    selfTile.setMicOff(!self.micOn);
    container.append(selfTile.root);
    self.addEventListener('change', () => {
      selfTile.setStream(self.preview);
      selfTile.setMicOff(!self.micOn);
      selfTile.root.classList.toggle('cam-off', !self.camOn);
    });
    selfTile.root.classList.add('cam-off');
  }

  const isPeer = (sid) => {
    const r = roleOfStream(room, sid);
    return r === 'd' || r === 'c';
  };
  const ensure = (sid) => {
    if (!isPeer(sid)) return null;
    if (!tiles.has(sid)) {
      const tile = createTile({ name: roleOfStream(room, sid) === 'd' ? '導演' : '組員' });
      tile.setAudio(audioOn);
      tiles.set(sid, tile);
      container.append(tile.root);
      update();
    }
    return tiles.get(sid);
  };
  const update = () => {
    container.dataset.count = String(tiles.size + (selfTile ? 1 : 0));
    container.hidden = !tiles.size && !selfTile;
  };

  net.addEventListener('discovered', (e) => ensure(e.detail.streamID));
  net.addEventListener('remote', (e) => ensure(e.detail.streamID)?.setStream(e.detail.stream));
  net.addEventListener('remoteState', (e) => tiles.get(e.detail.streamID)?.setState(e.detail.state));
  net.addEventListener('label', (e) => {
    const name = displayName(e.detail.label);
    if (name) ensure(e.detail.streamID)?.setName(name);
  });
  net.addEventListener('left', (e) => {
    const tile = tiles.get(e.detail.streamID);
    if (!tile) return;
    tile.destroy();
    tiles.delete(e.detail.streamID);
    update();
  });
  // 別人廣播自己的鏡頭、麥克風狀態
  net.addEventListener('data', (e) => {
    const d = e.detail.data;
    if (d?.t !== 'presence' || !e.detail.streamID) return;
    const tile = tiles.get(e.detail.streamID);
    if (!tile) return;
    tile.setMicOff(d.mic !== true);
    tile.root.classList.toggle('cam-off', d.cam !== true);
  });
  update();

  return {
    tiles,
    /** 開關所有人的聲音 */
    async setAudio(on) {
      audioOn = on;
      const results = await Promise.all([...tiles.values()].map((t) => t.setAudio(on)));
      return results.every(Boolean);
    },
    /** 所有導演、組員的串流 ID */
    peerIds() { return [...tiles.keys()]; },
    destroy() { tiles.forEach((t) => t.destroy()); selfTile?.destroy(); },
  };
}

/** 把自己的鏡頭麥克風狀態告訴大家 */
export function broadcastPresence(net, self) {
  net.send({ t: 'presence', cam: self.camOn, mic: self.micOn });
}

// ───────────────────────── 下方工具列按鈕 ─────────────────────────

/** 麥克風、鏡頭按鈕（像 Meet：紅底代表關閉） */
export function createMediaButtons(self) {
  const mic = el('button', { type: 'button', class: 'tool off', 'aria-pressed': 'false', 'aria-label': '麥克風（關）' }, iconMicOff());
  const cam = el('button', { type: 'button', class: 'tool off', 'aria-pressed': 'false', 'aria-label': '鏡頭（關）' }, iconCamOff());
  const render = () => {
    mic.classList.toggle('off', !self.micOn);
    mic.setAttribute('aria-pressed', String(self.micOn));
    mic.setAttribute('aria-label', self.micOn ? '麥克風（開）' : '麥克風（關）');
    mic.replaceChildren(self.micOn ? iconMic() : iconMicOff());
    cam.classList.toggle('off', !self.camOn);
    cam.setAttribute('aria-pressed', String(self.camOn));
    cam.setAttribute('aria-label', self.camOn ? '鏡頭（開）' : '鏡頭（關）');
    cam.replaceChildren(self.camOn ? iconCam() : iconCamOff());
  };
  mic.addEventListener('click', () => self.setMic(!self.micOn));
  cam.addEventListener('click', () => self.setCam(!self.camOn));
  self.addEventListener('change', render);
  render();
  return { mic, cam };
}

// ── 圖示 ──
export function svgIcon(path, size = 22) {
  const wrap = document.createElement('span');
  wrap.className = 'icon';
  wrap.setAttribute('aria-hidden', 'true');
  wrap.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
  return wrap;
}
export function iconMic() { return svgIcon('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'); }
export function iconMicOff() { return svgIcon('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M4 4l16 16"/>'); }
export function iconCam() { return svgIcon('<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3"/>'); }
export function iconCamOff() { return svgIcon('<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3M3 3l18 18"/>'); }
export function iconSpeaker(on) { return svgIcon(on ? '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>' : '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l5 6M22 9l-5 6"/>'); }
export function iconChat() { return svgIcon('<path d="M4 5h16v11H9l-5 4z"/>'); }
