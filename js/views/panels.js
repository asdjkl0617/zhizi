// 智子：導演室的側邊面板（錄影設定、場記）

import { FIELDS, CUT_TAILS, describeSettings, sanitizeSettings } from '../settings.js';
import { VERDICTS, fmtMs, toCSV } from '../takelog.js';
import { el, toast, cleanText } from '../util.js';

/**
 * 錄影設定面板
 * @param {object} o
 * @param {{a,b,autoSync}} o.initial 上次推送的設定
 * @param {{a:string,b:string}} o.names
 * @param {(roles:string[], settings:object) => void} o.onApply
 * @param {(key:string, value:any) => void} o.onFlow 現場選項改變（autoSync、countdown、cutTail）
 */
export function createSettingsPanel({ initial, names, onApply, onFlow, onClose }) {
  let target = 'both'; // 'both' | 'a' | 'b'
  const current = { a: { ...initial.a }, b: { ...initial.b } };

  // 每位演員目前的狀態（演員機回報）
  const stateLine = { a: el('p', { class: 'cfg-state' }), b: el('p', { class: 'cfg-state' }) };

  // 套用對象
  const seg = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': '套用到' });
  const segButtons = [['both', '兩台一起'], ['a', names.a], ['b', names.b]].map(([value, text]) => {
    const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(value === target), dataset: { value } }, text);
    b.addEventListener('click', () => { target = value; syncForm(); });
    seg.append(b);
    return b;
  });

  // 表單欄位
  const inputs = {};
  const fields = [];
  for (const [key, f] of Object.entries(FIELDS)) {
    const id = `cfg-${key}`;
    if (f.options) {
      const select = el('select', { id }, f.options.map(([v, t]) => el('option', { value: String(v) }, t)));
      inputs[key] = select;
      fields.push(el('label', { class: 'field', for: id }, el('span', {}, f.label), select));
    } else {
      const box = el('input', { id, type: 'checkbox' });
      inputs[key] = box;
      fields.push(el('label', { class: 'check', for: id }, box, el('span', {}, f.label)));
    }
  }
  const readForm = () => {
    const out = {};
    for (const [key, f] of Object.entries(FIELDS)) {
      if (f.options) {
        const raw = inputs[key].value;
        const hit = f.options.find(([v]) => String(v) === raw);
        out[key] = hit ? hit[0] : f.def;
      } else {
        out[key] = inputs[key].checked;
      }
    }
    return sanitizeSettings(out);
  };
  const syncForm = () => {
    segButtons.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === target)));
    const s = target === 'b' ? current.b : current.a;
    for (const [key, f] of Object.entries(FIELDS)) {
      if (f.options) inputs[key].value = String(s[key]);
      else inputs[key].checked = !!s[key];
    }
  };

  // 現場選項：改了馬上生效，不用按推送
  const autoSync = el('input', { id: 'cfg-autosync', type: 'checkbox', checked: initial.autoSync });
  autoSync.addEventListener('change', () => onFlow('autoSync', autoSync.checked));
  const countdown = el('input', { id: 'cfg-countdown', type: 'checkbox', checked: initial.countdown });
  countdown.addEventListener('change', () => onFlow('countdown', countdown.checked));
  const cutTail = el('select', { id: 'cfg-cuttail' },
    CUT_TAILS.map((n) => el('option', { value: n, selected: n === initial.cutTail }, `${n} 秒`)));
  cutTail.addEventListener('change', () => onFlow('cutTail', Number(cutTail.value)));

  const apply = el('button', { type: 'button', class: 'btn primary' }, '推送設定');
  apply.addEventListener('click', () => {
    const s = readForm();
    const roles = target === 'both' ? ['a', 'b'] : [target];
    roles.forEach((r) => { current[r] = { ...s }; });
    onApply(roles, s);
    toast(`已推送給${roles.map((r) => names[r]).join('、')}`);
  });

  const close = el('button', { type: 'button', class: 'btn small ghost' }, '關閉');
  close.addEventListener('click', () => { root.hidden = true; onClose?.(); });

  const root = el('aside', { class: 'side-panel', hidden: true, 'aria-label': '錄影設定' },
    el('header', {}, el('h2', {}, '錄影設定'), close),
    el('div', { class: 'side-body' },
      el('section', { class: 'cfg-now' },
        el('h3', {}, names.a), stateLine.a,
        el('h3', {}, names.b), stateLine.b,
      ),
      el('h3', {}, '套用到'),
      seg,
      ...fields,
      apply,
      el('p', { class: 'note' }, '錄影中推送的設定，會在那一鏡停錄後才套用。換解析度、格率或麥克風處理時，演員那邊的畫面會閃一下。'),
      el('h3', {}, '現場'),
      el('label', { class: 'check', for: 'cfg-autosync' }, autoSync, el('span', {}, '開錄後自動送同步標記（閃白加嗶聲）')),
      el('label', { class: 'check', for: 'cfg-countdown' }, countdown, el('span', {}, '開錄後在所有人畫面倒數 3、2、1、ACTION')),
      el('label', { class: 'field', for: 'cfg-cuttail' }, el('span', {}, '喊 CUT 之後，再多錄幾秒才停'), cutTail),
    ),
  );
  syncForm();

  return {
    root,
    get isOpen() { return !root.hidden; },
    toggle() { root.hidden = !root.hidden; return !root.hidden; },
    close() { root.hidden = true; },
    /** 更新某位演員回報的狀態 */
    setState(role, { cfg, pend, w, h, fps, cap, recW, recH }) {
      if (!cfg) { stateLine[role].textContent = '還沒連上'; return; }
      const parts = [`要求：${describeSettings(cfg)}`];
      if (cap?.w && cap?.h) parts.push(`這顆相機最高：${Math.max(cap.w, cap.h)}×${Math.min(cap.w, cap.h)}${cap.fps ? `，${Math.round(cap.fps)} 格` : ''}`);
      if (w && h) parts.push(`相機實際：${w}×${h}，${fps ? `${Math.round(fps * 100) / 100} 格` : '格率未知'}`);
      // 格率不換算：相機沒照設定給，檔案就是相機給的格率，要讓導演知道
      const fpsOff = fps && Math.abs(fps - cfg.fps) > 0.05;
      const resOff = typeof cfg.res === 'number' && w && h && Math.min(w, h) < cfg.res - 1;
      if (recW && recH) parts.push(`這一鏡錄出：${recW}×${recH}`);
      if (pend) parts.push('有新設定，停錄後套用');
      const warn = [];
      if (fpsOff) warn.push(`相機給的是 ${Math.round(fps * 100) / 100} 格，不是 ${cfg.fps} 格。智子不換算，檔案就是 ${Math.round(fps * 100) / 100} 格`);
      if (resOff) warn.push(`相機給不到 ${cfg.res}p，只有 ${Math.min(w, h)}p`);
      stateLine[role].replaceChildren(
        ...parts.flatMap((t, i) => (i ? [el('br'), t] : [t])),
        ...warn.flatMap((t) => [el('br'), el('strong', { class: 'cfg-warn' }, t)]),
      );
    },
  };
}

/**
 * 場記面板
 * @param {ReturnType<import('../takelog.js').createTakeLog>} log
 * @param {{ names:{a,b}, sessionName:string }} o
 */
export function createLogPanel(log, { names, sessionName, onClose }) {
  const list = el('ol', { class: 'log-list' });
  const empty = el('p', { class: 'chat-empty' }, '還沒有錄過任何一鏡');
  const exportBtn = el('button', { type: 'button', class: 'btn small' }, '匯出 CSV');
  const close = el('button', { type: 'button', class: 'btn small ghost' }, '關閉');
  const root = el('aside', { class: 'side-panel', hidden: true, 'aria-label': '場記' },
    el('header', {}, el('h2', {}, '場記'), el('div', { class: 'chat-viewer-actions' }, exportBtn, close)),
    empty,
    list,
  );
  close.addEventListener('click', () => { root.hidden = true; onClose?.(); });

  exportBtn.addEventListener('click', () => {
    const entries = log.list();
    if (!entries.length) { toast('還沒有可以匯出的紀錄'); return; }
    const blob = new Blob([toCSV(entries, names)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const d = new Date();
    const a = el('a', { href: url, download: `場記_${cleanText(sessionName, 30).replace(/[\\/:*?"<>|\s]+/g, '') || '智子'}_${d.getMonth() + 1}${String(d.getDate()).padStart(2, '0')}.csv` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  });

  const row = (e) => {
    const dur = fmtMs((e.stop || e.start) - e.start);
    const t = new Date(e.start);
    const when = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    const verdicts = el('div', { class: 'seg small', role: 'radiogroup', 'aria-label': '判定' },
      VERDICTS.map(([v, text]) => {
        const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(e.verdict === v), dataset: { v } }, text);
        b.addEventListener('click', () => log.update(e.id, { verdict: e.verdict === v ? '' : v }));
        return b;
      }));
    const note = el('input', { type: 'text', class: 'log-note', value: e.note || '', maxlength: 120, placeholder: '備註', 'aria-label': `第 ${e.scene} 場第 ${e.takeNo} 鏡的備註` });
    note.addEventListener('change', () => log.update(e.id, { note: cleanText(note.value, 120) }));
    const files = ['a', 'b'].map((r) => {
      const names_ = e.files?.[r] || [];
      const status = e.result?.[r] === 'failed' ? '沒有回應' : names_.length ? names_.join('、') : '等待檔名';
      const spec = e.specs?.[r];
      return el('li', { class: e.result?.[r] === 'failed' || /掉了/.test(spec || '') ? 'danger-text' : '' },
        `${names[r]}：${status}`, spec ? el('br') : null, spec ? `　${spec}` : null);
    });
    return el('li', { class: `log-row verdict-${e.verdict || 'none'}` },
      el('div', { class: 'log-head' },
        el('strong', {}, `場 ${e.scene}　鏡 ${e.takeNo}`),
        el('span', { class: 'note' }, `${when} 開始，${dur}`),
      ),
      verdicts,
      e.marks?.length ? el('p', { class: 'log-marks' }, `打點：${e.marks.map(fmtMs).join('、')}`) : null,
      note,
      el('ul', { class: 'log-files' }, files),
    );
  };

  const render = () => {
    const entries = log.list().slice().reverse();
    empty.hidden = entries.length > 0;
    // 正在輸入備註時不要整個重畫，免得游標跳掉
    if (root.contains(document.activeElement) && document.activeElement.classList.contains('log-note')) return;
    list.replaceChildren(...entries.map(row));
  };
  log.addEventListener('change', render);
  render();

  return {
    root,
    get isOpen() { return !root.hidden; },
    toggle() { root.hidden = !root.hidden; if (!root.hidden) render(); return !root.hidden; },
    close() { root.hidden = true; },
  };
}
