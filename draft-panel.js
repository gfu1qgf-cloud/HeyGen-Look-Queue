(() => {
  const BUS = 'sol-heygen-queue-09';
  const version = chrome.runtime.getManifest().version;
  const HOST = '#sol-heygen-draft-fill,#sol-heygen-look-queue';
  const DB = 'sol-heygen-draft-fill';
  const validId = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
  const pathFor = id => '/avatar/my-avatars/' + encodeURIComponent(id);
  const route = () => location.pathname.split('/').filter(Boolean).slice(0, 2)
    .map(part => /^[a-z-]{1,35}$/.test(part) ? part : ':id').join('/') || '/';
  let panel, role, activeKey, binding, pending, anchor;
  let stagedPaste;
  let roles = [], looks = [], chosen = [];
  let busy = false, picking = false;
  const scriptInputs = new Map();
  const scriptLookCells = new Map();
  const lookPreviews = new Map();
  const get = key => panel.querySelector('[data-draft="' + key + '"]');
  const active = () => chosen.find(row => row.key === activeKey);
  const tell = text => { get('message').textContent = text; };
  const label = (value, fallback) => typeof value === 'string' && value.trim().slice(0, 150) || fallback;

  async function store(name, mode, action) {
    if (mode === 'readonly') return action({
      get: key => privateVault.request('get', {store: name, key}),
      getAll: () => privateVault.request('list', {store: name}),
    });
    const rows = [];
    action({put: row => rows.push(row)});
    return privateVault.request('put-many', {store: name, rows});
  }

  function dispatch(message) {
    document.dispatchEvent(new CustomEvent(BUS + ':command', {detail: JSON.stringify(message)}));
  }

  function ask(type, group) {
    return new Promise(resolve => {
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => {
        pending = null;
        if (group) dispatch({type: 'library-cancel', group});
        resolve({kind: 'network'});
      }, group ? 45000 : 1200);
      pending = {requestId, type, group, timer, resolve};
      dispatch({type, group, requestId});
    });
  }

  document.addEventListener(BUS + ':result', event => {
    try {
      if (typeof event.detail !== 'string' || event.detail.length > 5 * 1024 * 1024) return;
      const packet = JSON.parse(event.detail);
      if (!pending || packet.requestId !== pending.requestId || packet.type !== pending.type || packet.group !== pending.group) return;
      if ((packet.groups !== undefined && (!Array.isArray(packet.groups) || packet.groups.length > 500)) ||
          (packet.items !== undefined && (!Array.isArray(packet.items) || packet.items.length > 500))) return;
      const request = pending;
      pending = null;
      clearTimeout(request.timer);
      request.resolve(packet);
    } catch { /* Ignore unrelated messages. */ }
  });

  function preview(value) {
    try {
      if (typeof value !== 'string' || value.length > 6144) return null;
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password && /\.(heygen\.ai|heygen\.com)$/.test(url.hostname)) return url.href;
    } catch { /* A preview may be unavailable. */ }
    return null;
  }

  function buttons() {
    for (const id of ['reload', 'roles', 'choose', 'filter', 'bind-script', 'uncheck']) get(id).disabled = busy;
    for (const id of ['select-all', 'select-none', 'invert']) get(id).disabled = busy || !visibleLooks().length;
    for (const input of scriptInputs.values()) input.disabled = busy;
    for (const id of ['paste-start', 'paste-source', 'paste-column', 'paste-header', 'paste-apply']) {
      get(id).disabled = busy || !chosen.length;
    }
    get('place').disabled = busy || !active();
    get('write').disabled = busy || !active();
    get('apply').disabled = busy || !active();
    get('next').disabled = busy || !chosen.some(row => row.key !== activeKey && row.script && !row.filled);
    const studio = Boolean(draftControls.studio());
    get('batch').hidden = !studio;
    for (const id of ['batch-look', 'batch-script', 'batch-both']) get(id).disabled = busy || !chosen.length;
    get('bind-script').hidden = studio;
    get('place').textContent = studio ? '替换当前场景造型' : '仅放造型';
    get('write').textContent = studio ? '填写当前场景台词' : '仅填台词';
  }

  function options(items, value, text) {
    return items.map((item, index) => {
      const option = document.createElement('option');
      option.value = value(item);
      option.textContent = text(item, index);
      return option;
    });
  }

  function renderActive() {
    if (!active()) activeKey = chosen[0]?.key;
    get('choose').replaceChildren(...options(chosen, row => row.key, row =>
      row.groupName + ' · ' + row.name + (row.filled ? ' · 已填' : '')));
    get('choose').value = activeKey || '';
    get('count').textContent = '已勾选 ' + chosen.length + ' 个造型';
    const row = active();
    get('items').hidden = !row;
    if (row) get('open-role').href = pathFor(row.group);
    buttons();
  }

  function renderChosen() {
    renderActive();
    const start = get('paste-start').value;
    get('paste-start').replaceChildren(...options(chosen, row => row.key, (_, index) => String(index + 1)));
    get('paste-start').value = chosen.some(row => row.key === start) ? start : chosen[0]?.key || '';
    scriptInputs.clear();
    scriptLookCells.clear();
    const body = chosen.map((row, index) => {
      const tr = document.createElement('tr');
      const number = document.createElement('td');
      const name = document.createElement('th');
      const image = document.createElement('img');
      const lookLabel = document.createElement('span');
      const sceneLabel = document.createElement('small');
      const cell = document.createElement('td');
      const input = document.createElement('textarea');
      number.textContent = String(index + 1);
      name.scope = 'row';
      name.className = 'sol-draft-script-look';
      image.alt = '';
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      image.hidden = true;
      lookLabel.textContent = row.groupName + ' · ' + row.name;
      name.append(image, lookLabel, sceneLabel);
      scriptLookCells.set(row.key, {image, sceneLabel});
      input.rows = 2;
      input.value = row.script || '';
      input.setAttribute('aria-label', '第 ' + (index + 1) + ' 行台词');
      input.onchange = event => {
        if (!event.isTrusted || busy || picking) return;
        void navigator.locks.request(DB, saveScripts).then(renderActive, error => tell(error.message));
      };
      input.onpaste = event => receivePaste(event, row.key, false);
      scriptInputs.set(row.key, input);
      cell.append(input);
      tr.append(number, name, cell);
      return tr;
    });
    get('script-rows').replaceChildren(...body);
    get('script-empty').hidden = Boolean(body.length);
    get('script-table').hidden = !body.length;
    updateScriptLookCells();
    buttons();
  }

  function updateScriptLookCells(ids = [], mappings = {}) {
    const sceneOrder = new Map(ids.map((id, index) => [id, index + 1]));
    for (const row of chosen) {
      const cell = scriptLookCells.get(row.key);
      if (!cell) continue;
      const id = mappings[row.key]?.scene;
      const number = sceneOrder.get(id);
      const onTimeline = number && preview(draftControls.sceneThumbnail(id, row));
      const url = onTimeline || lookPreviews.get(row.key);
      cell.image.hidden = !url;
      if (url && cell.image.src !== url) cell.image.src = url;
      cell.sceneLabel.textContent = number ? '场景 ' + number + (onTimeline ? '' : ' · 待核对') : '';
    }
  }

  async function refreshScriptLookCells() {
    const draft = draftControls.studio();
    if (!draft) { updateScriptLookCells(); return; }
    const saved = await store('bindings', 'readonly', source => source.get('studio-scenes:' + draft));
    if (!panel.hidden && draft === draftControls.studio()) updateScriptLookCells(draftControls.sceneIds(), saved?.rows);
  }

  function visibleLooks() {
    const search = get('filter').value.trim().toLowerCase();
    return looks.filter(item => item.name.toLowerCase().includes(search));
  }

  function renderLooks() {
    const checked = new Set(chosen.map(row => row.key));
    const shown = visibleLooks();
    const cards = shown.map((item, index) => {
      const card = document.createElement('label');
      const image = document.createElement('img');
      const title = document.createElement('span');
      const check = document.createElement('input');
      card.className = 'sol-draft-look';
      image.alt = '';
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      if (item.image) image.src = item.image;
      title.textContent = item.name;
      title.title = item.name;
      check.type = 'checkbox';
      check.disabled = busy;
      check.checked = checked.has(item.key);
      check.setAttribute('aria-label', item.name);
      let range = false;
      check.onclick = event => { if (event.isTrusted) range = event.shiftKey; };
      check.onchange = event => {
        if (!event.isTrusted || busy) return;
        const start = range ? shown.findIndex(row => row.key === anchor) : -1;
        const items = start < 0 ? [item] : shown.slice(Math.min(start, index), Math.max(start, index) + 1);
        const select = check.checked;
        anchor = item.key;
        void run(() => changeSelection(items, () => select));
      };
      card.append(image, title, check);
      return card;
    });
    get('looks').replaceChildren(...cards);
    get('look-state').textContent = cards.length ? cards.length + ' 个照片造型' :
      looks.length ? '没有匹配的造型。' : roles.length ? '没有可显示的照片造型。' : '请先打开 HeyGen 的「我的形象」。';
    buttons();
  }

  async function restore() {
    const saved = await store('drafts', 'readonly', source => source.getAll());
    chosen = saved.filter(row => row.kind === 'avatar-look' && row.selected !== false).sort((a, b) => a.order - b.order);
    renderChosen();
  }

  async function readBinding() {
    const page = route();
    const saved = await store('bindings', 'readonly', source => source.get(page));
    if (page === route()) binding = saved?.script;
  }

  async function run(action, compact = false) {
    if (busy || picking) return;
    busy = true;
    if (compact) panel.setAttribute('data-processing', 'true');
    buttons();
    try {
      await navigator.locks.request(DB, async () => {
        await saveScripts();
        await action();
      });
    }
    catch (error) { tell(error.message || '操作没有完成。'); }
    finally {
      if (compact) panel.setAttribute('data-processing', 'false');
      busy = false;
      buttons();
      renderLooks();
    }
  }

  async function rememberAssets(group, items) {
    const assets = new Map();
    for (const item of items) {
      const asset = draftControls.assetIdentity(item?.image);
      if (asset && validId(item?.id)) assets.set(item.id, asset);
    }
    const updated = chosen.filter(row => row.group === group && assets.has(row.id) && row.asset !== assets.get(row.id))
      .map(row => ({...row, asset: assets.get(row.id)}));
    if (!updated.length) return;
    await store('drafts', 'readwrite', source => { for (const row of updated) source.put(row); });
    for (const update of updated) Object.assign(chosen.find(row => row.key === update.key), update);
  }

  function identityResolver() {
    const loaded = new Set();
    return async (row, phase) => {
      if ((row.asset && phase !== 'recheck') || loaded.has(row.group)) return;
      if (phase === 'directory') await ask('library-groups');
      const response = await ask('library-looks', row.group);
      if (Array.isArray(response.items)) {
        await rememberAssets(row.group, response.items);
        loaded.add(row.group);
        return;
      }
      if (response.kind === 'access') throw new Error('当前账号无法读取这个角色的图片，请检查工作区或权限。');
      if (response.kind === 'payment') throw new Error('HeyGen 返回了套餐限制。');
      if (response.kind === 'limit') throw new Error('HeyGen 返回了限额提示。');
    };
  }

  async function readLooks() {
    const group = roles.find(item => item.id === role);
    anchor = undefined;
    looks = [];
    renderLooks();
    if (!group) return;
    get('look-state').textContent = '正在读取造型…';
    const response = await ask('library-looks', group.id);
    if (!Array.isArray(response.items)) {
      const reasons = {
        access: '当前账号无法读取这个角色，请检查工作区或权限。',
        payment: 'HeyGen 返回了套餐限制，已停止读取。',
        limit: 'HeyGen 返回了限额提示，请稍后再读。',
        noContext: '请让 HeyGen 的「我的形象」或角色页加载完成，再点「刷新角色」。',
        unlisted: '当前页面找不到这个角色。请打开「我的形象」。',
      };
      tell(reasons[response.kind] || '暂时无法读取这组造型，请稍后重试。');
      return;
    }
    looks = response.items.filter(item => validId(item?.id)).map((item, index) => ({
      kind: 'avatar-look', key: 'look:' + group.id + ':' + item.id, group: group.id, id: item.id,
      groupName: group.name, name: label(item.name, '造型 ' + (index + 1)), image: preview(item.image),
      asset: draftControls.assetIdentity(item.image),
    }));
    for (const item of looks) if (item.image) lookPreviews.set(item.key, item.image);
    await rememberAssets(group.id, response.items);
    if (!get('scripts').hidden) await refreshScriptLookCells();
    tell('');
  }

  async function refreshRoles() {
    const response = await ask('library-groups');
    roles = (Array.isArray(response.groups) ? response.groups : []).filter(item => validId(item?.id))
      .map((item, index) => ({id: item.id, name: label(item.name, '角色 ' + (index + 1))}));
    const pageRole = location.pathname.match(/^\/avatar\/my-avatars\/([\w-]+)\/?$/)?.[1];
    role = roles.find(item => item.id === role)?.id || roles.find(item => item.id === pageRole)?.id || roles[0]?.id;
    get('roles').replaceChildren(...options(roles, item => item.id, item => item.name));
    get('roles').value = role || '';
    if (!role) tell('打开「我的形象」或一个角色页后，再点「刷新角色」。');
    await readLooks();
  }

  async function saveScripts(edits = chosen.flatMap(row => {
    const input = scriptInputs.get(row.key);
    return input ? [{row, text: draftControls.normalize(input.value)}] : [];
  })) {
    const changed = edits.filter(({row, text}) => (row.script || '') !== text);
    if (!changed.length) return 0;
    const saved = new Map((await store('drafts', 'readonly', source => source.getAll())).map(row => [row.key, row]));
    const updates = changed.map(({row, text}) => {
      const current = saved.get(row.key);
      if (!current || current.selected === false || (current.script !== row.script && current.script !== text)) {
        throw new Error('台词已在其他页面更改。请保留当前文本，再重新打开面板。');
      }
      return {...current, script: text, filled: false};
    });
    await store('drafts', 'readwrite', source => { for (const row of updates) source.put(row); });
    for (const update of updates) Object.assign(chosen.find(row => row.key === update.key), update);
    return updates.length;
  }

  function textTable(raw) {
    const text = raw.replace(/\r\n?/g, '\n');
    const rows = [];
    let row = [];
    for (let offset = 0; offset <= text.length;) {
      const quoted = text[offset] === '"' && /^"((?:[^"]|"")*)"(?=[\t\n]|$)/.exec(text.slice(offset));
      if (quoted) {
        row.push(draftControls.normalize(quoted[1].replace(/""/g, '"')));
        offset += quoted[0].length;
      } else {
        const match = /[^\t\n]*/y;
        match.lastIndex = offset;
        const value = match.exec(text)[0];
        row.push(draftControls.normalize(value));
        offset += value.length;
      }
      if (text[offset] !== '\t') {
        rows.push(row);
        row = [];
        if (offset >= text.length - 1) break;
      }
      offset++;
    }
    return rows;
  }

  function cellText(cell) {
    let result = '';
    for (const node of cell.childNodes) {
      if (node.nodeType === 3) {
        result += node.nodeValue;
        continue;
      }
      if (node.nodeType !== 1 || /^(SCRIPT|STYLE|NOSCRIPT|IFRAME)$/.test(node.tagName)) continue;
      if (node.tagName === 'BR') { result += '\n'; continue; }
      const block = /^(DIV|P|LI)$/.test(node.tagName);
      if (block && result && !result.endsWith('\n')) result += '\n';
      result += cellText(node);
      if (block && !result.endsWith('\n')) result += '\n';
    }
    return result;
  }

  function htmlTable(html) {
    if (!/<table(?:\s|>)/i.test(html)) return null;
    const template = document.createElement('template');
    template.innerHTML = html;
    const tables = template.content.querySelectorAll('table');
    if (tables.length !== 1 || !tables[0].rows.length) return null;
    const rows = Array.from(tables[0].rows, row => Array.from(row.cells));
    if (rows.some(row => row.some(cell => cell.rowSpan !== 1 || cell.colSpan !== 1))) return null;
    return rows.map(row => row.map(cell => draftControls.normalize(cellText(cell))));
  }

  function receivePaste(event, key, dedicated) {
    if (!event.isTrusted || event.defaultPrevented || busy || !event.clipboardData) return;
    const text = event.clipboardData.getData('text/plain') || event.clipboardData.getData('text/tab-separated-values');
    const html = event.clipboardData.getData('text/html');
    if (!dedicated && !/[\r\n\t]/.test(text) && !/<table(?:\s|>)/i.test(html)) return;
    if (!text && !html) return;
    event.preventDefault();
    event.stopImmediatePropagation?.();
    if (text.length + html.length > 8 * 1024 * 1024) {
      tell('剪贴板表格过大，请分批粘贴。');
      return;
    }
    const start = key || get('paste-start').value;
    get('paste-start').value = start;
    get('paste-source').value = text;
    void run(() => stageScripts(start, text, html));
  }

  function resetPaste() {
    stagedPaste = undefined;
    get('paste-choice').hidden = true;
    get('paste-details').textContent = '';
  }

  async function stageScripts(key, text, html = '') {
    resetPaste();
    const rows = htmlTable(html) || textTable(text);
    const columns = new Set();
    for (const row of rows) row.forEach((cell, index) => { if (cell) columns.add(index); });
    if (!columns.size) throw new Error('剪贴板中没有可填写的台词。');
    const available = [...columns].sort((a, b) => a - b);
    stagedPaste = {key, rows, column: available.length === 1 ? available[0] : null};
    if (available.length === 1) return pasteScripts();
    get('paste-choice').hidden = false;
    get('paste-column').replaceChildren(...options([null, ...available], column => column === null ? '' : String(column), column => {
      if (column === null) return '请选择台词列';
      const sample = rows.find(row => row[column])?.[column].replace(/\s+/g, ' ').slice(0, 38);
      return '第 ' + (column + 1) + ' 列 · ' + sample;
    }));
    get('paste-column').value = '';
    get('paste-details').textContent = '识别到 ' + rows.length + ' 行、' + available.length + ' 个有内容的列。';
    tell('请选择台词所在的列，再点「填入表格」。');
  }

  async function pasteScripts() {
    if (!stagedPaste || stagedPaste.column === null) throw new Error('请选择台词所在的列。');
    const {key, rows, column} = stagedPaste;
    const start = chosen.findIndex(row => row.key === key);
    if (start < 0) throw new Error('请选择当前表格中的起始行。');
    const cells = rows.slice(get('paste-header').checked ? 1 : 0).map(row => row[column] || '');
    const remaining = chosen.length - start;
    while (cells.length > remaining && !cells.at(-1)) cells.pop();
    if (cells.length > remaining) {
      throw new Error('复制了 ' + cells.length + ' 行，从第 ' + (start + 1) + ' 行起只剩 ' + remaining + ' 行。请调整起始行、跳过表头或补选造型。');
    }
    const edits = cells.flatMap((cell, index) => cell ? [{row: chosen[start + index], text: cell}] : []);
    if (!edits.length) throw new Error('所选列没有可填写的台词。');
    const replace = edits.filter(({row, text}) => row.script && row.script !== text).length;
    if (replace && !window.confirm('粘贴将替换 ' + replace + ' 行已有台词，继续吗？')) return;
    const count = await saveScripts(edits);
    for (const {row} of edits) scriptInputs.get(row.key).value = row.script;
    get('paste-source').value = '';
    resetPaste();
    renderActive();
    tell('已写入 ' + count + ' 行台词。');
  }

  async function changeSelection(items, choose) {
    const saved = await store('drafts', 'readonly', source => source.getAll());
    const rows = new Map(saved.map(row => [row.key, row]));
    let order = saved.reduce((max, row) => Math.max(max, row.order || 0), Date.now());
    const updates = [];
    for (const item of items) {
      const current = rows.get(item.key);
      const checked = Boolean(current && current.selected !== false);
      const selected = choose(checked);
      if (selected === checked) continue;
      const {image, ...metadata} = item;
      updates.push(selected ? {
        ...metadata, script: '', filled: false, ...current, ...(metadata.asset ? {asset: metadata.asset} : {}), selected, order: ++order,
      } : {...current, selected});
    }
    if (updates.length) await store('drafts', 'readwrite', source => {
      for (const row of updates) source.put(row);
    });
    await restore();
  }

  async function apply(mode, next, before) {
    const page = draftControls.editorPage();
    const row = next ? chosen.find(item => item.key !== activeKey && item.script && !item.filled) : active();
    if (!row) throw new Error('请先选一个角色造型。');
    if (mode !== 'look' && !row.script) throw new Error('先在表格里填写这个造型的台词。');
    if (before !== location.href || draftControls.blocked()) throw new Error('页面已变化，或 HeyGen 有提示需要先处理。');
    if (draftControls.studio()) {
      await applyCurrentStudio(row, mode, page);
      return;
    }
    const matched = mode === 'script' ? draftControls.matchesLook(row) :
      draftControls.selectLook(row) && await draftControls.waitForLook(row, page);
    if (!matched || page !== draftControls.editorPage() || draftControls.blocked() || !draftControls.matchesLook(row)) {
      activeKey = row.key;
      renderActive();
      throw new Error('无法确认网页已选中「' + row.name + '」。请打开 HeyGen 的造型选择器核对。');
    }
    if (mode === 'look') {
      tell('已在当前编辑器放入「' + row.name + '」。');
      return;
    }
    const script = draftControls.locateScript(binding);
    if (!script) throw new Error('请打开台词编辑区，必要时用「绑定台词框」指认。');
    const old = draftControls.scriptText(script);
    if (old && old !== row.script && !window.confirm('用「' + row.name + '」的台词替换编辑器里的文字？')) return;
    if (page !== draftControls.editorPage() || draftControls.blocked() || !draftControls.matchesLook(row) ||
      draftControls.locateScript(binding) !== script) throw new Error('网页状态已变化，请核对造型后再填。');
    if (!draftControls.writeScript(script, row.script)) throw new Error('网页未接收完整台词，请检查编辑区。');
    await store('drafts', 'readwrite', source => source.put({...row, filled: true}));
    activeKey = row.key;
    Object.assign(row, {filled: true});
    renderActive();
    tell('已填入「' + row.name + '」的台词。');
  }

  async function applyCurrentStudio(row, mode, page) {
    const scene = draftControls.selectedScene();
    if (!scene) throw new Error('请在 HeyGen 时间轴中选一个场景。');
    const matched = mode === 'script' ? draftControls.matchesLook(row) :
      await draftControls.applyStudioLook(row, page, scene, identityResolver());
    if (!matched) throw new Error('无法核对当前场景的「' + row.name + '」。');
    if (mode !== 'look') {
      const old = draftControls.studioScriptText(scene);
      if (old === null) throw new Error('当前场景需要有一个可单独编辑的台词段。');
      if (old && old !== draftControls.scriptComparable(row.script) &&
        !window.confirm('用「' + row.name + '」的台词替换当前场景的文字？')) return;
      if (!await draftControls.writeStudioScript(scene, row.script, page, row, old)) {
        throw new Error('网页未确认完整台词，请在当前场景核对。');
      }
      await store('drafts', 'readwrite', source => source.put({...row, filled: true}));
      row.filled = true;
    }
    activeKey = row.key;
    renderActive();
    tell('已核对当前场景的' + (mode === 'look' ? '造型。' : '台词。'));
  }

  async function applyBatch(mode, draft, page) {
    if (!draft || !chosen.length) throw new Error('请打开 HeyGen 草稿并勾选造型。');
    const rows = chosen.filter(row => mode !== 'script' || row.script);
    if (!rows.length) throw new Error('请先在台词表格里粘贴台词。');
    const key = 'studio-scenes:' + draft;
    const saved = (await store('bindings', 'readonly', source => source.get(key))) || {page: key, rows: {}};
    const commit = () => store('bindings', 'readwrite', source => source.put(saved));
    const checkPage = () => {
      if (page !== draftControls.editorPage()) throw new Error('当前草稿已切换。');
      const notice = draftControls.studioNotice();
      if (notice) throw new Error(notice);
    };
    checkPage();
    let completed = 0;
    let written = 0;
    const resolveIdentity = identityResolver();
    for (const row of rows) {
      let stage = '核对草稿';
      try {
        const appendScene = async ids => {
          stage = '添加场景';
          tell('第 ' + (completed + 1) + ' / ' + rows.length + ' 张 · 正在用加号新增场景');
          saved.rows[row.key] = {adding: ids};
          await commit();
          const entry = {scene: await draftControls.addScene(page, ids), appended: true};
          saved.rows[row.key] = entry;
          await commit();
          return entry;
        };
        const activate = async id => {
          stage = '选中场景';
          if (!await draftControls.activateScene(id, page)) {
            throw new Error(draftControls.studioNotice() || '时间轴和脚本区都未确认选中这一场景。');
          }
        };
        const matchingScenes = ids => {
          const taken = new Set(Object.entries(saved.rows).filter(([key]) => key !== row.key).map(([, item]) => item.scene));
          return ids.filter(id => !taken.has(id) && draftControls.sceneMatches(id, row));
        };
        checkPage();
        tell('正在处理第 ' + (completed + 1) + ' / ' + rows.length + ' 项 · ' + row.name);
        if (!row.asset && mode === 'script') {
          await resolveIdentity(row, 'cached');
          checkPage();
        }
        const ids = draftControls.sceneIds();
        if (!ids.length) throw new Error('未找到草稿的时间轴。');
        let entry = saved.rows[row.key];
        if (entry?.adding && entry.adding.join('|') === ids.join('|')) entry = undefined;
        if (entry?.adding) {
          throw new Error('上次添加场景的结果未知。请核对时间轴，使用单场景操作或在新草稿中重试。');
        }
        if (entry && ((mode !== 'script' && !ids.includes(entry.scene)) ||
          (mode !== 'script' && ids.length === 1 && !entry.placed && !entry.appended))) entry = undefined;
        if (!entry) {
          if (mode === 'script') {
            const matches = matchingScenes(ids);
            if (matches.length !== 1) throw new Error('该造型没有唯一对应场景。请先批量放造型。');
            entry = {scene: matches[0], placed: true};
            saved.rows[row.key] = entry;
            await commit();
          } else {
            entry = await appendScene(ids);
          }
        }
        if (mode === 'look' && entry.placed && draftControls.sceneMatches(entry.scene, row)) {
          completed++;
          continue;
        }
        await activate(entry.scene);
        if (entry.placed || mode === 'script') {
          stage = '核对造型';
          let state = await draftControls.verifyStudioLook(row, page, entry.scene);
          if (state !== 'match') {
            checkPage();
            const previousAsset = row.asset;
            await resolveIdentity(row, 'recheck');
            if (row.asset !== previousAsset) state = await draftControls.verifyStudioLook(row, page, entry.scene);
          }
          if (state !== 'match') {
            const currentIds = draftControls.sceneIds();
            const matches = matchingScenes(currentIds).filter(id => id !== entry.scene);
            if (matches.length === 1) {
              await activate(matches[0]);
              stage = '核对造型';
              if (await draftControls.verifyStudioLook(row, page, matches[0]) !== 'match') {
                throw new Error(draftControls.studioNotice() || '在另一场景找到了缩略图，但当前画面未确认。');
              }
              entry = {scene: matches[0], placed: true};
              saved.rows[row.key] = entry;
              await commit();
            } else {
              checkPage();
              if (state !== 'different') throw new Error('旧记录的场景没有提供足够的图片信息，暂时无法确认造型。');
              if (matches.length) throw new Error('同一张造型在多个其他场景中出现，请核对场景。');
              if (mode === 'script') throw new Error('旧记录的场景已换成另一张图，请先批量放造型。');
              entry = await appendScene(currentIds);
              await activate(entry.scene);
            }
          }
        }
        if (!entry.placed && mode !== 'script') {
          stage = '放入造型';
          tell('第 ' + (completed + 1) + ' / ' + rows.length + ' 张 · 场景已就绪，正在放造型');
          if (!await draftControls.applyStudioLook(row, page, entry.scene, resolveIdentity)) throw new Error('已找到场景，但造型未通过核对。');
          entry.placed = true;
          await commit();
        }
        if (mode !== 'look' && row.script) {
          stage = '填写台词';
          const old = draftControls.studioScriptText(entry.scene);
          if (old === null) throw new Error('当前场景需要有一个可单独编辑的台词段。');
          if (old && old !== draftControls.scriptComparable(row.script) &&
            old !== draftControls.scriptComparable(entry.written)) throw new Error('场景已有其他台词，请核对后再继续。');
          if (!await draftControls.writeStudioScript(entry.scene, row.script, page, row, old)) {
            const after = draftControls.studioScriptText(entry.scene);
            throw new Error(draftControls.studioNotice() || (after === old ?
              'HeyGen 脚本框未接收台词。' : '脚本框内容与表格此行台词不同，请核对该场景。'));
          }
          entry.written = row.script;
          await commit();
          written++;
        }
        completed++;
      } catch (error) {
        throw new Error('已确认 ' + completed + ' / ' + rows.length + ' 项。第 ' + (completed + 1) + ' 项「' +
          row.name + '」暂停于「' + stage + '」。' + error.message);
      }
    }
    if (!get('scripts').hidden) await refreshScriptLookCells();
    tell('已核对 ' + completed + ' 个场景' + (mode === 'look' ? '的造型。' : '，填入 ' + written + ' 段台词。'));
  }

  function mount() {
    panel = document.createElement('section');
    panel.id = 'sol-heygen-draft-fill';
    panel.setAttribute('aria-label', '角色造型与台词');
    panel.innerHTML = '<header><strong>角色造型与台词</strong><small data-draft="version"></small>' +
      '<button type="button" data-draft="close" aria-label="关闭">×</button></header>' +
      '<nav class="sol-draft-actions" aria-label="编辑步骤"><button type="button" data-draft="looks-tab" aria-pressed="true">选造型</button>' +
      '<button type="button" data-draft="scripts-tab" aria-pressed="false">台词表格</button><span data-draft="count"></span></nav>' +
      '<section data-draft="catalog" aria-label="选造型">' +
      '<div class="sol-draft-actions"><a href="/avatar/my-avatars">打开我的形象</a><button type="button" data-draft="reload">刷新角色</button></div>' +
      '<label>选择角色<select data-draft="roles"></select></label><input type="search" data-draft="filter" aria-label="筛选造型" placeholder="筛选造型">' +
      '<div class="sol-draft-actions"><button type="button" data-draft="select-all">全选筛选结果</button>' +
      '<button type="button" data-draft="select-none">取消筛选中所选</button><button type="button" data-draft="invert">反选</button></div>' +
      '<div data-draft="look-state" role="status"></div><div data-draft="looks" aria-label="照片造型"></div></section>' +
      '<section data-draft="scripts" aria-label="台词表格" hidden><p data-draft="script-empty">先选造型，表格会按勾选顺序生成。</p>' +
      '<div data-draft="script-table" hidden>' +
      '<label>粘贴台词<textarea data-draft="paste-source" rows="2" placeholder="在此按 Ctrl+V 粘贴表格"></textarea></label>' +
      '<div class="sol-draft-actions sol-draft-paste-actions">' +
      '<label>起始行<select data-draft="paste-start"></select></label>' +
      '<label><input type="checkbox" data-draft="paste-header">跳过表头</label>' +
      '<button type="button" data-draft="paste-apply">填入表格</button></div>' +
      '<label data-draft="paste-choice" hidden>台词列<select data-draft="paste-column"></select></label>' +
      '<p data-draft="paste-details" role="status"></p>' +
      '<p>粘贴后先核对每行造型，再点「批量填台词」。</p>' +
      '<div class="sol-draft-table"><table><thead><tr><th scope="col">行号</th><th scope="col">对应造型</th>' +
      '<th scope="col">台词</th></tr></thead><tbody data-draft="script-rows"></tbody></table></div></div></section>' +
      '<div data-draft="items" hidden><label>写入 HeyGen 当前编辑器<select data-draft="choose"></select></label>' +
      '<div class="sol-draft-actions" data-draft="batch" aria-label="批量写入草稿" hidden>' +
      '<button type="button" data-draft="batch-look">批量放造型（每张一个场景）</button><button type="button" data-draft="batch-script">批量填台词</button>' +
      '<button type="button" data-draft="batch-both">批量放造型并填词</button></div>' +
      '<div class="sol-draft-actions">' +
      '<a data-draft="open-role">打开角色页</a><button type="button" data-draft="uncheck">取消勾选</button>' +
      '<button type="button" data-draft="bind-script">绑定台词框</button></div><div class="sol-draft-actions">' +
      '<button type="button" data-draft="place">仅放造型</button><button type="button" data-draft="write">仅填台词</button>' +
      '<button type="button" data-draft="apply">使用造型并填台词</button><button type="button" data-draft="next">填下一组</button>' +
      '</div></div><p data-draft="message" role="status"></p>';
    document.documentElement.append(panel);
    get('version').textContent = 'v' + version;
    get('close').onclick = () => { picking = false; void run(() => { panel.hidden = true; }); };
    for (const [tab, isScripts] of [['looks-tab', false], ['scripts-tab', true]]) {
      get(tab).onclick = () => {
        get('catalog').hidden = isScripts;
        get('scripts').hidden = !isScripts;
        get('looks-tab').setAttribute('aria-pressed', String(!isScripts));
        get('scripts-tab').setAttribute('aria-pressed', String(isScripts));
        if (isScripts && chosen.length && !busy) {
          get('paste-source').focus();
          void refreshScriptLookCells().catch(() => tell('无法读取场景对应关系。'));
        }
      };
    }
    get('paste-source').onpaste = event => receivePaste(event, null, true);
    get('paste-source').oninput = resetPaste;
    get('paste-start').onchange = () => { if (stagedPaste) stagedPaste.key = get('paste-start').value; };
    get('paste-column').onchange = () => {
      if (!stagedPaste) return;
      const column = get('paste-column').value;
      stagedPaste.column = column === '' ? null : Number(column);
    };
    get('paste-apply').onclick = event => {
      if (!event.isTrusted) return;
      void run(() => stagedPaste ? pasteScripts() : stageScripts(get('paste-start').value, get('paste-source').value));
    };
    window.addEventListener('paste', event => {
      const input = event.target;
      if (input === get('paste-source') || [...scriptInputs.values()].includes(input)) input.onpaste(event);
    }, true);
    get('reload').onclick = event => { if (event.isTrusted) void run(refreshRoles); };
    get('roles').onchange = event => {
      const id = event.target.value;
      if (event.isTrusted) void run(async () => { role = id; await readLooks(); });
    };
    get('filter').oninput = () => { anchor = undefined; renderLooks(); };
    for (const [id, choose] of [['select-all', () => true], ['select-none', () => false], ['invert', checked => !checked]]) {
      get(id).onclick = event => {
        if (event.isTrusted) void run(() => changeSelection(visibleLooks(), choose));
      };
    }
    get('choose').onchange = event => {
      const key = event.target.value;
      if (event.isTrusted) void run(() => { activeKey = key; renderActive(); });
    };
    get('uncheck').onclick = event => {
      if (event.isTrusted && active()) void run(() => changeSelection([active()], () => false));
    };
    for (const [id, mode] of [['place', 'look'], ['write', 'script'], ['apply', 'both'], ['next', 'both']]) {
      get(id).onclick = event => {
        const before = location.href;
        if (event.isTrusted) void run(() => apply(mode, id === 'next', before), Boolean(draftControls.studio()));
      };
    }
    for (const [id, mode] of [['batch-look', 'look'], ['batch-script', 'script'], ['batch-both', 'both']]) {
      get(id).onclick = event => {
        if (!event.isTrusted) return;
        const draft = draftControls.studio();
        const page = draftControls.editorPage();
        void run(() => applyBatch(mode, draft, page), true);
      };
    }
    get('bind-script').onclick = event => {
      if (!event.isTrusted || busy) return;
      picking = true;
      tell('点击 HeyGen 的台词输入区。按 Esc 取消。');
    };
    document.addEventListener('click', event => {
      if (!picking || !event.isTrusted || !event.target?.closest || event.target.closest(HOST)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      picking = false;
      const selector = draftControls.identifyScript(event.target);
      if (!selector) { tell('没有认出台词框，请重新绑定后点击可输入区域。'); return; }
      const page = route();
      void run(async () => {
        await store('bindings', 'readwrite', source => source.put({page, script: selector}));
        if (page === route()) binding = selector;
        tell('已记住台词框。');
      });
    }, true);
    document.addEventListener('keydown', event => {
      if (picking && event.key === 'Escape') { picking = false; tell('已取消绑定。'); }
    });
    if (typeof navigation !== 'undefined') navigation.addEventListener('currententrychange', () => {
      picking = false;
      binding = undefined;
      if (panel && !panel.hidden && !busy) {
        buttons();
        void readBinding().catch(() => tell('无法读取已绑定的台词框。'));
        if (!get('scripts').hidden) void refreshScriptLookCells().catch(() => tell('无法读取场景对应关系。'));
      }
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.type !== 'draft-toggle') return;
    if (panel && !panel.hidden) {
      picking = false;
      void run(() => { panel.hidden = true; });
      reply({opened: false});
      return;
    }
    if (!panel) mount();
    panel.hidden = false;
    picking = false;
    if (!panel.hidden) void run(async () => {
      await restore();
      await readBinding();
      if (!get('scripts').hidden) await refreshScriptLookCells();
      await refreshRoles();
    });
    reply({opened: !panel.hidden});
  });
})();
