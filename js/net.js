// 智子：連線層
//
// 把 VDO.Ninja SDK 包成智子需要的樣子，畫面程式只跟這一層說話。
// 另外有一個「模擬模式」（網址加 &mock=1），不連網路，用假畫面跑整個介面，
// 方便在沒有手機、沒有網路時測試排版。
//
// Phase 3a 起是「全員互看」：每個人都發布一個串流（沒開鏡頭時是頭像畫面），
// 也自動去看房間裡其他所有人。
//
// 對外事件（皆為 CustomEvent，資料在 event.detail）：
//   status      { state: 'connecting' | 'online' | 'reconnecting' | 'offline', message? }
//   discovered  { streamID }                   房間裡出現一個新的人（autoWatch 會自動去看）
//   remote      { streamID, stream }          被監看的畫面有新的影音軌
//   remoteState { streamID, state: 'waiting' | 'live' | 'lost' | 'paused' }
//   left        { streamID }                   對方離開房間
//   label       { streamID, label }            知道某個串流是誰了（來自對方的 hello）
//   data        { data, uuid, streamID }       收到 P2P 資料
//   viewers     { list: [{ uuid, label, named, since }] }  （發布者）目前有誰在看我
//   conflict    { active }                     同一個串流 ID 被別的裝置或分頁佔著（active:false 代表接上了）
//
// 名字的傳遞：監看的人連上後，會透過加密的資料通道主動送 { t:'hello', label }。
// 不靠 SDK 內建的標籤，因為那個機制不保證送達。

import { SIGNAL, REWATCH_DELAY_MS } from './config.js';

class BaseNet extends EventTarget {
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
}

// ───────────────────────── 真實連線 ─────────────────────────

export class Net extends BaseNet {
  constructor({ room, password, label, debug = false }) {
    super();
    this.room = room;
    this.password = password;
    this.label = label;
    this.debug = debug;
    this.vdo = null;
    this.watched = new Map(); // streamID → { opts, stream, live, paused, timer }
    this.uuidToStream = new Map(); // 對方的 uuid → 對方的 streamID
    this.labels = new Map(); // 對方的 uuid → hello 報的名字
    this.viewers = new Map(); // 看我的人：uuid → { label, named, since }
    this.auto = null; // { prefix, exclude:Set, opts }
    this.helloTimer = null;
    this.publishedId = null;
    this.closed = false;
  }

  async start() {
    if (typeof window.VDONinjaSDK !== 'function') {
      throw new Error('連線元件沒有載入成功，請重新整理頁面。');
    }
    this.emit('status', { state: 'connecting' });
    // 手機網路一恢復就馬上重連，不用等重連間隔（最長 30 秒）。
    // SDK 沒有公開這個功能，只在它正在等下一次重連時才插隊，出錯就照 SDK 原本的節奏。
    this.onOnline = () => {
      this.wakeRetry?.(); // 還在等第一次連線：馬上再試
      const v = this.vdo;
      if (!v || this.closed || !v._reconnectTimer) return;
      try {
        clearTimeout(v._reconnectTimer);
        v._reconnectTimer = null;
        v._isReconnecting = false;
        v._reconnectAttempts = 0;
        v._attemptReconnect();
      } catch { /* 交回 SDK 自己的重連 */ }
    };
    window.addEventListener('online', this.onOnline);
    // 打開的當下網路不好：一直自己重試，不用叫人重新整理
    for (let tries = 0; ; tries++) {
      try {
        await this.#connectOnce();
        break;
      } catch (err) {
        if (this.closed) return;
        if (this.debug) console.warn('[智子] 第一次連線失敗，稍後再試', err);
        this.emit('status', { state: 'reconnecting' });
        const delay = Math.min(2000 * (tries + 1), 10_000);
        await new Promise((resolve) => { this.wakeRetry = resolve; setTimeout(resolve, delay); });
        this.wakeRetry = null;
        if (this.closed) return;
      }
    }
    this.emit('status', { state: 'online' });
    // 每 15 秒再報一次名字（對方重新整理頁面後才認得出我）
    this.helloTimer = setInterval(() => {
      for (const [sid, w] of this.watched) if (w.live && !w.paused) this.send({ t: 'hello', label: this.label }, { streamID: sid });
    }, 15000);
  }

  /** 連線並加入房間一次；失敗就把這次的連線收乾淨再丟出錯誤（下一次用全新的連線，等於重新整理） */
  async #connectOnce() {
    const vdo = new window.VDONinjaSDK({
      password: this.password,
      salt: SIGNAL.salt,
      label: this.label,
      debug: this.debug,
      // SDK 預設重連 5 次（約 30 秒）就放棄，之後要重新整理才連得回來。
      // 戶外訊號可能斷更久，所以讓它一直試（間隔最長 30 秒），錄影本來就不受影響。
      maxReconnectAttempts: 100000,
    });
    this.vdo = vdo;
    this.#wire(vdo);
    let timer;
    try {
      await Promise.race([
        (async () => { await vdo.connect(); await vdo.joinRoom({ room: this.room, password: this.password }); })(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('連線逾時')), 20_000); }),
      ]);
    } catch (err) {
      try { Promise.resolve(vdo.disconnect()).catch(() => {}); } catch { /* 本來就沒連上 */ }
      throw err || new Error('連線失敗');
    } finally {
      clearTimeout(timer);
    }
    if (this.closed) { try { vdo.disconnect(); } catch { /* 已經離開這一頁 */ } }
  }

  /**
   * 自動去看房間裡所有 streamID 以 prefix 開頭的人（自己除外）。
   * 要在 start() 之前呼叫，才不會漏掉加入時的名單。
   */
  autoWatch({ prefix, exclude = [], opts = {} }) {
    this.auto = { prefix, exclude: new Set(exclude), opts };
  }

  #maybeDiscover(streamID) {
    if (!this.auto || !streamID || this.closed) return;
    const sid = String(streamID);
    if (!sid.startsWith(this.auto.prefix) || this.auto.exclude.has(sid)) return;
    if (!/^[A-Za-z0-9_]{1,80}$/.test(sid)) return;
    if (this.watched.has(sid)) {
      const w = this.watched.get(sid);
      if (!w.live && !w.paused) this.#scheduleRewatch(sid, 300);
      return;
    }
    this.emit('discovered', { streamID: sid });
    this.watch(sid, this.auto.opts).catch(() => {});
  }

  #wire(vdo) {
    vdo.addEventListener('connected', () => this.emit('status', { state: 'online' }));
    vdo.addEventListener('reconnecting', () => this.emit('status', { state: 'reconnecting' }));
    vdo.addEventListener('reconnected', () => {
      this.emit('status', { state: 'online' });
      // 重新連上後，把還沒有畫面的監看再要一次
      for (const sid of this.watched.keys()) this.#scheduleRewatch(sid, 800);
    });
    vdo.addEventListener('reconnectFailed', () => this.emit('status', { state: 'offline', message: '重新連線失敗' }));
    vdo.addEventListener('disconnected', (e) => {
      if (this.closed) return;
      this.emit('status', { state: e.detail?.willReconnect ? 'reconnecting' : 'offline' });
    });

    // 房間名單：加入時一次，之後每有人上線一次
    vdo.addEventListener('listing', (e) => {
      const d = e.detail || {};
      if (d.streamID) this.#maybeDiscover(d.streamID);
      else if (Array.isArray(d.list)) d.list.forEach((item) => this.#maybeDiscover(typeof item === 'string' ? item : item?.streamID));
    });
    vdo.addEventListener('videoaddedtoroom', (e) => this.#maybeDiscover(e.detail?.streamID));

    // 收到對方的影音軌
    vdo.addEventListener('track', (e) => {
      const { track, uuid } = e.detail || {};
      const sid = this.#streamFor(e.detail?.streamID, uuid);
      const w = sid && this.watched.get(sid);
      if (!w || !track || w.paused) return;
      if (uuid) this.#mapUuid(uuid, sid);
      // 同類型的舊軌先拿掉（對方換相機或重連時會發生）
      for (const old of w.stream.getTracks()) {
        if (old.kind === track.kind && old.id !== track.id) w.stream.removeTrack(old);
      }
      if (!w.stream.getTracks().some((t) => t.id === track.id)) w.stream.addTrack(track);
      track.addEventListener('ended', () => {
        if (w.stream.getTracks().includes(track)) w.stream.removeTrack(track);
      });
      clearTimeout(w.timer);
      w.live = true;
      this.emit('remote', { streamID: sid, stream: w.stream });
      this.emit('remoteState', { streamID: sid, state: 'live' });
    });

    vdo.addEventListener('peerConnected', (e) => {
      const { uuid, connection } = e.detail || {};
      if (connection?.type === 'publisher') {
        // 有人來看我；名字等對方的 hello
        if (!this.viewers.has(uuid)) this.viewers.set(uuid, { label: this.labels.get(uuid) || '', named: this.labels.has(uuid), since: Date.now() });
        this.#emitViewers();
      } else if (connection?.streamID) {
        const sid = this.#streamFor(connection.streamID, uuid);
        if (sid) this.#mapUuid(uuid, sid);
      }
    });

    // 我連上某個發布者的資料通道時，先報上自己的名字
    vdo.addEventListener('dataChannelOpen', (e) => {
      const { uuid, type } = e.detail || {};
      if (type === 'viewer' && uuid) {
        try { vdo.sendData({ t: 'hello', label: this.label }, uuid); } catch { /* 下一輪再報 */ }
      }
    });

    vdo.addEventListener('peerDisconnected', (e) => {
      const { uuid, type } = e.detail || {};
      if (this.viewers.delete(uuid)) this.#emitViewers();
      if (type === 'publisher') return;
      const sid = this.#streamFor(e.detail?.streamID, uuid);
      const w = sid && this.watched.get(sid);
      if (!w || w.paused) return;
      w.live = false;
      this.emit('remoteState', { streamID: sid, state: 'lost' });
      this.#scheduleRewatch(sid);
    });

    // 對方整個離開房間
    vdo.addEventListener('userLeft', (e) => {
      const msg = e.detail || {};
      const uuid = msg.UUID || msg.uuid;
      const sid = this.#streamFor(msg.streamID, uuid);
      if (uuid && this.viewers.delete(uuid)) this.#emitViewers();
      if (!sid) return;
      const w = this.watched.get(sid);
      if (w) { w.live = false; clearTimeout(w.timer); }
      this.emit('left', { streamID: sid });
    });

    vdo.addEventListener('dataReceived', (e) => {
      const { data, uuid } = e.detail || {};
      // 安全檢查：只收「小小的一般物件」，其他格式或過大的資料一律丟掉
      if (!isSafeMessage(data)) return;
      // 別人報上名字：記下來，不往畫面層傳
      if (data.t === 'hello') {
        const label = validHelloLabel(data.label);
        if (!label || !uuid) return;
        const changed = this.labels.get(uuid) !== label;
        this.labels.set(uuid, label);
        const v = this.viewers.get(uuid) || { since: Date.now() };
        this.viewers.set(uuid, { ...v, label, named: true });
        this.#emitViewers();
        const sid = this.uuidToStream.get(uuid);
        if (sid && changed) this.emit('label', { streamID: sid, label });
        this.emit('hello', { uuid, label });
        return;
      }
      const streamID = this.#streamFor(e.detail?.streamID, uuid) || e.detail?.streamID || null;
      this.emit('data', { data, uuid, streamID });
    });

    vdo.addEventListener('error', (e) => {
      if (this.debug) console.warn('[智子] SDK error', e.detail);
    });
    vdo.addEventListener('alert', (e) => {
      const msg = String(e.detail?.message || '');
      if (msg.includes('Stream ID is already in use')) this.#onConflict();
    });
  }

  #mapUuid(uuid, sid) {
    if (this.uuidToStream.get(uuid) === sid) return;
    this.uuidToStream.set(uuid, sid);
    const label = this.labels.get(uuid);
    if (label) this.emit('label', { streamID: sid, label });
  }

  /** 找出某個 uuid 或 SDK 給的 streamID 對應到我們監看的哪個串流 */
  #streamFor(streamID, uuid) {
    if (streamID && this.watched.has(streamID)) return streamID;
    if (uuid && this.uuidToStream.has(uuid)) return this.uuidToStream.get(uuid);
    if (streamID) {
      // SDK 有時給的是加了雜湊尾巴的 ID，比對開頭
      for (const sid of this.watched.keys()) if (streamID.startsWith(sid)) return sid;
    }
    return null;
  }

  /** 某個 uuid 是誰：先看 hello 報的名字，再看他的串流 ID */
  labelOf(uuid) {
    if (!uuid) return '';
    if (this.labels.has(uuid)) return this.labels.get(uuid);
    const sid = this.uuidToStream.get(uuid);
    if (sid?.endsWith('_a')) return 'actor:a';
    if (sid?.endsWith('_b')) return 'actor:b';
    if (sid?.endsWith('_d')) return 'director';
    return '';
  }

  #emitViewers() {
    const list = [...this.viewers.entries()].map(([uuid, v]) => ({ uuid, label: v.label, named: v.named, since: v.since }));
    this.emit('viewers', { list });
  }

  #scheduleRewatch(sid, delay = REWATCH_DELAY_MS) {
    const w = this.watched.get(sid);
    if (!w || this.closed || w.paused) return;
    clearTimeout(w.timer);
    w.timer = setTimeout(async () => {
      if (w.live || w.paused || this.closed) return;
      try {
        await this.vdo.view(sid, w.opts);
      } catch (err) {
        if (this.debug) console.warn('[智子] rewatch failed', sid, err);
        this.#scheduleRewatch(sid, REWATCH_DELAY_MS * 2);
      }
    }, delay);
  }

  /** 發布自己的畫面 */
  async publish(stream, { streamID, label, maxBitrate }) {
    this.publishedId = streamID;
    const opts = { streamID, label, media: maxBitrate ? { video: { maxBitrate } } : undefined };
    this.lastPublish = { stream, opts };
    if (this.closed) return;
    try {
      await this.vdo.publish(stream, opts);
    } catch (err) {
      // 剛連上又斷：過幾秒自己再發布，不要讓整個連線流程停在這裡
      if (this.debug) console.warn('[智子] 發布失敗，稍後再試', err);
      clearTimeout(this.conflictTimer);
      this.conflictTimer = setTimeout(() => this.#retryPublish(), 3000);
    }
  }

  /**
   * 同一個串流 ID 已經有人在用（同一條連結在另一台、另一個分頁開著，
   * 或斷線重連時伺服器還沒發現舊連線斷了）：SDK 會直接放棄發布、不再嘗試。
   * 這裡每幾秒重試一次，舊的那個消失就會接上；期間發 conflict 事件讓畫面提醒。
   */
  #onConflict() {
    if (this.closed) return;
    if (!this.conflict) { this.conflict = true; this.emit('conflict', { active: true }); }
    clearTimeout(this.conflictTimer);
    this.conflictTimer = setTimeout(() => this.#retryPublish(), 4000);
  }

  async #retryPublish() {
    if (this.closed || !this.lastPublish || !this.vdo) return;
    if (this.vdo.state?.publishing) { this.#clearConflict(); return; }
    try {
      await this.vdo.publish(this.lastPublish.stream, this.lastPublish.opts);
    } catch (err) {
      // 已經在發布：其實成功了。還沒連上伺服器：等一下再試
      if (/Already publishing/i.test(err?.message || '')) { this.#clearConflict(); return; }
      this.conflictTimer = setTimeout(() => this.#retryPublish(), 5000);
      return;
    }
    // 4 秒內沒有再收到衝突，就算成功
    this.conflictTimer = setTimeout(() => {
      if (this.vdo?.state?.publishing) this.#clearConflict();
      else this.#retryPublish();
    }, 4000);
  }

  #clearConflict() {
    clearTimeout(this.conflictTimer);
    if (this.conflict) { this.conflict = false; this.emit('conflict', { active: false }); }
  }

  /** 目前所有的點對點連線（量網路狀況用；SDK 沒有連線或改版時回傳空的，不影響其他功能） */
  peerConnections() {
    const out = [];
    try {
      for (const c of this.vdo?.connections?.values?.() || []) {
        for (const side of [c?.publisher, c?.viewer]) if (side?.pc) out.push(side.pc);
      }
    } catch { /* 量不到就算了 */ }
    return out;
  }

  /**
   * 送給別人看的畫面，最長邊不超過 maxEdge。
   * 每多一個人看就要多壓縮一次；用 4K 或 1080p 原尺寸壓好幾份，會跟錄影搶效能（12/27 Mac 掉到每秒 3 格）。
   * 只影響通話和監看，錄影檔是直接錄相機，不受影響。回傳停止用的函式。
   */
  limitSend(maxEdge) {
    const tune = async () => {
      for (const pc of this.peerConnections()) {
        for (const sender of pc.getSenders?.() || []) {
          if (sender.track?.kind !== 'video') continue;
          try {
            const s = sender.track.getSettings();
            const scale = Math.max(1, Math.max(s.width || 0, s.height || 0) / maxEdge);
            const p = sender.getParameters();
            const enc = p.encodings?.[0];
            if (!enc || Math.abs((enc.scaleResolutionDownBy || 1) - scale) < 0.01) continue;
            enc.scaleResolutionDownBy = scale;
            await sender.setParameters(p);
          } catch { /* 這一輪沒成功，下一輪再調 */ }
        }
      }
    };
    const timer = setInterval(tune, 2000);
    return () => clearInterval(timer);
  }

  /** 換掉正在發布的影像或聲音軌（開關鏡頭、換相機用，不用重新連線） */
  async replaceTrack(oldTrack, newTrack) {
    await this.vdo.replaceTrack(oldTrack, newTrack);
  }

  /** 開始監看某個串流；對方還沒上線也沒關係，上線後會自動接上 */
  async watch(streamID, { audio = true, video = true, label } = {}) {
    if (!this.watched.has(streamID)) {
      this.watched.set(streamID, { opts: { audio, video, label: label || this.label }, stream: new MediaStream(), live: false, paused: false, timer: null });
    }
    const w = this.watched.get(streamID);
    w.paused = false;
    this.emit('remoteState', { streamID, state: 'waiting' });
    if (this.closed) return;
    try {
      await this.vdo.view(streamID, w.opts);
    } catch (err) {
      if (this.debug) console.warn('[智子] 要不到畫面，稍後再試', streamID, err);
      this.#scheduleRewatch(streamID);
    }
  }

  /** 暫停看某個人（演員錄影時用，省頻寬）；之後用 resume() 恢復 */
  pause(streamID) {
    const w = this.watched.get(streamID);
    if (!w || w.paused) return;
    w.paused = true;
    w.live = false;
    clearTimeout(w.timer);
    try { this.vdo.stopViewing(streamID); } catch { /* 已經停了 */ }
    for (const t of w.stream.getTracks()) w.stream.removeTrack(t);
    this.emit('remoteState', { streamID, state: 'paused' });
  }

  async resume(streamID) {
    const w = this.watched.get(streamID);
    if (!w || !w.paused) return;
    await this.watch(streamID, w.opts).catch(() => {});
  }

  /**
   * 傳資料。
   * target 不填：傳給所有連著的人。
   * target = { streamID }：傳給我正在看的那個發布者（導演對演員下指令用）。
   * target = 'uuid 字串'：傳給特定的人。
   */
  send(data, target) {
    if (!this.vdo) return false;
    try {
      if (target?.streamID) {
        return this.vdo.sendData(data, { streamID: target.streamID, preference: 'viewer' });
      }
      return this.vdo.sendData(data, target);
    } catch {
      return false;
    }
  }

  async close() {
    this.closed = true;
    clearInterval(this.helloTimer);
    clearTimeout(this.conflictTimer);
    if (this.onOnline) window.removeEventListener('online', this.onOnline);
    for (const w of this.watched.values()) clearTimeout(w.timer);
    try { await this.vdo?.disconnect(); } catch { /* 已經斷了 */ }
  }
}

// ───────────────────────── 模擬模式 ─────────────────────────
// 用畫布做出假的參與者，讓介面在沒有網路時也能完整跑一遍。

const MOCK_PEOPLE = [
  { suffix: 'a', label: 'actor:a' },
  { suffix: 'b', label: 'actor:b' },
  { suffix: 'd', label: 'director' },
  { suffix: 'cmock01', label: 'crew:燈光', cam: true },
  { suffix: 'cmock02', label: 'crew:收音', cam: false },
];

export class MockNet extends BaseNet {
  constructor({ label, room }) {
    super();
    this.label = label;
    this.room = room || 'zhizi_mock';
    this.watched = new Map();
    this.paused = new Set();
    this.closed = false;
    this.mockNames = {};
    this.auto = null;
    this.timers = [];
    this.mockRec = { a: { s: 'idle', id: '', start: 0 }, b: { s: 'idle', id: '', start: 0 } };
    this.mockCfg = { a: null, b: null };
    this.mockLight = { a: { l: 2, c: 'w' }, b: { l: 0, c: 'w' } };
    this.mockNet = { a: { l: 2, r: 210, p: 1.4 }, b: { l: 3, r: 38, p: 0 }, d: { l: 3, r: 30, p: 0 }, cmock01: { l: 3, r: 52, p: 0 }, cmock02: { l: 1, r: 460, p: 9.2 } };
    this.mockDrop = new Set(); // 測試用：這些演員收不到導演指令（模擬斷線）
  }

  autoWatch({ prefix, exclude = [], opts = {} }) { this.auto = { prefix, exclude: new Set(exclude), opts }; }

  labelOf(uuid) {
    const p = MOCK_PEOPLE.find((x) => `mock_${x.suffix}` === uuid);
    return p?.label || '';
  }

  async start() {
    this.emit('status', { state: 'connecting' });
    await wait(300);
    this.emit('status', { state: 'online' });
    // 假裝有導演和組員在看
    this.timers.push(setTimeout(() => this.emit('viewers', {
      list: [['mock_d', 'director'], ['mock_cmock01', 'crew:燈光'], ['mock_cmock02', 'crew:收音']].map(([uuid, label]) => ({ uuid, label, named: true, since: Date.now() })),
    }), 900));
    // 房間名單
    if (this.auto) {
      for (const p of MOCK_PEOPLE) {
        const sid = `${this.room}_${p.suffix}`;
        if (this.auto.exclude.has(sid)) continue;
        this.emit('discovered', { streamID: sid });
        this.watch(sid, this.auto.opts);
      }
    }
    // 兩位演員各傳一則訊息，讓聊天畫面有內容
    this.timers.push(setTimeout(() => {
      if (this.label === 'actor:a') return;
      this.emit('data', { uuid: 'mock_a', streamID: `${this.room}_a`, data: { t: 'chat', id: 'mockmsg001', from: 'a', text: '我到停車場了', ts: Date.now() - 60000 } });
    }, 1500));
    this.timers.push(setTimeout(() => {
      if (this.label === 'actor:b') return;
      this.emit('data', { uuid: 'mock_b', streamID: `${this.room}_b`, data: { t: 'chat', id: 'mockmsg002', from: 'b', text: '好，我在房間等你，先別上來', ts: Date.now() - 30000 } });
    }, 1800));
  }

  peerConnections() { return []; }
  limitSend() { return () => {}; }
  async publish() { /* 模擬模式不送出 */ }
  async replaceTrack() { /* 模擬模式不送出 */ }

  async watch(streamID, { audio = true } = {}) {
    this.paused.delete(streamID);
    this.emit('remoteState', { streamID, state: 'waiting' });
    const person = MOCK_PEOPLE.find((p) => streamID.endsWith(`_${p.suffix}`));
    const isActor = person?.suffix === 'a' || person?.suffix === 'b';
    const portrait = person?.suffix === 'a';
    const name = this.mockNames[streamID] || (person?.label.startsWith('crew:') ? person.label.slice(5) : '導演');
    const stream = person && !isActor && !person.cam
      ? avatarStream(name)
      : fakeCameraStream({ portrait, label: this.mockNames[streamID] || '', withAudio: audio && isActor, small: !isActor });
    this.watched.set(streamID, stream);
    this.timers.push(setTimeout(() => {
      if (this.closed || this.paused.has(streamID)) return;
      this.emit('remote', { streamID, stream });
      this.emit('remoteState', { streamID, state: 'live' });
      if (person) this.emit('label', { streamID, label: person.label });
      if (person) this.#mockNetReport(person.suffix, streamID);
      if (!isActor) return;
      // 演員會定期廣播狀態
      const role = person.suffix;
      const tick = () => {
        if (this.closed) return;
        this.emit('data', {
          uuid: `mock_${role}`, streamID,
          data: { t: 'status', role, rec: this.#mockRecStatus(role), cfg: this.mockCfg[role] || undefined, lt: this.mockLight[role], w: portrait ? 720 : 1280, h: portrait ? 1280 : 720, fps: portrait ? 23.98 : 24, mic: true, viewers: 5, crew: 2, who: ['director', role === 'a' ? 'actor:b' : 'actor:a', 'crew:燈光', 'crew:收音'] },
        });
      };
      tick();
      this.timers.push(setInterval(tick, 4000));
    }, portrait ? 700 : 900 + Math.random() * 600));
  }

  /** 模擬每個人回報網路狀況；測試可以改 mockNet 裡的數字，設成 null 就是不回報 */
  #mockNetReport(who, streamID) {
    const tick = () => {
      const r = this.mockNet[who];
      if (!this.closed && r) this.emit('data', { uuid: `mock_${who}`, streamID, data: { t: 'net', ...r } });
    };
    tick();
    this.timers.push(setInterval(tick, 2000));
  }

  pause(streamID) {
    this.paused.add(streamID);
    this.emit('remoteState', { streamID, state: 'paused' });
  }

  async resume(streamID) {
    if (!this.paused.has(streamID)) return;
    this.paused.delete(streamID);
    const stream = this.watched.get(streamID);
    this.emit('remote', { streamID, stream });
    this.emit('remoteState', { streamID, state: 'live' });
  }

  #mockRecStatus(role) {
    const r = this.mockRec[role];
    return { s: r.s, id: r.id, el: r.s === 'recording' ? Date.now() - r.start : 0, n: 3, used: 1840, err: '', bg: false };
  }

  send(data, target) {
    if (data?.t === 'ping') setTimeout(() => this.emit('data', { uuid: 'mock', streamID: null, data: { t: 'pong', at: data.at } }), 80);
    // 模擬對方演員回訊息
    if (data?.t === 'chat' && (this.label === 'actor:a' || this.label === 'actor:b')) {
      const other = this.label === 'actor:a' ? 'b' : 'a';
      setTimeout(() => this.emit('data', {
        uuid: `mock_${other}`, streamID: `${this.room}_${other}`,
        data: { t: 'chat', id: `mock${Math.random().toString(36).slice(2, 10)}`, from: other, text: '收到', ts: Date.now() },
      }), 1500);
    }
    // 模擬演員收到導演的開錄、停錄指令
    if (data?.t === 'cmd' && target?.streamID) {
      const role = /_a$/.test(target.streamID) ? 'a' : 'b';
      if (this.mockDrop?.has(role)) return true; // 模擬這位演員斷線：指令送不到
      const r = this.mockRec[role];
      const reply = (d) => setTimeout(() => this.emit('data', { uuid: `mock_${role}`, streamID: target.streamID, data: { t: 'rec', role, ...d } }), 250);
      if (data.c === 'rec.start' && data.take?.id) {
        if (r.id !== data.take.id) Object.assign(r, { s: 'recording', id: data.take.id, start: Date.now() });
        reply({ s: 'recording', id: r.id });
      } else if (data.c === 'rec.stop') {
        const bytes = Math.round((Date.now() - r.start) * 1000);
        Object.assign(r, { s: 'idle' });
        reply({ s: 'saved', id: data.id, bytes, name: `S1_T01_${role === 'a' ? '戶外' : '房間'}_模擬.mp4`, spec: { w: role === 'a' ? 1080 : 1920, h: role === 'a' ? 1920 : 1080, fps: 24, mbps: 58.4, frames: 240, dropped: role === 'a' ? 0 : 12, filled: role === 'a' ? 18 : 0 } });
      } else if (data.c === 'settings.set' && data.s) {
        this.mockCfg[role] = data.s;
      } else if (data.c === 'light.set' && data.v) {
        this.mockLight[role] = data.v;
      }
    }
    return true;
  }

  async close() {
    this.closed = true;
    this.timers.forEach((t) => { clearTimeout(t); clearInterval(t); });
    for (const s of this.watched.values()) s.getTracks().forEach((t) => t.stop());
  }
}

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** hello 的名字格式：導演、演員 a/b、或 crew: 加 1 到 10 個字 */
function validHelloLabel(label) {
  if (typeof label !== 'string') return '';
  const clean = label.replace(/[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '').trim();
  return /^(director|actor:[ab]|crew:.{1,10})$/u.test(clean) ? clean : '';
}

/** 來自其他裝置的訊息：必須是一般物件、有字串型別的 t、序列化後小於 4KB */
const MAX_MESSAGE_BYTES = 4096;
export function isSafeMessage(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (typeof data.t !== 'string' || data.t.length > 16) return false;
  try {
    return JSON.stringify(data).length <= MAX_MESSAGE_BYTES;
  } catch {
    return false;
  }
}

/** 頭像畫面（模擬模式裡沒開鏡頭的人） */
function avatarStream(name) {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 180;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#2E3948';
  ctx.fillRect(0, 0, 320, 180);
  ctx.fillStyle = '#9DB8D9';
  ctx.beginPath();
  ctx.arc(160, 90, 38, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#13202E';
  ctx.font = '36px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(name).charAt(0), 160, 92);
  return canvas.captureStream(1);
}

/** 畫一個會動的假畫面（模擬模式用） */
export function fakeCameraStream({ portrait = false, label = '', withAudio = false, small = false } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = small ? 320 : portrait ? 360 : 640;
  canvas.height = small ? 180 : portrait ? 640 : 360;
  const ctx = canvas.getContext('2d');
  let t = 0;
  const draw = () => {
    t += 1;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = small ? '#3F4A45' : portrait ? '#4B5A4F' : '#4D4A5E';
    ctx.fillRect(0, 0, w, h);
    // 一顆緩慢移動的「頭」
    const x = w / 2 + Math.sin(t / 40) * w * 0.08;
    const y = h * 0.45 + Math.cos(t / 55) * h * 0.03;
    const r = Math.min(w, h) * (portrait ? 0.32 : 0.36);
    ctx.fillStyle = '#C9B8A6';
    ctx.beginPath();
    ctx.ellipse(x, y, r * 0.8, r, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#2F2A27';
    ctx.fillRect(x - r * 1.4, y + r * 1.05, r * 2.8, h);
    if (label) {
      ctx.fillStyle = 'rgba(255,255,255,.75)';
      ctx.font = `${Math.round(w / 18)}px sans-serif`;
      ctx.fillText(label, 14, 28);
    }
  };
  const timer = setInterval(draw, 1000 / 24);
  draw();
  const stream = canvas.captureStream(24);
  if (withAudio) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ac = new Ctx();
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      gain.gain.value = 0.02;
      osc.frequency.value = portrait ? 220 : 330;
      osc.connect(gain);
      const dest = ac.createMediaStreamDestination();
      gain.connect(dest);
      osc.start();
      stream.addTrack(dest.stream.getAudioTracks()[0]);
    } catch { /* 沒有聲音也沒關係 */ }
  }
  stream.getVideoTracks()[0]?.addEventListener('ended', () => clearInterval(timer));
  return stream;
}

/** 依網址參數選擇真實或模擬連線 */
export function createNet(params, label) {
  if (params.mock) return new MockNet({ label, room: params.room });
  return new Net({ room: params.room, password: params.password, label, debug: params.debug });
}
