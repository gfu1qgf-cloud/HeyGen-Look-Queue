(() => {
  const get = id => document.getElementById(id);
  const view = location.hash.slice(1);
  const pageSize = 100;
  const typeNames = {
    xmlhttprequest: 'Fetch / XHR', main_frame: '文档', sub_frame: '子框架', script: '脚本',
    stylesheet: '样式', image: '图片', font: '字体', media: '媒体', other: '其他',
  };
  const endNames = {
    stopped: '已停止', site_changed: '目标已切换网站', tab_closed: '目标标签页已关闭',
    panel_closed: '网络面板已关闭', tab_discarded: '目标标签页已休眠',
    browser_restarted: 'Chrome 已重启', permission_removed: '录制权限已撤回',
  };
  let snapshot;
  let page = 0;
  let selected;
  let rendered;
  let generation = 0;
  let busy = false;

  function request(action, extra = {}) {
    return chrome.runtime.sendMessage({tool: 'network', view, action, ...extra});
  }

  function message(text) {
    get('message').textContent = text;
    get('message').hidden = !text;
  }

  const status = row => row.status !== null ? String(row.status) :
    row.state === 'error' ? '失败' : row.state === 'incomplete' ? '未结束' : '等待中';
  const duration = ms => ms === null ? '—' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(2) + ' s';
  const failed = row => row.state === 'error' || row.status >= 400;

  function drawDetails() {
    const entry = snapshot?.capture?.rows.find(row => row.number === selected);
    get('details').hidden = !entry;
    if (!entry) return;
    const fields = [
      ['请求路径', entry.path],
      ['域名', entry.host],
      ['方法', entry.method],
      ['状态', status(entry)],
      ['资源类型', typeNames[entry.type] || entry.type],
      ['开始', new Date(snapshot.capture.started + entry.atMs).toLocaleTimeString()],
      ['耗时', duration(entry.ms)],
      ['查询字段', entry.query.join('、') || '—'],
    ];
    if (entry.cache) fields.push(['缓存', 'Chrome 报告命中缓存']);
    if (entry.state === 'redirect') fields.push(['结果', '已重定向']);
    if (entry.error) fields.push(['网络错误', entry.error]);
    const nodes = [];
    for (const [label, value] of fields) {
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = label;
      detail.textContent = value;
      nodes.push(term, detail);
    }
    get('facts').replaceChildren(...nodes);
  }

  function drawRows() {
    const capture = snapshot?.capture;
    const rows = capture?.rows || [];
    const query = get('filter').value.trim().toLowerCase();
    const type = get('type').value;
    const errorsOnly = get('failed').checked;
    const matches = rows.filter(row =>
      (!query || [row.method, row.host, row.path, status(row), row.error || ''].join(' ').toLowerCase().includes(query)) &&
      (!type || row.type === type) && (!errorsOnly || failed(row)));
    const pages = Math.max(1, Math.ceil(matches.length / pageSize));
    page = Math.min(page, pages - 1);
    const first = Math.max(0, matches.length - (page + 1) * pageSize);
    const last = matches.length - page * pageSize;
    const list = document.createDocumentFragment();
    for (const row of matches.slice(first, last).reverse()) {
      const line = document.createElement('tr');
      const endpoint = document.createElement('td');
      const path = document.createElement('button');
      const host = document.createElement('span');
      path.className = 'path-button';
      host.className = 'request-host';
      path.textContent = row.path;
      host.textContent = row.host;
      path.onclick = () => {
        selected = row.number;
        for (const item of get('requests').children) {
          item.setAttribute('aria-selected', String(item === line));
        }
        drawDetails();
      };
      line.setAttribute('aria-selected', String(row.number === selected));
      endpoint.append(path, host);
      line.append(endpoint);
      const values = [row.method, status(row), typeNames[row.type] || row.type, duration(row.ms), '+' + duration(row.atMs)];
      for (const [index, value] of values.entries()) {
        const cell = document.createElement('td');
        cell.textContent = value;
        if (index === 1 && failed(row)) cell.className = 'error';
        line.append(cell);
      }
      list.append(line);
    }
    get('requests').replaceChildren(list);
    get('empty').hidden = Boolean(matches.length);
    get('empty').textContent = rows.length ? '没有符合筛选条件的请求。' :
      capture?.active ? '正在录制。回到目标标签页操作即可。' : '点「开始录制」，然后回到目标标签页操作。';
    const displayed = matches.length === rows.length ? rows.length + ' 条请求' : matches.length + ' / ' + rows.length + ' 条请求';
    get('count').textContent = displayed + (capture?.omitted ? ' · 超出上限 ' + capture.omitted + ' 条' : '') +
      (pages > 1 ? ' · 第 ' + (page + 1) + ' / ' + pages + ' 页' : '');
    get('prev').disabled = page === 0;
    get('next').disabled = page >= pages - 1;
    drawDetails();
  }

  function render() {
    const capture = snapshot?.capture;
    const active = Boolean(capture?.active);
    const unavailable = !snapshot?.available || snapshot?.elsewhere;
    get('target').textContent = snapshot?.origin ? '目标 ' + snapshot.origin : '目标标签页不可用';
    get('badge').classList.toggle('recording', active);
    get('badge').textContent = active ? '录制中' :
      capture?.outcome ? endNames[capture.outcome] || '已停止' : '未录制';
    get('start').disabled = busy || active || unavailable;
    get('stop').disabled = busy || !active;
    get('clear').disabled = busy || !capture?.rows.length;
    get('export').disabled = busy || active || !capture?.rows.length;
    get('cross').disabled = busy || active;
    if (active) get('cross').checked = capture.crossOrigin;
    get('scope-hint').textContent = snapshot?.elsewhere ? '另一个网络面板正在录制。' :
      capture?.exportState === 'requested' ? '脱敏 HAR 已交给 Chrome 下载。' :
      capture?.exportState === 'failed' ? '自动下载失败，仍可使用「导出 HAR」。' :
      '默认记录当前网站。请求路径会脱敏，请求头和正文省略。';
    const revision = capture ? [capture.id, capture.revision].join('/') : 'empty';
    if (revision !== rendered) {
      if (!rendered?.startsWith(capture?.id)) { page = 0; selected = undefined; }
      rendered = revision;
      drawRows();
    }
  }

  async function refresh() {
    const turn = ++generation;
    try {
      const status = await request('state');
      if (turn !== generation) return;
      if (status?.error) { message(status.error); return; }
      snapshot = status;
      render();
    } catch {
      if (turn === generation) message('网络记录扩展已断开。请重新打开面板。');
    }
  }

  async function perform(action) {
    if (busy) return;
    busy = true;
    message('');
    render();
    try {
      let response;
      if (action === 'start') {
        const crossOrigin = get('cross').checked;
        const origins = networkModel.permissions(snapshot.origin, crossOrigin);
        if (!origins.length || !(await chrome.permissions.request({origins}))) {
          message('Chrome 未授予录制范围的网站权限。');
          return;
        }
        response = await request(action, {crossOrigin});
      } else {
        response = await request(action);
      }
      if (response?.error) message(response.error);
    } catch {
      message('操作未完成，请检查 Chrome 权限或重新打开面板。');
    } finally {
      busy = false;
      void refresh();
    }
  }

  for (const action of ['start', 'stop', 'clear', 'export']) get(action).onclick = () => void perform(action);
  for (const filter of ['filter', 'type', 'failed']) {
    get(filter).addEventListener('input', () => { page = 0; drawRows(); });
  }
  get('prev').onclick = () => { page--; drawRows(); };
  get('next').onclick = () => { page++; drawRows(); };
  get('close-details').onclick = () => {
    selected = undefined;
    for (const item of get('requests').children) item.setAttribute('aria-selected', 'false');
    drawDetails();
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  setInterval(() => {
    if (!document.hidden && !busy && (snapshot?.capture?.active || snapshot?.elsewhere)) void refresh();
  }, 900);
  void refresh();
})();
