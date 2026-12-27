// 智子：現場口令（無聲的 Action 倒數、CUT）
//
// 深夜拍攝不能出聲，導演改用畫面喊口令：
// - Action：開錄確認後，所有人畫面同時出現 3、2、1、ACTION
// - CUT：導演按住半秒，所有人畫面同時出現 CUT；錄影會再多錄幾秒才停
// - 停電：導演按住半秒，組員和導演的畫面同時出現「準備停電」、3、2、1、「停電」，兩地一起關燈。
//   演員不會看到，驚嚇才會是真的
//
// 導演、組員、兩位演員共用這個元件。畫面只疊一層半透明的暗幕，
// 演員還看得到對方；錄影紅框（z-index 40）留在最上面，不會被蓋住。

import { el } from '../util.js';

const COUNT_MS = 1000; // 每個數字停一秒
const ACTION_MS = 1200; // ACTION 停留時間
const CUT_MS = 2200; // CUT 停留時間

/** 停電口令的時間表（毫秒）：先看到「準備停電」2 秒，再倒數；「停電」出現的那一刻關燈 */
const BLACKOUT = [[0, '準備停電', 'ready'], [2000, '3', 'count'], [3000, '2', 'count'], [4000, '1', 'count'], [5000, '停電', 'off']];
export const BLACKOUT_AT_MS = 5000;
const BLACKOUT_END_MS = 6800;

export function createCueOverlay({ onWord } = {}) {
  const word = el('span', { class: 'cue-word' });
  const root = el('div', { class: 'cue-overlay', hidden: true, role: 'status', 'aria-live': 'assertive' }, word);
  let timers = [];

  const clear = () => { timers.forEach(clearTimeout); timers = []; };
  const show = (text, kind) => {
    root.hidden = false;
    root.dataset.kind = kind;
    word.textContent = text;
    onWord?.(text);
    // 每換一個字重新播一次放大動畫
    word.classList.remove('pop');
    void word.offsetWidth;
    word.classList.add('pop');
  };
  const hide = () => { root.hidden = true; root.dataset.kind = ''; onWord?.(''); };

  return {
    root,
    /** 3、2、1、ACTION，總長約 4.2 秒 */
    countdown() {
      clear();
      ['3', '2', '1'].forEach((n, i) => timers.push(setTimeout(() => show(n, 'count'), i * COUNT_MS)));
      timers.push(setTimeout(() => show('ACTION', 'action'), 3 * COUNT_MS));
      timers.push(setTimeout(hide, 3 * COUNT_MS + ACTION_MS));
    },
    /** CUT，約 2.2 秒；倒數途中喊 CUT 也會直接蓋過 */
    cut() {
      clear();
      show('CUT', 'cut');
      timers.push(setTimeout(hide, CUT_MS));
    },
    /**
     * 停電倒數。late：這台比別人晚多少毫秒收到（網路塞車），直接跳到現在該顯示的那一格，
     * 兩地的「停電」才會在同一刻出現。
     */
    blackout(late = 0) {
      clear();
      BLACKOUT.forEach(([t, text, kind], i) => {
        const next = BLACKOUT[i + 1]?.[0] ?? BLACKOUT_END_MS;
        if (next <= late) return; // 這一格已經過了
        timers.push(setTimeout(() => show(text, `blackout-${kind}`), Math.max(0, t - late)));
      });
      timers.push(setTimeout(hide, Math.max(0, BLACKOUT_END_MS - late)));
    },
    destroy() { clear(); },
  };
}

/** 倒數總長（毫秒），導演端用來安排之後的事 */
export const COUNTDOWN_TOTAL_MS = 3 * COUNT_MS + ACTION_MS;
