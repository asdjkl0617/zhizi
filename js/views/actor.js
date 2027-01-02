// 智子：演員端（SkyTalk 風格的視訊通話 + 本機錄影 + 劇中訊息）
//
// 原則：螢幕不入鏡，只求演員好用。通話畫面上沒有任何說明文字或系統字樣，
// 只有對方的臉、自己的小畫面；點一下螢幕才會出現控制列。
// 錄影中：整個螢幕外圍一圈紅框，加上左上角的紅點，一眼就知道在錄。
//
// Phase 3a：
// - 平常看得到導演、組員的小畫面，也聽得到他們
// - 錄影時只專注在對方：其他人的畫面和聲音全部暫停（也省頻寬）
// - 劇中訊息在智子裡面傳，頁面不會離開，相機和錄影不會停
// - 萬一還是切到別的 App：回來時自動重新開相機，錄影不中斷（中間停格）；
//   如果連聲音都被系統斷掉，就自動分成下一段檔案

import { ROLE, STORE, CAPTURE, STATUS_INTERVAL_MS, streamIdOf } from '../config.js';
import { acceptDirectorCommand } from '../links.js';
import { createNet } from '../net.js';
import { openCamera, openVideo, cameraCaps, listDevices, describeMediaError, trackInfo, stopStream, keepScreenOn, audioConstraints, unlockAudio, beep } from '../media.js';
import { loadSettings, saveSettings, sanitizeSettings, needsNewCapture, recorderOptions, mbPerMinute } from '../settings.js';
import { Recorder, takeFileBase } from '../recorder.js';
import { storedSummary, markInterrupted, askPersist } from '../store.js';
import { ChatBook } from '../chat.js';
import { createRoster, iconChat } from '../meet.js';
import { createTakesPanel, saveTake, memoryChunks } from './takes.js';
import { createActorChat } from './chatview.js';
import { createCueOverlay } from './cue.js';
import { startNetReport } from '../netstat.js';
import { createMsgMarks } from '../msglog.js';
import { loadLight, saveLight, sanitizeLight, lightHex, LIGHT_LEVELS, LIGHT_COLORS } from '../light.js';
import { el, mount, toast, storage, initial, isPhone, cleanText, cleanNumber, randomId, watchShape } from '../util.js';

export function renderActor(app, params, role) {
  document.body.dataset.theme = 'skytalk';
  // 分頁標題也帶自己的名字：同一台開了兩個分頁時分得出來
  document.title = `SkyTalk｜${role === ROLE.A ? params.nameA : params.nameB}`;
  const me = role === ROLE.A ? params.nameA : params.nameB;
  const partner = role === ROLE.A ? params.nameB : params.nameA;
  // 錄影設定：導演推送過的會存在這台裝置，重新整理後沿用
  const ctx = { app, params, role, me, partner, stream: null, cleanup: [], settings: loadSettings(params.room, role) };
  showGate(ctx);
  // 離開這一頁：連線收掉，登入畫面開著的相機也要關
  return () => { runCleanup(ctx); stopStream(ctx.stream); };
}

function runCleanup(ctx) {
  ctx.cleanup.forEach((fn) => { try { fn(); } catch { /* 忽略 */ } });
  ctx.cleanup = [];
}

// ───────────────────────── 加入前：確認鏡頭 ─────────────────────────

async function showGate(ctx) {
  const preview = el('video', { class: 'gate-preview mirror', autoplay: true, playsinline: true, 'aria-label': '你的畫面' });
  preview.muted = true;
  const camSelect = el('select', { 'aria-label': '相機' });
  const micSelect = el('select', { 'aria-label': '麥克風' });
  const errorBox = el('p', { class: 'gate-error', role: 'alert', hidden: true });
  const retry = el('button', { type: 'button', class: 'btn ghost', hidden: true }, '再試一次');
  const join = el('button', { type: 'button', class: 'btn star wide' }, '加入通話');
  join.disabled = true;

  const gateFrame = el('div', { class: 'gate-frame', dataset: { device: isPhone() ? 'phone' : 'computer' } }, preview, el('span', { class: 'self-name' }, ctx.me));
  watchShape(preview, gateFrame, 'shape');
  // 不用加入通話也能存素材：網頁萬一重開過，從這裡就拿得到
  const takesPanel = createTakesPanel();
  const files = el('button', { type: 'button', class: 'btn ghost wide' }, '素材');
  // 先把上次沒收尾的鏡頭改標成「中斷」，不然會一直顯示錄影中、不能存
  files.addEventListener('click', async () => { await markInterrupted().catch(() => {}); takesPanel.open(); });
  mount(ctx.app, el('div', { class: 'gate' },
    el('div', { class: 'gate-who' },
      el('span', { class: 'avatar' }, initial(ctx.partner)),
      el('strong', {}, ctx.partner),
    ),
    gateFrame,
    el('div', { class: 'gate-devices' }, camSelect, micSelect),
    errorBox,
    retry,
    join,
    files,
    el('a', { class: 'switch-id', href: '#/who' }, '換身分'),
    takesPanel.root,
  ));

  const remembered = storage.get(STORE.devices, {});
  const open = async (videoDeviceId, audioDeviceId) => {
    errorBox.hidden = true;
    retry.hidden = true;
    join.disabled = true;
    stopStream(ctx.stream);
    try {
      ctx.stream = await openCamera({ videoDeviceId, audioDeviceId, settings: ctx.settings });
      ctx.devices = { videoDeviceId, audioDeviceId };
      preview.srcObject = ctx.stream;
      preview.play().catch(() => {});
      await fillDevices(camSelect, micSelect, ctx.stream);
      join.disabled = false;
    } catch (err) {
      // 記住的裝置可能已經拔掉了，先改用預設裝置再試一次
      if (err?.name === 'OverconstrainedError' && (videoDeviceId || audioDeviceId)) return open();
      errorBox.textContent = describeMediaError(err);
      errorBox.hidden = false;
      retry.hidden = false;
    }
  };

  camSelect.addEventListener('change', () => {
    storage.set(STORE.devices, { ...storage.get(STORE.devices, {}), cam: camSelect.value });
    open(camSelect.value, micSelect.value || undefined);
  });
  micSelect.addEventListener('change', () => {
    storage.set(STORE.devices, { ...storage.get(STORE.devices, {}), mic: micSelect.value });
    open(camSelect.value || undefined, micSelect.value);
  });
  retry.addEventListener('click', () => open());
  join.addEventListener('click', () => {
    // 在使用者點擊的當下先「解鎖」聲音播放（iPhone 需要），同步標記的嗶聲也靠這一下
    unlockAudio();
    const remote = el('video', { class: 'call-remote', autoplay: true, playsinline: true });
    remote.muted = false;
    remote.play().catch(() => {});
    showCall(ctx, remote);
  });

  await open(remembered.cam, remembered.mic);
}

async function fillDevices(camSelect, micSelect, stream) {
  const { cameras, mics } = await listDevices();
  const current = stream.getVideoTracks()[0]?.getSettings?.().deviceId;
  const currentMic = stream.getAudioTracks()[0]?.getSettings?.().deviceId;
  camSelect.replaceChildren(...cameras.map((d, i) => el('option', { value: d.deviceId, selected: d.deviceId === current }, d.label || `相機 ${i + 1}`)));
  micSelect.replaceChildren(...mics.map((d, i) => el('option', { value: d.deviceId, selected: d.deviceId === currentMic }, d.label || `麥克風 ${i + 1}`)));
  camSelect.hidden = cameras.length < 2;
  micSelect.hidden = mics.length < 2;
}

// ───────────────────────── 通話中 ─────────────────────────

function showCall(ctx, remote) {
  const { params, role } = ctx;
  const myId = streamIdOf(params.room, role);
  const partnerRole = role === ROLE.A ? ROLE.B : ROLE.A;
  const partnerId = streamIdOf(params.room, partnerRole);

  const self = el('video', { class: 'call-self-video mirror', autoplay: true, playsinline: true, 'aria-label': '你的畫面' });
  self.muted = true;
  // 自己的小畫面，角落標上自己的名字（演員和設定裝置的人一眼就知道這台是誰）
  const selfBox = el('div', { class: 'call-self' }, self, el('span', { class: 'self-name' }, ctx.me));
  self.srcObject = ctx.stream;
  self.play().catch(() => {});

  const waiting = el('div', { class: 'call-waiting' },
    el('span', { class: 'avatar big' }, initial(ctx.partner)),
    el('strong', {}, ctx.partner),
    el('span', { class: 'dots', 'aria-label': '等待對方' }, el('i'), el('i'), el('i')),
  );
  const banner = el('div', { class: 'call-banner', role: 'status', hidden: true });
  const soundTap = el('button', { type: 'button', class: 'call-soundtap', hidden: true }, '點一下開啟聲音');
  const camLost = el('button', { type: 'button', class: 'call-soundtap', hidden: true }, '相機中斷了，點一下重新開啟');
  // 錄影標示：外圍紅框 + 左上紅點（純圖形，沒有文字）
  const recMark = el('div', { class: 'rec-mark', role: 'img', 'aria-label': '錄影中' }, el('span', { class: 'rec-dot' }));
  // 同步標記：整個畫面閃白（照亮演員的臉，給 GoPro 對時）
  const flash = el('div', { class: 'sync-flash', 'aria-hidden': 'true' });
  // 導演的無聲口令：3、2、1、ACTION 和 CUT
  // 開著聊天室時，數字也寫在輸入框上方：眼睛看著聊天室也看得到
  const cue = createCueOverlay({ onWord: (text) => { if (text) chat.root.dataset.cue = text; else delete chat.root.dataset.cue; } });
  // 導演、組員的小畫面（錄影時隱藏）
  const strip = el('div', { class: 'call-strip', 'aria-label': '導演和組員' });

  // 控制列（點螢幕才出現）
  const micBtn = el('button', { type: 'button', class: 'ctl', 'aria-pressed': 'false', 'aria-label': '麥克風' }, iconMic());
  const flipBtn = el('button', { type: 'button', class: 'ctl', 'aria-label': '換鏡頭' }, iconFlip());
  const chatBtn = el('button', { type: 'button', class: 'ctl', 'aria-label': '訊息' }, iconChat(), el('span', { class: 'ctl-badge', hidden: true }));
  const lightBtn = el('button', { type: 'button', class: 'ctl', 'aria-expanded': 'false', 'aria-label': '補光' }, iconLight());
  const recBtn = el('button', { type: 'button', class: 'ctl rec', 'aria-pressed': 'false', 'aria-label': '自己錄影' }, iconRec());
  const takesBtn = el('button', { type: 'button', class: 'ctl', 'aria-label': '素材' }, iconFolder());
  const endBtn = el('button', { type: 'button', class: 'ctl end', 'aria-label': '掛斷' }, iconEnd());
  const controls = el('div', { class: 'call-controls' }, micBtn, isPhone() ? flipBtn : null, chatBtn, lightBtn, recBtn, takesBtn, endBtn);

  const takesPanel = createTakesPanel({ perMinute: () => mbPerMinute(ctx.settings) });
  ctx.takesPanel = takesPanel;

  // ── 連線 ──
  const net = createNet(params, `actor:${role}`);
  if (net.mockNames) net.mockNames[partnerId] = ctx.partner;
  ctx.net = net;
  // 自動去看房間裡的其他人（導演、組員）；對方演員另外指定
  net.autoWatch({ prefix: `${params.room}_`, exclude: [myId], opts: { audio: true, video: true } });

  // ── 訊息 ──
  const book = new ChatBook({ room: params.room, myRole: role, net });
  const chat = createActorChat(book, {
    partner: ctx.partner,
    names: { a: params.nameA, b: params.nameB },
    onOpenChange: (open) => {
      root.classList.toggle('chatting', open);
      if (open) { unread = 0; root.classList.remove('show-controls'); openLight(false); }
      updateBadge();
    },
  });

  // 補光面板：演員自己也能調，跟導演的「錄影設定」是同一個設定，誰最後按就用誰的
  const lightSeg = (key, options, label) => el('div', { class: 'light-seg', role: 'radiogroup', 'aria-label': label },
    options.map(([v, text]) => {
      const b = el('button', { type: 'button', role: 'radio', dataset: { key, v: String(v) } }, text);
      b.addEventListener('click', () => setLight({ ...light, [key]: v }));
      return b;
    }));
  const lightNote = el('p', { hidden: true }, '翻回前鏡頭才會亮');
  const lightPop = el('div', { class: 'light-pop', hidden: true }, lightSeg('l', LIGHT_LEVELS, '補光強度'), lightSeg('c', LIGHT_COLORS, '補光顏色'), lightNote);

  const root = el('div', { class: 'call', dataset: { partner: 'waiting', rec: 'off', device: isPhone() ? 'phone' : 'computer' } },
    remote, waiting, strip, selfBox, recMark, banner, soundTap, camLost, chat.root, controls, lightPop, takesPanel.root, cue.root, flash);
  // 電腦上照實際的方向顯示：對方是直的就直的，自己是橫的就橫的（樣式只在電腦生效）
  watchShape(remote, root, 'remote');
  watchShape(self, root, 'self');
  mount(ctx.app, root);

  // ── 手機鍵盤跳出來時：通話畫面貼齊「鍵盤上方看得到的範圍」 ──
  // iPhone 的 Safari 打字時會把整頁往上捲，原本固定在全螢幕的通話畫面跟著被推上去，
  // 自己的小畫面跑到螢幕外面。這裡改成跟著可見範圍走：上緣對齊、高度剛好到鍵盤上方。
  const vv = window.visualViewport;
  const fitViewport = () => {
    if (!vv || Math.abs((vv.scale || 1) - 1) > 0.01) return; // 使用者放大畫面時不動
    if (!(vv.height > 120)) return; // 數值不合理（例如頁面還沒排好）就不動，維持全螢幕
    root.style.top = `${Math.round(vv.offsetTop)}px`;
    root.style.bottom = 'auto';
    root.style.height = `${Math.round(vv.height)}px`;
    root.style.setProperty('--call-h', `${Math.round(vv.height)}px`);
  };
  vv?.addEventListener('resize', fitViewport);
  vv?.addEventListener('scroll', fitViewport);
  ctx.cleanup.push(() => { vv?.removeEventListener('resize', fitViewport); vv?.removeEventListener('scroll', fitViewport); });
  fitViewport();

  const roster = createRoster({ net, room: params.room, container: strip });
  roster.setAudio(true); // 演員平常聽得到導演和組員

  // ── 點螢幕顯示控制列，3 秒後自動收起 ──
  let hideTimer = null;
  const showControls = () => {
    root.classList.add('show-controls');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (lightPop.hidden) root.classList.remove('show-controls'); }, 3000);
  };
  root.addEventListener('click', (e) => {
    if (e.target.closest('button') || e.target.closest('.light-pop') || e.target.closest('.takes-panel') || e.target.closest('.float-chat')) return;
    if (chat.isOpen) return; // 打字時點畫面不叫出控制列
    if (!lightPop.hidden) { openLight(false); return; } // 點旁邊收起補光
    showControls();
  });

  // ── 訊息：新訊息會自己浮出來；未讀數顯示在控制列的對話圖示 ──
  let unread = 0;
  function updateBadge() {
    if (chat.isOpen) unread = 0;
    const badge = chatBtn.querySelector('.ctl-badge');
    badge.hidden = unread === 0;
    badge.textContent = unread > 9 ? '9+' : String(unread);
  }
  book.addEventListener('message', (e) => {
    if (e.detail.mine || chat.isOpen) return;
    unread += 1;
    updateBadge();
  });
  chatBtn.addEventListener('click', () => chat.open());

  // ── 訊息時間表：訊息出現在這台畫面上時，記下是這一鏡的第幾秒（後製重做聊天室用）──
  const marks = createMsgMarks(params.room, role, net);
  book.addEventListener('message', (e) => {
    const { msg, mine } = e.detail;
    const meta = currentMeta;
    if (!meta?.mediaStart) return; // 沒在錄
    if (!mine && msg.ts < meta.startedAt - 3000) return; // 斷線後補來的舊訊息，不屬於這一鏡
    const now = Date.now();
    const take = recorder.take;
    marks.add({
      m: msg.id, from: msg.from, text: msg.text, ts: msg.ts, id: meta.id, sc: meta.scene, tn: meta.takeNo,
      ms: now - meta.mediaStart, part: take?.part || 1, pms: take ? now - take.startedAt : 0, f: take ? `${take.name}.${take.ext}` : '',
    });
  });
  net.addEventListener('hello', (e) => { if (e.detail.label === 'director') marks.resendTo(e.detail.uuid); });

  // ── 螢幕補光：對方的畫面縮小，四周變亮，照亮演員的臉 ──
  let light = loadLight(params.room, role);
  function applyLight() {
    const level = isPhone() && facing === 'environment' ? 0 : light.l; // 拍外面時不補光
    root.dataset.light = String(level);
    root.style.setProperty('--fill', lightHex(light.c));
    // 瀏覽器自己的上下列會跟著網頁底色走，一起變亮
    document.body.style.background = level ? lightHex(light.c) : '';
    for (const b of lightPop.querySelectorAll('button')) {
      b.setAttribute('aria-checked', String(b.dataset.v === String(light[b.dataset.key])));
      b.disabled = b.dataset.key === 'c' && light.l === 0;
    }
    lightNote.hidden = !(light.l && !level);
  }
  function setLight(next) {
    light = sanitizeLight(next, light);
    saveLight(params.room, role, light);
    applyLight();
    sendStatus();
  }
  function openLight(open) {
    lightPop.hidden = !open;
    lightBtn.setAttribute('aria-expanded', String(open));
    if (open || root.classList.contains('show-controls')) showControls();
  }
  lightBtn.addEventListener('click', () => openLight(lightPop.hidden));
  ctx.cleanup.push(() => { document.body.style.background = ''; });

  // ── 防止螢幕關掉 ──
  const wake = keepScreenOn();
  ctx.cleanup.push(() => wake.release());

  // ── 素材：上次當掉的鏡頭標成中斷；請瀏覽器保留素材 ──
  let takeCount = 0;
  let storedMB = 0; // 這台在智子裡存了多少（MB）
  const refreshStorageInfo = async () => {
    const sum = await storedSummary();
    takeCount = sum.count;
    storedMB = Math.round(sum.bytes / 1024 / 1024);
  };
  markInterrupted()
    .then((n) => { if (n) toast(`上次有 ${n} 顆鏡頭沒有正常結束，已存下的部分在「素材」裡`, { ms: 6000 }); })
    .catch(() => {})
    .finally(refreshStorageInfo);
  askPersist();

  // ── 錄影器 ──
  const recorder = new Recorder();
  // 模擬模式下開放給自動測試使用（正式連線不會有）
  if (params.mock) window.__zhiziActor = { net, recorder, book, roster, recover: () => recover() };
  let recError = '';
  let lastScene = '';
  let localCount = 0;
  let currentMeta = null; // 目前這一鏡（分段時沿用）
  let pendingSettings = null; // 錄影中收到、等停錄才套用的設定
  let splitting = false; // 正在分段（這一段停、下一段開）
  let resumePending = false; // 相機被系統收走，這一鏡等回到智子後再接著錄
  let swapping = 0; // 正在換相機的次數（排隊中）

  /** 套用導演推送的錄影設定（需要時重開相機或麥克風，通話不中斷） */
  async function applySettings(next) {
    const prev = ctx.settings;
    ctx.settings = next;
    saveSettings(params.room, role, next);
    const need = needsNewCapture(prev, next);
    if (need.video) await swapVideo({ facingMode: isPhone() ? facing : null });
    if (need.audio) await swapAudio();
    sendStatus();
  }

  /** 同步標記：閃白 0.16 秒，同時嗶一聲 */
  function syncMark() {
    beep();
    flash.classList.remove('on');
    void flash.offsetWidth; // 重新觸發動畫
    flash.classList.add('on');
    setTimeout(() => flash.classList.remove('on'), 400);
  }

  recorder.addEventListener('state', (e) => {
    // 分段中（這一段停、下一段馬上開）還算在錄：紅框不閃、不恢復看其他人、不套用新設定
    const on = e.detail.state === 'recording' || e.detail.state === 'stopping' || splitting || resumePending;
    root.dataset.rec = on ? 'on' : 'off';
    recBtn.setAttribute('aria-pressed', String(on));
    setFocus(on);
    sendStatus();
    // 錄影中收到的設定，整鏡停錄後才套用
    if (e.detail.state === 'idle' && !splitting && !resumePending) applyPending();
  });
  function applyPending() {
    if (!pendingSettings) return;
    const next = pendingSettings;
    pendingSettings = null;
    applySettings(next);
  }
  // 錄影器自己停了（編碼器出錯之類）：這一段先存起來，馬上接下一段，同一鏡檔名加 _2
  let unexpectedTimes = [];
  recorder.addEventListener('unexpected', () => {
    if (swapping) return; // 換鏡頭途中舊相機被系統收走，錄影器停下是正常的，換好後會自己接下一段
    // 30 秒內自己停超過 3 次：這台撐不住，不要一直重來，交給導演判斷（多半要把解析度或位元率調低）
    unexpectedTimes = [...unexpectedTimes.filter((t) => Date.now() - t < 30_000), Date.now()];
    if (unexpectedTimes.length > 3) {
      recError = '錄影器一直停下來，請導演把這台的解析度或位元率調低';
      toast(recError, { tone: 'error', ms: 8000 });
      recorder.stop().then(sendStatus);
      return;
    }
    toast('錄影器重新開始了，這一鏡會分成兩個檔案', { tone: 'error', ms: 6000 });
    splitRecording();
  });
  // 錄影的聲音被系統結束：換新麥克風，接下一段
  recorder.addEventListener('audiolost', () => { if (!swapping) swapAudio(); });
  recorder.addEventListener('error', (e) => {
    recError = e.detail.message;
    toast(recError, { tone: 'error', ms: 6000 });
    sendStatus();
  });
  recorder.addEventListener('saved', async (e) => {
    const { take, memory, final, kind } = e.detail;
    if (memory?.length) memoryChunks.set(take.id, memory);
    // 整鏡真的停了才算 saved；換鏡頭、分段、等著接下一段時存好的是 part（導演那邊不會以為停錄了）
    const ended = final && !splitting && !resumePending && !currentMeta;
    net.send({
      t: 'rec', role, s: ended ? 'saved' : 'part', id: take.ref || take.id, bytes: take.bytes, dur: take.stoppedAt - take.startedAt, name: `${take.name}.${take.ext}`,
      // 這一段實際錄出的規格，導演的場記上看得到；聲音檔沒有影像規格
      spec: kind === 'audio' ? null : { w: take.width, h: take.height, fps: take.fps, mbps: take.mbps, frames: take.frames, dropped: take.dropped, filled: take.filled, cam: take.camera, mode: take.mode },
    });
    if (ended) marks.resendTake(take.ref || take.id); // 錄影中導演剛好斷線的話，這裡補齊
    await refreshStorageInfo();
    sendStatus();
    if (takesPanel.isOpen) takesPanel.refresh();
    // 電腦（房間的 Mac）停錄後自動下載；手機要到「素材」手動存，避免跳出分享選單打斷表演
    if (!isPhone()) {
      saveTake(take, { preferShare: false }).catch((err) => toast(`自動下載失敗，請到「素材」手動下載：${err.message}`, { tone: 'error', ms: 6000 }));
    }
  });

  // ── 錄影專注：只留對方，其他人的畫面和聲音暫停 ──
  let focused = false;
  function setFocus(on) {
    if (on === focused) return;
    focused = on;
    root.classList.toggle('focus', on);
    for (const sid of roster.peerIds()) {
      if (on) net.pause(sid);
      else net.resume(sid);
    }
  }
  // 錄影中才加入的人，也馬上暫停
  net.addEventListener('discovered', (e) => {
    if (focused && e.detail.streamID !== partnerId) setTimeout(() => net.pause(e.detail.streamID), 0);
  });

  async function startRecording(meta) {
    if (recorder.state === 'recording' && recorder.take?.ref === meta.id) return; // 重送的指令
    if (swapping) await swapQueue; // 相機正在重開（換鏡頭、套用設定）：等它好了再錄，不要直接失敗
    if (recorder.state === 'recording' && recorder.take?.ref === meta.id) return; // 等的時候，重送的指令已經開錄了
    if (recorder.state === 'recording') await recorder.stop();
    if (recorder.state !== 'idle') return;
    recError = '';
    resumePending = false;
    currentMeta = { ...meta, part: 1, startedAt: Date.now(), base: takeFileBase({ scene: meta.scene, takeNo: meta.takeNo, name: ctx.me }) };
    try {
      await recorder.start(ctx.stream, {
        id: meta.id,
        ref: meta.id,
        part: 1,
        scene: meta.scene,
        takeNo: meta.takeNo,
        role,
        name: takeFileBase({ scene: meta.scene, takeNo: meta.takeNo, name: ctx.me }),
        baseName: takeFileBase({ scene: meta.scene, takeNo: meta.takeNo, name: ctx.me }),
      }, recorderOptions(ctx.settings));
      if (currentMeta?.id === meta.id) currentMeta.mediaStart = recorder.take?.startedAt || Date.now();
    } catch (err) {
      recError = `沒辦法開始錄影：${err.message}`;
      toast(recError, { tone: 'error', ms: 6000 });
      sendStatus();
    }
  }

  /** 聲音被系統中斷時：結束這一段，馬上用新的麥克風開下一段（同一鏡，檔名加 _2、_3） */
  async function splitRecording() {
    if (splitting || recorder.state !== 'recording' || !currentMeta) return;
    splitting = true;
    try { await doSplit(); } finally { splitting = false; }
  }
  async function doSplit() {
    const meta = currentMeta;
    // 錄影器裡換鏡頭時也會往下編段數，接著它的段數編
    meta.part = Math.max(meta.part, recorder.session?.partNo || 0);
    await recorder.stop();
    // 相機被系統收走了（例如切到別的 App）：這一段先存好，等回到智子、相機重開後再接下一段
    if (ctx.stream?.getVideoTracks()[0]?.readyState !== 'live') {
      resumePending = true;
      sendStatus();
      return;
    }
    await startNextPart(meta);
  }

  /** 同一鏡接下一段（檔名加 _2、_3） */
  async function startNextPart(meta) {
    meta.part += 1;
    try {
      await recorder.start(ctx.stream, {
        id: `${meta.id}p${meta.part}`,
        ref: meta.id,
        part: meta.part,
        scene: meta.scene,
        takeNo: meta.takeNo,
        role,
        name: `${meta.base}_${meta.part}`,
        baseName: meta.base,
      }, recorderOptions(ctx.settings));
      resumePending = false;
    } catch (err) {
      recError = `分段後沒辦法繼續錄影：${err.message}`;
      sendStatus();
    }
  }

  async function stopRecording(id) {
    // 相機被收走、正在等回到智子再接著錄的這一鏡：直接結束，不再接
    if (recorder.state !== 'recording') {
      if (resumePending && currentMeta && (!id || currentMeta.id === id)) {
        resumePending = false;
        currentMeta = null;
        root.dataset.rec = 'off';
        setFocus(false);
        sendStatus();
        applyPending();
      }
      return;
    }
    if (id && recorder.take?.ref !== id) return; // 不是這一鏡，不要亂停
    currentMeta = null;
    resumePending = false;
    await recorder.stop();
  }

  // ── 連線事件 ──
  let viewers = [];
  net.addEventListener('status', (e) => {
    const s = e.detail.state;
    if (s === 'online') { if (!duplicate) banner.hidden = true; return; }
    banner.textContent = s === 'offline' ? '網路斷了，請確認訊號' : '連線不穩，正在重新連線';
    banner.hidden = s === 'connecting';
  });
  net.addEventListener('remote', (e) => {
    if (e.detail.streamID !== partnerId) return;
    if (remote.srcObject !== e.detail.stream) remote.srcObject = e.detail.stream;
    remote.play().then(() => { soundTap.hidden = true; }).catch(() => {
      // 聲音被擋：先靜音播畫面，再請演員點一下
      remote.muted = true;
      remote.play().catch(() => {});
      soundTap.hidden = false;
    });
  });
  net.addEventListener('remoteState', (e) => {
    if (e.detail.streamID === partnerId) root.dataset.partner = e.detail.state;
  });
  net.addEventListener('viewers', (e) => { viewers = e.detail.list; sendStatus(); });
  let duplicate = false;
  net.addEventListener('conflict', (e) => {
    duplicate = e.detail.active;
    if (duplicate) {
      banner.textContent = `另一台裝置或分頁也選了「${ctx.me}」，請把其中一個關掉`;
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
    sendStatus();
  });

  const seenNonces = new Set();
  let cutStopTimer = null;
  let cutStop = { id: '', at: 0 }; // 喊 CUT 之後，這一鏡預定停錄的時間
  ctx.cleanup.push(() => clearTimeout(cutStopTimer));
  net.addEventListener('data', async (e) => {
    const d = e.detail.data;
    if (!d || d.t !== 'cmd') return;
    // 只接受導演的指令：金鑰要對、時間要在兩分鐘內、同一個指令編號只處理一次（防重播）
    if (!(await acceptDirectorCommand(d, params, seenNonces))) return;
    const reply = (extra) => net.send({ t: 'rec', role, ...extra }, e.detail.uuid);
    switch (d.c) {
      case 'ping':
        net.send({ t: 'pong', role, at: d.at }, e.detail.uuid);
        break;
      case 'rec.start': {
        const take = sanitizeTake(d.take);
        if (!take) return;
        lastScene = take.scene;
        await startRecording(take);
        // 重送的指令剛好遇到錄影器還在啟動：回「啟動中」，不要讓導演以為失敗
        reply({ s: recorder.state === 'recording' ? 'recording' : recorder.state === 'starting' ? 'starting' : 'failed', id: take.id, err: recError });
        break;
      }
      case 'rec.stop': {
        const id = typeof d.id === 'string' ? d.id : '';
        // 剛喊過 CUT：停錄指令走得比 CUT 快一點時，也要等到該多錄的秒數錄滿
        const wait = id && cutStop.id === id ? cutStop.at - Date.now() : 0;
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        await stopRecording(id);
        reply({ s: recorder.state === 'idle' ? 'stopped' : recorder.state, id });
        break;
      }
      case 'chat.clear':
        book.clear(Date.now());
        break;
      case 'cue.action':
        cue.countdown();
        break;
      case 'cue.cut': {
        cue.cut();
        // 導演說「幾秒後停」：這台自己倒數停錄（導演的 iPad 鎖螢幕、計時被系統暫停也不受影響）。
        // 導演之後送的 rec.stop 是再確認一次；已經停了就不會重複。
        const id = typeof d.id === 'string' ? d.id : '';
        const stopIn = Number(d.stopIn);
        if (id && Number.isFinite(stopIn) && stopIn >= 0 && stopIn <= 10_000 && recorder.take?.ref === id) {
          clearTimeout(cutStopTimer);
          cutStop = { id, at: Date.now() + stopIn };
          cutStopTimer = setTimeout(() => stopRecording(id), stopIn);
        }
        break;
      }
      case 'sync':
        syncMark();
        reply({ s: 'synced', id: typeof d.id === 'string' ? d.id.slice(0, 24) : '' });
        break;
      case 'light.set':
        setLight(d.v);
        break;
      case 'settings.set': {
        const next = sanitizeSettings(d.s);
        if (recorder.state !== 'idle' || splitting || resumePending) {
          pendingSettings = next;
          sendStatus();
        } else {
          await applySettings(next);
        }
        break;
      }
      default:
        break;
    }
  });

  soundTap.addEventListener('click', () => {
    remote.muted = false;
    remote.play().then(() => { soundTap.hidden = true; }).catch(() => {});
  });

  /** 相機或麥克風被系統暫停超過 1.5 秒（例如有電話打進來）：檔案還在跑，但畫面停住或沒聲音，要讓導演知道 */
  let pausedAt = 0;
  function pausedText() {
    const v = ctx.stream?.getVideoTracks()[0]?.muted;
    const a = ctx.stream?.getAudioTracks()[0]?.muted;
    // 換鏡頭失敗之類：聲音還在錄，但畫面已經停了
    if (!swapping && ctx.stream?.getVideoTracks()[0]?.readyState !== 'live') return '相機中斷了，現在沒有錄到畫面，請停錄重來';
    if (!v && !a) { pausedAt = 0; return ''; }
    pausedAt = pausedAt || Date.now();
    if (Date.now() - pausedAt < 1500) return '';
    return `${v && a ? '相機和麥克風' : v ? '相機' : '麥克風'}被系統暫停了（可能有來電），這一段${v ? '畫面會停住' : '沒有聲音'}`;
  }

  // ── 狀態廣播（給導演和組員看規格、人數、錄影狀態）──
  function sendStatus() {
    const info = trackInfo(ctx.stream) || {};
    const micOn = ctx.stream?.getAudioTracks()[0]?.enabled !== false;
    net.send({
      t: 'status', role, name: ctx.me,
      w: info.width, h: info.height, fps: info.frameRate,
      cap: cameraCaps(ctx.stream?.getVideoTracks()[0]), // 這顆相機最高能到多少
      mic: micOn,
      viewers: viewers.length,
      crew: viewers.filter((v) => v.named && String(v.label).startsWith('crew:')).length,
      // 誰在看我（給導演確認沒有陌生人），最多 12 筆、每筆最多 24 字。
      // 剛連上的人給 10 秒報名字；超過 10 秒還沒報名字的才算「不明」
      who: viewers
        .filter((v) => v.named || Date.now() - (v.since || 0) > 10000)
        .slice(0, 12)
        .map((v) => (v.named ? cleanText(v.label, 24) : 'unknown')),
      rec: {
        s: recorder.state,
        id: recorder.take?.ref || recorder.take?.id || '',
        el: recorder.take ? Date.now() - (currentMeta?.startedAt || recorder.take.startedAt) : 0,
        n: takeCount,
        used: storedMB,
        // 相機被系統收走、還沒接著錄：讓導演知道這一台目前沒在錄
        err: cleanText(recError || (resumePending ? '相機被系統收走，回到智子會接著錄' : pausedText()), 80),
        bg: document.visibilityState !== 'visible',
        part: recorder.take?.part || 1,
        // 這一鏡實際錄出來的尺寸
        w: recorder.state !== 'idle' ? recorder.take?.width || 0 : 0,
        h: recorder.state !== 'idle' ? recorder.take?.height || 0 : 0,
      },
      cfg: ctx.settings,
      lt: light,
      pend: !!pendingSettings,
      dup: duplicate, // 同一條連結在兩台開著
    });
  }
  ctx.cleanup.push(net.limitSend(1280)); // 通話只送 720p 等級，把電腦和手機的力氣留給錄影
  ctx.cleanup.push(startNetReport(net, { heavy: true })); // 讓導演知道這台的網路狀況
  const statusTimer = setInterval(sendStatus, STATUS_INTERVAL_MS);
  ctx.cleanup.push(() => clearInterval(statusTimer));

  // ── 錄影中關頁面要提醒 ──
  const beforeUnload = (e) => { if (recorder.state !== 'idle') { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);
  ctx.cleanup.push(() => window.removeEventListener('beforeunload', beforeUnload));

  // ── 麥克風 ──
  micBtn.addEventListener('click', () => {
    const track = ctx.stream?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    micBtn.setAttribute('aria-pressed', String(!track.enabled));
    micBtn.classList.toggle('off', !track.enabled);
    sendStatus();
    showControls();
  });

  // ── 自己錄影（導演那邊斷線時的備援）：開始按一次，停止按兩次 ──
  let recArmed = false;
  let recArmTimer = null;
  recBtn.addEventListener('click', async () => {
    showControls();
    if (recorder.state === 'idle') {
      localCount += 1;
      await startRecording({ id: `l${randomId(9)}`, scene: lastScene || 'L', takeNo: localCount });
      return;
    }
    if (!recArmed) {
      recArmed = true;
      recBtn.classList.add('armed');
      recArmTimer = setTimeout(() => { recArmed = false; recBtn.classList.remove('armed'); }, 2500);
      return;
    }
    clearTimeout(recArmTimer);
    recArmed = false;
    recBtn.classList.remove('armed');
    await stopRecording();
  });

  // ── 素材 ──
  takesBtn.addEventListener('click', () => takesPanel.open());

  // ── 換鏡頭（手機）──
  let facing = 'user';
  let flipping = false;
  flipBtn.addEventListener('click', async () => {
    // 錄影中也可以換：錄影不停，換的那一下（通常不到一秒）會停在前一格
    if (flipping) return;
    flipping = true;
    facing = facing === 'user' ? 'environment' : 'user';
    let ok = await swapVideo({ facingMode: facing });
    const got = ctx.stream?.getVideoTracks()[0]?.getSettings?.().facingMode;
    if (ok && got && got !== facing) ok = false; // 瀏覽器給了另一顆
    if (!ok) {
      // 換失敗：iPhone 這時已經把原本那顆關掉了，要重新打開，錄影才接得下去
      const target = facing === 'user' ? '前鏡頭' : '後鏡頭';
      facing = facing === 'user' ? 'environment' : 'user';
      if (got !== facing || ctx.stream?.getVideoTracks()[0]?.readyState !== 'live') await swapVideo({ facingMode: facing });
      toast(`沒有切到${target}，請再按一次換鏡頭`, { tone: 'error', ms: 5000 });
    }
    self.classList.toggle('mirror', facing === 'user');
    applyLight();
    flipping = false;
    showControls();
  });

  applyLight();

  /**
   * 重新開相機並換進通話和錄影（不中斷）。
   * 換鏡頭、相機中斷重開、套用新設定、從背景回來都會呼叫，所以一律排隊，一次只換一次。
   * iPhone 開第二顆鏡頭時，系統會直接結束第一顆；換的過程中舊相機結束是正常的，不能當成「相機中斷」去復原。
   */
  let swapQueue = Promise.resolve();
  function swapVideo(opts) {
    const run = swapQueue.then(async () => {
      swapping += 1;
      try { return await doSwapVideo(opts); } finally { swapping -= 1; }
    });
    swapQueue = run.catch(() => {});
    return run;
  }
  let camRetry = 0;
  let camTimer = null;
  ctx.cleanup.push(() => clearTimeout(camTimer));
  async function doSwapVideo(opts) {
    const oldTrack = ctx.stream?.getVideoTracks()[0];
    try {
      // 照順序放寬規格：先鎖格率，不行再放寬（見 media.js 的 videoAttempts）
      const fresh = await openVideo({ videoDeviceId: ctx.devices?.videoDeviceId, facingMode: opts.facingMode, settings: ctx.settings });
      const newTrack = fresh.getVideoTracks()[0];
      watchTrack(newTrack);
      if (oldTrack && ctx.stream.getTracks().includes(oldTrack)) ctx.stream.removeTrack(oldTrack);
      if (!ctx.stream.getTracks().includes(newTrack)) ctx.stream.addTrack(newTrack);
      self.srcObject = ctx.stream;
      self.play().catch(() => {});
      // 錄影最優先：先接上新鏡頭，再換通話。通話那邊出錯或沒訊號，都不能影響錄影
      if (recorder.state === 'recording') await recorder.setSource(newTrack);
      await swapInCall(oldTrack, newTrack);
      camLost.hidden = true;
      camRetry = 0;
      sendStatus();
      return true;
    } catch (err) {
      if (!camRetry) toast(describeMediaError(err), { tone: 'error', ms: 5000 }); // 自動重試時不要一直跳提示
      camLost.hidden = false;
      // 相機一時被佔住：每 2 秒自己再試，最多約一分鐘，不用等演員點
      if (camRetry < 30) { camRetry += 1; clearTimeout(camTimer); camTimer = setTimeout(recover, 2000); }
      setTimeout(sendStatus, 50); // 馬上讓導演知道
      return false;
    }
  }

  /** 把通話裡的影像或聲音換成新的；失敗或卡住（最多等 3 秒）都不往外丟，錄影照常 */
  async function swapInCall(oldTrack, newTrack) {
    if (!oldTrack) return;
    try {
      await Promise.race([net.replaceTrack(oldTrack, newTrack), new Promise((_, no) => { setTimeout(() => no(new Error('逾時')), 3000); })]);
    } catch (err) {
      console.warn('[智子] 通話沒有換到新的鏡頭或麥克風', err);
    }
    try { oldTrack.stop(); } catch { /* 忽略 */ }
  }

  /** 重新開麥克風並換進通話；錄影的聲音斷了就分段 */
  async function swapAudio() {
    const oldTrack = ctx.stream?.getAudioTracks()[0];
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints(ctx.devices?.audioDeviceId, ctx.settings),
      });
      const newTrack = fresh.getAudioTracks()[0];
      newTrack.enabled = oldTrack ? oldTrack.enabled : true;
      if (oldTrack && ctx.stream.getTracks().includes(oldTrack)) ctx.stream.removeTrack(oldTrack);
      if (!ctx.stream.getTracks().includes(newTrack)) ctx.stream.addTrack(newTrack);
      if (recorder.state === 'recording' && !recorder.audioAlive) await splitRecording();
      await swapInCall(oldTrack, newTrack);
      return true;
    } catch (err) {
      toast(describeMediaError(err), { tone: 'error', ms: 5000 });
      return false;
    }
  }

  // ── 相機被系統中斷（例如切到別的 App）──
  // 錄影不停：畫布會停在最後一格，等回到智子時自動重新開相機
  function watchTrack(track) {
    // 被系統暫停或恢復：馬上告訴導演，不用等下一次定時回報
    for (const type of ['mute', 'unmute']) track?.addEventListener(type, () => { sendStatus(); setTimeout(sendStatus, 1600); });
    track?.addEventListener('ended', () => {
      if (swapping) return; // 正在換相機：舊的那顆本來就會結束
      if (track !== ctx.stream?.getVideoTracks()[0]) return; // 已經被換掉的舊相機
      if (document.visibilityState === 'visible') recover();
    });
  }
  watchTrack(ctx.stream.getVideoTracks()[0]);
  camLost.addEventListener('click', () => swapVideo({ facingMode: isPhone() ? facing : null }));

  let recovering = false;
  async function recover() {
    if (recovering || swapping) return;
    recovering = true;
    try {
      const dead = (t) => !t || t.readyState === 'ended' || t.muted;
      const v = ctx.stream?.getVideoTracks()[0];
      const a = ctx.stream?.getAudioTracks()[0];
      let fixed = false;
      if (dead(v)) fixed = (await swapVideo({ facingMode: isPhone() ? facing : null })) || fixed;
      if (dead(a) || (recorder.state === 'recording' && !recorder.audioAlive)) fixed = (await swapAudio()) || fixed;
      if (fixed) toast('相機和麥克風已重新開啟');
      // 切出去時這一鏡被迫先存好：相機回來了就接著錄下一段
      if (resumePending && currentMeta && recorder.state === 'idle' && ctx.stream?.getVideoTracks()[0]?.readyState === 'live') {
        await startNextPart(currentMeta);
        if (recorder.state === 'recording') toast('已接著錄這一鏡的下一段');
      }
      sendStatus();
    } finally {
      recovering = false;
    }
  }
  // 切回智子：等系統把相機還回來（約 1 秒），還是不行就自己重開
  const onVisibility = () => {
    sendStatus();
    if (document.visibilityState === 'visible') setTimeout(recover, 1200);
  };
  document.addEventListener('visibilitychange', onVisibility);
  ctx.cleanup.push(() => document.removeEventListener('visibilitychange', onVisibility));

  // ── 掛斷（按兩次，避免誤觸）──
  let armed = false;
  let armTimer = null;
  endBtn.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      endBtn.classList.add('armed');
      showControls();
      armTimer = setTimeout(() => { armed = false; endBtn.classList.remove('armed'); }, 2500);
      return;
    }
    clearTimeout(armTimer);
    if (recorder.state !== 'idle') await recorder.stop(); // 錄影中掛斷：先把檔案存好
    runCleanup(ctx);
    showEnded(ctx);
  });

  ctx.cleanup.push(() => { cue.destroy(); chat.destroy(); roster.destroy(); net.close(); stopStream(ctx.stream); });

  // ── 開始連線 ──
  (async () => {
    try {
      await net.start();
      await net.publish(ctx.stream, { streamID: myId, label: `actor:${role}`, maxBitrate: CAPTURE.maxBitrate });
      await net.watch(partnerId, { audio: true, video: true, label: `actor:${role}` });
      sendStatus();
    } catch (err) {
      banner.textContent = `連線失敗：${err.message}`;
      banner.hidden = false;
    }
  })();
}

/** 導演送來的鏡頭資訊，先檢查格式 */
function sanitizeTake(take) {
  if (!take || typeof take !== 'object') return null;
  const id = typeof take.id === 'string' && /^[a-z0-9]{6,24}$/.test(take.id) ? take.id : null;
  if (!id) return null;
  return {
    id,
    scene: cleanText(take.scene, 6) || '0',
    takeNo: cleanNumber(take.takeNo, 0, 999),
  };
}

function showEnded(ctx) {
  const again = el('button', { type: 'button', class: 'btn star wide' }, '重新加入');
  again.addEventListener('click', () => showGate(ctx));
  const takesPanel = createTakesPanel();
  const files = el('button', { type: 'button', class: 'btn ghost wide' }, '素材');
  files.addEventListener('click', () => takesPanel.open());
  mount(ctx.app, el('div', { class: 'gate ended' },
    el('div', { class: 'gate-who' }, el('span', { class: 'avatar' }, initial(ctx.partner)), el('strong', {}, ctx.partner)),
    again,
    files,
    el('a', { class: 'switch-id', href: '#/who' }, '換身分'),
    takesPanel.root,
  ));
}

// ── 圖示（內嵌 SVG，不依賴外部字型）──
function svg(path) {
  const wrap = document.createElement('span');
  wrap.className = 'icon';
  wrap.setAttribute('aria-hidden', 'true');
  wrap.innerHTML = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
  return wrap;
}
function iconMic() { return svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'); }
function iconFlip() { return svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><path d="M9.5 13.5a2.5 2.5 0 0 0 5 0M14.5 13.5l1-1M9.5 13.5l-1 1"/>'); }
function iconEnd() { return svg('<path d="M3 14c5-5 13-5 18 0l-2.5 2.5-3-1.5v-2.5a10 10 0 0 0-5 0V15l-3 1.5z"/>'); }
function iconLight() { return svg('<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/>'); }
function iconRec() { return svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4" fill="currentColor"/>'); }
function iconFolder() { return svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'); }
