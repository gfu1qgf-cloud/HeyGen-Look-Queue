(() => {
  const label = {
    pending: '待传',
    working: '上传中',
    committing: '上传中 · 等候造型 ID',
    ok: '✓ 成功',
    failed: '✕ 失败',
    unknown: '? 未知',
    deferred: '待传 · 旧版已跳过',
  };
  let panel;
  let state = {};
  let rows = [];
  let target;
  let pageGroup;
  let pageTitle;
  let pageReady;
  let manuallyHidden = false;
  let busy = false;
  let redraw = 0;
  let menuRow;
  let thumbnails = Promise.resolve();
  const cards = new Map();
  const get = name => panel.querySelector('[data-ui="' + name + '"]');

  function closeMenu() {
    menuRow = null;
    get('menu').hidden = true;
  }

  function showMessage(text) {
    get('message').textContent = text;
  }

  function updateRow(row) {
    let card = cards.get(row.id);
    if (!card) {
      const node = document.createElement('li');
      const thumb = document.createElement('img');
      const text = document.createElement('div');
      const name = document.createElement('div');
      const status = document.createElement('small');
      const details = document.createElement('div');
      const action = document.createElement('button');
      thumb.alt = '';
      thumb.loading = 'lazy';
      name.className = 'sol-filename';
      name.textContent = row.file.name;
      name.title = row.file.name;
      details.className = 'sol-details';
      action.type = 'button';
      action.textContent = '⋯';
      action.setAttribute('aria-label', '照片操作 ' + row.file.name);
      action.onclick = () => showMenu(row.id, action.getBoundingClientRect().left, action.getBoundingClientRect().bottom);
      node.oncontextmenu = event => {
        event.preventDefault();
        showMenu(row.id, event.clientX, event.clientY);
      };
      text.append(name, status, details);
      node.append(thumb, text, action);
      get('items').append(node);
      card = {node, status, details, action};
      cards.set(row.id, card);
      const current = card;
      thumbnails = thumbnails.then(async () => {
        if (cards.get(row.id) !== current) return;
        const image = await lookQueue.thumbnail(row);
        if (!image || cards.get(row.id) !== current) return;
        current.url = URL.createObjectURL(image);
        thumb.src = current.url;
      }).catch(() => {});
    }
    card.node.dataset.state = row.status;
    card.status.textContent = row.status === 'committing' && row.lookId ? '已提交 · HeyGen 处理中' : (label[row.status] || label.unknown);
    const note = [];
    if (row.completedAt) {
      note.push(new Date(row.completedAt).toLocaleTimeString());
      if (row.completedMinimized) note.push('Chrome 窗口最小化时确认');
    } else if (row.note) {
      note.push(row.note);
    }
    if (row.lookId) note.push('造型 ID ' + row.lookId);
    card.details.textContent = note.join(' · ');
    card.action.disabled = busy || Boolean(state.job || state.elsewhere);
  }

  async function refresh() {
    if (!panel || panel.hidden) return;
    const ticket = ++redraw;
    const here = lookQueue.group();
    const [current, local] = await Promise.all([
      here ? chrome.runtime.sendMessage({type: 'state'}) : {},
      lookQueue.list(here),
    ]);
    if (ticket !== redraw || panel.hidden) return;
    const switched = here !== target;
    if (switched) { target = here; closeMenu(); showMessage(''); }
    state = current || {};
    rows = local;
    const ids = new Set(rows.map(row => row.id));
    for (const [id, card] of cards) {
      if (ids.has(id)) continue;
      card.node.remove();
      if (card.url) URL.revokeObjectURL(card.url);
      cards.delete(id);
    }
    const running = busy || Boolean(state.job || state.elsewhere);
    const pending = rows.filter(row => row.status === 'pending').length;
    const resumable = rows.some(row => ['working', 'committing'].includes(row.status));
    const done = rows.filter(row => row.status === 'ok').length;
    const unknown = rows.filter(row => row.status === 'unknown').length;
    const processing = rows.filter(row => row.status === 'committing' && row.lookId).length;
    get('target').textContent = here ? lookQueue.title() || '当前已有形象' : '请打开一个已有形象的造型页';
    get('counts').textContent = rows.length ? '共 ' + rows.length + ' 张 · 成功 ' + done + ' · 待传 ' + pending +
      (processing ? ' · 处理中 ' + processing : '') + (unknown ? ' · 未知 ' + unknown : '') : '';
    const available = Boolean(here && lookQueue.entry());
    get('drop').disabled = !available || running;
    get('drop').textContent = running ? '队列正在处理照片' : available ?
      '拖入 JPG / PNG 后自动上传' : here ? '等待 HeyGen 造型页就绪' : '打开已有形象后即可拖入';
    get('controls').hidden = !rows.length && !state.job;
    get('start').disabled = !here || running || (!pending && !resumable);
    get('next').disabled = get('start').disabled;
    get('pause').disabled = busy || !state.job || state.job.paused;
    get('retry').disabled = !here || running || !rows.some(row => row.touched);
    get('clear-local').disabled = !here || busy || state.sameGroupBusy || !rows.length;
    get('runstate').textContent = state.elsewhere ? '另一个标签页正在处理队列。' :
      lookQueue.note(here) || (state.job?.paused ? '正在暂停，已提交的造型会继续查询。' :
        state.job ? '队列运行中，可以最小化窗口。' : '');
    const diagnostic = state.diagnostic;
    get('diagnostic').textContent = diagnostic?.state === 'complete' ? '最近的诊断报告已保存到 Chrome 下载目录。' :
      diagnostic?.state === 'failed' ? '诊断文件保存失败。报告已留在扩展本地，重开 Chrome 后会再试。' :
      diagnostic ? '正在自动保存诊断报告。' : '';
    get('diagnostic').title = diagnostic?.filename || '';
    for (const row of rows) updateRow(row);
  }

  function redrawPanel() {
    void refresh().catch(() => { if (panel && !panel.hidden) showMessage('无法读取当前形象的本地队列。'); });
  }

  function showMenu(id, x, y) {
    if (busy || state.job || state.elsewhere) return;
    const row = rows.find(entry => entry.id === id);
    if (!row) return;
    menuRow = row;
    const menu = get('menu');
    get('menu-check').hidden = !(row.lookId && ['committing', 'unknown'].includes(row.status));
    menu.hidden = false;
    menu.style.left = Math.min(Math.max(x, 4), innerWidth - menu.offsetWidth - 8) + 'px';
    menu.style.top = Math.min(Math.max(y, 4), innerHeight - menu.offsetHeight - 8) + 'px';
  }

  async function act(mode, row) {
    if (busy || !target || lookQueue.group() !== target) return;
    const destination = target;
    closeMenu();
    let duplicateConfirmed = false;
    if (mode === 'retry') {
      duplicateConfirmed = window.confirm('重新上传「' + row.file.name + '」？如果之前已经提交，重传可能在 HeyGen 生成重复造型。');
      if (!duplicateConfirmed) return;
    }
    if (mode === 'clear-local') {
      if (state.sameGroupBusy || !rows.length) return;
      if (!window.confirm('清空「' + (lookQueue.title() || '当前形象') +
        '」浏览器里保存的照片和上传进度？这会清除待上传的原图，已添加到 HeyGen 的造型仍会保留。')) return;
    }
    if (mode === 'pause') lookQueue.pause(state.job?.token);
    busy = true;
    showMessage('');
    redrawPanel();
    try {
      const message = mode === 'pause' ? {type: 'pause'} :
        mode === 'clear-local' ? {type: 'clear-local', group: destination} :
          {type: 'claim', group: destination, mode, rowId: row?.id, duplicateConfirmed};
      const response = await chrome.runtime.sendMessage(message);
      if (destination !== lookQueue.group()) return;
      if (response?.error) showMessage(response.error);
      else if (mode === 'clear-local' && Number.isInteger(response?.deleted)) {
        showMessage('已清空当前形象的 ' + response.deleted + ' 条本地记录。');
      }
    } catch {
      if (destination === lookQueue.group()) showMessage('无法联系扩展后台。请刷新 HeyGen 页后继续。');
    } finally {
      busy = false;
      redrawPanel();
    }
  }

  async function add(files) {
    const destination = lookQueue.group();
    if (busy || !destination || destination !== target || !lookQueue.entry()) return;
    const batch = crypto.randomUUID();
    busy = true;
    redrawPanel();
    let count = 0;
    try {
      count = await lookQueue.add(files, batch);
      if (destination !== lookQueue.group()) return;
      if (!count) {
        showMessage('没有新的有效 JPG / PNG。');
        return;
      }
      const response = await chrome.runtime.sendMessage({type: 'claim', mode: 'auto', group: destination, batch});
      if (destination !== lookQueue.group()) return;
      showMessage(response?.job ? '已保存 ' + count + ' 张原图，自动开始上传。' :
        '新照片已保存。' + (response?.error || '暂时无法启动队列。') + ' 可稍后继续。');
    } catch (error) {
      if (destination !== lookQueue.group()) return;
      showMessage(error.savedCount ? '已保存 ' + error.savedCount + ' 张照片，随后写入中断。已保存的照片可稍后继续。' :
        count ? '新照片已保存。扩展后台暂时不可用，可稍后继续。' :
        error.name === 'QuotaExceededError' ? 'Chrome 本地存储空间不足，照片未保存。' : '本次照片未保存，请检查当前形象与本地存储。');
    } finally {
      busy = false;
      redrawPanel();
    }
  }

  function mount() {
    panel = document.createElement('section');
    panel.id = 'sol-heygen-look-queue';
    panel.setAttribute('aria-label', 'SOL｜HeyGen 新造型队列');
    panel.innerHTML = '<header><strong>新造型队列</strong><button type="button" data-ui="close" aria-label="关闭">×</button></header>' +
      '<div data-ui="target"></div><button type="button" data-ui="drop" disabled>拖入 JPG / PNG 后自动上传</button>' +
      '<input type="file" data-ui="picker" accept=".jpg,.jpeg,.png" multiple hidden>' +
      '<div class="sol-controls" data-ui="controls" hidden><button type="button" data-ui="start">继续</button><button type="button" data-ui="pause">暂停</button>' +
      '<button type="button" data-ui="next">启动下一张</button><button type="button" data-ui="retry">重传上一张</button>' +
      '<button type="button" data-ui="clear-local">清空本地记录</button></div>' +
      '<div data-ui="message" role="status"></div><div data-ui="runstate" role="status"></div><div data-ui="counts"></div>' +
      '<ul data-ui="items" aria-label="照片及状态"></ul>' +
      '<div data-ui="diagnostic" role="status"></div>' +
      '<div data-ui="menu" hidden><button type="button" data-ui="menu-check">查结果</button><button type="button" data-ui="menu-retry">重传这张</button></div>';
    document.documentElement.append(panel);
    get('close').onclick = () => {
      closeMenu();
      manuallyHidden = true;
      syncPage();
    };
    const drop = get('drop');
    drop.onclick = event => { if (event.isTrusted) get('picker').click(); };
    drop.ondragover = event => { event.preventDefault(); drop.classList.add('sol-over'); };
    drop.ondragleave = () => drop.classList.remove('sol-over');
    drop.ondrop = event => {
      event.preventDefault();
      drop.classList.remove('sol-over');
      if (event.isTrusted && !drop.disabled && event.dataTransfer) void add([...event.dataTransfer.files]);
    };
    get('picker').onchange = event => {
      if (!event.isTrusted) return;
      const files = [...event.target.files];
      event.target.value = '';
      void add(files);
    };
    get('start').onclick = event => { if (event.isTrusted) void act('all'); };
    get('next').onclick = event => { if (event.isTrusted) void act('one'); };
    get('pause').onclick = event => { if (event.isTrusted) void act('pause'); };
    get('clear-local').onclick = event => { if (event.isTrusted) void act('clear-local'); };
    get('retry').onclick = event => {
      if (!event.isTrusted) return;
      const last = rows.filter(row => row.touched).sort((a, b) => b.touched - a.touched)[0];
      if (last) void act('retry', last);
    };
    get('menu-retry').onclick = event => { if (event.isTrusted && menuRow) void act('retry', menuRow); };
    get('menu-check').onclick = event => { if (event.isTrusted && menuRow) void act('check', menuRow); };
    document.addEventListener('pointerdown', event => {
      if (menuRow && !get('menu').contains(event.target)) closeMenu();
    });
    document.addEventListener('keydown', event => { if (menuRow && event.key === 'Escape') closeMenu(); });
    lookQueue.onChange(redrawPanel);
  }

  const pageObserver = new MutationObserver(records => {
    if (!records.some(({target: node}) => !(node.closest ? node : node.parentElement)?.closest('#sol-heygen-look-queue'))) return;
    const title = lookQueue.title();
    const ready = Boolean(lookQueue.entry());
    if (title === pageTitle && ready === pageReady) return;
    pageTitle = title;
    pageReady = ready;
    redrawPanel();
  });

  function syncPage() {
    const here = lookQueue.group();
    if (here !== pageGroup) {
      pageGroup = here;
      manuallyHidden = false;
    }
    if (here && !panel) mount();
    if (!panel) return;
    panel.hidden = manuallyHidden || !here;
    pageObserver.disconnect();
    if (panel.hidden) return;
    pageTitle = lookQueue.title();
    pageReady = Boolean(lookQueue.entry());
    pageObserver.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['data-atlas-id', 'data-loading', 'disabled', 'aria-disabled', 'aria-busy', 'class', 'hidden', 'style'],
    });
    redrawPanel();
  }

  window.addEventListener('popstate', syncPage);
  window.addEventListener('focus', redrawPanel);
  if (typeof navigation !== 'undefined') navigation.addEventListener('currententrychange', syncPage);
  syncPage();

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.type === 'diagnostic-status') redrawPanel();
    if (message.type !== 'toggle') return;
    manuallyHidden = Boolean(panel && !panel.hidden);
    syncPage();
    reply({opened: Boolean(panel && !panel.hidden)});
  });
})();
