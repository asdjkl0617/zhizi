// 智子：錄影器（24 格畫布管線）
//
// 為什麼不直接錄相機？
//   瀏覽器的格率只是「要求」，Safari 常常不照做，錄出來忽快忽慢。
//   所以我們把相機畫面依照固定的 24 格節奏畫到一張畫布上，再錄這張畫布。
//   順便解決 iOS 26.6 前鏡頭直拿時，錄出來的檔案橫躺的問題（畫布照實際看到的方向畫）。
//
// 事件：
//   state   { state: 'idle' | 'starting' | 'recording' | 'stopping', take }
//   error   { message }
//   saved   { take }

import { RECORD } from './config.js';
import { putTake, addChunk } from './store.js';

export class Recorder extends EventTarget {
  constructor(options = {}) {
    super();
    this.opt = { ...RECORD, ...options };
    this.state = 'idle';
    this.take = null;
    this.mediaRecorder = null;
    this.timer = null;
    this.video = null;
    this.canvas = null;
    this.audioClone = null;
    this.writeChain = Promise.resolve();
    this.memoryChunks = null; // 本機儲存寫不進去時的備援
    this.mode = 'canvas';
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  #setState(state) {
    this.state = state;
    this.emit('state', { state, take: this.take });
  }

  /** 經過時間（毫秒） */
  get elapsed() {
    return this.take && this.state === 'recording' ? Date.now() - this.take.startedAt : 0;
  }

  /** 選一個瀏覽器支援的格式 */
  static pickMime() {
    if (typeof MediaRecorder === 'undefined') return null;
    return RECORD.mimeTypes.find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
  }

  /**
   * 開始錄影。
   * @param {MediaStream} stream 相機串流（不會被改動）
   * @param {{ id: string, name: string }} meta 鏡頭編號與檔名（不含副檔名）
   * @param {object} [options] 這一鏡的規格（格率、位元率、裁切比例、鏡像…），見 settings.js 的 recorderOptions
   */
  async start(stream, meta, options) {
    if (options) this.opt = { ...RECORD, ...options };
    if (this.state !== 'idle') throw new Error('已經在錄影');
    if (typeof MediaRecorder === 'undefined') throw new Error('這個瀏覽器不支援錄影');
    const videoTrack = stream?.getVideoTracks?.()[0];
    if (!videoTrack || videoTrack.readyState !== 'live') throw new Error('相機沒有畫面');

    this.#setState('starting');
    const mime = Recorder.pickMime();
    let recordStream;
    try {
      recordStream = await this.#buildCanvasStream(videoTrack);
      this.mode = 'canvas';
    } catch {
      // 畫布管線失敗時，退回直接錄相機（格率交給後製腳本修正）
      recordStream = new MediaStream([videoTrack]);
      this.mode = 'direct';
    }
    // 聲音用複製的軌道：演員在通話中按靜音，錄影的聲音不受影響
    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack) {
      this.audioClone = audioTrack.clone();
      this.audioClone.enabled = true;
      recordStream.addTrack(this.audioClone);
    }

    const recOptions = {
      videoBitsPerSecond: this.opt.videoBitsPerSecond,
      audioBitsPerSecond: this.opt.audioBitsPerSecond,
    };
    if (mime) recOptions.mimeType = mime;
    let mr;
    try {
      mr = new MediaRecorder(recordStream, recOptions);
    } catch {
      mr = new MediaRecorder(recordStream);
    }
    this.mediaRecorder = mr;

    const realMime = mr.mimeType || mime || 'video/mp4';
    this.take = {
      id: meta.id,
      // 導演那邊的鏡頭編號；同一鏡因為聲音中斷被自動分段時，每一段的 ref 都一樣
      ref: meta.ref || meta.id,
      part: meta.part || 1,
      name: meta.name,
      scene: meta.scene ?? '',
      takeNo: meta.takeNo ?? '',
      role: meta.role ?? '',
      mime: realMime,
      ext: realMime.includes('mp4') ? 'mp4' : 'webm',
      mode: this.mode,
      width: this.canvas?.width || videoTrack.getSettings?.().width || 0,
      height: this.canvas?.height || videoTrack.getSettings?.().height || 0,
      fps: this.opt.fps,
      crop: this.opt.cropRatio || 0,
      mirror: !!this.opt.mirror,
      startedAt: Date.now(),
      stoppedAt: 0,
      lastChunkAt: 0,
      bytes: 0,
      chunks: 0,
      status: 'recording',
    };
    this.memoryChunks = null;
    try {
      await putTake(this.take);
    } catch {
      this.memoryChunks = []; // 儲存空間不能用：改存記憶體，並提醒
      this.emit('error', { message: '本機儲存不能用，這顆鏡頭先存在記憶體，請別錄太長' });
    }

    let seq = 0;
    mr.ondataavailable = (e) => {
      if (!e.data || !e.data.size) return;
      const index = seq++;
      const blob = e.data;
      this.take.bytes += blob.size;
      this.take.chunks = seq;
      this.take.lastChunkAt = Date.now();
      // 依序寫入，避免片段順序錯亂
      this.writeChain = this.writeChain.then(async () => {
        if (this.memoryChunks) { this.memoryChunks.push(blob); return; }
        try {
          await addChunk(this.take.id, index, blob);
          await putTake(this.take);
        } catch (err) {
          // 空間不夠：之後的片段改存記憶體，前面已存的仍在
          this.memoryChunks = [blob];
          this.emit('error', { message: `儲存空間不夠了（${err?.name || '寫入失敗'}），請盡快停錄並存檔` });
        }
      });
    };
    mr.onerror = (e) => this.emit('error', { message: `錄影發生錯誤：${e.error?.name || '未知'}` });

    mr.start(this.opt.sliceMs);
    this.#setState('recording');
    return this.take;
  }

  /** 建立畫布管線：固定 24 格節奏把相機畫面畫到畫布 */
  async #buildCanvasStream(videoTrack) {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.srcObject = new MediaStream([videoTrack]);
    await video.play();
    // 等到拿到畫面尺寸
    for (let i = 0; i < 50 && !(video.videoWidth && video.videoHeight); i++) await sleep(40);
    if (!video.videoWidth || !video.videoHeight) throw new Error('拿不到畫面尺寸');

    // 依實際看到的方向決定畫布尺寸；有裁切比例時取畫面中央那一塊；最長邊不超過上限
    const ratio = this.opt.cropRatio || 0;
    const cropOf = (vw, vh) => {
      if (!ratio) return { sx: 0, sy: 0, sw: vw, sh: vh };
      if (vw / vh > ratio) { const sw = vh * ratio; return { sx: (vw - sw) / 2, sy: 0, sw, sh: vh }; }
      const sh = vw / ratio;
      return { sx: 0, sy: (vh - sh) / 2, sw: vw, sh };
    };
    const first = cropOf(video.videoWidth, video.videoHeight);
    let w = first.sw;
    let h = first.sh;
    const scale = Math.min(1, this.opt.maxLongEdge / Math.max(w, h));
    w = Math.round((w * scale) / 2) * 2;
    h = Math.round((h * scale) / 2) * 2;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx || typeof canvas.captureStream !== 'function') throw new Error('不支援畫布錄影');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);

    // 優先用手動送格（requestFrame），格數最準；不支援時讓瀏覽器以 24 格取樣
    let canvasStream = canvas.captureStream(0);
    let canvasTrack = canvasStream.getVideoTracks()[0];
    const manual = typeof canvasTrack?.requestFrame === 'function';
    if (!manual) {
      canvasTrack?.stop();
      canvasStream = canvas.captureStream(this.opt.fps);
      canvasTrack = canvasStream.getVideoTracks()[0];
    }

    // 錄影也要鏡像時，整張畫布左右翻轉
    if (this.opt.mirror) { ctx.translate(w, 0); ctx.scale(-1, 1); }

    const frameMs = 1000 / this.opt.fps;
    let next = performance.now();
    const draw = () => {
      if (this.state === 'idle') return;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (vw && vh) {
        // 先依比例取中央，再等比縮放置中（畫面方向中途改變時不會變形）
        const c = cropOf(vw, vh);
        const s = Math.min(w / c.sw, h / c.sh);
        const dw = c.sw * s;
        const dh = c.sh * s;
        if (dw < w - 1 || dh < h - 1) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h); }
        try { ctx.drawImage(video, c.sx, c.sy, c.sw, c.sh, (w - dw) / 2, (h - dh) / 2, dw, dh); } catch { /* 單格失敗略過 */ }
      }
      if (manual) { try { canvasTrack.requestFrame(); } catch { /* 忽略 */ } }
      // 以「預定時間」累加，不會越跑越慢
      next += frameMs;
      const wait = next - performance.now();
      if (wait < -frameMs * 4) next = performance.now(); // 落後太多（例如頁面曾被暫停）就重新對齊
      this.timer = setTimeout(draw, Math.max(0, wait));
    };
    this.video = video;
    this.canvas = canvas;
    draw();
    return new MediaStream([canvasTrack]);
  }

  /**
   * 換掉錄影的畫面來源（相機被系統中斷、重新打開之後用）。
   * 畫布管線會繼續以 24 格節奏錄，中間那段是最後一格的停格，檔案不會斷。
   */
  async setSource(videoTrack) {
    if (!this.video || !videoTrack) return false;
    this.video.srcObject = new MediaStream([videoTrack]);
    try { await this.video.play(); } catch { /* 下一格再試 */ }
    return true;
  }

  /** 錄影用的聲音軌是否還活著（被系統結束就要分段） */
  get audioAlive() {
    return !this.audioClone || this.audioClone.readyState === 'live';
  }

  /** 停止錄影，等所有片段寫完，回傳鏡頭資訊 */
  async stop() {
    if (this.state !== 'recording') return this.take;
    this.#setState('stopping');
    const mr = this.mediaRecorder;
    await new Promise((resolve) => {
      mr.addEventListener('stop', resolve, { once: true });
      try { mr.stop(); } catch { resolve(); }
      setTimeout(resolve, 5000); // 保險：最多等 5 秒
    });
    await this.writeChain;
    clearTimeout(this.timer);
    this.timer = null;
    this.audioClone?.stop();
    this.audioClone = null;
    if (this.video) { this.video.srcObject = null; this.video = null; }
    this.canvas = null;

    this.take.stoppedAt = Date.now();
    this.take.status = 'done';
    if (this.memoryChunks) this.take.memory = true;
    try { await putTake(this.take); } catch { /* 記憶體模式 */ }
    const take = this.take;
    const memory = this.memoryChunks;
    this.memoryChunks = null;
    this.#setState('idle');
    this.emit('saved', { take, memory });
    return take;
  }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 檔名：S12_T03_慧琪_20270105_1432 */
export function takeFileBase({ scene, takeNo, name, date = new Date() }) {
  const pad = (n) => String(n).padStart(2, '0');
  const safe = (s) => String(s ?? '').replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 12);
  const d = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
  const sc = safe(scene) || '0';
  const tk = String(takeNo || 0).padStart(2, '0');
  return `S${sc}_T${tk}_${safe(name) || '演員'}_${d}`;
}

/** 經過時間 → 00:00 或 0:00:00 */
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 檔案大小 */
export function formatBytes(bytes) {
  if (!bytes) return '0 MB';
  const mb = bytes / 1024 / 1024;
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
}
