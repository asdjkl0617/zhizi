// 智子：錄影器
//
// 12/15 起預設「直接錄相機」（engine = 'direct'）：
//   相機的影像軌（複本）直接交給瀏覽器的錄影器，由手機或電腦的硬體編碼。
//   相機給幾格就錄幾格、給多大就錄多大，跟畫面上任何東西都無關。
//   12/15 實拍證實舊的「畫布管線」在 iPhone 上有兩個問題，所以不再預設使用：
//     1. 4K 時每一格都要用程式重畫，iPhone 忙不過來，只剩每秒約 12 格
//     2. 畫布的來源是一個藏在頁面左上角的影片；打字時 Safari 把頁面往上捲，它被捲到螢幕外，
//        iOS 就暫停它，錄進去的全是黑畫面
//
// 錄影中換前後鏡頭（setSource）：
//   影像軌不能中途換，所以這一段影像收尾存檔，用新鏡頭馬上開下一段（檔名加 _2、_3）。
//   同時整鏡另外錄一條「聲音檔」（檔名加 _聲音），換鏡頭的那一下聲音也不會斷，剪接時用它對齊。
//   整鏡沒有換過鏡頭的話，聲音檔用不到，停錄時自動刪掉。
//
// 只有導演開了「裁切」或「錄影鏡像」才走畫布管線（engine = 'canvas'），因為這兩樣要重畫每一格。
//
// 事件：
//   state       { state: 'idle' | 'starting' | 'recording' | 'stopping', take }
//   error       { message }
//   saved       { take, memory, final, kind }  每存好一個檔就發一次
//               final：這一鏡（這一次 start 到 stop）的最後一個檔；kind：'video' | 'audio'
//   unexpected  錄影器自己停了（例如編碼器出錯、相機被系統收走）：外面決定要不要接下一段
//   audiolost   錄影的聲音被系統結束：外面要換新麥克風、接下一段

import { RECORD } from './config.js';
import { putTake, addChunk, deleteTake } from './store.js';
import { isPhone } from './util.js';

const AUDIO_MIMES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];

/** 前鏡頭、後鏡頭；電腦或不知道時是空字串 */
export const facingText = (f) => (f === 'environment' ? '後鏡頭' : f === 'user' && isPhone() ? '前鏡頭' : '');

const MIN_PART_MS = 400; // 每一段最短的長度

export class Recorder extends EventTarget {
  constructor(options = {}) {
    super();
    this.opt = { ...RECORD, ...options };
    this.state = 'idle';
    this.engine = 'direct';
    this.take = null; // 目前這一段影像的紀錄
    this.part = null; // 目前這一段：{ mr, take, own, videoClone, audioClone }
    this.session = null; // 這一鏡（start 到 stop）：{ meta, stream, partNo, audio }
    this.rolling = false; // 正在換鏡頭（這一段收尾、下一段開始）
    this.rollDone = Promise.resolve(); // 換完的時候解開；停錄要等它，才不會留下沒停乾淨的一段
    this.writeChain = Promise.resolve();
    // 畫布管線用
    this.timer = null;
    this.video = null;
    this.canvas = null;
    this.frameCb = 0;
    this.arm = null;
    this.counts = { frames: 0, filled: 0 };
    this.frameMode = 'direct';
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

  /** 選一個瀏覽器支援的影片格式 */
  static pickMime() {
    if (typeof MediaRecorder === 'undefined') return null;
    return RECORD.mimeTypes.find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
  }

  /** 選一個瀏覽器支援的聲音格式；都不支援回傳 null */
  static pickAudioMime() {
    if (typeof MediaRecorder === 'undefined') return null;
    return AUDIO_MIMES.find((m) => MediaRecorder.isTypeSupported?.(m)) || null;
  }

  /**
   * 開始錄影。
   * @param {MediaStream} stream 相機串流（不會被改動；錄的是它的複本）
   * @param {{ id, ref?, part?, name, baseName?, scene, takeNo, role }} meta 鏡頭編號與檔名（不含副檔名）
   * @param {object} [options] 這一鏡的規格，見 settings.js 的 recorderOptions
   */
  async start(stream, meta, options) {
    if (options) this.opt = { ...RECORD, ...options };
    if (this.state !== 'idle') throw new Error('已經在錄影');
    if (typeof MediaRecorder === 'undefined') throw new Error('這個瀏覽器不支援錄影');
    const videoTrack = stream?.getVideoTracks?.()[0];
    if (!videoTrack || videoTrack.readyState !== 'live') throw new Error('相機沒有畫面');

    this.#setState('starting');
    // 裁切或鏡像要重畫每一格，才用畫布；其他一律直接錄
    this.engine = this.opt.cropRatio || this.opt.mirror ? 'canvas' : 'direct';
    const part = meta.part || 1;
    this.session = {
      meta: { ...meta, ref: meta.ref || meta.id, baseName: meta.baseName || meta.name },
      stream,
      partNo: part,
      firstPart: part,
      audio: null,
    };
    try {
      await this.#startPart(videoTrack, part, { id: meta.id, name: meta.name });
    } catch (err) {
      this.session = null;
      this.#teardownCanvas();
      this.#setState('idle');
      throw err;
    }
    // 整鏡不中斷的聲音檔：只有直接錄、而且可能換鏡頭時才有用（畫布管線換鏡頭不會分段）
    if (this.engine === 'direct') await this.#startSessionAudio(stream);
    this.#setState('recording');
    return this.take;
  }

  /** 開始一段影像 */
  async #startPart(videoTrack, partNo, { id, name }) {
    const { meta } = this.session;
    let recordStream;
    let videoClone = null;
    if (this.engine === 'canvas') {
      try {
        recordStream = await this.#buildCanvasStream(videoTrack);
      } catch {
        this.#teardownCanvas();
        this.engine = 'direct'; // 畫布不能用就直接錄（這時裁切、鏡像不會生效）
      }
    }
    if (this.engine === 'direct') {
      videoClone = videoTrack.clone();
      recordStream = new MediaStream([videoClone]);
      this.frameMode = 'direct';
      this.counts = { frames: 0, filled: 0 };
    }
    // 聲音用複本：演員在通話中按靜音，錄影的聲音不受影響
    const audioTrack = this.session.stream.getAudioTracks()[0];
    let audioClone = null;
    if (audioTrack && audioTrack.readyState === 'live') {
      audioClone = audioTrack.clone();
      audioClone.enabled = true;
      recordStream.addTrack(audioClone);
      audioClone.addEventListener('ended', () => {
        if (this.part?.audioClone === audioClone && this.state === 'recording' && !this.rolling) this.emit('audiolost');
      });
    }

    const mime = Recorder.pickMime();
    const recOptions = { videoBitsPerSecond: this.opt.videoBitsPerSecond, audioBitsPerSecond: this.opt.audioBitsPerSecond };
    if (mime) recOptions.mimeType = mime;
    let mr;
    try {
      mr = new MediaRecorder(recordStream, recOptions);
    } catch {
      mr = new MediaRecorder(recordStream);
    }

    const realMime = mr.mimeType || mime || 'video/mp4';
    const s = videoTrack.getSettings?.() || {};
    const take = {
      id,
      // 導演那邊的鏡頭編號；同一鏡分成好幾段時，每一段的 ref 都一樣
      ref: meta.ref,
      part: partNo,
      kind: 'video',
      name,
      scene: meta.scene ?? '',
      takeNo: meta.takeNo ?? '',
      role: meta.role ?? '',
      mime: realMime,
      ext: realMime.includes('mp4') ? 'mp4' : 'webm',
      mode: this.engine,
      camera: String(videoTrack.label || '').slice(0, 60), // 哪一顆鏡頭（例如前鏡頭、FaceTime HD 相機）
      facing: s.facingMode || '',
      // 直接錄：相機回報的尺寸（iPhone 直拿時，相機可能回報橫的尺寸，檔案本身照實際方向）
      width: this.canvas?.width || s.width || 0,
      height: this.canvas?.height || s.height || 0,
      fps: Math.round((s.frameRate || this.opt.fps) * 1000) / 1000,
      frameMode: this.frameMode,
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
    const own = await this.#wireRecorder(mr, take);
    this.part = { mr, take, own, videoClone, audioClone };
    this.take = take;
    // 不是我們叫它停的：通知外面（換鏡頭的途中舊相機本來就會停，不算）
    mr.addEventListener('stop', () => {
      if (this.part?.mr === mr && this.state === 'recording' && !this.rolling) this.emit('unexpected');
    });
    // 等錄影器回報「真的開始了」才算在錄：導演那邊要兩台都在錄才開始倒數（最多等 1 秒，瀏覽器沒回報也照常往下）
    const started = new Promise((resolve) => {
      mr.addEventListener('start', resolve, { once: true });
      setTimeout(resolve, 1000);
    });
    mr.start(this.opt.sliceMs);
    // 第一段資料早該到了還是空的：代表這一段其實沒錄到，馬上讓導演知道，不要等拍完才發現
    setTimeout(() => {
      if (this.part?.mr === mr && this.state === 'recording' && !take.bytes) this.emit('error', { message: `第 ${partNo} 段${facingText(take.facing)}沒有錄到畫面，請停錄重來` });
    }, this.opt.sliceMs + 4000);
    await started;
  }

  /** 整鏡不中斷的聲音檔 */
  async #startSessionAudio(stream) {
    const mime = Recorder.pickAudioMime();
    const audioTrack = stream.getAudioTracks()[0];
    if (!mime || !audioTrack || audioTrack.readyState !== 'live') return;
    try {
      const clone = audioTrack.clone();
      clone.enabled = true;
      const mr = new MediaRecorder(new MediaStream([clone]), { mimeType: mime, audioBitsPerSecond: this.opt.audioBitsPerSecond });
      const { meta } = this.session;
      const take = {
        id: `${meta.ref}a${this.session.firstPart}`,
        ref: meta.ref,
        part: 0,
        kind: 'audio',
        // 同一鏡中途分段過（例如錄影器自己停）又換鏡頭，會有第二條聲音檔：檔名標出從第幾段開始
        name: this.session.firstPart > 1 ? `${meta.baseName}_聲音_從${this.session.firstPart}` : `${meta.baseName}_聲音`,
        scene: meta.scene ?? '',
        takeNo: meta.takeNo ?? '',
        role: meta.role ?? '',
        mime: mr.mimeType || mime,
        ext: (mr.mimeType || mime).includes('mp4') ? 'm4a' : 'webm',
        mode: 'audio',
        startedAt: Date.now(),
        stoppedAt: 0,
        lastChunkAt: 0,
        bytes: 0,
        chunks: 0,
        status: 'recording',
      };
      const own = await this.#wireRecorder(mr, take);
      this.session.audio = { mr, take, own, clone };
      mr.start(this.opt.sliceMs);
    } catch {
      this.session.audio = null; // 聲音檔只是保險，開不了不影響影像
    }
  }

  /** 把錄影器的資料接到儲存空間：片段一律寫到自己這一個檔，就算很晚才到也不會寫錯 */
  async #wireRecorder(mr, take) {
    const own = { memory: null };
    try {
      await putTake(take);
    } catch {
      own.memory = []; // 儲存空間不能用：改存記憶體，並提醒
      this.emit('error', { message: '本機儲存不能用，這顆鏡頭先存在記憶體，請別錄太長' });
    }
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
          this.emit('error', { message: `儲存空間不夠了（${err?.name || '寫入失敗'}），請盡快停錄並存檔` });
        }
      });
    };
    mr.onerror = (e) => this.emit('error', { message: `錄影發生錯誤：${e.error?.name || '未知'}` });
    return own;
  }

  /** 停掉一個錄影器並等它交出最後一段 */
  static async #stopRecorder(mr) {
    await new Promise((resolve) => {
      if (!mr || mr.state === 'inactive') { resolve(); return; } // 已經自己停了
      mr.addEventListener('stop', resolve, { once: true });
      try { mr.stop(); } catch { resolve(); }
      setTimeout(resolve, 15000); // 保險：最多等 15 秒（高位元率的最後一段比較大）
    });
  }

  /** 收尾目前這一段影像：存檔、發 saved */
  async #finishPart(stopAt, final) {
    const p = this.part;
    if (!p) return null;
    // 剛開的一段至少錄滿 0.4 秒：太短的話瀏覽器會交出空的檔案
    const young = MIN_PART_MS - (Date.now() - p.take.startedAt);
    if (young > 0) { await sleep(young); stopAt = Date.now(); }
    const counts = { ...this.counts };
    const frameMode = this.frameMode;
    await Recorder.#stopRecorder(p.mr);
    if (this.engine === 'canvas' && final) this.#teardownCanvas();
    try { p.videoClone?.stop(); } catch { /* 已經停了 */ }
    try { p.audioClone?.stop(); } catch { /* 已經停了 */ }
    await this.writeChain;
    const take = p.take;
    take.stoppedAt = stopAt;
    take.status = 'done';
    take.frames = counts.frames;
    take.filled = counts.filled;
    take.frameMode = frameMode;
    const sec = (take.stoppedAt - take.startedAt) / 1000;
    take.mbps = sec > 0 ? Math.round((take.bytes * 8) / sec / 1e5) / 10 : 0; // 實際平均位元率
    // 掉格只有畫布管線算得出來；直接錄由硬體處理，格數照相機
    const expected = Math.round(sec * (take.fps || this.opt.fps));
    take.dropped = frameMode === 'source' || frameMode === 'timer' ? Math.max(0, expected - counts.frames - counts.filled) : 0;
    if (p.own.memory) take.memory = true;
    try { await putTake(take); } catch { /* 記憶體模式 */ }
    this.part = null;
    return { take, memory: p.own.memory };
  }

  /**
   * 換掉錄影的畫面來源：錄影中換前後鏡頭，或相機被系統中斷、重新打開之後用。
   * 直接錄：這一段收尾存檔，用新相機開下一段（聲音檔不斷）。
   * 畫布管線：換掉畫布的來源，同一個檔案繼續錄。
   */
  async setSource(videoTrack) {
    if (this.state !== 'recording' || !videoTrack) return false;
    if (this.engine === 'canvas') {
      if (!this.video) return false;
      this.video.srcObject = new MediaStream([videoTrack]);
      try { await this.video.play(); } catch { /* 下一格再試 */ }
      this.arm?.(); // 新的來源重新掛上「每一格」的監聽
      return true;
    }
    this.rolling = true;
    let rolled;
    this.rollDone = new Promise((r) => { rolled = r; });
    try {
      const done = await this.#finishPart(Date.now(), false);
      if (done) this.emit('saved', { ...done, final: false, kind: 'video' });
      this.session.partNo += 1;
      const n = this.session.partNo;
      const { meta } = this.session;
      // 檔名寫上是哪一顆鏡頭，存檔和剪接時一眼就分得出來
      const lens = facingText(videoTrack.getSettings?.().facingMode);
      await this.#startPart(videoTrack, n, { id: `${meta.ref}p${n}`, name: `${meta.baseName}_${n}${lens ? `_${lens}` : ''}` });
      this.emit('state', { state: this.state, take: this.take });
      return true;
    } catch (err) {
      // 新的一段開不起來：整鏡結束，交給外面處理
      this.emit('error', { message: `換鏡頭後沒辦法繼續錄影：${err.message}` });
      this.rolling = false;
      await this.stop();
      return false;
    } finally {
      this.rolling = false;
      rolled();
    }
  }

  /** 錄影用的聲音軌是否還活著（被系統結束就要分段） */
  get audioAlive() {
    const c = this.part?.audioClone;
    return !c || c.readyState === 'live';
  }

  /** 停止錄影，等所有檔案寫完，回傳最後一段影像的紀錄 */
  async stop() {
    // 剛好在換鏡頭：等新的一段開好再一起停。直接停的話，新的那一段會沒人管、一直錄下去
    if (this.rolling) await this.rollDone;
    if (this.state !== 'recording') return this.take;
    // 停的這一刻先記下來（等片段寫完可能要好幾秒，不能算進這一鏡）
    const stopAt = Date.now();
    this.#setState('stopping');
    const done = await this.#finishPart(stopAt, true);
    // 聲音檔：這一鏡換過鏡頭（分成好幾段）才留下，沒換過就刪掉
    const audio = this.session?.audio;
    let audioDone = null;
    if (audio) {
      await Recorder.#stopRecorder(audio.mr);
      try { audio.clone.stop(); } catch { /* 已經停了 */ }
      await this.writeChain;
      const splitInto = this.session.partNo - this.session.firstPart + 1;
      if (splitInto > 1 && (audio.take.bytes > 0 || audio.own.memory?.length)) {
        audio.take.stoppedAt = stopAt;
        audio.take.status = 'done';
        if (audio.own.memory) audio.take.memory = true;
        try { await putTake(audio.take); } catch { /* 記憶體模式 */ }
        audioDone = { take: audio.take, memory: audio.own.memory };
      } else {
        try { await deleteTake(audio.take.id); } catch { /* 刪不掉也沒關係 */ }
      }
    }
    this.#teardownCanvas();
    this.session = null;
    this.#setState('idle');
    if (audioDone) this.emit('saved', { ...audioDone, final: false, kind: 'audio' });
    if (done) this.emit('saved', { ...done, final: true, kind: 'video' });
    return done?.take || this.take;
  }

  // ───────────────────────── 畫布管線（只有裁切或鏡像時用） ─────────────────────────

  /** 建立畫布管線：相機每來一格新畫面就畫一格（不換算格率） */
  async #buildCanvasStream(videoTrack) {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('aria-hidden', 'true');
    video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1';
    document.body.append(video);
    this.video = video;
    video.srcObject = new MediaStream([videoTrack]);
    await video.play();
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

    let canvasStream = canvas.captureStream(0);
    let canvasTrack = canvasStream.getVideoTracks()[0];
    const manual = typeof canvasTrack?.requestFrame === 'function';
    if (!manual) {
      canvasTrack?.stop();
      canvasStream = canvas.captureStream(this.opt.fps);
      canvasTrack = canvasStream.getVideoTracks()[0];
    }
    if (this.opt.mirror) { ctx.translate(w, 0); ctx.scale(-1, 1); }

    const drawFrame = () => {
      const v = this.video;
      const vw = v?.videoWidth;
      const vh = v?.videoHeight;
      if (!vw || !vh) return;
      const c = cropOf(vw, vh);
      const k = Math.min(w / c.sw, h / c.sh);
      const dw = c.sw * k;
      const dh = c.sh * k;
      if (dw < w - 1 || dh < h - 1) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h); }
      try { ctx.drawImage(v, c.sx, c.sy, c.sw, c.sh, (w - dw) / 2, (h - dh) / 2, dw, dh); } catch { /* 單格失敗略過 */ }
    };
    const send = () => { if (manual) { try { canvasTrack.requestFrame(); } catch { /* 忽略 */ } } };

    this.canvas = canvas;
    this.counts = { frames: 0, filled: 0 };
    const frameMs = 1000 / this.opt.fps;

    if (manual && typeof video.requestVideoFrameCallback === 'function') {
      this.frameMode = 'source';
      let lastSource = performance.now();
      let lastSent = performance.now();
      const t0 = performance.now();
      let gotSource = false;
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
      this.timer = setInterval(() => {
        if (this.state === 'idle') return;
        const now = performance.now();
        if (now - lastSource > 250 && now - lastSent >= frameMs * 0.9) {
          drawFrame();
          send();
          if (!gotSource && now - t0 > 1500) { this.frameMode = 'timer'; this.counts.frames += 1; } else this.counts.filled += 1;
          lastSent = now;
        }
      }, frameMs / 2);
    } else {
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

  /** 收掉畫布管線 */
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
