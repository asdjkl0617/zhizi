// 智子：演員端（SkyTalk 風格的視訊通話）
//
// 原則：螢幕不入鏡，只求演員好用。畫面上沒有任何說明文字或系統字樣，
// 只有對方的臉、自己的小畫面；點一下螢幕才會出現麥克風、換鏡頭、掛斷。
// Phase 2 會加上明顯的錄影紅點。

import { ROLE, STORE, CAPTURE, STATUS_INTERVAL_MS, streamIdOf } from '../config.js';
import { acceptDirectorCommand } from '../links.js';
import { createNet } from '../net.js';
import { openCamera, listDevices, describeMediaError, trackInfo, stopStream, keepScreenOn } from '../media.js';
import { el, mount, toast, storage, initial, isPhone, cleanText } from '../util.js';

export function renderActor(app, params, role) {
  document.body.dataset.theme = 'skytalk';
  document.title = 'SkyTalk';
  const me = role === ROLE.A ? params.nameA : params.nameB;
  const partner = role === ROLE.A ? params.nameB : params.nameA;
  const ctx = { app, params, role, me, partner, stream: null, cleanup: [] };
  showGate(ctx);
  return () => ctx.cleanup.forEach((fn) => { try { fn(); } catch { /* 忽略 */ } });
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

  mount(ctx.app, el('div', { class: 'gate' },
    el('div', { class: 'gate-who' },
      el('span', { class: 'avatar' }, initial(ctx.partner)),
      el('strong', {}, ctx.partner),
    ),
    el('div', { class: 'gate-frame' }, preview),
    el('div', { class: 'gate-devices' }, camSelect, micSelect),
    errorBox,
    retry,
    join,
  ));

  const remembered = storage.get(STORE.devices, {});
  const open = async (videoDeviceId, audioDeviceId) => {
    errorBox.hidden = true;
    retry.hidden = true;
    join.disabled = true;
    stopStream(ctx.stream);
    try {
      ctx.stream = await openCamera({ videoDeviceId, audioDeviceId });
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
    // 在使用者點擊的當下先「解鎖」聲音播放（iPhone 需要）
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
  const partnerId = streamIdOf(params.room, role === ROLE.A ? ROLE.B : ROLE.A);

  const self = el('video', { class: 'call-self mirror', autoplay: true, playsinline: true, 'aria-label': '你的畫面' });
  self.muted = true;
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

  // 控制列（點螢幕才出現）
  const micBtn = el('button', { type: 'button', class: 'ctl', 'aria-pressed': 'false', 'aria-label': '麥克風' }, iconMic());
  const flipBtn = el('button', { type: 'button', class: 'ctl', 'aria-label': '換鏡頭' }, iconFlip());
  const endBtn = el('button', { type: 'button', class: 'ctl end', 'aria-label': '掛斷' }, iconEnd());
  const controls = el('div', { class: 'call-controls' }, micBtn, isPhone() ? flipBtn : null, endBtn);

  const root = el('div', { class: 'call', dataset: { partner: 'waiting' } },
    remote, waiting, self, banner, soundTap, camLost, controls);
  mount(ctx.app, root);

  // ── 點螢幕顯示控制列，3 秒後自動收起 ──
  let hideTimer = null;
  const showControls = () => {
    root.classList.add('show-controls');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => root.classList.remove('show-controls'), 3000);
  };
  root.addEventListener('click', (e) => { if (!e.target.closest('button')) showControls(); });

  // ── 防止螢幕關掉 ──
  const wake = keepScreenOn();
  ctx.cleanup.push(() => wake.release());

  // ── 連線 ──
  const net = createNet(params, `actor:${role}`);
  if (net.mockNames) net.mockNames[partnerId] = ctx.partner;
  ctx.net = net;
  ctx.cleanup.push(() => { net.close(); stopStream(ctx.stream); });

  let viewers = [];
  net.addEventListener('status', (e) => {
    const s = e.detail.state;
    if (s === 'online') { banner.hidden = true; return; }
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
  const seenNonces = new Set();
  net.addEventListener('data', async (e) => {
    const d = e.detail.data;
    if (!d || d.t !== 'cmd') return;
    // 只接受導演的指令：金鑰要對、時間要在兩分鐘內、同一個指令編號只處理一次（防重播）
    if (!(await acceptDirectorCommand(d, params.keyHash, seenNonces))) return;
    if (d.c === 'ping') net.send({ t: 'pong', role, at: d.at }, e.detail.uuid);
  });

  soundTap.addEventListener('click', () => {
    remote.muted = false;
    remote.play().then(() => { soundTap.hidden = true; }).catch(() => {});
  });

  // ── 狀態廣播（給導演和組員看規格與人數）──
  function sendStatus() {
    const info = trackInfo(ctx.stream) || {};
    const micOn = ctx.stream?.getAudioTracks()[0]?.enabled !== false;
    net.send({
      t: 'status', role, name: ctx.me,
      w: info.width, h: info.height, fps: info.frameRate,
      mic: micOn,
      viewers: viewers.length,
      crew: viewers.filter((v) => String(v.label).startsWith('crew')).length,
      // 誰在看我（給導演確認沒有陌生人），最多 12 筆、每筆最多 24 字
      who: viewers.slice(0, 12).map((v) => cleanText(v.label, 24)),
    });
  }
  const statusTimer = setInterval(sendStatus, STATUS_INTERVAL_MS);
  ctx.cleanup.push(() => clearInterval(statusTimer));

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

  // ── 換鏡頭（手機）──
  let facing = 'user';
  flipBtn.addEventListener('click', async () => {
    facing = facing === 'user' ? 'environment' : 'user';
    await swapVideo({ facingMode: facing });
    self.classList.toggle('mirror', facing === 'user');
    showControls();
  });

  async function swapVideo(opts) {
    const oldTrack = ctx.stream?.getVideoTracks()[0];
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({
        video: { ...opts, width: { ideal: CAPTURE.width }, height: { ideal: CAPTURE.height }, frameRate: { ideal: CAPTURE.frameRate, max: 30 } },
      });
      const newTrack = fresh.getVideoTracks()[0];
      watchTrack(newTrack);
      if (oldTrack) await net.replaceTrack(oldTrack, newTrack);
      // SDK 內部的串流不一定是同一個物件，自己再確認一次本機串流換好了
      if (oldTrack && ctx.stream.getTracks().includes(oldTrack)) ctx.stream.removeTrack(oldTrack);
      if (!ctx.stream.getTracks().includes(newTrack)) ctx.stream.addTrack(newTrack);
      try { oldTrack?.stop(); } catch { /* 忽略 */ }
      self.srcObject = ctx.stream;
      self.play().catch(() => {});
      camLost.hidden = true;
      sendStatus();
    } catch (err) {
      toast(describeMediaError(err), { tone: 'error', ms: 5000 });
    }
  }

  // ── 相機被系統中斷（例如切到別的 App 再回來）──
  function watchTrack(track) {
    track?.addEventListener('ended', () => { camLost.hidden = false; });
  }
  watchTrack(ctx.stream.getVideoTracks()[0]);
  camLost.addEventListener('click', () => swapVideo({ facingMode: facing }));

  // ── 掛斷（按兩次，避免誤觸）──
  let armed = false;
  let armTimer = null;
  endBtn.addEventListener('click', () => {
    if (!armed) {
      armed = true;
      endBtn.classList.add('armed');
      showControls();
      armTimer = setTimeout(() => { armed = false; endBtn.classList.remove('armed'); }, 2500);
      return;
    }
    clearTimeout(armTimer);
    ctx.cleanup.forEach((fn) => { try { fn(); } catch { /* 忽略 */ } });
    ctx.cleanup = [];
    showEnded(ctx);
  });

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

function showEnded(ctx) {
  const again = el('button', { type: 'button', class: 'btn star wide' }, '重新加入');
  again.addEventListener('click', () => showGate(ctx));
  mount(ctx.app, el('div', { class: 'gate ended' },
    el('div', { class: 'gate-who' }, el('span', { class: 'avatar' }, initial(ctx.partner)), el('strong', {}, ctx.partner)),
    again,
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
