// 智子：演員之間的訊息（劇中真的互傳，導演和組員看得到）
//
// 訊息格式 { t:'chat', id, from:'a'|'b', text, ts }
// - 只有演員能傳；收到時會檢查「傳送者真的是那位演員」，別人冒充的一律丟掉
// - 每台裝置把訊息存在自己的瀏覽器（localStorage），重新整理也還在
// - 有人新加入時，兩位演員各自把「自己傳過的訊息」補傳給他，名單就完整了
// - 導演可以清空（每一鏡重演前用），清空的時間點以前的訊息之後也不會再被補回來
//
// 事件：message { msg, mine }、clear

import { storage, cleanText, randomId } from './util.js';

const MAX_TEXT = 500;
const MAX_KEEP = 300;

export class ChatBook extends EventTarget {
  constructor({ room, myRole = null, net }) {
    super();
    this.key = `zhizi.chat.${room}`;
    this.myRole = myRole; // 'a' | 'b' | null（導演、組員）
    this.net = net;
    const saved = storage.get(this.key, { clearedAt: 0, messages: [] });
    this.clearedAt = Number(saved.clearedAt) || 0;
    this.messages = Array.isArray(saved.messages) ? saved.messages.filter(validStored) : [];
    this.ids = new Set(this.messages.map((m) => m.id));

    net.addEventListener('data', (e) => {
      const d = e.detail.data;
      if (d?.t === 'chat') this.#receive(d, e.detail.uuid);
      else if (d?.t === 'chatclear') this.#receiveClear(d, e.detail.uuid);
    });
    // 演員：有人跟我打招呼（新加入或重新整理），把我傳過的訊息補給他
    if (myRole) net.addEventListener('hello', (e) => this.syncTo(e.detail.uuid));
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  #save() {
    storage.set(this.key, { clearedAt: this.clearedAt, messages: this.messages.slice(-MAX_KEEP) });
  }

  #add(msg, mine) {
    if (this.ids.has(msg.id) || msg.ts < this.clearedAt) return false;
    this.ids.add(msg.id);
    this.messages.push(msg);
    this.messages.sort((x, y) => x.ts - y.ts);
    if (this.messages.length > MAX_KEEP) this.messages = this.messages.slice(-MAX_KEEP);
    this.#save();
    this.emit('message', { msg, mine });
    return true;
  }

  /** 演員傳訊息 */
  send(text) {
    if (!this.myRole) return null;
    const clean = cleanMessage(text);
    if (!clean) return null;
    const msg = { t: 'chat', id: randomId(12), from: this.myRole, text: clean, ts: Date.now() };
    this.#add(msg, true);
    this.net.send(msg);
    return msg;
  }

  #receive(d, uuid) {
    if (d.from !== 'a' && d.from !== 'b') return;
    // 傳送者必須真的是那位演員
    if (this.net.labelOf?.(uuid) !== `actor:${d.from}`) return;
    if (typeof d.id !== 'string' || !/^[a-z0-9]{6,24}$/.test(d.id)) return;
    const ts = Number(d.ts);
    if (!Number.isFinite(ts) || ts > Date.now() + 5 * 60 * 1000) return;
    const text = cleanMessage(d.text);
    if (!text) return;
    this.#add({ t: 'chat', id: d.id, from: d.from, text, ts }, d.from === this.myRole);
  }

  /** 清空（演員收到導演的指令後呼叫，並通知大家） */
  clear(at = Date.now()) {
    this.clearedAt = Math.max(this.clearedAt, at);
    this.messages = this.messages.filter((m) => m.ts >= this.clearedAt);
    this.ids = new Set(this.messages.map((m) => m.id));
    this.#save();
    this.emit('clear', {});
    if (this.myRole) this.net.send({ t: 'chatclear', at: this.clearedAt });
  }

  #receiveClear(d, uuid) {
    const label = this.net.labelOf?.(uuid);
    if (label !== 'actor:a' && label !== 'actor:b') return;
    const at = Number(d.at);
    if (!Number.isFinite(at) || at <= this.clearedAt || at > Date.now() + 5 * 60 * 1000) return;
    this.clearedAt = at;
    this.messages = this.messages.filter((m) => m.ts >= at);
    this.ids = new Set(this.messages.map((m) => m.id));
    this.#save();
    this.emit('clear', {});
  }

  /** 把我傳過的訊息（最多 60 則）補給某個人，一則一則慢慢送 */
  syncTo(uuid) {
    if (!this.myRole || !uuid) return;
    const mine = this.messages.filter((m) => m.from === this.myRole).slice(-60);
    if (this.clearedAt) this.net.send({ t: 'chatclear', at: this.clearedAt }, uuid);
    mine.forEach((m, i) => setTimeout(() => this.net.send(m, uuid), 60 * i));
  }
}

export function cleanMessage(text) {
  // 訊息可以換行，所以保留 \n，其他控制字元去掉
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXT);
}

function validStored(m) {
  return m && typeof m.id === 'string' && (m.from === 'a' || m.from === 'b') && typeof m.text === 'string' && Number.isFinite(m.ts);
}

/** 訊息時間 HH:MM */
export function msgTime(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export { cleanText };
