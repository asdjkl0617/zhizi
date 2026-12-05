// 智子：錄影器（畫布管線，相機來一格就錄一格）
//
// 12/5 起手機和電腦是主鏡頭，要最原始的畫面：
//   - 不換算格率：相機每送來一格新畫面，就原樣畫到畫布上、送進錄影器一格（requestVideoFrameCallback）。
//     相機鎖在 24 格，檔案就是相機拍的那 24 格。
//   - 畫布照相機實際的大小，不縮放（除非導演指定了較小的解析度）。
//
// 為什麼還要經過畫布，不直接錄相機？
//   1. 錄影中要能換前後鏡頭：直接錄相機時，換鏡頭等於換掉影像軌，錄影器會停；畫布不會。
//   2. iOS 26.6 前鏡頭直接錄，檔案會橫躺而且沒有旋轉標記；畫布照實際看到的方向畫，就沒有這個問題。
//
// 只有相機「完全沒有新畫面」超過 0.25 秒（換鏡頭的那一下、被系統中斷），才會補上前一格，
// 讓檔案的時間不中斷；每一鏡補了幾格會記在 take.filled。
//
// 事件：
//   state       { state: 'idle' | 'starting' | 'recording' | 'stopping', take }
//   error       { message }
//   saved       { take }
//   unexpected  錄影器自己停了（例如編碼器出錯）：外面要馬上接下一段
//   audiolost   錄影的聲音被系統結束：外面要換新麥克風、接下一段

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
    this.frameCb = 0; // requestVideoFrameCallback 的編號
    this.arm = null; // 重新掛上「每一格」的監聽（換畫面來源時用）
    this.counts = { frames: 0, filled: 0 };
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
      // 畫布管線失敗時，退回直接錄相機（這時不能換鏡頭；格數不統計）
      this.#teardownCanvas();
      recordStream = new MediaStream([videoTrack]);
      this.mode = 'direct';
      this.frameMode = 'direct';
      this.counts = { frames: 0, filled: 0 };
    }
    // 聲音用複製的軌道：演員在通話中按靜音，錄影的聲音不受影響
    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack) {
      const clone = audioTrack.clone();
      clone.enabled = true;
      this.audioClone = clone;
      recordStream.addTrack(clone);
      clone.addEventListener('ended', () => {
        if (this.audioClone === clone && this.state === 'recording') this.emit('audiolost');
      });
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
      fps: Math.round((videoTrack.getSettings?.().frameRate || this.opt.fps) * 1000) / 1000, // 相機實際給的格率
      frameMode: this.frameMode, // 'source'：相機一格錄一格；'timer'：舊瀏覽器退回固定節奏
      frames: 0,
      filled: 0,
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

    // 這一顆鏡頭自己的資料：片段一律寫到這一顆，就算很晚才到、外面已經開了下一段也不會寫錯
    const take = this.take;
    const own = { memory: this.memoryChunks };
    let seq = 0;
    mr.ondataavailable = (e) => {
      if (!e.data || !e.data.size) return;
      const index = seq++;
      const blob = e.data;
      take.bytes += blob.size;
      take.chunks = seq;
      take.lastChunkAt = Date.now();
      // 依序寫入，避免片段順序錯亂
      this.writeChain = this.writeChain.then(async () => {
        if (own.memory) { own.memory.push(blob); return; }
        try {
          await addChunk(take.id, index, blob);
          await putTake(take);
        } catch (err) {
          // 空間不夠：之後的片段改存記憶體，前面已存的仍在
          own.memory = [blob];
          if (this.take === take) this.memoryChunks = own.memory;
          this.emit('error', { message: `儲存空間不夠了（${err?.name || '寫入失敗'}），請盡快停錄並存檔` });
        }
      });
    };
    this.own = own;
    mr.onerror = (e) => this.emit('error', { message: `錄影發生錯誤：${e.error?.name || '未知'}` });
    // 不是我們叫它停的：通知外面馬上接下一段
    mr.addEventListener('stop', () => {
      if (this.mediaRecorder === mr && this.state === 'recording') this.emit('unexpected');
    });

    mr.start(this.opt.sliceMs);
    this.#setState('recording');
    return this.take;
  }

  /** 建立畫布管線：相機每來一格新畫面就畫一格（不換算格率） */
  async #buildCanvasStream(videoTrack) {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('aria-hidden', 'true');
    // 放進頁面裡（極小、幾乎透明、在最底層）：Safari 對不在頁面上的影片，不保證會一格一格更新畫面
    video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1';
    document.body.append(video);
    this.video = video;
    video.srcObject = new MediaStream([videoTrack]);
    await video.play();
    // 等到拿到畫面尺寸
    for (let i = 0; i < 50 && !(video.videoWidth && video.videoHeight); i++) await sleep(40);
    if (!video.videoWidth || !video.videoHeight) throw new Error('拿不到畫面尺寸');

    // 依實際看到的方向決定畫布尺寸；有裁切比例時取畫面中央那一塊；超過上限才縮小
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
    ctx.imageSmoothingQuality = 'high';

    // 手動送格（requestFrame）：畫一格才送一格，錄影器不會自己多抓或少抓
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

    const drawFrame = () => {
      const v = this.video;
      const vw = v?.videoWidth;
      const vh = v?.videoHeight;
      if (!vw || !vh) return;
      // 先依比例取中央，再等比縮放置中（換鏡頭後尺寸不同時不會變形）
      const c = cropOf(vw, vh);
      const k = Math.min(w / c.sw, h / c.sh);
      const dw = c.sw * k;
      const dh = c.sh * k;
      if (dw < w - 1 || dh < h - 1) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h); }
      try { ctx.drawImage(v, c.sx, c.sy, c.sw, c.sh, (w - dw) / 2, (h - dh) / 2, dw, dh); } catch { /* 單格失敗略過 */ }
    };
    const send = () => { if (manual) { try { canvasTrack.requestFrame(); } catch { /* 忽略 */ } } };

    this.video = video;
    this.canvas = canvas;
    this.counts = { frames: 0, filled: 0 };
    const frameMs = 1000 / this.opt.fps;

    if (manual && typeof video.requestVideoFrameCallback === 'function') {
      // ── 相機一格錄一格 ──
      this.frameMode = 'source';
      let lastSource = performance.now();
      let lastSent = performance.now();
      const t0 = performance.now();
      let gotSource = false; // 瀏覽器有沒有真的一格一格通知
      const onFrame = () => {
        if (this.state === 'idle' || !this.video) return;
        drawFrame();
        send();
        this.counts.frames += 1;
        gotSource = true;
        lastSource = lastSent = performance.now();
        this.frameCb = this.video.requestVideoFrameCallback(onFrame);
      };
      this.arm = () => {
        try { if (this.frameCb) this.video?.cancelVideoFrameCallback?.(this.frameCb); } catch { /* 忽略 */ }
        this.frameCb = this.video?.requestVideoFrameCallback(onFrame) || 0;
      };
      this.arm();
      // 補格：相機超過 0.25 秒沒有新畫面才補，照設定的格率補上一格，檔案時間不中斷
      this.timer = setInterval(() => {
        if (this.state === 'idle') return;
        const now = performance.now();
        if (now - lastSource > 250 && now - lastSent >= frameMs * 0.9) {
          drawFrame();
          send();
          // 開錄 1.5 秒都沒收到過「新一格」的通知：這個瀏覽器不支援，改當固定節奏錄（照實記成錄到的格數）
          if (!gotSource && now - t0 > 1500) { this.frameMode = 'timer'; this.counts.frames += 1; } else this.counts.filled += 1;
          lastSent = now;
        }
      }, frameMs / 2);
    } else {
      // ── 舊瀏覽器：退回固定節奏取樣 ──
      this.frameMode = 'timer';
      let next = performance.now();
      const tick = () => {
        if (this.state === 'idle') return;
        drawFrame();
        send();
        this.counts.frames += 1;
        next += frameMs;
        const wait = next - performance.now();
        if (wait < -frameMs * 4) next = performance.now();
        this.timer = setTimeout(tick, Math.max(0, wait));
      };
      tick();
    }
    return new MediaStream([canvasTrack]);
  }

  /**
   * 換掉錄影的畫面來源：錄影中換前後鏡頭，或相機被系統中斷、重新打開之後用。
   * 錄影不停；換的那一下（通常不到一秒）會補上前一格，檔案不會斷。
   */
  async setSource(videoTrack) {
    if (!this.video || !videoTrack) return false;
    this.video.srcObject = new MediaStream([videoTrack]);
    try { await this.video.play(); } catch { /* 下一格再試 */ }
    this.arm?.(); // 新的來源重新掛上「每一格」的監聽
    return true;
  }

  /** 收掉畫布管線（停錄，或畫布失敗改直接錄時） */
  #teardownCanvas() {
    clearTimeout(this.timer);
    clearInterval(this.timer);
    this.timer = null;
    try { if (this.frameCb) this.video?.cancelVideoFrameCallback?.(this.frameCb); } catch { /* 忽略 */ }
    this.frameCb = 0;
    this.arm = null;
    if (this.video) { this.video.srcObject = null; this.video.remove(); this.video = null; }
    this.canvas = null;
  }

  /** 錄影用的聲音軌是否還活著（被系統結束就要分段） */
  get audioAlive() {
    return !this.audioClone || this.audioClone.readyState === 'live';
  }

  /** 停止錄影，等所有片段寫完，回傳鏡頭資訊 */
  async stop() {
    if (this.state !== 'recording') return this.take;
    // 停的這一刻：時間和格數先記下來（等片段寫完可能要好幾秒，不能算進這一鏡）
    const stopAt = Date.now();
    const counts = { ...this.counts };
    const frameMode = this.frameMode;
    this.#setState('stopping');
    const mr = this.mediaRecorder;
    await new Promise((resolve) => {
      if (mr.state === 'inactive') { resolve(); return; } // 錄影器已經自己停了
      mr.addEventListener('stop', resolve, { once: true });
      try { mr.stop(); } catch { resolve(); }
      setTimeout(resolve, 15000); // 保險：最多等 15 秒（高位元率的最後一段比較大）
    });
    this.#teardownCanvas();
    await this.writeChain;
    this.audioClone?.stop();
    this.audioClone = null;
    this.memoryChunks = this.own?.memory || this.memoryChunks;

    this.take.stoppedAt = stopAt;
    this.take.status = 'done';
    this.take.frames = counts.frames;
    this.take.filled = counts.filled;
    this.take.frameMode = frameMode;
    const sec = (this.take.stoppedAt - this.take.startedAt) / 1000;
    this.take.mbps = sec > 0 ? Math.round((this.take.bytes * 8) / sec / 1e5) / 10 : 0; // 實際平均位元率
    // 少了幾格：照相機格率，這段時間應該有幾格，減掉真的錄到的和補上的（裝置忙不過來時會掉格）
    const expected = Math.round(sec * (this.take.fps || this.opt.fps));
    this.take.dropped = frameMode === 'direct' ? 0 : Math.max(0, expected - counts.frames - counts.filled);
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
