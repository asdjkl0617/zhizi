// 智子：網路訊號格（監看畫面、小畫面、在線名單共用）

import { el } from '../util.js';

export const LEVEL_TEXT = { 3: '良好', 2: '普通', 1: '很弱' };

/** 三格訊號圖示；level 0 是沒有訊號，null 是還不知道 */
export function signalBars() {
  const bars = [1, 2, 3].map(() => el('i'));
  const root = el('span', { class: 'sig', role: 'img', dataset: { level: '' }, 'aria-label': '網路狀況未知' }, bars);
  return {
    root,
    set(level, text = '') {
      const next = level === null ? '' : String(level);
      if (root.dataset.level !== next) root.dataset.level = next;
      const label = text || (level ? `網路${LEVEL_TEXT[level]}` : level === 0 ? '沒有訊號' : '網路狀況未知');
      if (root.getAttribute('aria-label') !== label) root.setAttribute('aria-label', label);
    },
  };
}
