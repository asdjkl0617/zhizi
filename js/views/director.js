// 智子：導演室
//
// Phase 1：同時監看兩位演員的畫面與聲音、看連線狀態、看有幾個人在監看、拿邀請連結。
// Phase 2 會在下方的「智子」按下開錄；目前那個點只是待機標記。

import { ROLE, streamIdOf } from '../config.js';
import { buildLinks } from '../links.js';
import { createNet } from '../net.js';
import { el, mount, toast, clock, copyText, cleanText, cleanNumber } from '../util.js';
import { createMonitor, describeStatus } from './monitor.js';

export function renderDirector(app, params) {
  document.body.dataset.theme = 'sophon';
  document.title = `導演室｜${params.name || '智子'}`;

  const idA = streamIdOf(params.room, ROLE.A);
  const idB = streamIdOf(params.room, ROLE.B);
  const monA = createMonitor({ name: params.nameA, shape: 'portrait' });
  const monB = createMonitor({ name: params.nameB, shape: 'landscape' });
  const monitors = { [idA]: monA, [idB]: monB };

  // ── 上方資訊列 ──
  const clockText = el('span', { class: 'tc', 'aria-label': '現在時間' }, clock());
  const netChip = el('span', { class: 'chip', dataset: { tone: 'wait' } }, '連線中');
  const watchers = el('span', { class: 'watchers' }, '');
  const soundButton = el('button', { type: 'button', class: 'btn', 'aria-pressed': 'false' }, '開啟聲音');
  const linksButton = el('button', { type: 'button', class: 'btn ghost' }, '邀請連結');

  const top = el('header', { class: 'dir-top' },
    el('div', { class: 'dir-title' }, el('strong', {}, params.name || '未命名場次'), netChip),
    el('div', { class: 'dir-center' }, el('span', { class: 'slate', 'aria-label': '場次與鏡次（Phase 2 啟用）' }, '待機'), clockText),
    el('div', { class: 'dir-right' }, watchers, soundButton, linksButton),
  );

  // ── 智子（Phase 1 只是待機的點）──
  const sophon = el('div', { class: 'sophon', 'aria-hidden': 'true' }, el('span', { class: 'sophon-core' }));

  const stage = el('section', { class: 'dir-stage' }, monA.root, monB.root);
  const whoList = el('ul', { class: 'who-list' });
  const linksSheet = buildLinksSheet(params, whoList);
  mount(app, el('div', { class: 'director' }, top, stage, el('footer', { class: 'dir-foot' }, sophon), linksSheet));

  // ── 時鐘 ──
  const clockTimer = setInterval(() => { clockText.textContent = clock(); }, 1000);

  // ── 聲音 ──
  let soundOn = false;
  soundButton.addEventListener('click', async () => {
    soundOn = !soundOn;
    const results = await Promise.all([monA.setAudio(soundOn), monB.setAudio(soundOn)]);
    if (soundOn && !results.some(Boolean)) {
      soundOn = false;
      toast('瀏覽器擋住了聲音，請再按一次。', { tone: 'error' });
    }
    soundButton.textContent = soundOn ? '關閉聲音' : '開啟聲音';
    soundButton.setAttribute('aria-pressed', String(soundOn));
  });

  linksButton.addEventListener('click', () => { linksSheet.hidden = !linksSheet.hidden; });

  // ── 連線 ──
  const net = createNet(params, 'director');
  if (net.mockNames) { net.mockNames[idA] = params.nameA; net.mockNames[idB] = params.nameB; }
  const statusOf = {}; // 演員回報的狀態
  const viewersOf = {}; // 每位演員回報的監看人數
  const whoOf = {}; // 每位演員回報「誰在看我」

  net.addEventListener('status', (e) => {
    const map = { connecting: ['連線中', 'wait'], online: ['已連線', 'ok'], reconnecting: ['重新連線中', 'warn'], offline: ['離線', 'bad'] };
    const [text, tone] = map[e.detail.state] || map.connecting;
    netChip.textContent = text;
    netChip.dataset.tone = tone;
  });
  net.addEventListener('remote', (e) => monitors[e.detail.streamID]?.setStream(e.detail.stream));
  net.addEventListener('remoteState', (e) => monitors[e.detail.streamID]?.setState(e.detail.state));
  net.addEventListener('data', (e) => {
    const d = e.detail.data;
    if (!d || typeof d !== 'object') return;
    if (d.t === 'status' && (d.role === ROLE.A || d.role === ROLE.B)) {
      const sid = d.role === ROLE.A ? idA : idB;
      statusOf[sid] = d;
      // 優先用演員算好的組員人數；舊資料沒有的話，用總人數扣掉對方演員和導演
      const safe = sanitizeStatus(d);
      viewersOf[sid] = safe.crew;
      whoOf[sid] = safe.who;
      monitors[sid].setInfo(describeStatus(safe));
      updateWatchers();
    }
  });

  function updateWatchers() {
    // 兩位演員各自回報看他的組員人數，取較大的那個（有人可能只連上其中一位）
    const n = Math.max(0, ...Object.values(viewersOf));
    watchers.textContent = n > 0 ? `${n} 人注視中` : '';
    // 名單：去掉導演和演員，只列組員的名字；不是 crew: 開頭的就標成「不明」
    const names = new Set();
    let unknown = 0;
    for (const list of Object.values(whoOf)) {
      for (const label of list) {
        if (label === 'director' || label.startsWith('actor:')) continue;
        if (label.startsWith('crew:')) names.add(label.slice(5) || '未具名');
        else unknown += 1;
      }
    }
    whoList.replaceChildren(
      ...[...names].map((name) => el('li', {}, name)),
      ...(unknown ? [el('li', { class: 'danger-text' }, `不明的連線 ${unknown} 個`)] : []),
    );
    if (!names.size && !unknown) whoList.append(el('li', { class: 'note' }, '目前沒有組員在看'));
    watchers.dataset.alert = unknown ? '1' : '';
    if (unknown && !alerted) {
      alerted = true;
      toast('有不明的裝置在看畫面。打開「邀請連結」查看，必要時建立新場次。', { tone: 'error', ms: 8000 });
    }
  }
  let alerted = false;

  (async () => {
    try {
      await net.start();
      await net.watch(idA, { audio: true, video: true, label: 'director' });
      await net.watch(idB, { audio: true, video: true, label: 'director' });
    } catch (err) {
      netChip.textContent = '連線失敗';
      netChip.dataset.tone = 'bad';
      toast(`連線失敗：${err.message}。請確認網路後重新整理。`, { tone: 'error', ms: 6000 });
    }
  })();

  // 離開頁面前提醒（Phase 2 錄影中會更重要）
  const beforeUnload = (e) => { e.preventDefault(); e.returnValue = ''; };
  window.addEventListener('beforeunload', beforeUnload);

  return () => {
    clearInterval(clockTimer);
    window.removeEventListener('beforeunload', beforeUnload);
    monA.destroy();
    monB.destroy();
    net.close();
  };
}

/** 導演室裡的邀請連結面板（不用回首頁也能再複製一次） */
function buildLinksSheet(params, whoList) {
  const session = { room: params.room, password: params.password, key: params.key, name: params.name, nameA: params.nameA, nameB: params.nameB };
  // 演員連結需要金鑰雜湊；導演端由金鑰算出
  const sheet = el('aside', { class: 'links-sheet', hidden: true, 'aria-label': '邀請連結' });
  (async () => {
    const { sha256Hex } = await import('../util.js');
    try {
      session.keyHash = (await sha256Hex(params.key)).slice(0, 24);
    } catch (err) {
      sheet.append(el('p', { class: 'note' }, err.message));
      return;
    }
    const links = buildLinks(session);
    const rows = [
      [params.nameA, links[ROLE.A]],
      [params.nameB, links[ROLE.B]],
      ['組員', links[ROLE.CREW]],
    ];
    sheet.append(
      el('h2', {}, '邀請連結'),
      ...rows.map(([who, link]) => {
        const b = el('button', { type: 'button', class: 'btn small' }, '複製');
        b.addEventListener('click', async () => toast((await copyText(link)) ? `已複製「${who}」的連結` : '複製失敗'));
        return el('div', { class: 'sheet-row' }, el('span', {}, who), b);
      }),
      el('h2', { class: 'sheet-sub' }, '正在看的人'),
      whoList,
    );
  })();
  return sheet;
}

/** 演員回報的狀態來自網路，先清理成安全的格式再使用 */
function sanitizeStatus(d) {
  return {
    w: cleanNumber(d.w, 1, 8192),
    h: cleanNumber(d.h, 1, 8192),
    fps: cleanNumber(d.fps, 1, 240),
    mic: d.mic !== false,
    crew: cleanNumber(d.crew, 0, 80),
    who: Array.isArray(d.who) ? d.who.slice(0, 12).map((x) => cleanText(x, 24)) : [],
  };
}
