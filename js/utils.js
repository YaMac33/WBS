/* 共通ユーティリティ（日付・書式・DOM・ダイアログ・通知・アイコン） */
(function (global) {
  'use strict';
  const WBS = (global.WBS = global.WBS || {});

  /* ---------- 日付（すべて YYYY-MM-DD 文字列で扱い、タイムゾーンの影響を受けない） ---------- */
  const DAY = 86400000;
  const pad = (n) => String(n).padStart(2, '0');

  function toDayNumber(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / DAY);
  }
  function fromDayNumber(n) {
    const d = new Date(n * DAY);
    return `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  function isIsoDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const year = Number(value.slice(0, 4));
    return year >= 1900 && year <= 2999 && fromDayNumber(toDayNumber(value)) === value;
  }
  function localDate(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  const today = () => localDate(new Date());
  const addDays = (iso, days) => fromDayNumber(toDayNumber(iso) + days);
  const diffDays = (from, to) => toDayNumber(to) - toDayNumber(from);

  const formatDate = (iso) => (iso ? iso.replace(/-/g, '/') : '');
  function formatDateTime(isoDateTime) {
    if (!isoDateTime) return '';
    const d = new Date(isoDateTime);
    if (Number.isNaN(d.getTime())) return '';
    return `${formatDate(localDate(d))} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  /* ---------- 数値 ---------- */
  const round1 = (n) => Math.round((Number(n) + Number.EPSILON) * 10) / 10;
  const formatEffort = (n) => (round1(n || 0) + 0).toFixed(1);
  const formatSigned = (n) => {
    const r = round1(n || 0);
    return (r > 0 ? '+' : r < 0 ? '-' : '±') + Math.abs(r).toFixed(1);
  };
  /** 未完了なのに「100%」、着手済みなのに「0%」と表示しないように丸める */
  function roundProgress(p) {
    if (p >= 100) return 100;
    if (p <= 0) return 0;
    return Math.min(99, Math.max(1, Math.round(p)));
  }
  const formatPercent = (p) => `${roundProgress(p || 0)}%`;

  /* ---------- 文字列・ID ---------- */
  const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);
  function uid(prefix) {
    const c = global.crypto;
    let id;
    if (c && c.randomUUID) id = c.randomUUID();
    else {
      const bytes = c.getRandomValues(new Uint8Array(16));
      id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return `${prefix}-${id}`;
  }

  /* ---------- 利用者に見せるエラー ---------- */
  class UserError extends Error {}

  /* ---------- DOM ---------- */
  const $ = (selector, root) => (root || document).querySelector(selector);
  const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));
  function el(html) {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }

  const ICONS = {
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    list: '<path d="M4 6h16M8 12h12M12 18h8"/>',
    gantt: '<path d="M4 6h8M8 12h9M13 18h7"/><path d="M3 3v18" opacity=".45"/>',
    members: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4M18.5 15c1.6.9 2.7 2.6 3 5"/>',
    chart: '<path d="M4 20V4M4 20h16"/><path d="m7.5 14 4-4.5 3 2.5L20 6.5"/>',
    settings: '<ellipse cx="12" cy="5.5" rx="7.5" ry="2.7"/><path d="M4.5 5.5v13c0 1.5 3.4 2.7 7.5 2.7s7.5-1.2 7.5-2.7v-13M4.5 12c0 1.5 3.4 2.7 7.5 2.7s7.5-1.2 7.5-2.7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    download: '<path d="M12 4v11M7.5 11 12 15.5 16.5 11M4 20h16"/>',
    upload: '<path d="M12 16V5M7.5 9 12 4.5 16.5 9M4 20h16"/>',
    more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
    grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="2.6"/>',
    chevron: '<path d="m9 6 6 6-6 6"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
    filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
    columns: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9.2 4.5v15M14.8 4.5v15"/>',
    undo: '<path d="M8 5 4 9l4 4"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
    redo: '<path d="m16 5 4 4-4 4"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
    alert: '<path d="M12 4 2.8 20h18.4z"/><path d="M12 10v4.5M12 17.2v.1"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    flag: '<path d="M5 21V4M5 5h13l-3 4 3 4H5"/>',
    folder: '<path d="M3.5 18V6a1.5 1.5 0 0 1 1.5-1.5h4.5l2 2.5H19A1.5 1.5 0 0 1 20.5 8.5V18a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z"/>',
    table: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M3.5 14.5h17M10 9.5v10"/>',
  };
  const icon = (name) =>
    `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;

  /* ---------- 通知 ---------- */
  function toast(message, type) {
    let host = $('#toasts');
    if (!host) return;
    // モーダル表示中は dialog の中に出さないと背面に隠れる
    const dialogs = $$('dialog[open]');
    (dialogs[dialogs.length - 1] || document.body).append(host);
    const node = el(`<div class="toast ${type || 'info'}" role="${type === 'error' ? 'alert' : 'status'}"></div>`);
    node.textContent = message;
    host.append(node);
    setTimeout(() => node.remove(), type === 'error' ? 8000 : 4000);
  }

  /* ---------- ダイアログ ----------
   * open({title, body, actions:[{id,label,kind,validate}], size}) → Promise<{action, dialog}|null>
   * validate がエラー（throw / false）の場合は閉じない。
   */
  function openDialog({ title, body, actions, size, onOpen }) {
    return new Promise((resolve) => {
      const dlg = el(`<dialog class="dialog ${size || ''}" aria-label="${esc(title)}">
        <form method="dialog" novalidate>
          <header><h2>${esc(title)}</h2><button type="button" class="btn icon-btn" data-dismiss aria-label="閉じる">${icon('close')}</button></header>
          <div class="dialog-body"></div>
          <p class="dialog-error" role="alert" hidden></p>
          <footer></footer>
        </form></dialog>`);
      const bodyHost = $('.dialog-body', dlg);
      if (typeof body === 'string') bodyHost.innerHTML = body;
      else if (body) bodyHost.append(body);
      const footer = $('footer', dlg);
      const errorHost = $('.dialog-error', dlg);
      let done = false;
      let running = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        const host = $('#toasts', dlg);
        if (host) document.body.append(host);
        dlg.close();
        dlg.remove();
        resolve(result);
      };
      const run = async (action) => {
        if (running) return;
        running = true;
        errorHost.hidden = true;
        try {
          const value = action.validate ? await action.validate(dlg) : true;
          if (value === false) return;
          finish({ action: action.id, value });
        } catch (error) {
          if (!(error instanceof UserError)) console.error(error);
          errorHost.textContent = error.message || String(error);
          errorHost.hidden = false;
        } finally {
          running = false;
        }
      };
      (actions || []).forEach((action) => {
        const button = el(`<button type="${action.kind === 'primary' || action.kind === 'danger' ? 'submit' : 'button'}" class="btn ${action.kind || ''}" data-action="${esc(action.id)}">${esc(action.label)}</button>`);
        button.addEventListener('click', (event) => {
          event.preventDefault();
          if (action.cancel) finish(null);
          else run(action);
        });
        footer.append(button);
      });
      // Enter での送信は submit ボタンの click に変換されるため、form 側では閉じさせない
      $('form', dlg).addEventListener('submit', (event) => event.preventDefault());
      dlg.addEventListener('cancel', (event) => {
        event.preventDefault();
        if (!running) finish(null);
      });
      $('[data-dismiss]', dlg).addEventListener('click', () => !running && finish(null));
      document.body.append(dlg);
      dlg.showModal();
      if (onOpen) onOpen(dlg);
      const focusTarget = $('[autofocus]', dlg);
      if (focusTarget) focusTarget.focus();
    });
  }

  async function confirmDialog({ title, message, details, okLabel, danger }) {
    const body = el('<div></div>');
    const p = el('<p class="confirm-message"></p>');
    p.textContent = message;
    body.append(p);
    if (details) body.append(el(`<div class="confirm-details">${details}</div>`));
    const result = await openDialog({
      title,
      body,
      size: 'small',
      actions: [
        { id: 'cancel', label: 'キャンセル', cancel: true },
        { id: 'ok', label: okLabel || 'OK', kind: danger ? 'danger' : 'primary' },
      ],
    });
    return !!result;
  }

  /* ---------- ポップアップメニュー ---------- */
  let openMenuNode = null;
  function closeMenu() {
    if (openMenuNode) openMenuNode.remove();
    openMenuNode = null;
  }
  function openMenu(anchor, items) {
    closeMenu();
    const menu = el('<div class="menu" role="menu"></div>');
    items.forEach((item) => {
      if (item === '-') return menu.append(el('<hr>'));
      const button = el(`<button type="button" role="menuitem" class="${item.danger ? 'danger' : ''}">${icon(item.icon || '')}<span>${esc(item.label)}</span>${item.hint ? `<kbd>${esc(item.hint)}</kbd>` : ''}</button>`);
      button.disabled = !!item.disabled;
      button.addEventListener('click', () => {
        closeMenu();
        item.run();
      });
      menu.append(button);
    });
    document.body.append(menu);
    const rect = anchor.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8))}px`;
    const below = rect.bottom + 4;
    menu.style.top = `${below + menu.offsetHeight > innerHeight - 8 ? Math.max(8, rect.top - menu.offsetHeight - 4) : below}px`;
    openMenuNode = menu;
    menu.anchor = anchor;
    menu.anchorTop = rect.top;
    const first = $('button:not(:disabled)', menu);
    if (first) first.focus();
    menu.addEventListener('keydown', (event) => {
      const buttons = $$('button:not(:disabled)', menu);
      const index = buttons.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') buttons[(index + 1) % buttons.length].focus();
      else if (event.key === 'ArrowUp') buttons[(index - 1 + buttons.length) % buttons.length].focus();
      else if (event.key === 'Escape') {
        closeMenu();
        if (anchor.isConnected) anchor.focus();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    });
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', (event) => {
      if (openMenuNode && !openMenuNode.contains(event.target)) closeMenu();
    });
    // メニューを開いた行がスクロールで動いたら閉じる
    document.addEventListener('scroll', () => {
      if (openMenuNode && openMenuNode.anchorTop !== openMenuNode.anchor.getBoundingClientRect().top) closeMenu();
    }, true);
  }

  WBS.utils = {
    toDayNumber, fromDayNumber, isIsoDate, localDate, today, addDays, diffDays, formatDate, formatDateTime,
    round1, formatEffort, formatSigned, roundProgress, formatPercent,
    esc, uid, UserError, $, $$, el, icon, toast, openDialog, confirmDialog, openMenu, closeMenu,
  };
})(typeof window !== 'undefined' ? window : globalThis);
