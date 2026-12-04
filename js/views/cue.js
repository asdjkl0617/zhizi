// 智子：現場口令（無聲的 Action 倒數、CUT）
//
// 深夜拍攝不能出聲，導演改用畫面喊口令：
// - Action：開錄確認後，所有人畫面同時出現 3、2、1、ACTION
// - CUT：導演按住半秒，所有人畫面同時出現 CUT；錄影會再多錄幾秒才停
//
// 導演、組員、兩位演員共用這個元件。畫面只疊一層半透明的暗幕，
// 演員還看得到對方；錄影紅框（z-index 40）留在最上面，不會被蓋住。

import { el } from '../util.js';

const COUNT_MS = 1000; // 每個數字停一秒
const ACTION_MS = 1200; // ACTION 停留時間
const CUT_MS = 2200; // CUT 停留時間

export function createCueOverlay() {
  const word = el('span', { class: 'cue-word' });
  const root = el('div', { class: 'cue-overlay', hidden: true, role: 'status', 'aria-live': 'assertive' }, word);
  let timers = [];

  const clear = () => { timers.forEach(clearTimeout); timers = []; };
  const show = (text, kind) => {
    root.hidden = false;
    root.dataset.kind = kind;
    word.textContent = text;
    // 每換一個字重新播一次放大動畫
    word.classList.remove('pop');
    void word.offsetWidth;
    word.classList.add('pop');
  };
  const hide = () => { root.hidden = true; root.dataset.kind = ''; };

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
    destroy() { clear(); },
  };
}

/** 倒數總長（毫秒），導演端用來安排之後的事 */
export const COUNTDOWN_TOTAL_MS = 3 * COUNT_MS + ACTION_MS;
