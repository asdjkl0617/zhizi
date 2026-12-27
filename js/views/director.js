// 智子：導演室
//
// 監看兩位演員的畫面與聲音、設定場和鏡、按下「智子」遠端開錄與停錄。
// 開錄後智子那個點會展開成一圈紅線，包住兩個畫面。
// 每台演員機都要回報「我真的在錄」，沒有回報的會在畫面上警告。
//
// Phase 3a：導演也有鏡頭和麥克風（預設關），看得到組員、組員也看得到導演；
// 開錄時導演的麥克風自動關閉；可以看演員互傳的訊息、清空訊息。

import { ROLE, REC_ACK, streamIdOf } from '../config.js';
import { buildLinks, makeDirectorCommand, JOIN } from '../links.js';
import { createNet } from '../net.js';
import { formatElapsed, formatBytes } from '../recorder.js';
import { el, mount, toast, clock, copyText, cleanText, cleanNumber, randomId, storage, shareLink, shareToast, makeQr } from '../util.js';
import { createMonitor, describeStatus } from './monitor.js';
import { SelfMedia, PEER_VIDEO, createRoster, createMediaButtons, broadcastPresence, iconSpeaker, iconChat, svgIcon } from '../meet.js';
import { ChatBook } from '../chat.js';
import { createChatViewer } from './chatview.js';
import { sanitizeSettings, ratioOf, loadDirectorSettings, saveDirectorSettings } from '../settings.js';
import { createTakeLog, VERDICTS } from '../takelog.js';
import { createSettingsPanel, createLogPanel } from './panels.js';
import { createCueOverlay, COUNTDOWN_TOTAL_MS, BLACKOUT_AT_MS } from './cue.js';
import { keepScreenOn } from '../media.js';
import { createOnlinePanel } from './online.js';
import { startNetReport } from '../netstat.js';
import { createMsgLog } from '../msglog.js';
import { sanitizeLight, sameLight } from '../light.js';

export function renderDirector(app, params) {
  document.body.dataset.theme = 'sophon';
  document.title = `導演室｜${params.name || '智子'}`;

  const idA = streamIdOf(params.room, ROLE.A);
  const idB = streamIdOf(params.room, ROLE.B);
  const roles = [ROLE.A, ROLE.B];
  const sidOf = { [ROLE.A]: idA, [ROLE.B]: idB };
  const nameOf = { [ROLE.A]: params.nameA, [ROLE.B]: params.nameB };
  const monA = createMonitor({ name: params.nameA, shape: 'portrait', signal: true });
  const monB = createMonitor({ name: params.nameB, shape: 'landscape', signal: true });
  const monitors = { [idA]: monA, [idB]: monB };
  const monOf = { [ROLE.A]: monA, [ROLE.B]: monB };

  // ── 場和鏡（每個拍攝房間各自記住）──
  const slateKey = `zhizi.slate.${params.room}`;
  const savedSlate = storage.get(slateKey, { scene: '1', takeNo: 1 });
  const sceneInput = el('input', { class: 'slate-in', type: 'text', inputmode: 'text', maxlength: 6, value: savedSlate.scene, 'aria-label': '場', autocomplete: 'off' });
  const takeInput = el('input', { class: 'slate-in', type: 'number', min: 1, max: 999, value: savedSlate.takeNo, 'aria-label': '鏡次' });
  const saveSlate = () => storage.set(slateKey, { scene: cleanText(sceneInput.value, 6) || '1', takeNo: cleanNumber(takeInput.value, 1, 999) || 1 });
  sceneInput.addEventListener('change', saveSlate);
  takeInput.addEventListener('change', saveSlate);

  // ── 上方資訊列 ──
  const tc = el('span', { class: 'tc', 'aria-live': 'off' }, clock());
  const netChip = el('span', { class: 'chip', dataset: { tone: 'wait' } }, '連線中');
  const onlineCount = el('span', { class: 'online-count' }, '0');
  const onlineButton = el('button', { type: 'button', class: 'btn ghost' }, '在線', onlineCount);
  const linksButton = el('button', { type: 'button', class: 'btn ghost' }, '邀請連結');
  const logButton = el('button', { type: 'button', class: 'btn ghost' }, '場記');
  const settingsButton = el('button', { type: 'button', class: 'btn ghost' }, '錄影設定');

  const top = el('header', { class: 'dir-top' },
    el('div', { class: 'dir-title' }, el('strong', {}, params.name || '未命名的拍攝房間'), netChip),
    el('div', { class: 'dir-center' },
      el('label', { class: 'slate' }, el('span', {}, '場'), sceneInput),
      el('label', { class: 'slate' }, el('span', {}, '鏡'), takeInput),
      tc,
    ),
    el('div', { class: 'dir-right' }, onlineButton, logButton, settingsButton, linksButton),
  );

  // ── 智子：開錄／停錄 ──
  const sophon = el('button', { type: 'button', class: 'sophon', 'aria-label': '開始錄影' }, el('span', { class: 'sophon-core', 'aria-hidden': 'true' }));
  const sophonHint = el('p', { class: 'sophon-hint', role: 'status' }, '');

  // ── 自己的鏡頭、麥克風（預設關）──
  const myId = streamIdOf(params.room, ROLE.DIRECTOR);
  const selfMedia = new SelfMedia({ name: '導演' });
  const { mic: micTool, cam: camTool } = createMediaButtons(selfMedia);
  const speakerTool = el('button', { type: 'button', class: 'tool off', 'aria-pressed': 'false', 'aria-label': '喇叭（關）' }, iconSpeaker(false));
  const chatTool = el('button', { type: 'button', class: 'tool neutral', 'aria-label': '演員的訊息' }, iconChat(), el('span', { class: 'tool-badge', hidden: true }));

  // 打點（錄影中才出現）、同步標記
  const markTool = el('button', { type: 'button', class: 'tool neutral mark-tool', 'aria-label': '打點', hidden: true }, iconFlag());
  const syncTool = el('button', { type: 'button', class: 'tool neutral', 'aria-label': '同步標記（閃白加嗶聲）' }, iconBolt());
  // 停電：按住半秒，所有組員同時倒數關燈（沒在錄也能按，排練用）
  const powerTool = el('button', { type: 'button', class: 'tool neutral power-tool', 'aria-label': '停電倒數（按住半秒）' }, iconPower());
  camTool.classList.add('cam-tool');
  // 停錄後的快速判定
  const verdictBar = el('div', { class: 'verdict-bar', hidden: true, role: 'group', 'aria-label': '這一鏡的判定' });

  const people = el('div', { class: 'people', 'aria-label': '導演和組員' });
  const stage = el('section', { class: 'dir-stage' }, monA.root, monB.root);
  const linksSheet = buildLinksSheet(params);
  const foot = el('footer', { class: 'dir-foot' },
    el('div', { class: 'tools left' }, micTool, camTool, powerTool),
    el('div', { class: 'sophon-wrap' }, verdictBar, sophon, sophonHint),
    el('div', { class: 'tools right' }, markTool, syncTool, speakerTool, chatTool),
  );
  const root = el('div', { class: 'director' }, top, el('div', { class: 'dir-body' }, stage, people), foot, linksSheet);
  mount(app, root);

  linksButton.addEventListener('click', () => { linksSheet.hidden = !linksSheet.hidden; });

  // ── 場記與錄影設定 ──
  const names = { a: params.nameA, b: params.nameB };
  const takeLog = createTakeLog(params.room);
  const pendingFiles = {}; // 檔名比場記先到時先放這裡：id → { a:[], b:[] }
  const pendingSpecs = {}; // 實際規格比場記先到時先放這裡：id → { a, b }
  const dset = loadDirectorSettings(params.room);
  const settingsPanel = createSettingsPanel({
    initial: dset,
    names,
    onApply: (targetRoles, settings) => {
      for (const r of targetRoles) { dset[r] = settings; pushSettings(r); }
      saveDirectorSettings(params.room, dset);
    },
    onLight: (role, v) => pushLight(role, v),
    onFlow: (key, value) => { dset[key] = value; saveDirectorSettings(params.room, dset); },
    onClose: () => root.classList.remove('panel-open'),
  });
  const msgLog = createMsgLog(params.room);
  const logPanel = createLogPanel(takeLog, { names, msgLog, sessionName: params.name, onClose: () => root.classList.remove('panel-open') });

  // 側邊面板一次只開一個
  let openPanel = null;
  function togglePanel(panel) {
    const panels = [settingsPanel, logPanel, onlineRef.current, viewerRef.current].filter(Boolean);
    for (const p of panels) if (p !== panel) p.close();
    const open = panel.toggle();
    openPanel = open ? panel : null;
    root.classList.toggle('panel-open', open);
    return open;
  }
  const viewerRef = { current: null };
  const onlineRef = { current: null };
  onlineButton.addEventListener('click', () => togglePanel(onlineRef.current));
  settingsButton.addEventListener('click', () => togglePanel(settingsPanel));
  logButton.addEventListener('click', () => togglePanel(logPanel));

  /** 推送設定給某位演員；直到演員回報的設定一致為止（最多 12 秒） */
  const pushTimers = {};
  function pushSettings(role) {
    clearInterval(pushTimers[role]);
    const want = JSON.stringify(dset[role]);
    const t0 = Date.now();
    const tick = () => {
      const got = actorCfg[role] ? JSON.stringify(actorCfg[role].cfg) : '';
      if (got === want || actorCfg[role]?.pend) { clearInterval(pushTimers[role]); return; }
      if (Date.now() - t0 > 12_000) {
        clearInterval(pushTimers[role]);
        toast(`${names[role]} 沒有回應設定，請確認那台裝置有連上。`, { tone: 'error', ms: 6000 });
        return;
      }
      net.send(makeDirectorCommand(params.key, 'settings.set', { s: dset[role] }), { streamID: sidOf[role] });
    };
    tick();
    pushTimers[role] = setInterval(tick, 2000);
  }
  /** 螢幕補光：馬上生效，錄影中也能調；重送到演員回報一致為止（最多 12 秒） */
  const lightTimers = {};
  const lightWant = {}; // 還沒被演員確認的調整
  const lightNow = {}; // 演員回報的補光
  function pushLight(role, v) {
    clearInterval(lightTimers[role]);
    lightWant[role] = v;
    settingsPanel.setLight(role, v);
    const t0 = Date.now();
    const tick = () => {
      if (Date.now() - t0 > 12_000) {
        clearInterval(lightTimers[role]);
        lightWant[role] = null;
        settingsPanel.setLight(role, lightNow[role] || null);
        toast(`${names[role]} 沒有回應補光，請確認那台裝置有連上。`, { tone: 'error', ms: 6000 });
        return;
      }
      net.send(makeDirectorCommand(params.key, 'light.set', { v }), { streamID: sidOf[role] });
    };
    tick();
    lightTimers[role] = setInterval(tick, 1500);
  }
  function lightReported(role, v) {
    lightNow[role] = v;
    if (lightWant[role]) {
      if (!sameLight(v, lightWant[role])) return; // 舊的回報，等下一次
      clearInterval(lightTimers[role]);
      lightWant[role] = null;
    }
    settingsPanel.setLight(role, v);
  }
  const actorCfg = {}; // 演員回報的設定與實際值

  /** 同步標記：兩位演員畫面閃白並嗶一聲 */
  function sendSync({ quiet = false } = {}) {
    const id = roll?.id || '';
    for (const r of roles) net.send(makeDirectorCommand(params.key, 'sync', { id }), { streamID: sidOf[r] });
    if (roll) roll.synced = Date.now() - roll.startedAt;
    if (!quiet) toast('已送出同步標記'); // 開錄時自動送的不跳提示，免得蓋住倒數和智子
  }
  syncTool.addEventListener('click', () => sendSync());

  // 打點：記下這一鏡的經過時間
  markTool.addEventListener('click', () => {
    if (!roll) return;
    const ms = Date.now() - roll.startedAt;
    roll.marks.push(ms);
    saveRoll();
    toast(`已打點 ${formatElapsed(ms)}`);
  });

  /** 停錄後顯示「好、NG、保留」，10 秒後自動收起 */
  let verdictTimer = null;
  function showVerdict(id) {
    verdictBar.replaceChildren(...VERDICTS.map(([v, text]) => {
      const b = el('button', { type: 'button', class: `btn small verdict-${v}` }, text);
      b.addEventListener('click', () => {
        takeLog.update(id, { verdict: v });
        verdictBar.hidden = true;
        toast(`已標記為「${text}」`);
      });
      return b;
    }));
    verdictBar.hidden = false;
    clearTimeout(verdictTimer);
    verdictTimer = setTimeout(() => { verdictBar.hidden = true; }, 10_000);
  }

  // ── 連線 ──
  const net = createNet(params, 'director');
  if (params.mock) window.__zhiziDirector = { net };
  if (net.mockNames) { net.mockNames[idA] = params.nameA; net.mockNames[idB] = params.nameB; }
  // 自動去看房間裡的其他人（組員）；兩位演員另外指定
  net.autoWatch({ prefix: `${params.room}_`, exclude: [myId], opts: { audio: true, video: true } });
  selfMedia.attach(net);
  selfMedia.addEventListener('error', (e) => toast(e.detail.message, { tone: 'error', ms: 5000 }));
  selfMedia.addEventListener('change', () => broadcastPresence(net, selfMedia));
  const roster = createRoster({ net, room: params.room, container: people, self: selfMedia, selfName: '導演' });

  // ── 在線名單與網路狀況 ──
  const silentOf = {}; // 演員幾秒沒回報了（0 是正常）
  const onlinePanel = createOnlinePanel({
    net,
    room: params.room,
    names,
    onUpdate: (sid, s) => {
      if (monitors[sid]) {
        monitors[sid].setSignal(s.level, s.text);
        silentOf[sid] = s.silent || 0;
      } else roster.tiles.get(sid)?.setSignal(s.level, s.text);
    },
    onCount: ({ online, unknown }) => {
      onlineCount.textContent = String(online);
      onlineButton.dataset.alert = unknown ? '1' : '';
      onlineButton.setAttribute('aria-label', `在線名單，${online} 人在線`);
    },
    onClose: () => root.classList.remove('panel-open'),
  });
  onlineRef.current = onlinePanel;
  const stopNetReport = startNetReport(net, { onSample: (x) => onlinePanel.setMine(x) });

  // ── 喇叭：演員和組員的聲音一起開關 ──
  let soundOn = false;
  speakerTool.addEventListener('click', async () => {
    soundOn = !soundOn;
    const results = await Promise.all([monA.setAudio(soundOn), monB.setAudio(soundOn), roster.setAudio(soundOn)]);
    if (soundOn && !results.some(Boolean)) {
      soundOn = false;
      toast('瀏覽器擋住了聲音，請再按一次。', { tone: 'error' });
    }
    speakerTool.classList.toggle('off', !soundOn);
    speakerTool.setAttribute('aria-pressed', String(soundOn));
    speakerTool.setAttribute('aria-label', soundOn ? '喇叭（開）' : '喇叭（關）');
    speakerTool.replaceChildren(iconSpeaker(soundOn));
  });

  // ── 演員的訊息 ──
  const book = new ChatBook({ room: params.room, myRole: null, net });
  const viewer = createChatViewer(book, {
    names: { a: params.nameA, b: params.nameB },
    canClear: true,
    onClear: () => {
      for (const role of roles) net.send(makeDirectorCommand(params.key, 'chat.clear'), { streamID: sidOf[role] });
      toast('已請兩位演員清空訊息');
    },
    onClose: () => root.classList.remove('panel-open'),
  });
  const cue = createCueOverlay();
  root.append(viewer.root, settingsPanel.root, logPanel.root, onlinePanel.root, cue.root);
  viewerRef.current = viewer;
  let unread = 0;
  const badge = chatTool.querySelector('.tool-badge');
  book.addEventListener('message', () => {
    if (viewer.isOpen) return;
    unread += 1;
    badge.hidden = false;
    badge.textContent = unread > 9 ? '9+' : String(unread);
  });
  chatTool.addEventListener('click', () => {
    const open = togglePanel(viewer);
    if (open) { unread = 0; badge.hidden = true; }
  });
  // 定期告訴大家自己的鏡頭、麥克風狀態（新加入的人才知道）
  const wake = keepScreenOn(); // 導演的 iPad 錄影中不能自己鎖螢幕
  const presenceTimer = setInterval(() => broadcastPresence(net, selfMedia), 8000);
  const whoOf = {}; // 每位演員回報「誰在看我」
  const actorRec = {}; // 每位演員回報的錄影狀態 { s, id, el, n, used, err, bg, at }

  net.addEventListener('status', (e) => {
    const map = { connecting: ['連線中', 'wait'], online: ['已連線', 'ok'], reconnecting: ['重新連線中', 'warn'], offline: ['離線', 'bad'] };
    const [text, tone] = map[e.detail.state] || map.connecting;
    netChip.textContent = text;
    netChip.dataset.tone = tone;
  });
  net.addEventListener('remote', (e) => monitors[e.detail.streamID]?.setStream(e.detail.stream));
  net.addEventListener('remoteState', (e) => {
    monitors[e.detail.streamID]?.setState(e.detail.state);
    refreshRecUi();
  });
  net.addEventListener('data', (e) => {
    const d = e.detail.data;
    if (!d || (d.role !== ROLE.A && d.role !== ROLE.B)) return;
    const role = d.role;
    if (d.t === 'status') {
      const safe = sanitizeStatus(d);
      whoOf[role] = safe.who;
      if (safe.rec) actorRec[role] = { ...safe.rec, at: Date.now(), dup: safe.dup };
      stopOrphan(role, safe.rec);
      monOf[role].setInfo(describeStatus({ ...safe, used: safe.rec?.used }));
      // 錄影設定：比例框線、設定面板的狀態
      if (safe.cfg) {
        actorCfg[role] = { cfg: safe.cfg, pend: safe.pend };
        monOf[role].setGuide(ratioOf(safe.cfg.ar));
      }
      if (safe.lt) lightReported(role, safe.lt);
      settingsPanel.setState(role, { cfg: safe.cfg, pend: safe.pend, w: safe.w, h: safe.h, fps: safe.fps, cap: safe.cap, recW: safe.rec?.w, recH: safe.rec?.h });
      updateWatchers();
      refreshRecUi();
    } else if (d.t === 'msgpos') {
      if (net.labelOf?.(e.detail.uuid) === `actor:${role}`) msgLog.receive(d); // 要真的是那位演員傳的
    } else if (d.t === 'rec') {
      // 演員對開錄、停錄指令的確認
      const s = typeof d.s === 'string' ? d.s : '';
      const id = typeof d.id === 'string' ? d.id.slice(0, 24) : '';
      const prev = actorRec[role] || {};
      if (s === 'recording') actorRec[role] = { ...prev, s: 'recording', id, el: 0, err: '', at: Date.now() };
      else if (s === 'stopped' || s === 'saved') actorRec[role] = { ...prev, s: 'idle', at: Date.now(), lastSaved: s === 'saved' ? { id, bytes: cleanNumber(d.bytes, 0, 1e12) } : prev.lastSaved };
      // 記下這一鏡的檔名（場記用）
      // part：換鏡頭或分段時存好的一段（演員還在錄），只記檔名和規格，不改錄影狀態
      const filed = s === 'saved' || s === 'part';
      if (filed && id && d.spec && typeof d.spec === 'object') {
        const spec = specText(d.spec);
        if (!takeLog.setSpec(id, role, spec)) {
          pendingSpecs[id] = pendingSpecs[id] || {};
          pendingSpecs[id][role] = spec;
        }
      }
      if (filed && id && typeof d.name === 'string') {
        if (takeLog.addFile(id, role, d.name)) {
          // 斷線時停錄指令沒送到、連回來才停的：場記上的「沒有回應」改回有錄
          const entry = takeLog.list().find((x) => x.id === id);
          if (entry?.result?.[role] === 'failed') takeLog.update(id, { result: { ...entry.result, [role]: 'ok' } });
        } else {
          pendingFiles[id] = pendingFiles[id] || { a: [], b: [] };
          pendingFiles[id][role].push(cleanText(d.name, 80));
        }
      }
      else if (s === 'failed') actorRec[role] = { ...prev, s: 'idle', err: cleanText(d.err, 80), at: Date.now() };
      // 演員一回覆就馬上檢查，不用等下一輪重送（Action 倒數才不會慢半拍）
      checkNow();
      refreshRecUi();
    }
  });

  // ── 開錄、停錄 ──
  let roll = null; // { id, scene, takeNo, startedAt, phase: 'starting'|'rolling'|'stopping', confirmed:{}, failed:{} }
  const rollKey = `zhizi.roll.${params.room}`; // 進行中的這一鏡（重新整理後接回用）
  let loop = null;
  let hintUntil = 0; // 「按住半秒喊 CUT」的提示要停留到什麼時候
  let checkNow = () => {}; // 收到演員回覆時，立刻檢查開錄、停錄是否都確認了

  // 智子：沒在錄時點一下開錄；錄影中「按住半秒」喊 CUT（黑暗中不會誤觸）
  const HOLD_MS = 500;
  let holdTimer = null;
  const isRolling = () => roll && (roll.phase === 'starting' || roll.phase === 'rolling');
  const beginHold = () => {
    if (!isRolling() || holdTimer) return;
    root.classList.add('holding');
    holdTimer = setTimeout(() => { holdTimer = null; root.classList.remove('holding'); callCut(); }, HOLD_MS);
  };
  const cancelHold = () => {
    if (!holdTimer) return;
    clearTimeout(holdTimer);
    holdTimer = null;
    root.classList.remove('holding');
  };
  sophon.addEventListener('pointerdown', (e) => { if (e.button === 0 || e.pointerType !== 'mouse') beginHold(); });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) sophon.addEventListener(type, cancelHold);
  sophon.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && isRolling()) { e.preventDefault(); beginHold(); }
  });
  sophon.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') cancelHold(); });
  sophon.addEventListener('contextmenu', (e) => e.preventDefault()); // 長按不要跳出選單
  sophon.addEventListener('click', () => {
    if (!roll) return startRoll();
    if (isRolling() && !holdTimer) {
      // 只是點一下：提醒要按住
      sophonHint.textContent = '按住半秒喊 CUT';
      hintUntil = Date.now() + 2000;
    }
  });

  /** 喊 CUT：所有人同時看到，錄影再多錄幾秒才停 */
  function callCut() {
    if (!isRolling()) return;
    const tail = dset.cutTail;
    roll.phase = 'cutting';
    roll.cutAt = Date.now() - roll.startedAt;
    hintUntil = 0;
    clearTimeout(roll.actionTimer);
    // 帶上「幾毫秒後停」：演員自己倒數停錄，導演的 iPad 就算剛好鎖螢幕也不會停不下來
    net.send(makeDirectorCommand(params.key, 'cue.cut', { id: roll.id, stopIn: tail * 1000 }));
    cue.cut();
    root.classList.add('cutting');
    sophon.setAttribute('aria-label', 'CUT 了，稍後停錄');
    refreshRecUi();
    roll.cutTimer = setTimeout(() => {
      root.classList.remove('cutting');
      stopRoll();
    }, tail * 1000);
  }

  /** 無聲倒數：所有人畫面同時 3、2、1、ACTION */
  function sendAction() {
    if (!roll) return;
    net.send(makeDirectorCommand(params.key, 'cue.action', { id: roll.id }));
    cue.countdown();
    roll.actionAt = Date.now() - roll.startedAt;
  }

  /** 停電：組員和自己的畫面同時倒數；演員不會看到。錄影中會記進場記 */
  function sendBlackout() {
    net.send(makeDirectorCommand(params.key, 'cue.blackout', { id: roll?.id || '' }));
    cue.blackout();
    if (roll) {
      roll.blackout = Date.now() - roll.startedAt + BLACKOUT_AT_MS;
      saveRoll();
    }
  }
  let powerTimer = null;
  const powerDown = () => {
    if (powerTimer) return;
    powerTool.classList.add('holding');
    powerTimer = setTimeout(() => { powerTimer = null; powerTool.classList.remove('holding'); powerFired = true; sendBlackout(); }, HOLD_MS);
  };
  const powerUp = () => {
    powerTool.classList.remove('holding');
    clearTimeout(powerTimer);
    powerTimer = null;
  };
  let powerFired = false; // 這一次按住已經送出，放開時不要再跳提示
  powerTool.addEventListener('pointerdown', (e) => { powerFired = false; if (e.button === 0 || e.pointerType !== 'mouse') powerDown(); });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) powerTool.addEventListener(type, powerUp);
  powerTool.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); powerFired = false; powerDown(); } });
  powerTool.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') powerUp(); });
  powerTool.addEventListener('contextmenu', (e) => e.preventDefault());
  powerTool.addEventListener('click', () => { if (!powerFired) toast('按住半秒，所有組員就會看到停電倒數'); });

  function startRoll() {
    saveSlate();
    // 開錄時導演的麥克風自動關閉，避免聲音傳到演員那邊
    if (selfMedia.micOn) {
      selfMedia.setMic(false);
      toast('開錄了，你的麥克風已自動關閉');
    }
    const take = { id: randomId(12), scene: cleanText(sceneInput.value, 6) || '1', takeNo: cleanNumber(takeInput.value, 1, 999) || 1 };
    roll = { ...take, startedAt: Date.now(), phase: 'starting', confirmed: {}, failed: {}, marks: [] };
    saveRoll();
    root.classList.add('rolling');
    markTool.hidden = false;
    verdictBar.hidden = true;
    sophon.setAttribute('aria-label', '按住半秒喊 CUT');
    sceneInput.disabled = true;
    takeInput.disabled = true;
    sendUntil('rec.start', { take }, (role) => actorRec[role]?.s === 'recording' && actorRec[role]?.id === take.id, (failed) => {
      if (!roll) return;
      // 有一台沒開始錄：不倒數，把已經在錄的那台停掉，處理好再重按一次
      if (failed.length) { abortRoll(failed); return; }
      if (roll.phase === 'starting') roll.phase = 'rolling';
      // 兩台都確認在錄了：先送同步標記（閃白加嗶聲），再無聲倒數 3、2、1、ACTION
      if (dset.autoSync) setTimeout(() => { if (roll && roll.phase === 'rolling') sendSync({ quiet: true }); }, 600);
      if (dset.countdown) setTimeout(() => { if (roll && roll.phase === 'rolling') sendAction(); }, dset.autoSync ? 1400 : 300);
    });
    refreshRecUi();
  }

  /** 開錄失敗：跳警告、不倒數、停掉有在錄的那台；場記記成 NG，寫明是誰沒錄到 */
  function abortRoll(failed) {
    const who = failed.map((r) => nameOf[r]).join('、');
    roll.aborted = `${who}沒有開始錄影，沒有倒數`;
    root.classList.remove('cutting');
    toast(`${who}沒有開始錄影，所以沒有倒數。請檢查那台裝置，好了再按一次智子。`, { tone: 'error', ms: 12_000 });
    stopRoll();
  }

  function stopRoll() {
    if (!roll || roll.phase === 'stopping') return;
    roll.phase = 'stopping';
    roll.stoppedAt = Date.now();
    const id = roll.id;
    const aborted = roll.aborted || '';
    const notStarted = aborted ? { ...roll.failed } : {};
    rememberStopped(id);
    sendUntil('rec.stop', { id }, (role) => (notStarted[role] && actorRec[role]?.s !== 'recording') || actorRec[role]?.s === 'idle' || (actorRec[role]?.id && actorRec[role].id !== id), (failed) => {
      // 記錄這一鏡
      takeLog.upsert({
        id, scene: roll.scene, takeNo: roll.takeNo, start: roll.startedAt, stop: roll.stoppedAt,
        result: Object.fromEntries(roles.map((r) => [r, roll.failed[r] ? 'failed' : 'ok'])),
        marks: roll.marks,
        ...(roll.blackout && roll.blackout < roll.stoppedAt - roll.startedAt ? { note: `停電 ${formatElapsed(roll.blackout)}` } : {}),
        ...(aborted ? { verdict: 'ng', note: aborted } : {}),
        files: pendingFiles[id] || { a: [], b: [] },
        specs: pendingSpecs[id] || {},
      });
      delete pendingFiles[id];
      delete pendingSpecs[id];
      storage.set(rollKey, null); // 這一鏡結束了，不用再接回
      markTool.hidden = true;
      if (!aborted) showVerdict(id);
      if (failed.length) toast(`${failed.map((r) => nameOf[r]).join('、')} 沒有回應停錄指令，可能還在錄，請到現場確認。`, { tone: 'error', ms: 8000 });
      // 下一鏡
      takeInput.value = String((cleanNumber(takeInput.value, 1, 999) || 1) + 1);
      saveSlate();
      roll = null;
      root.classList.remove('rolling');
      sophon.setAttribute('aria-label', '開始錄影');
      sceneInput.disabled = false;
      takeInput.disabled = false;
      refreshRecUi();
    });
    refreshRecUi();
  }

  /**
   * 對兩位演員送指令，沒確認就每 1.5 秒重送一次，最多 12 秒。
   * done(failedRoles) 在全部確認或時間到時呼叫一次。
   */
  function sendUntil(c, extra, isDone, done) {
    clearInterval(loop);
    const t0 = Date.now();
    const pending = new Set(roles);
    let finished = false;
    // resend = false：只檢查有沒有都確認了，不重送（收到演員回覆時用）
    const tick = (resend = true) => {
      if (finished) return;
      for (const role of [...pending]) {
        if (isDone(role)) { pending.delete(role); if (roll) roll.confirmed[role] = true; continue; }
        if (resend) net.send(makeDirectorCommand(params.key, c, extra), { streamID: sidOf[role] });
      }
      if (!pending.size || Date.now() - t0 > REC_ACK.giveUpMs) {
        finished = true;
        clearInterval(loop);
        loop = null;
        checkNow = () => {};
        const failed = [...pending];
        if (roll) for (const role of failed) roll.failed[role] = true;
        done?.(failed);
        refreshRecUi();
      }
    };
    checkNow = () => tick(false);
    loop = setInterval(tick, REC_ACK.retryMs);
    tick();
  }

  // ── 錄影狀態顯示 ──
  function refreshRecUi() {
    for (const role of roles) {
      const mon = monOf[role];
      const r = actorRec[role];
      const recording = r?.s === 'recording';
      if (recording) {
        mon.setRec('on', formatElapsed((r.el || 0) + (Date.now() - (r.at || Date.now()))));
      } else if (roll && (roll.phase === 'starting' || roll.phase === 'rolling') && (roll.failed[role] || Date.now() - roll.startedAt > 3000)) {
        mon.setRec('missing', '沒有在錄');
      } else if (r?.lastSaved && !roll) {
        mon.setRec('saved', `已存 ${formatBytes(r.lastSaved.bytes)}`);
      } else {
        mon.setRec('off', '');
      }
      const alerts = [];
      if (r?.err) alerts.push(r.err);
      if (r?.bg) alerts.push('畫面切到背景了');
      if (silentOf[sidOf[role]]) alerts.push(`${silentOf[sidOf[role]]} 秒沒有回報，可能斷線了${recording ? '，斷線前正在錄影' : ''}`);
      if (r?.dup) alerts.push('有兩台裝置或分頁都選了這位演員，請關掉多的那個');
      mon.setAlert(alerts.join('。'));
    }
    if (roll) {
      tc.textContent = formatElapsed(Date.now() - roll.startedAt);
      if (Date.now() > hintUntil) {
        const missing = roles.filter((r) => roll.failed[r]);
        sophonHint.textContent = roll.phase === 'starting' ? '等待演員確認…'
          : roll.phase === 'cutting' ? `CUT，${dset.cutTail} 秒後停錄`
          : roll.phase === 'stopping' ? '停錄中…'
            : missing.length ? `${missing.map((r) => nameOf[r]).join('、')} 沒有在錄` : '';
      }
    } else {
      tc.textContent = clock();
      sophonHint.textContent = '';
    }
  }
  const uiTimer = setInterval(refreshRecUi, 500);

  // ── 不明的連線 ──（在線名單在 online.js，這裡只抓「沒報名字的人」）
  let alerted = false;
  function updateWatchers() {
    let unknown = 0;
    for (const list of Object.values(whoOf)) {
      const here = list.filter((x) => x !== 'director' && x !== 'actor:a' && x !== 'actor:b' && !(x.startsWith('crew:') && x.length > 5)).length;
      // 同一個不明裝置可能同時在看兩位演員，取較大的數字，不重複計算
      unknown = Math.max(unknown, here);
    }
    onlinePanel.setUnknown(unknown);
    if (unknown && !alerted) {
      alerted = true;
      toast('有不明的裝置在看畫面。打開「在線」查看，必要時建立新的拍攝房間。', { tone: 'error', ms: 8000 });
    }
  }

  // ── 斷線、重新整理之後接得回來 ──
  // 進行中的這一鏡存在這台電腦，導演頁面被系統重新整理（iPad 在背景太久常發生）也能接著喊 CUT
  function saveRoll() {
    if (!roll) return;
    const { id, scene, takeNo, startedAt, marks, blackout } = roll;
    storage.set(rollKey, { id, scene, takeNo, startedAt, marks, blackout });
  }
  // 喊過停的鏡頭（最近 50 個）：演員斷線時沒收到停錄，連回來後還在錄這些，就補送停錄
  const stoppedKey = `zhizi.stopped.${params.room}`;
  const stoppedTakes = new Set(storage.get(stoppedKey, []));
  function rememberStopped(id) {
    stoppedTakes.add(id);
    storage.set(stoppedKey, [...stoppedTakes].slice(-50));
  }
  const orphanSentAt = {};
  const orphanToasted = new Set();
  function stopOrphan(role, rec) {
    if (rec?.s !== 'recording' || !rec.id || roll?.id === rec.id || !stoppedTakes.has(rec.id)) return;
    if (Date.now() - (orphanSentAt[role] || 0) < 2000) return; // 兩秒最多補送一次
    orphanSentAt[role] = Date.now();
    net.send(makeDirectorCommand(params.key, 'rec.stop', { id: rec.id }), { streamID: sidOf[role] });
    const key = `${rec.id}:${role}`;
    if (!orphanToasted.has(key)) {
      orphanToasted.add(key);
      toast(`${nameOf[role]} 連回來了，那一鏡還在錄，已補送停錄`, { ms: 6000 });
    }
  }
  // 頁面重新整理前還在錄：接回這一鏡（四小時內）
  const savedRoll = storage.get(rollKey, null);
  if (savedRoll?.id && Date.now() - savedRoll.startedAt < 4 * 3600 * 1000) {
    roll = { ...savedRoll, marks: Array.isArray(savedRoll.marks) ? savedRoll.marks : [], phase: 'rolling', confirmed: {}, failed: {} };
    sceneInput.value = roll.scene;
    takeInput.value = String(roll.takeNo);
    root.classList.add('rolling');
    markTool.hidden = false;
    sophon.setAttribute('aria-label', '按住半秒喊 CUT');
    sceneInput.disabled = true;
    takeInput.disabled = true;
    toast('接回錄影中的這一鏡，要停的時候一樣按住智子喊 CUT', { ms: 6000 });
    refreshRecUi();
  }

  (async () => {
    try {
      await net.start();
      await net.publish(selfMedia.stream, { streamID: myId, label: 'director', maxBitrate: PEER_VIDEO.maxBitrate });
      await net.watch(idA, { audio: true, video: true, label: 'director' });
      await net.watch(idB, { audio: true, video: true, label: 'director' });
      broadcastPresence(net, selfMedia);
    } catch (err) {
      netChip.textContent = '連線失敗';
      netChip.dataset.tone = 'bad';
      toast(`連線失敗：${err.message}。請確認網路後重新整理。`, { tone: 'error', ms: 6000 });
    }
  })();

  // 離開導演室前提醒（錄影中尤其重要）
  const beforeUnload = (e) => { e.preventDefault(); e.returnValue = ''; };
  window.addEventListener('beforeunload', beforeUnload);

  return () => {
    clearInterval(uiTimer);
    clearInterval(loop);
    clearInterval(presenceTimer);
    clearTimeout(powerTimer);
    wake.release();
    stopNetReport();
    onlinePanel.destroy();
    Object.values(pushTimers).forEach(clearInterval);
    Object.values(lightTimers).forEach(clearInterval);
    clearTimeout(verdictTimer);
    clearTimeout(roll?.cutTimer);
    cue.destroy();
    roster.destroy();
    selfMedia.stop();
    window.removeEventListener('beforeunload', beforeUnload);
    monA.destroy();
    monB.destroy();
    net.close();
  };
}

/** 導演室裡的邀請連結面板（不用回首頁也能再複製一次） */
function buildLinksSheet(params) {
  const session = { room: params.room, password: params.password, key: params.key, name: params.name, nameA: params.nameA, nameB: params.nameB };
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
    const link = links[JOIN];
    const share = el('button', { type: 'button', class: 'btn small primary' }, '分享');
    share.addEventListener('click', async () => shareToast(await shareLink({ title: '智子連結', url: link }), '共用'));
    const copy = el('button', { type: 'button', class: 'btn small' }, '複製');
    copy.addEventListener('click', async () => toast((await copyText(link)) ? '已複製連結' : '複製失敗'));
    const svg = makeQr(link);
    const qr = el('div', { class: 'qr', hidden: !svg });
    if (svg) qr.innerHTML = svg; // 本機的 QR 元件自己畫的圖，不含外來文字
    sheet.append(
      el('h2', {}, '邀請連結'),
      el('p', { class: 'note' }, '大家都用這一條，打開後選自己的身分。換了新的裝置，掃這個就好。'),
      qr,
      el('div', { class: 'sheet-actions' }, share, copy),
      el('a', { class: 'btn small ghost', href: '#/' }, '回到首頁'),
    );
  })();
  return sheet;
}

/** 演員回報的實際規格 → 一行字（來自網路，數字都先清理） */
function specText(spec) {
  const w = cleanNumber(spec.w, 0, 16384);
  const h = cleanNumber(spec.h, 0, 16384);
  const fps = cleanNumber(spec.fps, 0, 480);
  const mbps = cleanNumber(spec.mbps, 0, 1000);
  const dropped = cleanNumber(spec.dropped, 0, 1e7);
  const filled = cleanNumber(spec.filled, 0, 1e7);
  const frames = cleanNumber(spec.frames, 0, 1e8);
  const parts = [];
  if (w && h) parts.push(`${w}×${h}`);
  if (fps) parts.push(`${Math.round(fps * 1000) / 1000} 格`);
  if (mbps) parts.push(`平均 ${mbps} Mbps`);
  const cam = cleanText(spec.cam, 40);
  if (cam) parts.push(cam); // 哪一顆鏡頭（查 Mac 錄成直的這類問題用）
  // 掉超過 1%（或 2 格以上）才提，偶爾一格是計時誤差
  if (dropped > Math.max(2, frames * 0.01)) parts.push(`掉了約 ${dropped} 格`);
  if (filled) parts.push(`補了 ${filled} 格`);
  return parts.join('，');
}

/** 演員回報的狀態來自網路，先清理成安全的格式再使用 */
function sanitizeStatus(d) {
  const rec = d.rec && typeof d.rec === 'object' ? {
    s: ['idle', 'starting', 'recording', 'stopping'].includes(d.rec.s) ? d.rec.s : 'idle',
    id: typeof d.rec.id === 'string' ? d.rec.id.slice(0, 24) : '',
    el: cleanNumber(d.rec.el, 0, 86_400_000),
    n: cleanNumber(d.rec.n, 0, 9999),
    used: cleanNumber(d.rec.used, 0, 10_000_000),
    err: cleanText(d.rec.err, 80),
    bg: d.rec.bg === true,
    w: cleanNumber(d.rec.w, 0, 8192),
    h: cleanNumber(d.rec.h, 0, 8192),
  } : null;
  return {
    w: cleanNumber(d.w, 1, 8192),
    h: cleanNumber(d.h, 1, 8192),
    fps: cleanNumber(d.fps, 1, 240),
    mic: d.mic !== false,
    crew: cleanNumber(d.crew, 0, 80),
    who: Array.isArray(d.who) ? d.who.slice(0, 12).map((x) => cleanText(x, 24)) : [],
    rec,
    cfg: d.cfg && typeof d.cfg === 'object' ? sanitizeSettings(d.cfg) : null,
    cap: d.cap && typeof d.cap === 'object' ? { w: cleanNumber(d.cap.w, 0, 16384), h: cleanNumber(d.cap.h, 0, 16384), fps: cleanNumber(d.cap.fps, 0, 480) } : null,
    lt: d.lt && typeof d.lt === 'object' ? sanitizeLight(d.lt) : null,
    pend: d.pend === true,
    dup: d.dup === true,
  };
}

function iconFlag() { return svgIcon('<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>'); }
function iconPower() { return svgIcon('<path d="M12 3v9"/><path d="M7 6.5a8 8 0 1 0 10 0"/>'); }
function iconBolt() { return svgIcon('<path d="M13 3L5 14h6l-1 7 8-11h-6z"/>'); }
