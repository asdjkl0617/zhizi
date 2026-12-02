// 智子：演員端（SkyTalk 風格的視訊通話 + 本機錄影）
//
// 原則：螢幕不入鏡，只求演員好用。通話畫面上沒有任何說明文字或系統字樣，
// 只有對方的臉、自己的小畫面；點一下螢幕才會出現控制列。
// 錄影中：整個螢幕外圍一圈紅框，加上左上角的紅點，一眼就知道在錄。

import { ROLE, STORE, CAPTURE, STATUS_INTERVAL_MS, streamIdOf } from '../config.js';
import { acceptDirectorCommand } from '../links.js';
import { createNet } from '../net.js';
import { openCamera, listDevices, describeMediaError, trackInfo, stopStream, keepScreenOn } from '../media.js';
import { Recorder, takeFileBase } from '../recorder.js';
import { listTakes, markInterrupted, freeSpaceMB, askPersist } from '../store.js';
import { createTakesPanel, saveTake, memoryChunks } from './takes.js';
import { el, mount, toast, storage, initial, isPhone, cleanText, cleanNumber, randomId } from '../util.js';

export function renderActor(app, params, role) {
  document.body.dataset.theme = 'skytalk';
  document.title = 'SkyTalk';
  const me = role === ROLE.A ? params.nameA : params.nameB;
  const partner = role === ROLE.A ? params.nameB : params.nameA;
  const ctx = { app, params, role, me, partner, stream: null, cleanup: [] };
  showGate(ctx);
  return () => runCleanup(ctx);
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
  // 錄影標示：外圍紅框 + 左上紅點（純圖形，沒有文字）
  const recMark = el('div', { class: 'rec-mark', role: 'img', 'aria-label': '錄影中' }, el('span', { class: 'rec-dot' }));

  // 控制列（點螢幕才出現）
  const micBtn = el('button', { type: 'button', class: 'ctl', 'aria-pressed': 'false', 'aria-label': '麥克風' }, iconMic());
  const flipBtn = el('button', { type: 'button', class: 'ctl', 'aria-label': '換鏡頭' }, iconFlip());
  const recBtn = el('button', { type: 'button', class: 'ctl rec', 'aria-pressed': 'false', 'aria-label': '自己錄影' }, iconRec());
  const takesBtn = el('button', { type: 'button', class: 'ctl', 'aria-label': '素材' }, iconFolder());
  const endBtn = el('button', { type: 'button', class: 'ctl end', 'aria-label': '掛斷' }, iconEnd());
  const controls = el('div', { class: 'call-controls' }, micBtn, isPhone() ? flipBtn : null, recBtn, takesBtn, endBtn);

  const takesPanel = createTakesPanel();
  ctx.takesPanel = takesPanel;

  const root = el('div', { class: 'call', dataset: { partner: 'waiting', rec: 'off' } },
    remote, waiting, self, recMark, banner, soundTap, camLost, controls, takesPanel.root);
  mount(ctx.app, root);

  // ── 點螢幕顯示控制列，3 秒後自動收起 ──
  let hideTimer = null;
  const showControls = () => {
    root.classList.add('show-controls');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => root.classList.remove('show-controls'), 3000);
  };
  root.addEventListener('click', (e) => {
    if (e.target.closest('button') || e.target.closest('.takes-panel')) return;
    showControls();
  });

  // ── 防止螢幕關掉 ──
  const wake = keepScreenOn();
  ctx.cleanup.push(() => wake.release());

  // ── 素材：上次當掉的鏡頭標成中斷；請瀏覽器保留素材 ──
  let takeCount = 0;
  let freeMB = null;
  const refreshStorageInfo = async () => {
    try { takeCount = (await listTakes()).length; } catch { takeCount = 0; }
    freeMB = await freeSpaceMB();
  };
  markInterrupted()
    .then((n) => { if (n) toast(`上次有 ${n} 顆鏡頭沒有正常結束，已存下的部分在「素材」裡`, { ms: 6000 }); })
    .catch(() => {})
    .finally(refreshStorageInfo);
  askPersist();

  // ── 連線 ──
  const net = createNet(params, `actor:${role}`);
  if (net.mockNames) net.mockNames[partnerId] = ctx.partner;
  ctx.net = net;

  // ── 錄影器 ──
  const recorder = new Recorder();
  // 模擬模式下開放給自動測試使用（正式連線不會有）
  if (params.mock) window.__zhiziActor = { net, recorder };
  let recError = '';
  let lastScene = '';
  let localCount = 0;

  recorder.addEventListener('state', (e) => {
    const on = e.detail.state === 'recording' || e.detail.state === 'stopping';
    root.dataset.rec = on ? 'on' : 'off';
    recBtn.setAttribute('aria-pressed', String(on));
    sendStatus();
  });
  recorder.addEventListener('error', (e) => {
    recError = e.detail.message;
    toast(recError, { tone: 'error', ms: 6000 });
    sendStatus();
  });
  recorder.addEventListener('saved', async (e) => {
    const { take, memory } = e.detail;
    if (memory?.length) memoryChunks.set(take.id, memory);
    await refreshStorageInfo();
    sendStatus();
    net.send({ t: 'rec', role, s: 'saved', id: take.id, bytes: take.bytes, dur: take.stoppedAt - take.startedAt });
    if (takesPanel.isOpen) takesPanel.refresh();
    // 電腦（房間的 Mac）停錄後自動下載；手機要到「素材」手動存，避免跳出分享選單打斷表演
    if (!isPhone()) {
      saveTake(take, { preferShare: false }).catch((err) => toast(`自動下載失敗，請到「素材」手動下載：${err.message}`, { tone: 'error', ms: 6000 }));
    }
  });

  async function startRecording(meta) {
    if (recorder.state === 'recording' && recorder.take?.id === meta.id) return; // 重送的指令
    if (recorder.state === 'recording') await recorder.stop();
    if (recorder.state !== 'idle') return;
    recError = '';
    try {
      await recorder.start(ctx.stream, {
        id: meta.id,
        scene: meta.scene,
        takeNo: meta.takeNo,
        role,
        name: takeFileBase({ scene: meta.scene, takeNo: meta.takeNo, name: ctx.me }),
      });
    } catch (err) {
      recError = `沒辦法開始錄影：${err.message}`;
      toast(recError, { tone: 'error', ms: 6000 });
      sendStatus();
    }
  }

  async function stopRecording(id) {
    if (recorder.state !== 'recording') return;
    if (id && recorder.take?.id !== id) return; // 不是這一顆，不要亂停
    await recorder.stop();
  }

  // ── 連線事件 ──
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
        reply({ s: recorder.state === 'recording' ? 'recording' : 'failed', id: take.id, err: recError });
        break;
      }
      case 'rec.stop': {
        const id = typeof d.id === 'string' ? d.id : '';
        await stopRecording(id);
        reply({ s: recorder.state === 'idle' ? 'stopped' : recorder.state, id });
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

  // ── 狀態廣播（給導演和組員看規格、人數、錄影狀態）──
  function sendStatus() {
    const info = trackInfo(ctx.stream) || {};
    const micOn = ctx.stream?.getAudioTracks()[0]?.enabled !== false;
    net.send({
      t: 'status', role, name: ctx.me,
      w: info.width, h: info.height, fps: info.frameRate,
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
        id: recorder.take?.id || '',
        el: recorder.elapsed,
        n: takeCount,
        free: freeMB,
        err: cleanText(recError, 80),
        bg: document.visibilityState !== 'visible',
      },
    });
  }
  const statusTimer = setInterval(sendStatus, STATUS_INTERVAL_MS);
  ctx.cleanup.push(() => clearInterval(statusTimer));
  // 切到背景時馬上告訴導演（手機切到背景會停止相機）
  const onVisibility = () => sendStatus();
  document.addEventListener('visibilitychange', onVisibility);
  ctx.cleanup.push(() => document.removeEventListener('visibilitychange', onVisibility));

  // 錄影中關頁面要提醒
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
  flipBtn.addEventListener('click', async () => {
    if (recorder.state !== 'idle') { toast('錄影中不能換鏡頭', { tone: 'error' }); return; }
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
    track?.addEventListener('ended', () => {
      camLost.hidden = false;
      if (recorder.state === 'recording') {
        recError = '相機中斷了，錄影已停止';
        stopRecording().finally(sendStatus);
      }
    });
  }
  watchTrack(ctx.stream.getVideoTracks()[0]);
  camLost.addEventListener('click', () => swapVideo({ facingMode: facing }));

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

  ctx.cleanup.push(() => { net.close(); stopStream(ctx.stream); });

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
function iconRec() { return svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4" fill="currentColor"/>'); }
function iconFolder() { return svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'); }
