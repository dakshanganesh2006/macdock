'use strict';

(() => {
  const boot = window.MACDOCK_BOOT;
  if (!boot || typeof boot.token !== 'string' || !boot.token || !boot.deviceId) {
    window.location.replace('/');
    return;
  }

  const $ = (id) => document.getElementById(id);
  const base = typeof boot.base === 'string' && boot.base ? boot.base : `/d/${boot.deviceId}`;
  const PAGE_SIZE = Number(boot.limits?.pageSize) || 20;
  const MAX_PAGES = Number(boot.limits?.maxPages) || 10;

  const el = {
    app: $('app'),
    statusPill: $('statusPill'),
    statusText: $('statusText'),
    themeBtn: $('themeBtn'),
    editBtn: $('editBtn'),
    editText: $('editText'),
    addBtn: $('addBtn'),
    lockAllBtn: $('lockAllBtn'),
    homeTip: $('homeTip'),
    dismissTip: $('dismissTip'),
    offlineBanner: $('offlineBanner'),
    offlineText: $('offlineText'),
    retryBtn: $('retryBtn'),
    loadingState: $('loadingState'),
    errorState: $('errorState'),
    errorTitle: $('errorTitle'),
    errorText: $('errorText'),
    errorHint: $('errorHint'),
    errorRetry: $('errorRetry'),
    errorPair: $('errorPair'),
    emptyState: $('emptyState'),
    emptyTitle: $('emptyTitle'),
    emptyText: $('emptyText'),
    emptyAdd: $('emptyAdd'),
    emptyRescan: $('emptyRescan'),
    dockArea: $('dockArea'),
    scroller: $('scroller'),
    pages: $('pages'),
    dots: $('dots'),
    controls: $('controls'),
    muteBtn: $('muteBtn'),
    volumeSlider: $('volumeSlider'),
    volumeValue: $('volumeValue'),
    prevBtn: $('prevBtn'),
    playBtn: $('playBtn'),
    nextBtn: $('nextBtn'),
    sleepBtn: $('sleepBtn'),
    editBar: $('editBar'),
    editTitle: $('editTitle'),
    editHint: $('editHint'),
    moveLeftBtn: $('moveLeftBtn'),
    moveRightBtn: $('moveRightBtn'),
    removeBtn: $('removeBtn'),
    searchOverlay: $('searchOverlay'),
    searchInput: $('searchInput'),
    searchMeta: $('searchMeta'),
    closeSearch: $('closeSearch'),
    rescanBtn: $('rescanBtn'),
    rescanText: $('rescanText'),
    appList: $('appList'),
    actionOverlay: $('actionOverlay'),
    actionIcon: $('actionIcon'),
    actionTitle: $('actionTitle'),
    actionSub: $('actionSub'),
    actionButtons: $('actionButtons'),
    actionCancel: $('actionCancel'),
    confirmOverlay: $('confirmOverlay'),
    confirmBadge: $('confirmBadge'),
    confirmTitle: $('confirmTitle'),
    confirmMessage: $('confirmMessage'),
    confirmHint: $('confirmHint'),
    confirmCancel: $('confirmCancel'),
    confirmOk: $('confirmOk'),
    toast: $('toast'),
    toastText: $('toastText'),
    toastAction: $('toastAction'),
    toastClose: $('toastClose'),
  };

  const state = {
    apps: new Map(),
    pages: [],
    running: new Set(),
    volume: null,
    volumeError: null,
    scannedAt: null,
    scanErrorCount: 0,
    iconVersion: String(boot.version || '1'),
    limits: { pageSize: PAGE_SIZE, maxPages: MAX_PAGES },
    ready: false,
    loading: false,
    view: 'loading',
    editing: false,
    selectedId: null,
    actionAppId: null,
    connection: 'connecting',
    unauthorized: false,
    pageIndex: 0,
    layoutGeneration: 0,
    layoutBusy: 0,
    suppressClickUntil: 0,
    theme: document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark',
    volumeSeq: 0,
  };

  const socketState = {
    ws: null,
    attempts: 0,
    reconnectTimer: null,
    heartbeatTimer: null,
    lastMessageAt: 0,
    hiddenAt: 0,
    lastBootstrapAt: 0,
  };

  let layoutChain = Promise.resolve();
  let toastTimer = null;
  let rescanning = false;
  let confirmResolve = null;
  let scrollRaf = 0;
  let pressTimer = null;
  let pressStart = null;
  let pressId = null;
  let longPressReady = false;

  const overlayStack = [];
  const focusReturn = new WeakMap();

  class ApiError extends Error {
    constructor(code, message, status = 0, hint = '') {
      super(message);
      this.name = 'ApiError';
      this.code = code;
      this.status = status;
      this.hint = hint;
    }
  }

  async function api(path, { method = 'GET', body = undefined, timeout = 20000 } = {}) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeout);
    let response;
    try {
      response = await fetch(path, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          'X-MacDock-Token': boot.token,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      throw new ApiError(
        'NETWORK',
        err?.name === 'AbortError' ? 'The Mac took too long to answer.' : 'Can’t reach your Mac.',
        0,
      );
    } finally {
      window.clearTimeout(timer);
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (response.status === 401) {
      handleUnauthorized();
      throw new ApiError('UNAUTHORIZED', 'This pairing token is no longer valid.', 401);
    }
    if (!response.ok) {
      const error = payload?.error || {};
      throw new ApiError(
        error.code || `HTTP_${response.status}`,
        error.message || 'The Mac could not complete that request.',
        response.status,
        error.hint || '',
      );
    }
    if (!payload) throw new ApiError('BAD_RESPONSE', 'The Mac sent an unreadable response.', 500);
    return payload;
  }

  // ---------- Small helpers ----------

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function chunk(items, size) {
    const out = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
  }

  function clonePages(pages) {
    return pages.map((page) => page.slice());
  }

  function sanitisePages(rawPages, apps) {
    const flat = [];
    const seen = new Set();
    for (const page of Array.isArray(rawPages) ? rawPages : []) {
      if (!Array.isArray(page)) continue;
      for (const id of page) {
        if (typeof id !== 'string' || seen.has(id) || !apps.has(id)) continue;
        seen.add(id);
        flat.push(id);
      }
    }
    return chunk(flat, PAGE_SIZE);
  }

  function favourites() {
    return state.pages.flat().filter((id) => state.apps.has(id));
  }

  function appById(id) {
    return state.apps.get(id) || null;
  }

  function firstGrapheme(name) {
    const char = Array.from(String(name || '').trim())[0] || '?';
    return char.toUpperCase();
  }

  function tileColor(id) {
    let hash = 0;
    for (let i = 0; i < id.length; i += 1) {
      hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
    }
    return hash % 6;
  }

  function iconUrl(id) {
    return `${base}/icon/${encodeURIComponent(id)}?v=${encodeURIComponent(state.iconVersion)}`;
  }

  function iconMarkup(app, { dot = true, className = '' } = {}) {
    const hasIcon = Boolean(app.hasIcon);
    const classes = [
      'app-icon',
      hasIcon ? 'has-icon' : 'no-icon',
      `tile-${tileColor(app.id)}`,
      className,
    ]
      .filter(Boolean)
      .join(' ');
    return (
      `<span class="${classes}">` +
      (hasIcon
        ? `<img src="${iconUrl(app.id)}" alt="" loading="lazy" decoding="async" draggable="false">`
        : '') +
      `<span class="letter" aria-hidden="true">${escapeHtml(firstGrapheme(app.name))}</span>` +
      (dot ? '<span class="running-dot" aria-hidden="true"></span>' : '') +
      '</span>'
    );
  }

  function wireIconFallbacks(root) {
    root.querySelectorAll('.app-icon img').forEach((img) => {
      img.addEventListener(
        'error',
        () => {
          img.closest('.app-icon')?.classList.add('img-broken');
        },
        { once: true },
      );
    });
  }

  function haptic(duration = 12) {
    try {
      navigator.vibrate?.(duration);
    } catch {
      // Not supported on iOS; harmless.
    }
  }

  function isSheetOpen() {
    return document.body.classList.contains('is-locked');
  }

  // ---------- Theme ----------

  function applyTheme(theme, persist = false) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    const dark = state.theme === 'dark';
    el.themeBtn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0b0d12' : '#eef2fa');
    if (persist) {
      try {
        localStorage.setItem('macdock-theme', state.theme);
      } catch {
        // Private browsing can reject storage.
      }
    }
  }

  function toggleTheme() {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark', true);
  }

  // ---------- Views ----------

  function setView(view) {
    state.view = view;
    el.loadingState.hidden = view !== 'loading';
    el.errorState.hidden = view !== 'error';
    el.emptyState.hidden = view !== 'empty';
    el.dockArea.hidden = view !== 'dock';
    updateFooters();
  }

  function updateFooters() {
    const dockVisible = state.view === 'dock' || state.view === 'empty';
    el.controls.hidden = !dockVisible || state.editing;
    el.editBar.hidden = !(state.view === 'dock' && state.editing);
  }

  function showError(title, message, { pairOnly = false, hint = '' } = {}) {
    el.errorTitle.textContent = title;
    el.errorText.textContent = message;
    el.errorHint.textContent = hint;
    el.errorHint.hidden = !hint;
    el.errorRetry.hidden = Boolean(pairOnly);
    setView('error');
  }

  function showLoading() {
    setView('loading');
  }

  function showDockOrEmpty() {
    if (favourites().length) setView('dock');
    else setView('empty');
  }

  // ---------- Toast ----------

  function hideToast() {
    window.clearTimeout(toastTimer);
    toastTimer = null;
    el.toast.hidden = true;
    el.toastAction.hidden = true;
    el.toastAction.onclick = null;
  }

  function showToast(message, { type = 'info', actionLabel = '', onAction = null, duration = 3600 } = {}) {
    window.clearTimeout(toastTimer);
    el.toastText.textContent = message;
    el.toast.dataset.type = type;
    el.toast.hidden = false;
    if (actionLabel) {
      el.toastAction.hidden = false;
      el.toastAction.textContent = actionLabel;
      el.toastAction.onclick = () => {
        hideToast();
        try {
          onAction?.();
        } catch {
          // The action is best-effort.
        }
      };
    } else {
      el.toastAction.hidden = true;
      el.toastAction.onclick = null;
    }
    toastTimer = window.setTimeout(hideToast, duration);
  }

  function reportError(err, fallback = 'Something went wrong') {
    if (!err || err.code === 'UNAUTHORIZED') return;
    if (err.code === 'NETWORK') {
      showToast('Mac unreachable. Check the Wi-Fi and that MacDock is running.', {
        type: 'error',
        duration: 5200,
      });
      return;
    }
    if (err.hint || /AUTOMATION|QUIT_FAILED|LAUNCH_FAILED|SLEEP_FAILED/.test(err.code || '')) {
      showAlert('The Mac needs your attention', err.message || fallback, err.hint || '');
      return;
    }
    showToast(err.message || fallback, { type: 'error', duration: 4600 });
  }

  // ---------- Overlays ----------

  function focusables(root) {
    return [...root.querySelectorAll(
      'button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), [href], [tabindex]:not([tabindex="-1"])',
    )].filter((node) => node.offsetParent !== null || node === document.activeElement);
  }

  function openOverlay(overlay, focusTarget = null) {
    if (!overlay || !overlay.hidden) {
      focusTarget?.focus?.();
      return;
    }
    focusReturn.set(overlay, document.activeElement);
    overlay.hidden = false;
    overlayStack.push(overlay);
    document.body.classList.add('is-locked');
    const target = focusTarget || focusables(overlay)[0] || overlay;
    // Focus synchronously so iOS shows the keyboard inside a tap gesture.
    try {
      target.focus({ preventScroll: true });
    } catch {
      target.focus?.();
    }
    window.setTimeout(() => {
      if (!overlay.hidden) {
        try {
          target.focus({ preventScroll: true });
        } catch {
          target.focus?.();
        }
      }
    }, 60);
  }

  function closeOverlay(overlay) {
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    const index = overlayStack.indexOf(overlay);
    if (index >= 0) overlayStack.splice(index, 1);
    if (!overlayStack.length) document.body.classList.remove('is-locked');
    if (overlay === el.actionOverlay) state.actionAppId = null;
    if (overlay === el.confirmOverlay && confirmResolve) {
      const resolve = confirmResolve;
      confirmResolve = null;
      resolve(false);
    }
    const previous = focusReturn.get(overlay);
    focusReturn.delete(overlay);
    if (!overlayStack.length && previous && previous.isConnected) {
      window.setTimeout(() => {
        try {
          previous.focus({ preventScroll: true });
        } catch {
          previous.focus?.();
        }
      }, 10);
    }
  }

  function closeTopOverlay() {
    const overlay = overlayStack[overlayStack.length - 1];
    if (!overlay) return false;
    if (overlay === el.confirmOverlay) {
      settleConfirm(false);
      return true;
    }
    closeOverlay(overlay);
    return true;
  }

  function trapFocus(event) {
    const overlay = overlayStack[overlayStack.length - 1];
    if (!overlay) return;
    const list = focusables(overlay);
    if (!list.length) return;
    const first = list[0];
    const last = list[list.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !overlay.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !overlay.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  function askConfirm({ title, message, hint = '', confirmLabel = 'OK', cancelLabel = 'Cancel', danger = true }) {
    return new Promise((resolve) => {
      if (confirmResolve) {
        const previous = confirmResolve;
        confirmResolve = null;
        previous(false);
      }
      confirmResolve = resolve;
      el.confirmTitle.textContent = title;
      el.confirmMessage.textContent = message;
      el.confirmHint.textContent = hint;
      el.confirmHint.hidden = !hint;
      el.confirmOk.textContent = confirmLabel;
      el.confirmOk.classList.toggle('danger', Boolean(danger));
      el.confirmOk.classList.toggle('primary', !danger);
      el.confirmCancel.textContent = cancelLabel;
      el.confirmCancel.hidden = cancelLabel === null;
      openOverlay(el.confirmOverlay, danger ? el.confirmCancel : el.confirmOk);
    });
  }

  function settleConfirm(value) {
    if (!confirmResolve) return;
    const resolve = confirmResolve;
    confirmResolve = null;
    closeOverlay(el.confirmOverlay);
    resolve(value);
  }

  function showAlert(title, message = '', hint = '') {
    el.confirmBadge.textContent = '!';
    return askConfirm({
      title,
      message,
      hint,
      confirmLabel: 'OK',
      cancelLabel: null,
      danger: false,
    });
  }

  // ---------- Rendering ----------

  function renderDock() {
    let flat = favourites();
    state.pages = chunk(flat, PAGE_SIZE);

    if (!flat.length) {
      if (state.editing) {
        state.editing = false;
        state.selectedId = null;
        applyEditingClasses();
      }
      el.emptyTitle.textContent = state.apps.size ? 'Your dock is empty' : 'No apps found';
      el.emptyText.textContent = state.apps.size
        ? 'Add the apps you use most. They launch on your Mac with one tap.'
        : 'MacDock could not read any applications. Check folder permissions, then rescan.';
      el.editBtn.disabled = true;
      el.dockArea.hidden = true;
      setView('empty');
      return;
    }

    if (state.selectedId && !flat.includes(state.selectedId)) state.selectedId = null;
    state.pageIndex = Math.min(Math.max(state.pageIndex, 0), state.pages.length - 1);

    el.pages.innerHTML = state.pages
      .map((page, pageIndex) => {
        const tiles = page
          .map((id) => {
            const app = appById(id);
            if (!app) return '';
            const running = state.running.has(id);
            const selected = state.editing && state.selectedId === id;
            const label = `${app.name}${running ? ', running' : ''}`;
            return (
              `<button type="button" class="app-tile${running ? ' is-running' : ''}${selected ? ' is-selected' : ''}" ` +
              `data-id="${escapeHtml(id)}" title="${escapeHtml(app.name)}" aria-label="${escapeHtml(label)}" ` +
              `${state.editing ? `aria-pressed="${selected}"` : ''}>` +
              `<span class="icon-shell">${iconMarkup(app)}</span>` +
              `<span class="app-name">${escapeHtml(app.name)}</span>` +
              '</button>'
            );
          })
          .join('');
        return `<div class="page" role="group" aria-label="Dock page ${pageIndex + 1}" data-page="${pageIndex}">${tiles}</div>`;
      })
      .join('');

    wireIconFallbacks(el.pages);
    renderDots();
    applyRunning();
    updateEditBar();
    el.editBtn.disabled = false;
    setView('dock');
    window.requestAnimationFrame(() => scrollToPage(state.pageIndex, false));
  }

  function renderDots() {
    if (state.pages.length <= 1) {
      el.dots.innerHTML = '';
      return;
    }
    el.dots.innerHTML = state.pages
      .map(
        (_, index) =>
          `<button type="button" class="dot" data-page="${index}" aria-label="Go to dock page ${index + 1}" ` +
          `${index === state.pageIndex ? 'aria-current="true"' : ''}></button>`,
      )
      .join('');
  }

  function applyRunning() {
    el.pages.querySelectorAll('.app-tile').forEach((tile) => {
      const id = tile.dataset.id;
      const app = appById(id);
      if (!app) return;
      const running = state.running.has(id);
      tile.classList.toggle('is-running', running);
      tile.setAttribute('aria-label', `${app.name}${running ? ', running' : ''}`);
    });
    el.appList.querySelectorAll('.app-row').forEach((row) => {
      const running = state.running.has(row.dataset.id || '');
      row.classList.toggle('is-running', running);
      row.querySelector('.app-icon')?.classList.toggle('is-running', running);
    });
    if (state.actionAppId) renderActionSheet();
  }

  function applyEditingClasses() {
    el.app.classList.toggle('is-editing', state.editing);
    el.editBtn.setAttribute('aria-pressed', String(state.editing));
    el.editBtn.setAttribute('aria-label', state.editing ? 'Finish editing dock' : 'Edit dock');
    el.editText.textContent = state.editing ? 'Done' : 'Edit';
    updateFooters();
  }

  function setEditing(on) {
    const next = Boolean(on);
    if (next && !favourites().length) {
      openSearch();
      return;
    }
    state.editing = next;
    if (!next) state.selectedId = null;
    applyEditingClasses();
    renderDock();
    if (next) {
      showToast('Tap an app to select it, then use the arrows to reorder.');
    }
  }

  function updateEditBar() {
    const app = state.selectedId ? appById(state.selectedId) : null;
    const flat = favourites();
    const index = app ? flat.indexOf(app.id) : -1;
    el.editTitle.textContent = app ? app.name : 'Edit dock';
    el.editHint.textContent = app
      ? state.running.has(app.id)
        ? 'Running on your Mac'
        : 'Use the arrows to reorder.'
      : 'Tap an app to select it.';
    const has = Boolean(app);
    el.moveLeftBtn.disabled = !has || index <= 0;
    el.moveRightBtn.disabled = !has || index < 0 || index >= flat.length - 1;
    el.removeBtn.disabled = !has;
  }

  function renderAppList() {
    if (el.searchOverlay.hidden) return;
    const query = el.searchInput.value.trim().toLowerCase();
    const apps = [...state.apps.values()].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
    );
    const favs = new Set(favourites());
    const filtered = query
      ? apps.filter(
          (app) =>
            app.name.toLowerCase().includes(query) ||
            String(app.bundleId || '').toLowerCase().includes(query),
        )
      : apps;

    const extra = state.scanErrorCount
      ? ` · ${state.scanErrorCount} folder${state.scanErrorCount === 1 ? '' : 's'} unreadable`
      : '';
    el.searchMeta.textContent = `${filtered.length} of ${apps.length} app${apps.length === 1 ? '' : 's'} · ${favs.size} in dock${extra}`;

    if (!apps.length) {
      el.appList.innerHTML =
        '<div class="list-empty"><strong>No apps found</strong>Check that MacDock can read /Applications, then tap Rescan.</div>';
      return;
    }
    if (!filtered.length) {
      el.appList.innerHTML =
        '<div class="list-empty"><strong>No matches</strong>Try a different app name or bundle identifier.</div>';
      return;
    }

    el.appList.innerHTML = filtered
      .map((app) => {
        const added = favs.has(app.id);
        const running = state.running.has(app.id);
        return (
          `<div class="app-row${running ? ' is-running' : ''}" role="listitem" data-id="${escapeHtml(app.id)}">` +
          `<span class="row-icon">${iconMarkup(app, { className: running ? 'is-running' : '' })}</span>` +
          `<span class="row-copy"><span class="row-name">${escapeHtml(app.name)}</span>` +
          `<span class="row-sub">${escapeHtml(app.bundleId || 'Application')}</span></span>` +
          (added
            ? '<button class="row-add is-added" type="button" disabled>Added</button>'
            : `<button class="row-add" type="button" data-add="${escapeHtml(app.id)}" aria-label="Add ${escapeHtml(app.name)} to dock">Add</button>`) +
          '</div>'
        );
      })
      .join('');
    wireIconFallbacks(el.appList);
  }

  // ---------- Overlay actions ----------

  function openSearch() {
    if (!state.ready) return;
    openOverlay(el.searchOverlay, el.searchInput);
    renderAppList();
  }

  function closeSearch() {
    closeOverlay(el.searchOverlay);
  }

  function openAppActions(id) {
    const app = appById(id);
    if (!app) return;
    state.actionAppId = id;
    el.actionIcon.innerHTML = iconMarkup(app, { dot: false });
    el.actionTitle.textContent = app.name;
    renderActionSheet();
    openOverlay(el.actionOverlay, el.actionButtons.querySelector('button') || el.actionCancel);
  }

  function renderActionSheet() {
    const app = appById(state.actionAppId);
    if (!app) return;
    const running = state.running.has(app.id);
    el.actionSub.textContent = running ? 'Running on your Mac' : 'Not running';
    const actions = [
      {
        action: 'open',
        label: running ? 'Focus on Mac' : 'Open on Mac',
        icon: '<path d="M14 5h5v5M19 5l-8 8"></path><path d="M19 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5"></path>',
      },
    ];
    if (running && app.bundleId) {
      actions.push({
        action: 'quit',
        label: 'Quit app',
        danger: true,
        icon: '<path d="M18 6 6 18M6 6l12 12"></path>',
      });
    }
    actions.push({
      action: 'remove',
      label: 'Remove from dock',
      icon: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"></path>',
    });

    el.actionButtons.innerHTML = actions
      .map(
        (item) =>
          `<button type="button" class="action-item${item.danger ? ' danger' : ''}" data-action="${item.action}">` +
          `<span>${escapeHtml(item.label)}</span>` +
          `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${item.icon}</svg>` +
          '</button>',
      )
      .join('');
  }

  function closeAction() {
    closeOverlay(el.actionOverlay);
  }

  // ---------- Layout persistence ----------

  function commitPages(nextPages, { scrollTo = null } = {}) {
    const next = chunk(nextPages.flat(), PAGE_SIZE);
    if (next.length > MAX_PAGES) {
      showToast(`A dock can have at most ${MAX_PAGES} pages.`, { type: 'error' });
      return;
    }
    const generation = ++state.layoutGeneration;
    const snapshot = clonePages(next);
    state.pages = next;
    if (scrollTo !== null) {
      state.pageIndex = Math.min(Math.max(scrollTo, 0), Math.max(0, next.length - 1));
    }
    state.layoutBusy += 1;
    renderDock();
    if (scrollTo !== null) scrollToPage(state.pageIndex, true);
    renderAppList();

    const send = async () => {
      try {
        const result = await api('/api/layout', { method: 'PUT', body: { pages: snapshot } });
        if (generation === state.layoutGeneration) {
          const saved = sanitisePages(result.pages, state.apps);
          state.pages = saved;
          renderDock();
          renderAppList();
        }
      } catch (err) {
        if (generation === state.layoutGeneration) {
          reportError(err, 'Could not save the dock');
          window.setTimeout(() => {
            if (generation === state.layoutGeneration) {
              loadBootstrap({ silent: true, pagesOnly: true });
            }
          }, 0);
        }
      } finally {
        state.layoutBusy = Math.max(0, state.layoutBusy - 1);
      }
    };

    layoutChain = layoutChain.then(send, send);
  }

  function addFavourite(id) {
    const app = appById(id);
    if (!app) return;
    const flat = favourites();
    if (flat.includes(id)) return;
    const next = chunk([...flat, id], PAGE_SIZE);
    if (next.length > MAX_PAGES) {
      showToast(`A dock can have at most ${MAX_PAGES} pages. Remove an app first.`, { type: 'error' });
      return;
    }
    if (state.editing) state.selectedId = id;
    commitPages(next, { scrollTo: next.length - 1 });
    if (state.editing) updateEditBar();
    showToast(`Added ${app.name}`);
  }

  function removeFavourite(id, { undo = true } = {}) {
    const app = appById(id);
    const before = clonePages(state.pages);
    const flat = favourites().filter((item) => item !== id);
    if (flat.length === favourites().length) return;
    if (state.selectedId === id) state.selectedId = null;
    if (state.editing && !flat.length) {
      state.editing = false;
      state.selectedId = null;
      applyEditingClasses();
    }
    state.pageIndex = Math.min(state.pageIndex, Math.max(0, Math.ceil(flat.length / PAGE_SIZE) - 1));
    commitPages(chunk(flat, PAGE_SIZE));
    if (app) {
      showToast(`Removed ${app.name}`, {
        actionLabel: undo ? 'Undo' : '',
        onAction: undo
          ? () => {
              commitPages(before);
            }
          : null,
        duration: 6000,
      });
    }
  }

  function moveSelected(delta) {
    if (!state.selectedId) return;
    const flat = favourites();
    const index = flat.indexOf(state.selectedId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= flat.length) return;
    [flat[index], flat[target]] = [flat[target], flat[index]];
    commitPages(chunk(flat, PAGE_SIZE), { scrollTo: Math.floor(target / PAGE_SIZE) });
    updateEditBar();
  }

  // ---------- Page navigation ----------

  function scrollToPage(index, smooth = true) {
    if (!state.pages.length) return;
    const target = Math.min(Math.max(index, 0), state.pages.length - 1);
    state.pageIndex = target;
    const left = target * el.scroller.clientWidth;
    try {
      el.scroller.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' });
    } catch {
      el.scroller.scrollLeft = left;
    }
    updateDots();
  }

  function updateDots() {
    el.dots.querySelectorAll('.dot').forEach((dot, index) => {
      if (index === state.pageIndex) dot.setAttribute('aria-current', 'true');
      else dot.removeAttribute('aria-current');
    });
  }

  function handleScroller() {
    if (!el.scroller.clientWidth) return;
    const index = Math.round(el.scroller.scrollLeft / el.scroller.clientWidth);
    if (index !== state.pageIndex) {
      state.pageIndex = index;
      updateDots();
    }
  }

  // ---------- App actions ----------

  function setTileBusy(id, busy) {
    el.pages.querySelectorAll(`.app-tile[data-id="${id}"]`).forEach((tile) => {
      tile.classList.toggle('is-busy', busy);
      tile.setAttribute('aria-busy', String(busy));
    });
  }

  async function launchApp(id) {
    const app = appById(id);
    if (!app) return;
    setTileBusy(id, true);
    try {
      await api(`/api/apps/${encodeURIComponent(id)}/launch`, { method: 'POST' });
      showToast(`Opening ${app.name}…`);
      scheduleStatusRefresh();
    } catch (err) {
      reportError(err, `Could not open ${app.name}`);
    } finally {
      setTileBusy(id, false);
    }
  }

  async function quitApp(id) {
    const app = appById(id);
    if (!app) return;
    const confirmed = await askConfirm({
      title: `Quit ${app.name}?`,
      message: 'The app will be asked to quit. Unsaved work may be lost.',
      hint: 'If macOS asks for permission, allow MacDock to control this app.',
      confirmLabel: 'Quit',
      cancelLabel: 'Cancel',
      danger: true,
    });
    if (!confirmed) return;
    setTileBusy(id, true);
    try {
      const result = await api(`/api/apps/${encodeURIComponent(id)}/quit`, { method: 'POST' });
      showToast(result.alreadyStopped ? `${app.name} is already closed.` : `Quitting ${app.name}…`);
      scheduleStatusRefresh();
    } catch (err) {
      reportError(err, `Could not quit ${app.name}`);
    } finally {
      setTileBusy(id, false);
    }
  }

  function scheduleStatusRefresh() {
    window.setTimeout(() => refreshStatus(), 700);
    window.setTimeout(() => refreshStatus(), 2400);
  }

  // ---------- Controls ----------

  function updateVolumeUI() {
    const volume = state.volume;
    if (!volume) {
      el.volumeValue.textContent = '—';
      el.muteBtn.classList.remove('is-muted');
      el.muteBtn.setAttribute('aria-pressed', 'false');
      el.muteBtn.setAttribute('aria-label', 'Mute');
      return;
    }
    el.volumeSlider.value = String(volume.level);
    el.volumeValue.textContent = volume.muted ? 'Muted' : `${volume.level}%`;
    el.muteBtn.classList.toggle('is-muted', Boolean(volume.muted));
    el.muteBtn.setAttribute('aria-pressed', String(Boolean(volume.muted)));
    el.muteBtn.setAttribute('aria-label', volume.muted ? 'Unmute' : 'Mute');
  }

  async function setVolume(value) {
    const previous = state.volume;
    const sequence = ++state.volumeSeq;
    if (state.volume) {
      state.volume = { ...state.volume, level: value };
      updateVolumeUI();
    }
    try {
      const data = await api('/api/controls', { method: 'POST', body: { action: 'volume', value } });
      if (sequence === state.volumeSeq) {
        state.volume = data.volume;
        updateVolumeUI();
      }
    } catch (err) {
      if (sequence === state.volumeSeq) {
        state.volume = previous;
        updateVolumeUI();
      }
      reportError(err, 'Could not change the volume');
    }
  }

  async function toggleMute() {
    try {
      const data = await api('/api/controls', { method: 'POST', body: { action: 'mute' } });
      state.volume = data.volume;
      updateVolumeUI();
    } catch (err) {
      reportError(err, 'Could not change mute');
    }
  }

  const mediaLabels = {
    playpause: 'Play/pause sent to',
    next: 'Next track sent to',
    previous: 'Previous track sent to',
  };

  async function mediaAction(action, button) {
    button.disabled = true;
    try {
      const data = await api('/api/controls', { method: 'POST', body: { action } });
      showToast(`${mediaLabels[action]} ${data.app}`);
    } catch (err) {
      reportError(err, 'Media command failed');
    } finally {
      button.disabled = false;
    }
  }

  async function sleepDisplay() {
    try {
      await api('/api/controls', { method: 'POST', body: { action: 'sleep' } });
      showToast('Display sleeping. Tap the Mac to wake it.');
    } catch (err) {
      reportError(err, 'Could not sleep the display');
    }
  }

  async function closeAllAndLock() {
    const confirmed = await askConfirm({
      title: 'Close all apps and lock?',
      message: 'Every open app will be asked to quit. Unsaved work may be lost, and the Mac will lock.',
      hint: 'If an app has unsaved changes, its save prompt appears after you unlock.',
      confirmLabel: 'Close & lock',
      danger: true,
    });
    if (!confirmed) return;

    el.lockAllBtn.disabled = true;
    try {
      const data = await api('/api/controls', {
        method: 'POST',
        body: { action: 'closealllock' },
        timeout: 30000,
      });
      const count = Array.isArray(data.requested) ? data.requested.length : 0;
      const apps = count === 1 ? '1 app' : `${count} apps`;
      if (data.locked) {
        showToast(count ? `Asked ${apps} to quit. Mac locked.` : 'Mac locked.');
      } else {
        showToast(
          count
            ? `Asked ${apps} to quit, but the Mac could not be locked.`
            : 'The Mac could not be locked.',
          { type: 'error', duration: 7000 },
        );
      }
    } catch (err) {
      reportError(err, 'Could not close apps and lock the Mac');
    } finally {
      el.lockAllBtn.disabled = false;
    }
  }

  // ---------- Status and connection ----------

  function setConnection(status, text) {
    state.connection = status;
    el.statusPill.dataset.state = status;
    el.statusText.textContent = text;
    el.app.classList.toggle('is-offline', status === 'offline');
    if (status === 'offline') {
      el.offlineBanner.hidden = false;
      el.offlineText.textContent = text;
    } else {
      el.offlineBanner.hidden = true;
    }
  }

  function handleUnauthorized() {
    if (state.unauthorized) return;
    state.unauthorized = true;
    setConnection('offline', 'Pairing expired');
    stopHeartbeat();
    window.clearTimeout(socketState.reconnectTimer);
    try {
      socketState.ws?.close();
    } catch {
      // Ignore.
    }
    socketState.ws = null;
    el.offlineBanner.hidden = true;
    showError(
      'Pairing expired',
      'This device’s pairing is no longer valid. Scan the QR code in the MacDock terminal again.',
      { pairOnly: true },
    );
  }

  function stopHeartbeat() {
    window.clearInterval(socketState.heartbeatTimer);
    socketState.heartbeatTimer = null;
  }

  function startHeartbeat() {
    stopHeartbeat();
    socketState.lastMessageAt = Date.now();
    socketState.heartbeatTimer = window.setInterval(() => {
      const ws = socketState.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - socketState.lastMessageAt > 24000) {
        try {
          ws.close();
        } catch {
          // Reconnect is scheduled by the close handler.
        }
        return;
      }
      try {
        ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
      } catch {
        // Close handler will run.
      }
    }, 8000);
  }

  function scheduleReconnect() {
    if (state.unauthorized) return;
    window.clearTimeout(socketState.reconnectTimer);
    socketState.attempts = Math.min(socketState.attempts + 1, 8);
    const baseDelay = Math.min(15000, 500 * 2 ** (socketState.attempts - 1));
    const delay = Math.round(baseDelay * (0.85 + Math.random() * 0.3));
    setConnection('offline', `Reconnecting in ${Math.max(1, Math.ceil(delay / 1000))}s…`);
    socketState.reconnectTimer = window.setTimeout(() => {
      socketState.reconnectTimer = null;
      connectSocket();
    }, delay);
  }

  function connectSocket() {
    if (state.unauthorized) return;
    const existing = socketState.ws;
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
      return;
    }

    window.clearTimeout(socketState.reconnectTimer);
    socketState.reconnectTimer = null;

    let ws;
    try {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(
        `${protocol}//${window.location.host}/ws?token=${encodeURIComponent(boot.token)}`,
      );
    } catch {
      scheduleReconnect();
      return;
    }
    socketState.ws = ws;
    setConnection('connecting', socketState.attempts ? 'Reconnecting…' : 'Connecting…');

    ws.addEventListener('open', () => {
      if (socketState.ws !== ws) return;
      socketState.attempts = 0;
      setConnection('online', 'Live');
      startHeartbeat();
      try {
        ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
      } catch {
        // Ignore.
      }
      if (!state.ready) {
        loadBootstrap();
      } else {
        refreshStatus();
        if (Date.now() - socketState.lastBootstrapAt > 30000) {
          loadBootstrap({ silent: true, pagesOnly: false });
        }
      }
    });

    ws.addEventListener('message', (event) => {
      if (socketState.ws !== ws) return;
      socketState.lastMessageAt = Date.now();
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message?.type === 'running' && Array.isArray(message.running)) {
        state.running = new Set(message.running);
        applyRunning();
      }
      if (message?.type === 'hello') {
        socketState.lastMessageAt = Date.now();
      }
    });

    ws.addEventListener('close', () => {
      if (socketState.ws !== ws) return;
      socketState.ws = null;
      stopHeartbeat();
      if (state.unauthorized) return;
      setConnection('offline', 'Offline');
      scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // The close event schedules the reconnect.
    });
  }

  function reconnectNow() {
    if (state.unauthorized) return;
    window.clearTimeout(socketState.reconnectTimer);
    socketState.reconnectTimer = null;
    socketState.attempts = 0;
    const ws = socketState.ws;
    socketState.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        // Ignore.
      }
    }
    stopHeartbeat();
    connectSocket();
  }

  async function refreshStatus() {
    if (!state.ready || state.unauthorized) return;
    try {
      const data = await api('/api/status', { timeout: 12000 });
      state.running = new Set(Array.isArray(data.running) ? data.running : []);
      if (data.volume) state.volume = data.volume;
      applyRunning();
      updateVolumeUI();
    } catch (err) {
      if (err.code !== 'NETWORK' && err.code !== 'UNAUTHORIZED') {
        // Status polling is best-effort; do not interrupt the dock with toasts.
      }
    }
  }

  async function loadBootstrap({ silent = false, pagesOnly = false } = {}) {
    if (state.loading) return;
    state.loading = true;
    if (!state.ready && !silent) showLoading();
    try {
      const data = await api('/api/bootstrap', { timeout: 30000 });
      applyBootstrap(data, { pagesOnly });
      state.ready = true;
      state.unauthorized = false;
      socketState.lastBootstrapAt = Date.now();
      showDockOrEmpty();
      connectSocket();
    } catch (err) {
      if (err.code === 'UNAUTHORIZED') return;
      if (!state.ready) {
        showError(
          'Can’t reach your Mac',
          'Check that the Mac is awake, MacDock is running, and this phone is on the same Wi-Fi network.',
          { hint: 'If this keeps happening, open the pairing link from the terminal again.' },
        );
        connectSocket();
      } else if (!silent) {
        reportError(err, 'Could not refresh the dock');
      }
    } finally {
      state.loading = false;
    }
  }

  function applyBootstrap(data, { pagesOnly = false } = {}) {
    const apps = Array.isArray(data.apps) ? data.apps : [];
    const nextApps = new Map();
    for (const app of apps) {
      if (app && typeof app.id === 'string') nextApps.set(app.id, app);
    }
    state.apps = nextApps;
    state.limits = {
      pageSize: Number(data.limits?.pageSize) || PAGE_SIZE,
      maxPages: Number(data.limits?.maxPages) || MAX_PAGES,
    };
    if (!pagesOnly || !state.pages.length) {
      if (state.layoutBusy === 0) {
        state.pages = sanitisePages(data.pages, nextApps);
        if (state.selectedId && !state.pages.flat().includes(state.selectedId)) {
          state.selectedId = null;
        }
      }
    } else {
      state.pages = sanitisePages(state.pages, nextApps);
    }
    state.running = new Set(Array.isArray(data.running) ? data.running : []);
    state.volume = data.volume || null;
    state.volumeError = data.volumeError || null;
    state.scannedAt = data.scannedAt || null;
    state.scanErrorCount = Number(data.scanErrorCount) || 0;
    state.iconVersion = data.scannedAt || String(boot.version || '1');
    state.pageIndex = Math.min(state.pageIndex, Math.max(0, state.pages.length - 1));
    renderDock();
    updateVolumeUI();
    if (!el.searchOverlay.hidden) renderAppList();
  }

  // ---------- Rescan ----------

  async function rescanApps() {
    if (rescanning) return;
    rescanning = true;
    el.rescanBtn.disabled = true;
    el.rescanBtn.classList.add('is-busy');
    el.rescanText.textContent = 'Scanning';
    el.emptyRescan.disabled = true;
    try {
      const data = await api('/api/rescan', { method: 'POST', timeout: 60000 });
      const nextApps = new Map();
      for (const app of Array.isArray(data.apps) ? data.apps : []) {
        if (app && typeof app.id === 'string') nextApps.set(app.id, app);
      }
      state.apps = nextApps;
      state.pages = sanitisePages(state.pages, nextApps);
      if (state.selectedId && !state.pages.flat().includes(state.selectedId)) {
        state.selectedId = null;
      }
      state.scanErrorCount = Number(data.scanErrorCount) || 0;
      state.scannedAt = data.scannedAt || null;
      state.iconVersion = data.scannedAt || String(Date.now());
      renderDock();
      renderAppList();
      showToast(
        nextApps.size
          ? `Found ${nextApps.size} app${nextApps.size === 1 ? '' : 's'}.`
          : 'No apps found. Check that MacDock can read /Applications.',
        { type: nextApps.size ? 'info' : 'error' },
      );
    } catch (err) {
      reportError(err, 'Could not rescan apps');
    } finally {
      rescanning = false;
      el.rescanBtn.disabled = false;
      el.rescanBtn.classList.remove('is-busy');
      el.rescanText.textContent = 'Rescan';
      el.emptyRescan.disabled = false;
    }
  }

  // ---------- Events ----------

  el.themeBtn.addEventListener('click', toggleTheme);
  el.editBtn.addEventListener('click', () => setEditing(!state.editing));
  el.addBtn.addEventListener('click', openSearch);
  el.lockAllBtn.addEventListener('click', closeAllAndLock);
  el.emptyAdd.addEventListener('click', openSearch);
  el.emptyRescan.addEventListener('click', rescanApps);
  el.errorPair.addEventListener('click', () => {
    window.location.href = '/';
  });
  el.errorRetry.addEventListener('click', () => {
    if (state.unauthorized) return;
    loadBootstrap();
    reconnectNow();
  });
  el.retryBtn.addEventListener('click', () => {
    reconnectNow();
    if (!state.ready) loadBootstrap();
    else refreshStatus();
  });
  el.dismissTip.addEventListener('click', () => {
    el.homeTip.hidden = true;
    try {
      localStorage.setItem('macdock-home-tip-dismissed', '1');
    } catch {
      // Ignore.
    }
  });

  el.controls.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button === el.muteBtn) toggleMute();
    else if (button === el.prevBtn) mediaAction('previous', button);
    else if (button === el.playBtn) mediaAction('playpause', button);
    else if (button === el.nextBtn) mediaAction('next', button);
    else if (button === el.sleepBtn) sleepDisplay();
  });

  el.volumeSlider.addEventListener('input', () => {
    el.volumeValue.textContent = `${el.volumeSlider.value}%`;
  });
  el.volumeSlider.addEventListener('change', () => {
    setVolume(Number(el.volumeSlider.value));
  });

  el.editBar.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button === el.moveLeftBtn) moveSelected(-1);
    else if (button === el.moveRightBtn) moveSelected(1);
    else if (button === el.removeBtn && state.selectedId) {
      const id = state.selectedId;
      removeFavourite(id);
      updateEditBar();
    }
  });

  el.pages.addEventListener('click', (event) => {
    if (Date.now() < state.suppressClickUntil) return;
    const tile = event.target.closest('.app-tile');
    if (!tile) return;
    const id = tile.dataset.id;
    if (!id) return;
    if (state.editing) {
      state.selectedId = state.selectedId === id ? null : id;
      renderDock();
      updateEditBar();
      haptic(6);
      return;
    }
    launchApp(id);
  });

  el.pages.addEventListener('contextmenu', (event) => {
    if (event.target.closest('.app-tile')) event.preventDefault();
  });

  el.pages.addEventListener('pointerdown', (event) => {
    if (state.editing || event.button !== 0) return;
    const tile = event.target.closest('.app-tile');
    if (!tile) return;
    const id = tile.dataset.id;
    if (!id) return;
    window.clearTimeout(pressTimer);
    longPressReady = false;
    pressId = id;
    pressStart = { x: event.clientX, y: event.clientY };
    pressTimer = window.setTimeout(() => {
      pressTimer = null;
      if (!pressId) return;
      longPressReady = true;
      haptic(15);
    }, 520);
  });

  function cancelPress(moved = false) {
    if (pressTimer || longPressReady || moved) {
      // A drag should never turn into a launch when the finger lifts.
      if (moved) state.suppressClickUntil = Date.now() + 400;
      window.clearTimeout(pressTimer);
      pressTimer = null;
      pressId = null;
      pressStart = null;
      longPressReady = false;
    }
  }

  function finishPress() {
    const openId = longPressReady ? pressId : null;
    if (openId) {
      // Let the release click happen first, then open the sheet. This prevents
      // the same gesture from immediately dismissing the sheet backdrop.
      state.suppressClickUntil = Date.now() + 350;
      window.setTimeout(() => openAppActions(openId), 20);
    }
    cancelPress();
  }

  window.addEventListener(
    'pointermove',
    (event) => {
      if (!pressStart) return;
      const dx = event.clientX - pressStart.x;
      const dy = event.clientY - pressStart.y;
      if (Math.hypot(dx, dy) > 10) cancelPress(true);
    },
    { passive: true },
  );
  window.addEventListener('pointerup', finishPress, { passive: true });
  window.addEventListener('pointercancel', () => cancelPress(true), { passive: true });

  el.dots.addEventListener('click', (event) => {
    const dot = event.target.closest('[data-page]');
    if (!dot) return;
    scrollToPage(Number(dot.dataset.page), true);
  });

  el.scroller.addEventListener(
    'scroll',
    () => {
      window.cancelAnimationFrame(scrollRaf);
      scrollRaf = window.requestAnimationFrame(handleScroller);
    },
    { passive: true },
  );

  window.addEventListener('resize', () => {
    window.setTimeout(() => {
      scrollToPage(state.pageIndex, false);
    }, 120);
  });

  el.searchInput.addEventListener('input', renderAppList);
  el.closeSearch.addEventListener('click', closeSearch);
  el.rescanBtn.addEventListener('click', rescanApps);

  el.appList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-add]');
    if (!button) return;
    const id = button.dataset.add;
    addFavourite(id);
    haptic(8);
  });

  el.actionButtons.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    const id = state.actionAppId;
    closeAction();
    if (!id) return;
    if (action === 'open') launchApp(id);
    else if (action === 'quit') quitApp(id);
    else if (action === 'remove') removeFavourite(id);
  });
  el.actionCancel.addEventListener('click', closeAction);

  el.confirmCancel.addEventListener('click', () => settleConfirm(false));
  el.confirmOk.addEventListener('click', () => settleConfirm(true));
  el.toastClose.addEventListener('click', hideToast);

  document.querySelectorAll('.overlay').forEach((overlay) => {
    overlay.addEventListener('click', (event) => {
      if (event.target !== overlay) return;
      if (overlay === el.confirmOverlay) {
        settleConfirm(false);
      } else if (overlay === el.actionOverlay) {
        closeAction();
      } else if (overlay === el.searchOverlay) {
        closeSearch();
      } else {
        closeOverlay(overlay);
      }
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && overlayStack.length) {
      event.preventDefault();
      closeTopOverlay();
      return;
    }
    if (event.key === 'Tab' && overlayStack.length) trapFocus(event);
    if (
      !overlayStack.length &&
      state.view === 'dock' &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      !/^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName || '')
    ) {
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      const next = state.pageIndex + delta;
      if (next >= 0 && next < state.pages.length) {
        event.preventDefault();
        scrollToPage(next, true);
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      socketState.hiddenAt = Date.now();
      return;
    }
    if (state.unauthorized) return;
    const hiddenFor = socketState.hiddenAt ? Date.now() - socketState.hiddenAt : 0;
    const stale = Date.now() - socketState.lastMessageAt > 15000;
    const ws = socketState.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || stale || hiddenFor > 15000) {
      reconnectNow();
    }
    refreshStatus();
  });

  window.addEventListener('online', () => {
    if (!socketState.ws || socketState.ws.readyState !== WebSocket.OPEN) reconnectNow();
  });

  window.addEventListener('offline', () => {
    setConnection('offline', 'Phone is offline');
  });

  window.addEventListener('pageshow', (event) => {
    if (event.persisted) reconnectNow();
  });

  window.addEventListener('focus', () => {
    if (state.ready && socketState.ws?.readyState === WebSocket.OPEN) refreshStatus();
  });

  // ---------- Home screen tip ----------

  function maybeShowHomeTip() {
    const ua = navigator.userAgent || '';
    const ios =
      /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
    if (!ios || standalone) return;
    try {
      if (localStorage.getItem('macdock-home-tip-dismissed') === '1') return;
    } catch {
      // Show it if storage is unavailable.
    }
    el.homeTip.hidden = false;
  }

  // ---------- Boot ----------

  function init() {
    applyTheme(state.theme, false);
    maybeShowHomeTip();
    if (!navigator.onLine) setConnection('offline', 'Phone is offline');
    else setConnection('connecting', 'Connecting');
    loadBootstrap();
  }

  init();
})();
