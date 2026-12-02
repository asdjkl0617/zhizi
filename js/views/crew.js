// 智子：組員監看（只看只聽，不開相機和麥克風）

import { ROLE, STORE, streamIdOf } from '../config.js';
import { createNet } from '../net.js';
import { el, mount, toast, storage, cleanText, cleanNumber } from '../util.js';
import { createMonitor, describeStatus } from './monitor.js';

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

  const netChip = el('span', { class: 'chip', dataset: { tone: 'wait' } }, '連線中');
  const soundButton = el('button', { type: 'button', class: 'btn', 'aria-pressed': 'false' }, '聲音：關');
  const bar = el('header', { class: 'crew-top' },
    el('strong', {}, params.name || '監看'),
    netChip,
    el('span', { class: 'spacer' }),
    soundButton,
  );
  const root = el('div', { class: 'crew' }, bar, stage);
  const recOf = {};
  mount(app, root);

  // 組員預設靜音：現場好幾支手機同時出聲會干擾收音
  let soundOn = false;
  soundButton.addEventListener('click', async () => {
    soundOn = !soundOn;
    const ok = await Promise.all([monA.setAudio(soundOn), monB.setAudio(soundOn)]);
    if (soundOn && !ok.some(Boolean)) { soundOn = false; toast('瀏覽器擋住了聲音，請再按一次。', { tone: 'error' }); }
    soundButton.textContent = soundOn ? '聲音：開' : '聲音：關';
    soundButton.setAttribute('aria-pressed', String(soundOn));
  });

  const net = createNet(params, `crew:${crewName}`);
  if (net.mockNames) { net.mockNames[idA] = params.nameA; net.mockNames[idB] = params.nameB; }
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
    if (d?.t !== 'status' || (d.role !== ROLE.A && d.role !== ROLE.B)) return;
    const mon = monitors[d.role === ROLE.A ? idA : idB];
    // 來自網路的數字先清理再顯示
    mon?.setInfo(describeStatus({
      w: cleanNumber(d.w, 1, 8192), h: cleanNumber(d.h, 1, 8192), fps: cleanNumber(d.fps, 1, 240), mic: d.mic !== false,
    }));
    // 錄影中：組員也要知道，現場才會安靜
    const recording = d.rec?.s === 'recording';
    recOf[d.role] = recording;
    mon?.setRec(recording ? 'on' : 'off', recording ? '錄影中' : '');
    root.classList.toggle('rolling', Object.values(recOf).some(Boolean));
  });

  (async () => {
    try {
      await net.start();
      await net.watch(idA, { label: `crew:${crewName}` });
      await net.watch(idB, { label: `crew:${crewName}` });
    } catch (err) {
      netChip.textContent = '連線失敗';
      netChip.dataset.tone = 'bad';
      toast(`連線失敗：${err.message}`, { tone: 'error', ms: 6000 });
    }
  })();

  return () => { monA.destroy(); monB.destroy(); net.close(); };
}
