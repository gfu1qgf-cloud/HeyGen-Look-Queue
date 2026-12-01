const lookQueue = (() => {
  const BUS = 'sol-heygen-queue-09';
  const DOC = crypto.randomUUID();
  const MINUTE = 60000;
  const MAX_PROCESSING = 2;
  const urlGroup = () => location.pathname.match(/^\/avatar\/my-avatars\/([\w-]+)\/?$/)?.[1];
  const group = () => urlGroup() ? '/avatar/my-avatars/' + urlGroup() : null;
  const mark = name => '[data-atlas-id="' + name + '"]';
  const isVisible = node => node?.getClientRects().length && getComputedStyle(node).visibility === 'visible';
  const enabled = node => isVisible(node) && !node.disabled && !node.matches(
    '[aria-disabled="true"], [aria-busy="true"], [data-loading="true"], [data-disabled="true"], [inert], [inert] *');
  const clean = value => (value || '').replace(/\s+/g, ' ').trim();
  const dialogs = () => [...document.querySelectorAll('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], dialog[open]')].filter(isVisible);
  function unique(scope, selector, predicate = enabled) {
    if (!scope) return null;
    const matches = [...scope.querySelectorAll(selector)].filter(predicate);
    return matches.length === 1 ? matches[0] : null;
  }
  const entry = () => unique(document, mark('looks-add-look-btn') + ' [role="button"][tabindex="0"], button' + mark('looks-add-look-btn'));
  const title = () => clean([...document.querySelectorAll('main main h2')].find(isVisible)?.textContent);
  const matches = (node, pattern) => pattern.test(clean(node?.innerText || node?.textContent));
  const failureMessages = {
    access: '当前登录或账号权限不足。请在 HeyGen 网页检查登录和形象权限。',
    payment: 'HeyGen 提示付费、套餐或点数限制。已停止队列。',
    limit: '已遇到造型数量或请求限额。已停止队列。',
    network: '未收到可确认的 HeyGen 响应。',
    noContext: '未看到当前形象的已登录列表请求。刷新该形象页后继续。',
    shape: 'HeyGen 的结果格式已变化。已停止队列。',
    rejected: 'HeyGen 拒绝了此次请求。请查看网页提示。',
  };
  let uploadWatch;
  let inPulse;
  const lastRead = new Map();
  let readToken;
  let pendingRead;
  let noticeToken;
  let pausedToken;
  let observed;
  let changed = () => {};
  const events = [];
  const tracePackets = [];
  const notice = new Map();

  async function list(target = group()) {
    if (!target) return [];
    const rows = await privateVault.request('list', {store: 'photos', group: target});
    return rows.sort((a, b) => a.order - b.order);
  }

  async function patch(row, update) {
    const {file, ...snapshot} = {...row, ...update};
    await privateVault.request('patch', {store: 'photos', group: row.group, row: snapshot});
    Object.assign(row, update);
    changed();
  }

  function lock(target, action) {
    return navigator.locks.request('hg-photo-queue:' + target, {ifAvailable: true}, async acquired => {
      if (!acquired) throw new Error('同一形象的队列正在另一个标签页运行。');
      return action();
    });
  }

  function clearLocal(target) {
    return lock(target, async () => {
      if (!target || target !== group()) throw new Error('形象已切换。');
      const count = await privateVault.request('clear', {store: 'photos', group: target});
      notice.delete(target);
      changed();
      return count;
    });
  }

  const fingerprint = file => JSON.stringify([file.name, file.size, file.lastModified]);
  async function jpegOrPng(file) {
    if (!(file instanceof File) || !file.size || !/\.(jpe?g|png)$/i.test(file.name)) return null;
    const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    if (/\.png$/i.test(file.name)) return String(bytes) === '137,80,78,71,13,10,26,10' ? 'image/png' : null;
    return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg' : null;
  }

  async function thumbnail(row) {
    const source = await privateVault.readPhoto(row);
    if (!await jpegOrPng(source)) return null;
    const bitmap = await createImageBitmap(source);
    try {
      const scale = Math.min(1, 160 / Math.max(bitmap.width, bitmap.height));
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return await canvas.convertToBlob({type: 'image/png'});
    } finally { bitmap.close(); }
  }

  async function add(files, batch) {
    const target = group();
    if (!target) throw new Error('先打开一个已有形象。');
    return lock(target, async () => {
      const rows = await list(target);
      const known = new Set(rows.map(row => fingerprint(row.file)));
      let order = rows.at(-1)?.order ?? 0;
      const added = [];
      for (const file of files) {
        const key = fingerprint(file);
        if (known.has(key)) continue;
        const mime = await jpegOrPng(file);
        if (!mime) continue;
        const original = file.type === mime ? file : new File([file], file.name, {type: mime, lastModified: file.lastModified});
        added.push({id: crypto.randomUUID(), group: target, batch, file: original, order: ++order, status: 'pending', touched: 0});
        known.add(key);
      }
      if (target !== group()) throw new Error('形象已切换，请在原形象重新拖入。');
      let saved = 0;
      try {
        for (const row of added) {
          if (target !== group()) throw new Error('形象已切换。');
          await privateVault.addPhoto(row);
          saved++;
        }
      } catch (error) {
        if (saved) error.savedCount = saved;
        throw error;
      } finally { changed(); }
      return added.length;
    });
  }

  function send(type, job, row, extra) {
    if (type === 'watch') uploadWatch = {token: job.token, row: row.id, group: job.group};
    if (type === 'unwatch' && uploadWatch?.token === job.token && uploadWatch.row === row.id) uploadWatch = null;
    const detail = JSON.stringify({type, token: job.token, row: row?.id, group: job.group.split('/').at(-1), ...extra});
    document.dispatchEvent(new CustomEvent(BUS + ':command', {detail}));
  }

  function nudge(token) {
    if (typeof token === 'string') void chrome.runtime.sendMessage({type: 'nudge', token}).catch(() => {});
  }

  function record(token, row, event, fields) {
    if (typeof token !== 'string' || typeof row !== 'string') return;
    tracePackets.push({token, row, event, observedAt: Date.now(), ...fields});
    if (tracePackets.length > 120) tracePackets.shift();
  }

  function networkFacts(value) {
    return {httpStatus: value.httpStatus, apiCode: value.apiCode, elapsedMs: value.elapsedMs};
  }

  document.addEventListener(BUS + ':result', event => {
    try {
      if (typeof event.detail !== 'string' || event.detail.length > 20000) return;
      const value = JSON.parse(event.detail);
      const watched = () => uploadWatch?.token === value?.token && uploadWatch?.row === value?.row && uploadWatch?.group === group();
      if (value?.type === 'trace') {
        if (!watched()) return;
        record(value.token, value.row, value.event, {
          ...networkFacts(value), issue: value.issue, state: value.state, moderation: value.moderation,
        });
        return;
      }
      if (value?.type === 'lookups') {
        if (!pendingRead || value.requestId !== pendingRead.id || value.token !== pendingRead.token ||
            pendingRead.group !== group() || !Array.isArray(value.outcomes) ||
            value.outcomes.length !== pendingRead.items.size) return;
        const unique = new Set();
        const expected = pendingRead.items;
        pendingRead = null;
        for (const outcome of value.outcomes) {
          if (!expected.has(outcome?.row) || unique.has(outcome.row) || expected.get(outcome.row) !== outcome.look ||
              (outcome.kind != null && !Object.hasOwn(failureMessages, outcome.kind)) ||
              (outcome.status != null && !['pending', 'processing', 'completed', 'failed', 'rejected', 'cancelled', 'canceled'].includes(outcome.status))) continue;
          unique.add(outcome.row);
          events.push({...outcome, type: 'lookup', token: value.token});
          record(value.token, outcome.row, outcome.look ? 'look_query' : 'preflight', {
            ...networkFacts(value), hasLook: Boolean(outcome.look),
            issue: outcome.kind, state: outcome.status,
          });
        }
      } else {
        if (!['create', 'createStarted', 'uploadError'].includes(value?.type) || !watched() ||
            (value.kind != null && !Object.hasOwn(failureMessages, value.kind)) ||
            (value.look != null && (typeof value.look !== 'string' || !/^[\w-]{1,128}$/.test(value.look)))) return;
        events.push(value);
      }
      if (events.length > 40) events.splice(0, events.length - 40);
      nudge(value.token);
    } catch { /* ignore unrelated events */ }
  });

  function take(job, row, type) {
    const index = events.findIndex(event => event.token === job.token && event.row === row.id && event.type === type);
    return index < 0 ? null : events.splice(index, 1)[0];
  }

  function read(job, candidates) {
    if (!candidates.length) return;
    const now = Date.now();
    if (pendingRead && now - pendingRead.at < 14000) return;
    if (readToken !== job.token) {
      readToken = job.token;
      lastRead.clear();
    }
    const key = row => row.id + '/' + (row.lookId || '');
    const last = row => lastRead.get(key(row)) ?? -Infinity;
    const due = candidates.filter(row => now - last(row) >= 4500)
      .sort((a, b) => last(a) - last(b)).slice(0, MAX_PROCESSING + 1);
    if (!due.length) return;
    for (const row of due) lastRead.set(key(row), now);
    const requestId = crypto.randomUUID();
    pendingRead = {token: job.token, id: requestId, at: now, group: job.group,
      items: new Map(due.map(row => [row.id, row.lookId || undefined]))};
    send('read', job, null, {requestId, items: due.map(row => ({row: row.id, look: row.lookId || undefined}))});
  }

  function advisory(open) {
    const reason = /面部可能过小|face (?:may be|might be|appears) too small/i;
    const label = /^(仍要继续|Continue anyway)$/i;
    const inDialog = open.length === 1 && matches(open[0], reason);
    const fallback = 'button[type="button"].tw-bg-btn-secondary.tw-text-btn-secondaryFg';
    const candidates = inDialog ? [...open[0].querySelectorAll('button[type="button"]')] : [...document.querySelectorAll(fallback)];
    const buttons = candidates.filter(button => {
      if (!isVisible(button) || !matches(button, label)) return false;
      if (inDialog) return true;
      let parent = button.parentElement;
      for (let depth = 0; parent && parent !== document.body && depth < 9; depth++, parent = parent.parentElement) {
        if (matches(parent, reason) && matches(parent, /使用更近(?:一点)?的照片|use a closer photo/i)) return true;
      }
      return false;
    });
    const button = buttons.length === 1 && enabled(buttons[0]) ? buttons[0] : null;
    return {present: Boolean(inDialog || buttons.length), button};
  }

  function blocked(open, face) {
    const alerts = [...document.querySelectorAll('[role="alert"], [role="alertdialog"], [data-sonner-toast][data-type="error"]')].filter(isVisible);
    const text = [...open, ...alerts].map(node => clean(node.innerText)).join(' ');
    if (/升级套餐|付费|积分不足|点数不足|购买点数|payment required|subscribe to|insufficient credits|upgrade (your|to)|\d+\s*(credits|积分|点数)/i.test(text)) return failureMessages.payment;
    if (/达到上限|限额|请求过多|次数不足|rate limit|limit reached|quota|too many requests/i.test(text)) return failureMessages.limit;
    if (/权限不足|没有权限|请登录|未登录|permission denied|access denied|sign in to|not authorized/i.test(text)) return failureMessages.access;
    if (alerts.some(node => clean(node.innerText) &&
      !(open.length === 1 && face.present && (node === open[0] || open[0].contains(node)) &&
        matches(node, /面部可能过小|face (?:may be|might be|appears) too small/i)))) {
      return '网页有提示需要处理。已暂停，请查看 HeyGen。';
    }
    if (!face.present && open.some(node => [...node.querySelectorAll('button')].some(button =>
      isVisible(button) && matches(button, /^(仍要继续|继续 anyway|continue anyway|proceed anyway)$/i)))) {
      return '出现其他继续确认提示。已暂停，请查看 HeyGen。';
    }
    return null;
  }

  function readyForPhase(phase, open, face, row) {
    if (blocked(open, face)) return true;
    if (phase === 'preflight') return row.preflightReady && !open.length && entry();
    const scope = open.length === 1 ? open[0] : null;
    if (phase === 'choose') return !face.present && unique(scope, 'button' + mark('new-look-upload-option'));
    if (phase === 'file') return !face.present && fileInput(scope);
    if (phase === 'preview' || phase === 'face') {
      return face.present ? !row.faceClicked && open.length <= 1 && face.button :
        unique(scope, 'button' + mark('new-look-add-btn'));
    }
    return false;
  }

  const observer = new MutationObserver(records => {
    if (!observed || !records.some(({target}) => {
      const element = target.closest ? target : target.parentElement;
      return !element?.closest('#sol-heygen-look-queue');
    })) return;
    const {job, row} = observed;
    if (job.group !== group() || job.token === pausedToken) {
      stopObservation();
      return;
    }
    const open = dialogs();
    if (!readyForPhase(row.phase, open, advisory(open), row)) return;
    stopObservation();
    nudge(job.token);
  });

  function stopObservation() {
    observer.disconnect();
    observed = null;
  }

  function watchDOM(job, row) {
    stopObservation();
    if (!['preflight', 'choose', 'file', 'preview', 'face', 'submit'].includes(row.phase)) return;
    observed = {job, row};
    observer.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'aria-busy', 'data-loading', 'data-state',
        'data-disabled', 'data-atlas-id', 'data-pacific-component', 'hidden', 'inert', 'class', 'style'],
    });
  }

  function fileInput(scope) {
    return unique(scope, 'input[type="file"][data-pacific-component="SimpleUploader"]', control => !control.disabled && !control.multiple);
  }

  function previousResult(row) {
    return {
      status: row.status, lookId: row.lookId ?? null, completedAt: row.completedAt ?? null,
      completedMinimized: row.completedMinimized ?? null,
    };
  }

  const batchMode = job => job.mode === 'all' || job.mode === 'auto';
  const accountGate = kind => ['access', 'payment', 'limit'].includes(kind);

  async function finish(job, row, status, note, options = {}) {
    const complete = status === 'ok';
    const restore = Boolean(row.beforeRetry && !row.armed && !complete);
    const hasLook = Boolean(row.lookId);
    if (row.phase !== 'check') {
      stopObservation();
      send('unwatch', job, row);
    }
    await patch(row, {
      status, note, phase: null, armed: false, doc: null, beforeRetry: null,
      halt: complete ? null : options.gate ? 'account' : 'stop',
      ...(restore ? row.beforeRetry : {}),
      ...(complete ? {completedAt: Date.now(), completedMinimized: options.minimized} : {}),
    });
    record(job.token, row.id, 'photo_result', {status, hasLook, issue: options.issue});
    if (!options.quiet) notice.set(row.group, note);
    return true;
  }

  async function transition(row, phase, update = {}) {
    await patch(row, {phase, phaseAt: Date.now(), ...update});
    record(row.runToken, row.id, 'phase', {phase, hasLook: Boolean(row.lookId)});
  }

  async function check(job, row, minimized, reads) {
    const lookup = take(job, row, 'lookup');
    if (lookup?.look === row.lookId) {
      if (lookup.status === 'completed') return finish(job, row, 'ok', 'HeyGen 已确认同一造型 ID 为 completed。', {minimized, quiet: true});
      if (['failed', 'rejected', 'cancelled', 'canceled'].includes(lookup.status)) {
        return finish(job, row, 'failed', 'HeyGen 返回处理失败或取消。', {issue: 'processing_failed'});
      }
      if (lookup.kind && !['network', 'noContext'].includes(lookup.kind)) {
        return finish(job, row, 'unknown', failureMessages[lookup.kind], {gate: accountGate(lookup.kind), issue: lookup.kind});
      }
    }
    if (Date.now() - row.phaseAt > 5 * MINUTE) {
      return finish(job, row, 'unknown', '暂未确认完成。可用「查结果」按原 ID 继续查询。', {issue: 'processing_timeout'});
    }
    reads.push(row);
    return false;
  }

  async function step(job, row, hold, reads, rows) {
    const {phase} = row;
    const created = take(job, row, 'create');
    const dispatched = take(job, row, 'createStarted');
    if (created) {
      if (!created.look) {
        const denied = accountGate(created.kind);
        return finish(job, row, denied ? 'failed' : 'unknown',
          (failureMessages[created.kind] || '提交响应缺少可核对的造型 ID。') + (denied ? '' : ' 请先核查网页。'),
          {gate: denied, issue: created.kind || 'no_look_id'});
      }
      if (rows.some(item => item !== row && item.lookId === created.look)) {
        return finish(job, row, 'unknown', 'HeyGen 返回了另一张照片已使用的造型 ID。请先核查网页。', {issue: 'duplicate_look_id'});
      }
      await transition(row, 'check', {status: 'committing', lookId: created.look, armed: true, note: '已收到造型 ID，等候 HeyGen 处理。'});
      stopObservation();
      send('unwatch', job, row);
      return true;
    }
    if (dispatched && phase !== 'submit' && phase !== 'check') {
      await transition(row, 'submit', {status: 'committing', armed: true, note: '已提交，等待 HeyGen 返回造型 ID。'});
      watchDOM(job, row);
      return null;
    }
    const uploadError = take(job, row, 'uploadError');
    if (uploadError && !row.lookId) {
      return finish(job, row, row.armed ? 'unknown' : 'failed', failureMessages[uploadError.kind],
        {gate: accountGate(uploadError.kind), issue: uploadError.kind});
    }
    const lookup = take(job, row, 'lookup');
    if (hold || job.paused || pausedToken === job.token) {
      if (!row.armed) return finish(job, row, 'pending', '已暂停。若上传弹窗还开着，请关闭后继续。', {quiet: hold, issue: 'paused'});
      if (Date.now() - row.phaseAt > MINUTE) {
        return finish(job, row, 'unknown', '已暂停，未取得响应 ID。先查看 HeyGen 造型列表。', {quiet: hold, issue: 'submit_timeout'});
      }
      return null;
    }
    const open = dialogs();
    const face = advisory(open);
    const caution = blocked(open, face);
    if (caution) {
      const issue = Object.keys(failureMessages).find(key => failureMessages[key] === caution) || 'warning';
      return finish(job, row, row.armed ? 'unknown' : 'failed', caution, {gate: accountGate(issue), issue});
    }
    const seconds = (Date.now() - row.phaseAt) / 1000;
    if (phase === 'preflight') {
      if (lookup?.kind && !['network', 'noContext'].includes(lookup.kind)) {
        return finish(job, row, 'pending', failureMessages[lookup.kind], {gate: accountGate(lookup.kind), issue: lookup.kind});
      }
      if (row.preflightReady || (lookup && !lookup.kind)) {
        const button = entry();
        if (!button || open.length) {
          if (seconds > 25) return finish(job, row, 'pending', '请在当前已有形象的造型列表关闭其他弹窗，再继续。', {issue: 'dialog_timeout'});
          if (!row.preflightReady) {
            await patch(row, {preflightReady: true});
            watchDOM(job, row);
          }
          return null;
        }
        await transition(row, 'choose');
        watchDOM(job, row);
        if (job.token !== pausedToken && job.group === group() && !dialogs().length && entry() === button && !blocked([], {present: false})) button.click();
        return null;
      }
      if (seconds > 25) {
        const issue = lookup?.kind || 'noContext';
        return finish(job, row, 'pending', failureMessages[issue], {issue});
      }
      reads.push(row);
      return null;
    }
    const scope = open.length === 1 ? open[0] : null;
    if (phase === 'choose' && !face.present) {
      const button = unique(scope, 'button' + mark('new-look-upload-option'));
      if (button) {
        await transition(row, 'file');
        watchDOM(job, row);
        if (job.token !== pausedToken && job.group === group() && dialogs().length === 1 && dialogs()[0] === scope && enabled(button) && !blocked([scope], advisory([scope]))) button.click();
        return null;
      }
    }
    if (phase === 'file' && !face.present) {
      const input = fileInput(scope);
      if (input) {
        const original = await privateVault.readPhoto(row);
        if (!await jpegOrPng(original)) return finish(job, row, 'failed', '本地原图不符合 JPG / PNG 格式。', {issue: 'invalid_photo'});
        await transition(row, 'preview', {note: '已送入照片，等待 HeyGen 网页校验。'});
        watchDOM(job, row);
        if (job.token !== pausedToken && job.group === group() && dialogs().length === 1 && dialogs()[0] === scope && input.isConnected && !input.disabled &&
          !blocked([scope], advisory([scope])) && !advisory([scope]).present) {
          send('watch', job, row, {filename: row.file.name});
          const transfer = new DataTransfer();
          transfer.items.add(original);
          input.files = transfer.files;
          input.dispatchEvent(new Event('change', {bubbles: true}));
        }
        return null;
      }
    }
    if (['preview', 'face'].includes(phase)) {
      if (face.present && face.button && !row.faceClicked && open.length <= 1) {
        await transition(row, 'face', {faceClicked: true, status: 'committing', armed: true, note: '遇到面部可能过小提示，准备点一次「仍要继续」。'});
        watchDOM(job, row);
        const current = dialogs();
        const rechecked = advisory(current);
        if (job.token !== pausedToken && job.group === group() && current.length <= 1 && rechecked.button === face.button && !blocked(current, rechecked)) face.button.click();
        return null;
      }
      if (!face.present) {
        const addButton = unique(scope, 'button' + mark('new-look-add-btn'));
        if (addButton) {
          await transition(row, 'submit', {status: 'committing', armed: true, note: '等待 HeyGen 返回造型 ID。'});
          watchDOM(job, row);
          const current = dialogs();
          const warning = advisory(current);
          if (job.token !== pausedToken && job.group === group() && current.length === 1 && current[0] === scope && !warning.present &&
            !blocked(current, warning) && unique(scope, 'button' + mark('new-look-add-btn')) === addButton) addButton.click();
          return null;
        }
      }
    }
    if (seconds > (['preview', 'face', 'submit'].includes(phase) ? 90 : 35)) {
      const note = row.armed ? '未取得可确认的造型 ID。请在 HeyGen 核查，重传可能重复。' :
        '未等到当前步骤就绪。请查看网页的提示及上传按钮。';
      return finish(job, row, row.armed ? 'unknown' : 'failed', note, {issue: row.armed ? 'submit_timeout' : 'dialog_timeout'});
    }
    return null;
  }

  const working = row => row.status === 'working' || row.status === 'committing';
  const accepted = row => row.status === 'committing' && Boolean(row.lookId);
  const owned = (job, row) => row.doc === DOC && row.runToken === job.token;

  async function begin(job, rows, row, resume) {
    const restartAt = resume && row.runToken === job.token && row.phaseAt ? row.phaseAt : Date.now();
    await transition(row, resume ? 'check' : 'preflight', {
      doc: DOC, runToken: job.token, phaseAt: restartAt, halt: null,
      touched: rows.reduce((time, item) => Math.max(time, (item.touched || 0) + 1), Date.now()),
      status: resume ? 'committing' : 'working', armed: resume, lookId: resume ? row.lookId : null,
      faceClicked: false, preflightReady: false,
      beforeRetry: !resume && job.mode === 'retry' ? previousResult(row) : null,
      completedAt: resume ? row.completedAt : null, completedMinimized: resume ? row.completedMinimized : null,
      note: resume ? '继续按原 ID 查询。' : '核对当前形象和现有登录。',
    });
  }

  function checksFor(job, rows) {
    const active = rows.filter(accepted);
    if (batchMode(job)) return active;
    const current = rows.find(row => row.runToken === job.token);
    if (current) return accepted(current) ? [current] : [];
    if (job.mode !== 'check') return active.slice(0, 1);
    return rows.filter(row => row.id === job.rowId && row.lookId && ['unknown', 'committing'].includes(row.status));
  }

  async function runPulse(job, minimized) {
    return lock(job.group, async () => {
      if (group() !== job.group) return {stop: true, outcome: 'page_changed'};
      if (noticeToken !== job.token) {
        noticeToken = job.token;
        notice.delete(job.group);
      }
      const rows = await list(job.group);
      for (const row of rows.filter(working)) {
        if (owned(job, row)) continue;
        if (job.mode === 'auto' && row.runToken !== job.token) {
          if (row.status === 'committing' || row.armed || row.lookId) {
            notice.set(job.group, '有之前提交的照片待核查。新照片已保存，请点「继续」处理原队列。');
            return {stop: true, outcome: 'previous_pending'};
          }
          continue;
        }
        if (row.lookId) continue;
        const uncertain = row.status === 'committing' || row.armed;
        const halt = (uncertain && (row.runToken === job.token || batchMode(job))) ||
          (row.runToken === job.token && job.mode === 'retry');
        await patch(row, {
          doc: null, phase: null, armed: false, beforeRetry: null, status: uncertain ? 'unknown' : 'pending',
          ...(!uncertain && row.beforeRetry ? row.beforeRetry : {}),
          ...(halt ? {runToken: job.token, halt: 'stop'} : {}),
          note: uncertain ? '页面在可能提交后中断。请先核查，重传可能重复。' : '网页在提交前中断，可以继续。',
        });
        record(job.token, row.id, 'photo_result', {status: row.status, issue: 'interrupted'});
        if (halt) notice.set(job.group, row.note);
      }
      if (group() !== job.group) return {stop: true, outcome: 'page_changed'};

      const wasHalted = () => rows.some(row => row.runToken === job.token && row.halt);
      const accountHalt = () => rows.some(row => row.runToken === job.token && row.halt === 'account');
      const reads = [];
      let rush = false;
      for (const row of checksFor(job, rows)) {
        if (!owned(job, row)) await begin(job, rows, row, true);
        if (await check(job, row, minimized, reads)) rush = true;
      }

      const active = rows.find(row => owned(job, row) && working(row) && !row.lookId);
      if (active) {
        if (await step(job, active, wasHalted(), reads, rows)) rush = true;
        if (accepted(active)) reads.push(active);
      }

      const uploadInProgress = active && working(active) && !accepted(active);
      if (accountHalt()) return {stop: !uploadInProgress, rush, outcome: 'account_stop'};
      const touched = rows.some(row => row.runToken === job.token);
      const watching = rows.filter(accepted).length;
      if (!uploadInProgress && !job.paused && job.token !== pausedToken && !wasHalted() &&
        (batchMode(job) || !touched) && watching < MAX_PROCESSING) {
        let next = null;
        if (job.mode === 'retry' && job.duplicateConfirmed) {
          next = rows.find(row => row.id === job.rowId);
        } else if (job.mode !== 'check') {
          next = rows.find(row => row.status === 'pending' &&
            (job.mode !== 'auto' || (job.batch && row.batch === job.batch)));
        }
        if (next) {
          await begin(job, rows, next, false);
          notice.delete(job.group);
          if (job.token !== pausedToken) reads.push(next);
          read(job, reads);
          return {rush: true};
        }
      }
      read(job, reads);
      return {
        stop: !uploadInProgress && !reads.length, rush,
        outcome: job.paused || job.token === pausedToken ? 'paused' : wasHalted() ? 'stopped' : 'finished',
      };
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.type === 'idle') {
      uploadWatch = null;
      stopObservation();
      changed();
      return;
    }
    if (message.type === 'clear-local') {
      if (inPulse) {
        reply({error: '请等待当前队列操作结束后再清空。'});
        return;
      }
      clearLocal(message.group).then(deleted => reply({deleted}), () => {
        reply({error: '清空没有完成。请确认当前形象未切换且队列已停止。'});
      });
      return true;
    }
    if (message.type !== 'pulse') return;
    if (inPulse) { reply(null); return; }
    const respond = result => {
      const diagnostics = tracePackets.splice(0)
        .filter(packet => packet.token === message.job.token)
        .map(({token, ...packet}) => packet);
      reply({...result, diagnostics});
    };
    inPulse = runPulse(message.job, message.minimized);
    inPulse.then(respond, () => {
      notice.set(message.job.group, '本地队列或网页操作中断。请查看当前照片状态。');
      changed();
      respond({stop: true, outcome: 'page_error'});
    }).finally(() => { inPulse = null; });
    return true;
  });

  return {
    group, title, list, add, entry, thumbnail,
    pause: token => { pausedToken = token; },
    note: target => notice.get(target),
    onChange: listener => { changed = listener; },
  };
})();
