// 智子：網路狀況
//
// 每台裝置量「自己的」網路，每 2 秒告訴大家一次（{ t:'net', l, r, p }），導演室畫成訊號格。
// 網頁拿不到手機的 WiFi 或 4G 格數，所以量的是真正影響通話的三件事：
//   延遲（來回要多久）、掉包（有多少資料沒送到）、上傳頻寬夠不夠（只看演員，組員沒送什麼畫面）。
//
// 每台同時跟好幾個人連線。別人的網路差也會讓那一條變差，所以取「最好的那一條」代表自己：
// 如果每一條都差，才是自己的網路差。

import { cleanNumber } from './util.js';

export const NET_INTERVAL_MS = 2000;
export const NET_SILENT_MS = 7000; // 超過這麼久沒有回報，就當作可能斷線
export const NET_GONE_MS = 20_000; // 超過這麼久沒有回報，就算離線

const MIN_PACKETS = 20; // 兩次取樣之間的封包太少，算出來的掉包率不可信

/**
 * @param {{ peerConnections: () => RTCPeerConnection[] }} net
 * @param {{ heavy?: boolean }} o heavy：這台要上傳相機畫面（演員），頻寬不夠也要算
 */
export function createNetProbe(net, { heavy = false } = {}) {
  const last = new WeakMap(); // 每條連線上一次的封包數
  const recent = []; // 最近三次，取平均才不會一直跳

  /** 量一次；還沒有任何連線時回傳 null */
  async function sample() {
    const links = (await Promise.all(net.peerConnections().map(readLink))).filter(Boolean);
    if (!links.length) { recent.length = 0; return null; }
    const best = (list, pick) => {
      const v = list.map(pick).filter(Number.isFinite);
      return v.length ? pickMin(v) : NaN;
    };
    const rtt = best(links, (x) => x.rtt);
    const up = best(links, (x) => x.upLoss);
    // 只收得到一個人的畫面時，分不出是誰的網路在掉包，就不算下載的掉包
    const downs = links.map((x) => x.downLoss).filter(Number.isFinite);
    const down = downs.length >= 2 || !Number.isFinite(up) ? best(links, (x) => x.downLoss) : NaN;
    const loss = Math.max(Number.isFinite(up) ? up : 0, Number.isFinite(down) ? down : 0);
    // 上傳頻寬：每一條都被頻寬卡住才算
    const sending = links.filter((x) => x.sending);
    const squeezed = heavy && sending.length > 0 && sending.every((x) => x.limited);
    const kbps = squeezed ? Math.max(...sending.map((x) => x.kbps || 0)) : Infinity;

    recent.push({ rtt, loss, kbps });
    if (recent.length > 3) recent.shift();
    const avg = (k) => {
      const v = recent.map((x) => x[k]).filter(Number.isFinite);
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
    };
    const r = avg('rtt');
    const p = avg('loss') || 0;
    return { l: levelOf(r, p, kbps), r: Number.isFinite(r) ? Math.round(r) : -1, p: Math.round(p * 1000) / 10 };
  }

  async function readLink(pc) {
    if (pc.connectionState !== 'connected') return null;
    let stats;
    try { stats = await pc.getStats(); } catch { return null; }
    const out = { rtt: NaN, upLoss: NaN, downLoss: NaN, sending: false, limited: false, kbps: 0 };
    const now = { recv: 0, lost: 0, sent: 0 };
    let remoteLoss = NaN;
    stats.forEach((s) => {
      if (s.type === 'candidate-pair' && s.state === 'succeeded' && (s.nominated || s.selected)) {
        if (Number.isFinite(s.currentRoundTripTime)) out.rtt = s.currentRoundTripTime * 1000;
        if (Number.isFinite(s.availableOutgoingBitrate)) out.kbps = s.availableOutgoingBitrate / 1000;
      } else if (s.type === 'inbound-rtp') {
        now.recv += s.packetsReceived || 0;
        now.lost += Math.max(0, s.packetsLost || 0);
      } else if (s.type === 'outbound-rtp') {
        now.sent += s.packetsSent || 0;
        if (s.qualityLimitationReason === 'bandwidth') out.limited = true;
      } else if (s.type === 'remote-inbound-rtp' && s.kind === 'video' && Number.isFinite(s.fractionLost)) {
        remoteLoss = Math.max(Number.isFinite(remoteLoss) ? remoteLoss : 0, s.fractionLost);
      }
    });
    const prev = last.get(pc);
    last.set(pc, now);
    if (prev) {
      const recv = now.recv - prev.recv;
      const lost = Math.max(0, now.lost - prev.lost);
      if (recv + lost >= MIN_PACKETS) out.downLoss = lost / (recv + lost);
      if (now.sent - prev.sent >= MIN_PACKETS) { out.sending = true; out.upLoss = remoteLoss; }
    }
    return out;
  }

  return { sample };
}

const pickMin = (v) => Math.min(...v);

/** 3 良好、2 普通、1 很弱 */
export function levelOf(rtt, loss, kbps = Infinity) {
  if (rtt > 400 || loss > 0.08 || kbps < 500) return 1;
  if (rtt > 180 || loss > 0.03 || kbps < 1200) return 2;
  return 3;
}

/** 別台裝置回報的數字，先清理再用；格式不對回傳 null */
export function cleanNetReport(d) {
  const l = cleanNumber(d?.l, 1, 3);
  if (!l) return null;
  return { l: Math.round(l), r: cleanNumber(d.r, 0, 60_000), p: cleanNumber(d.p, 0, 100) };
}

/**
 * 估計「這個指令比平常晚到多少」。
 * 兩台裝置的時鐘不會完全一樣，所以不直接比時間：先記住平常訊息的「收到時間減送出時間」，
 * 取最近一分鐘最小的那個當基準，指令超出基準的部分就是網路塞車多花的時間。
 */
export function createLateness() {
  const seen = []; // [收到的時間, 差距]
  return {
    note(at) {
      const t = Number(at);
      if (!Number.isFinite(t)) return;
      const now = Date.now();
      seen.push([now, now - t]);
      while (seen.length && now - seen[0][0] > 60_000) seen.shift();
    },
    /** 晚到幾毫秒；資料不夠時當作沒有晚到 */
    of(at) {
      if (seen.length < 3 || !Number.isFinite(Number(at))) return 0;
      const late = Date.now() - Number(at) - Math.min(...seen.map((x) => x[1]));
      return late > 0 && late < 10_000 ? late : 0;
    },
  };
}

/** 定時量、定時廣播；回傳停止的函式。onSample 給自己看（導演也想知道自己的網路） */
export function startNetReport(net, { heavy = false, onSample } = {}) {
  const probe = createNetProbe(net, { heavy });
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const s = await probe.sample();
      onSample?.(s);
      if (s) net.send({ t: 'net', ...s, at: Date.now() });
    } catch { /* 量不到就等下一次，不能影響錄影和通話 */ } finally { busy = false; }
  };
  const timer = setInterval(tick, NET_INTERVAL_MS);
  tick();
  return () => clearInterval(timer);
}
