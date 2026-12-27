// 智子：選身分
//
// 大家共用同一條連結，打開後在這裡選自己是誰，進同一間房間。裝置常常會換，所以每次打開都要選。
// 進去之後網址會帶著身分：錄影途中頁面被重新整理，會直接回到原本的位置，不用再選一次。

import { ROLE, STORE } from '../config.js';
import { roleHash, recallRoom, listSessions } from '../links.js';
import { el, mount, toast, storage, cleanText } from '../util.js';

export function renderPicker(app, params) {
  document.body.dataset.theme = 'sophon';
  document.title = '智子';
  const last = recallRoom()?.last || '';
  const suffix = params.mock ? '&mock=1' : '';
  const go = (role) => {
    const hash = roleHash(role, params);
    if (hash) location.hash = hash + suffix;
    return !!hash;
  };

  const option = (role, name, note) => {
    const button = el('button', { type: 'button', class: 'pick' },
      el('span', { class: 'pick-dot', 'aria-hidden': 'true' }),
      el('span', { class: 'pick-text' }, el('strong', {}, name), el('span', {}, note)),
      last === role ? el('span', { class: 'pick-last' }, '上次') : null,
    );
    return button;
  };

  const a = option(ROLE.A, params.nameA, '戶外演員');
  const b = option(ROLE.B, params.nameB, '房間演員');
  const c = option(ROLE.CREW, '組員', '看畫面、收口令');
  const d = option(ROLE.DIRECTOR, '導演', '監看、開錄、喊 CUT');
  a.addEventListener('click', () => go(ROLE.A));
  b.addEventListener('click', () => go(ROLE.B));

  // 組員：在這裡填名字，導演的在線名單才認得出是誰
  const nameInput = el('input', { id: 'pick-name', type: 'text', maxlength: 10, autocomplete: 'off', placeholder: '例如：收音', value: storage.get(STORE.crewName, '') || '' });
  const enter = el('button', { type: 'button', class: 'btn primary' }, '進入');
  const crewForm = el('div', { class: 'pick-more', hidden: true },
    el('label', { class: 'field', for: 'pick-name' }, el('span', {}, '你的名字或職位'), nameInput), enter);
  const submitCrew = () => {
    const name = cleanText(nameInput.value, 10);
    if (!name) { nameInput.focus(); toast('先填一下你的名字或職位', { tone: 'error' }); return; }
    storage.set(STORE.crewName, name);
    go(ROLE.CREW);
  };
  enter.addEventListener('click', submitCrew);
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) submitCrew(); });

  // 導演：共用連結不含開錄的權限，這台要先用導演連結進去過一次
  const directorHelp = el('p', { class: 'pick-more note', hidden: true }, '這台還沒有導演權限。請用導演的裝置打開首頁，掃「導演」那一列的 QR Code，做一次就好。');

  const expand = (button, box) => {
    for (const [btn, other] of [[c, crewForm], [d, directorHelp]]) {
      const on = btn === button && box.hidden;
      other.hidden = !on;
      btn.setAttribute('aria-expanded', String(on));
    }
  };
  c.setAttribute('aria-expanded', 'false');
  c.addEventListener('click', () => { expand(c, crewForm); if (!crewForm.hidden && !nameInput.value) nameInput.focus(); });
  d.addEventListener('click', () => { if (!go(ROLE.DIRECTOR)) expand(d, directorHelp); });

  const canManage = listSessions().some((s) => s.room === params.room);
  mount(app, el('div', { class: 'picker' },
    el('header', {},
      el('div', { class: 'mark', 'aria-hidden': 'true' }, el('span', { class: 'mark-dot' })),
      el('h1', {}, params.name || '智子'),
    ),
    el('h2', {}, '你是誰？'),
    el('div', { class: 'pick-list' }, a, b, c, crewForm, d, directorHelp),
    canManage ? el('a', { class: 'switch-id', href: '#/' }, '房間與分享連結') : null,
  ));
  return () => {};
}
