// 智子：組員監看
//
// Phase 3a：組員也有鏡頭和麥克風（預設關，可以隨時開關），看得到導演和其他組員；
// 開錄時麥克風自動關閉；可以看演員互傳的訊息。

import { ROLE, STORE, streamIdOf } from '../config.js';
import { acceptDirectorCommand } from '../links.js';
import { createNet } from '../net.js';
import { el, mount, toast, storage, cleanText, cleanNumber, randomId } from '../util.js';
import { SelfMedia, PEER_VIDEO, createRoster, createMediaButtons, broadcastPresence, iconSpeaker, iconChat } from '../meet.js';
import { ChatBook } from '../chat.js';
import { createChatViewer } from './chatview.js';
import { sanitizeSettings, ratioOf } from '../settings.js';
import { createMonitor, describeStatus } from './monitor.js';
import { createCueOverlay } from './cue.js';
import { startNetReport, createLateness } from '../netstat.js';
import { keepScreenOn } from '../media.js';

export function renderCrew(app, params) {
  document.body.dataset.theme = 'sophon';
  document.title = `監看｜${params.name || '智子'}`;
  const saved = storage.get(STORE.crewName, '');
  if (!saved) return askName(app, params);
  return startCrew(app, params, saved);
}

/** 第一次進來先問名字，讓導演知道誰在看 */
function askName(app, params) {
  const input = el('input', { id: 'crew-name', type: 'text', maxlength: 10, autocomplete: 'off', placeholder: '例如：收音' });
  const go = el('button', { type: 'button', class: 'btn primary wide' }, '開始監看');
  const submit = () => {
    const name = cleanText(input.value, 10);
    if (!name) { input.focus(); toast('先填一下你的名字或職位', { tone: 'error' }); return; }
    storage.set(STORE.crewName, name);
    cleanup = startCrew(app, params, name);
  };
  go.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  mount(app, el('div', { class: 'crew-gate' },
    el('div', { class: 'mark', 'aria-hidden': 'true' }, el('span', { class: 'mark-dot' })),
    el('h1', {}, params.name || '智子'),
    el('label', { class: 'field', for: 'crew-name' }, el('span', {}, '你的名字或職位'), input),
    go,
  ));
  let cleanup = () => {};
  return () => cleanup();
}

function startCrew(app, params, crewName) {
  const idA = streamIdOf(params.room, ROLE.A);
  const idB = streamIdOf(params.room, ROLE.B);
  const monA = createMonitor({ name: params.nameA, shape: 'portrait', meter: false });
  const monB = createMonitor({ name: params.nameB, shape: 'landscape', meter: false });
  const monitors = { [idA]: monA, [idB]: monB };

  // 手機上：一個大畫面加一個子母畫面，點子母畫面互換
  let main = idB;
  const stage = el('section', { class: 'crew-stage' }, monB.root, monA.root);
  const applyLayout = () => {
    for (const [sid, m] of Object.entries(monitors)) {
      m.root.classList.toggle('is-main', sid === main);
      m.root.classList.toggle('is-pip', sid !== main);
    }
  };
  applyLayout();
  for (const [sid, m] of Object.entries(monitors)) {
    m.root.addEventListener('click', () => {
      if (sid === main) return;
      main = sid;
      applyLayout();
    });
  }

  // 這支裝置在這個拍攝房間的固定編號（重新整理也一樣，別人才不會看到兩個你）
  const idKey = `zhizi.crewId.${params.room}`;
  let crewCode = storage.get(idKey, '');
  if (!/^[a-z0-9]{6}$/.test(crewCode)) { crewCode = randomId(6); storage.set(idKey, crewCode); }
  const myId = `${params.room}_c${crewCode}`;

  // ── 自己的鏡頭、麥克風（預設關）──
  const selfMedia = new SelfMedia({ name: crewName });
  const { mic: micTool, cam: camTool } = createMediaButtons(selfMedia);
  const speakerTool = el('button', { type: 'button', class: 'tool off', 'aria-pressed': 'false', 'aria-label': '喇叭（關）' }, iconSpeaker(false));
  const chatTool = el('button', { type: 'button', class: 'tool neutral', 'aria-label': '演員的訊息' }, iconChat(), el('span', { class: 'tool-badge', hidden: true }));

  const netChip = el('span', { class: 'chip', dataset: { tone: 'wait' } }, '連線中');
  const bar = el('header', { class: 'crew-top' },
    el('strong', {}, params.name || '監看'),
    netChip,
    el('span', { class: 'spacer' }),
    el('a', { class: 'switch-id', href: '#/who' }, '換身分'),
  );
  const people = el('div', { class: 'people', 'aria-label': '導演和組員' });
  const toolbar = el('footer', { class: 'crew-tools' }, micTool, camTool, speakerTool, chatTool);
  const cue = createCueOverlay();
  const root = el('div', { class: 'crew' }, bar, stage, people, toolbar, cue.root);
  const recOf = {};
  mount(app, root);

  const net = createNet(params, `crew:${crewName}`);
  if (net.mockNames) { net.mockNames[idA] = params.nameA; net.mockNames[idB] = params.nameB; }
  net.autoWatch({ prefix: `${params.room}_`, exclude: [myId], opts: { audio: true, video: true } });
  selfMedia.attach(net);
  selfMedia.addEventListener('error', (e) => toast(e.detail.message, { tone: 'error', ms: 5000 }));
  selfMedia.addEventListener('change', () => broadcastPresence(net, selfMedia));
  const roster = createRoster({ net, room: params.room, container: people, self: selfMedia, selfName: crewName });

  // ── 喇叭：組員預設關，現場好幾支手機同時出聲會干擾收音 ──
  let soundOn = false;
  speakerTool.addEventListener('click', async () => {
    soundOn = !soundOn;
    const ok = await Promise.all([monA.setAudio(soundOn), monB.setAudio(soundOn), roster.setAudio(soundOn)]);
    if (soundOn && !ok.some(Boolean)) { soundOn = false; toast('瀏覽器擋住了聲音，請再按一次。', { tone: 'error' }); }
    speakerTool.classList.toggle('off', !soundOn);
    speakerTool.setAttribute('aria-pressed', String(soundOn));
    speakerTool.setAttribute('aria-label', soundOn ? '喇叭（開）' : '喇叭（關）');
    speakerTool.replaceChildren(iconSpeaker(soundOn));
  });

  // ── 演員的訊息 ──
  const book = new ChatBook({ room: params.room, myRole: null, net });
  const viewer = createChatViewer(book, { names: { a: params.nameA, b: params.nameB }, onClose: () => root.classList.remove('panel-open') });
  root.append(viewer.root);
  let unread = 0;
  const badge = chatTool.querySelector('.tool-badge');
  book.addEventListener('message', () => {
    if (viewer.isOpen) return;
    unread += 1;
    badge.hidden = false;
    badge.textContent = unread > 9 ? '9+' : String(unread);
  });
  chatTool.addEventListener('click', () => {
    const open = viewer.toggle();
    root.classList.toggle('panel-open', open);
    if (open) { unread = 0; badge.hidden = true; }
  });
  const stopNetReport = startNetReport(net); // 讓導演知道這支手機的網路狀況
  const presenceTimer = setInterval(() => broadcastPresence(net, selfMedia), 8000);
  net.addEventListener('status', (e) => {
    const map = { connecting: ['連線中', 'wait'], online: ['已連線', 'ok'], reconnecting: ['重新連線中', 'warn'], offline: ['離線', 'bad'] };
    const [text, tone] = map[e.detail.state] || map.connecting;
    netChip.textContent = text;
    netChip.dataset.tone = tone;
  });
  net.addEventListener('remote', (e) => monitors[e.detail.streamID]?.setStream(e.detail.stream));
  net.addEventListener('remoteState', (e) => monitors[e.detail.streamID]?.setState(e.detail.state));
  // 監看時螢幕不能自己關掉，不然會漏看停電、CUT 這些口令
  const wake = keepScreenOn();

  // 導演每 2 秒的回報帶著送出時間，用來算口令有沒有晚到
  const lateness = createLateness();
  net.addEventListener('data', (e) => {
    if (e.detail.data?.t === 'net' && e.detail.streamID === `${params.room}_d`) lateness.note(e.detail.data.at);
  });

  // 導演的無聲口令（Action 倒數、CUT、停電）：要用連結裡的導演金鑰雜湊驗證，別人冒充不了
  const seenNonces = new Set();
  let warnedOldLink = false;
  net.addEventListener('data', async (e) => {
    const d = e.detail.data;
    if (d?.t !== 'cmd' || !['cue.action', 'cue.cut', 'cue.blackout'].includes(d.c)) return;
    if (!params.keyHash) {
      if (!warnedOldLink) { warnedOldLink = true; toast('這是舊的組員連結，收不到導演的 CUT、Action 和停電。請跟導演重新要一次連結。', { tone: 'error', ms: 8000 }); }
      return;
    }
    if (!(await acceptDirectorCommand(d, params.keyHash, seenNonces))) return;
    if (d.c === 'cue.action') cue.countdown();
    else if (d.c === 'cue.blackout') cue.blackout(lateness.of(d.at));
    else cue.cut();
  });
  if (params.mock) window.__zhiziCrew = { net };

  net.addEventListener('data', (e) => {
    const d = e.detail.data;
    if (d?.t !== 'status' || (d.role !== ROLE.A && d.role !== ROLE.B)) return;
    const mon = monitors[d.role === ROLE.A ? idA : idB];
    // 來自網路的數字先清理再顯示
    mon?.setInfo(describeStatus({
      w: cleanNumber(d.w, 1, 8192), h: cleanNumber(d.h, 1, 8192), fps: cleanNumber(d.fps, 1, 240), mic: d.mic !== false,
    }));
    // 導演設定的畫面比例框線
    if (d.cfg && typeof d.cfg === 'object') mon?.setGuide(ratioOf(sanitizeSettings(d.cfg).ar));
    // 錄影中：組員也要知道，現場才會安靜
    const recording = d.rec?.s === 'recording';
    const wasRolling = Object.values(recOf).some(Boolean);
    recOf[d.role] = recording;
    mon?.setRec(recording ? 'on' : 'off', recording ? '錄影中' : '');
    const rolling = Object.values(recOf).some(Boolean);
    root.classList.toggle('rolling', rolling);
    // 開錄的瞬間：組員的麥克風自動關閉
    if (rolling && !wasRolling && selfMedia.micOn) {
      selfMedia.setMic(false);
      toast('開錄了，你的麥克風已自動關閉');
    }
  });

  (async () => {
    try {
      await net.start();
      await net.publish(selfMedia.stream, { streamID: myId, label: `crew:${crewName}`, maxBitrate: PEER_VIDEO.maxBitrate });
      await net.watch(idA, { label: `crew:${crewName}` });
      await net.watch(idB, { label: `crew:${crewName}` });
      broadcastPresence(net, selfMedia);
    } catch (err) {
      netChip.textContent = '連線失敗';
      netChip.dataset.tone = 'bad';
      toast(`連線失敗：${err.message}`, { tone: 'error', ms: 6000 });
    }
  })();

  return () => {
    clearInterval(presenceTimer);
    stopNetReport();
    wake.release();
    cue.destroy();
    roster.destroy();
    selfMedia.stop();
    monA.destroy();
    monB.destroy();
    net.close();
  };
}
