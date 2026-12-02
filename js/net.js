// 智子：連線層
//
// 把 VDO.Ninja SDK 包成智子需要的樣子，畫面程式只跟這一層說話。
// 另外有一個「模擬模式」（網址加 &mock=1），不連網路，用假畫面跑整個介面，
// 方便在沒有手機、沒有網路時測試排版。
//
// 對外事件（皆為 CustomEvent，資料在 event.detail）：
//   status      { state: 'connecting' | 'online' | 'reconnecting' | 'offline', message? }
//   remote      { streamID, stream }          被監看的畫面有新的影音軌
//   remoteState { streamID, state: 'waiting' | 'live' | 'lost' }
//   data        { data, uuid, streamID }       收到 P2P 資料
//   viewers     { list: [{ uuid, label, named, since }] }  （發布者）目前有誰在看我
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
    this.watched = new Map(); // streamID → { opts, stream, live, timer }
    this.uuidToStream = new Map(); // 監看連線的 uuid → streamID
    this.viewers = new Map(); // 看我的人：uuid → { label, named, since }
    this.helloTimer = null;
    this.publishedId = null;
    this.closed = false;
  }

  async start() {
    if (typeof window.VDONinjaSDK !== 'function') {
      throw new Error('連線元件沒有載入成功，請重新整理頁面。');
    }
    this.emit('status', { state: 'connecting' });
    const vdo = new window.VDONinjaSDK({
      password: this.password,
      salt: SIGNAL.salt,
      label: this.label,
      debug: this.debug,
    });
    this.vdo = vdo;
    this.#wire(vdo);
    await vdo.connect();
    await vdo.joinRoom({ room: this.room, password: this.password });
    this.emit('status', { state: 'online' });
    // 每 15 秒再報一次名字（對方重新整理頁面後才認得出我）
    this.helloTimer = setInterval(() => {
      for (const [sid, w] of this.watched) if (w.live) this.send({ t: 'hello', label: this.label }, { streamID: sid });
    }, 15000);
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

    // 收到對方的影音軌
    vdo.addEventListener('track', (e) => {
      const { track, uuid } = e.detail || {};
      const sid = this.#streamFor(e.detail?.streamID, uuid);
      const w = sid && this.watched.get(sid);
      if (!w || !track) return;
      if (uuid) this.uuidToStream.set(uuid, sid);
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
        if (!this.viewers.has(uuid)) this.viewers.set(uuid, { label: '', named: false, since: Date.now() });
        this.#emitViewers();
      } else if (connection?.streamID) {
        const sid = this.#streamFor(connection.streamID, uuid);
        if (sid) this.uuidToStream.set(uuid, sid);
      }
    });

    vdo.addEventListener('peerInfo', (e) => {
      const { uuid, info } = e.detail || {};
      const v = this.viewers.get(uuid);
      // SDK 的標籤只當備用：已經用 hello 報過名字的就不覆蓋
      if (v && !v.named && info?.label) {
        v.label = String(info.label);
        this.#emitViewers();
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
      if (!w) return;
      w.live = false;
      this.emit('remoteState', { streamID: sid, state: 'lost' });
      this.#scheduleRewatch(sid);
    });

    // 對方重新上線時，馬上再要一次畫面
    vdo.addEventListener('videoaddedtoroom', (e) => {
      const sid = e.detail?.streamID;
      const w = sid && this.watched.get(sid);
      if (w && !w.live) this.#scheduleRewatch(sid, 300);
    });

    vdo.addEventListener('dataReceived', (e) => {
      const { data, uuid } = e.detail || {};
      // 安全檢查：只收「小小的一般物件」，其他格式或過大的資料一律丟掉
      if (!isSafeMessage(data)) return;
      // 別人報上名字：記下來，不往畫面層傳
      if (data.t === 'hello') {
        const label = validHelloLabel(data.label);
        if (!label || !uuid) return;
        const v = this.viewers.get(uuid) || { since: Date.now() };
        this.viewers.set(uuid, { ...v, label, named: true });
        this.#emitViewers();
        return;
      }
      const streamID = this.#streamFor(e.detail?.streamID, uuid) || e.detail?.streamID || null;
      this.emit('data', { data, uuid, streamID });
    });

    vdo.addEventListener('error', (e) => {
      if (this.debug) console.warn('[智子] SDK error', e.detail);
    });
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

  #emitViewers() {
    const list = [...this.viewers.entries()].map(([uuid, v]) => ({ uuid, label: v.label, named: v.named, since: v.since }));
    this.emit('viewers', { list });
  }

  #scheduleRewatch(sid, delay = REWATCH_DELAY_MS) {
    const w = this.watched.get(sid);
    if (!w || this.closed) return;
    clearTimeout(w.timer);
    w.timer = setTimeout(async () => {
      if (w.live || this.closed) return;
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
    await this.vdo.publish(stream, {
      streamID,
      label,
      media: maxBitrate ? { video: { maxBitrate } } : undefined,
    });
  }

  /** 換掉正在發布的影像或聲音軌（換相機用） */
  async replaceTrack(oldTrack, newTrack) {
    await this.vdo.replaceTrack(oldTrack, newTrack);
  }

  /** 開始監看某個串流；對方還沒上線也沒關係，上線後會自動接上 */
  async watch(streamID, { audio = true, video = true, label } = {}) {
    if (!this.watched.has(streamID)) {
      this.watched.set(streamID, { opts: { audio, video, label }, stream: new MediaStream(), live: false, timer: null });
    }
    this.emit('remoteState', { streamID, state: 'waiting' });
    await this.vdo.view(streamID, { audio, video, label });
  }

  /**
   * 傳資料。
   * target 不填：傳給所有連著的人。
   * target = { streamID }：傳給我正在看的那個發布者（導演對演員下指令用）。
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
    for (const w of this.watched.values()) clearTimeout(w.timer);
    try { await this.vdo?.disconnect(); } catch { /* 已經斷了 */ }
  }
}

// ───────────────────────── 模擬模式 ─────────────────────────
// 用畫布做出假的對方畫面，讓介面在沒有網路時也能完整跑一遍。

export class MockNet extends BaseNet {
  constructor({ label }) {
    super();
    this.label = label;
    this.watched = new Map();
    this.closed = false;
    this.mockNames = {};
    this.mockRec = { a: { s: 'idle', id: '', start: 0 }, b: { s: 'idle', id: '', start: 0 } };
  }

  async start() {
    this.emit('status', { state: 'connecting' });
    await wait(300);
    this.emit('status', { state: 'online' });
    // 假裝有導演和三位組員在看
    setTimeout(() => this.emit('viewers', {
      list: [['m1', 'director'], ['m2', 'crew:燈光'], ['m3', 'crew:收音'], ['m4', 'crew:製片']].map(([uuid, label]) => ({ uuid, label, named: true, since: Date.now() })),
    }), 900);
  }

  async publish() { /* 模擬模式不送出 */ }
  async replaceTrack() { /* 模擬模式不送出 */ }

  async watch(streamID, { audio = true } = {}) {
    this.emit('remoteState', { streamID, state: 'waiting' });
    const portrait = /_a$/.test(streamID);
    const stream = fakeCameraStream({ portrait, label: this.mockNames[streamID] || streamID, withAudio: audio });
    this.watched.set(streamID, stream);
    setTimeout(() => {
      if (this.closed) return;
      this.emit('remote', { streamID, stream });
      this.emit('remoteState', { streamID, state: 'live' });
      // 演員會定期廣播狀態
      const role = portrait ? 'a' : 'b';
      const tick = () => {
        if (this.closed) return;
        this.emit('data', {
          uuid: `mock_${role}`, streamID,
          data: { t: 'status', role, rec: this.#mockRecStatus(role), w: portrait ? 720 : 1280, h: portrait ? 1280 : 720, fps: portrait ? 23.98 : 24, mic: true, viewers: 6, crew: 4, who: ['director', portrait ? 'actor:b' : 'actor:a', 'crew:燈光', 'crew:收音', 'crew:製片', 'crew:場記'] },
        });
      };
      tick();
      setInterval(tick, 4000);
    }, portrait ? 700 : 1100);
  }

  #mockRecStatus(role) {
    const r = this.mockRec[role];
    return { s: r.s, id: r.id, el: r.s === 'recording' ? Date.now() - r.start : 0, n: 3, free: 41200, err: '', bg: false };
  }

  send(data, target) {
    if (data?.t === 'ping') setTimeout(() => this.emit('data', { uuid: 'mock', streamID: null, data: { t: 'pong', at: data.at } }), 80);
    // 模擬演員收到導演的開錄、停錄指令
    if (data?.t === 'cmd' && target?.streamID) {
      const role = /_a$/.test(target.streamID) ? 'a' : 'b';
      const r = this.mockRec[role];
      const reply = (d) => setTimeout(() => this.emit('data', { uuid: `mock_${role}`, streamID: target.streamID, data: { t: 'rec', role, ...d } }), 250);
      if (data.c === 'rec.start' && data.take?.id) {
        if (r.id !== data.take.id) Object.assign(r, { s: 'recording', id: data.take.id, start: Date.now() });
        reply({ s: 'recording', id: r.id });
      } else if (data.c === 'rec.stop') {
        const bytes = Math.round((Date.now() - r.start) * 1000);
        Object.assign(r, { s: 'idle' });
        reply({ s: 'saved', id: data.id, bytes });
      }
    }
    return true;
  }

  async close() {
    this.closed = true;
    for (const s of this.watched.values()) s.getTracks().forEach((t) => t.stop());
  }
}

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** hello 的名字格式：導演、演員 a/b、或 crew: 加 1 到 10 個字 */
function validHelloLabel(label) {
  if (typeof label !== 'string') return '';
  const clean = label.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim();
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

/** 畫一個會動的假畫面（模擬模式用） */
export function fakeCameraStream({ portrait = false, label = '', withAudio = false } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = portrait ? 360 : 640;
  canvas.height = portrait ? 640 : 360;
  const ctx = canvas.getContext('2d');
  let t = 0;
  const draw = () => {
    t += 1;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = portrait ? '#4B5A4F' : '#4D4A5E';
    ctx.fillRect(0, 0, w, h);
    // 一顆緩慢移動的「頭」
    const x = w / 2 + Math.sin(t / 40) * w * 0.08;
    const y = h * 0.45 + Math.cos(t / 55) * h * 0.03;
    ctx.fillStyle = '#C9B8A6';
    ctx.beginPath();
    ctx.ellipse(x, y, w * 0.16, w * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#2F2A27';
    ctx.fillRect(x - w * 0.28, y + w * 0.22, w * 0.56, h);
    ctx.fillStyle = 'rgba(255,255,255,.75)';
    ctx.font = `${Math.round(w / 18)}px sans-serif`;
    ctx.fillText(label, 14, 28);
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
  if (params.mock) return new MockNet({ label });
  return new Net({ room: params.room, password: params.password, label, debug: params.debug });
}
