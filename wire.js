(() => {
  'use strict';

  const API = 'https://api2.heygen.com';
  const LIST = '/v2/avatar_group/look.list';
  const CREATE = '/v1/pacific/photar.upload';
  const REGISTER = '/v1/avatar_group/photo/temp.register';
  const UPLOAD = '/v2/uploads';
  const STORAGE = 'image_put';
  const BUS = 'sol-heygen-queue-09';
  const nativeFetch = window.fetch;
  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  const xhrHeader = XMLHttpRequest.prototype.setRequestHeader;
  const xhrData = new WeakMap();
  const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  const groupHere = () => location.pathname.match(/^\/avatar\/my-avatars\/([\w-]+)\/?$/)?.[1];
  const knownStatus = value => ['pending', 'processing', 'completed', 'failed', 'rejected', 'cancelled', 'canceled'].includes(value) ? value : null;
  let context;
  let librarySession;
  const libraryGroups = new Map();
  const libraryLoads = new Map();
  let watch;
  let reading = false;

  function result(detail) {
    document.dispatchEvent(new CustomEvent(BUS + ':result', {detail: JSON.stringify(detail)}));
  }

  function parse(raw) {
    if (typeof raw !== 'string') return null;
    try { return JSON.parse(raw); } catch { return null; }
  }

  function errorKind(http, body) {
    const code = Number(body?.code);
    const message = [body?.msg, body?.message].filter(value => typeof value === 'string').join(' ');
    if ([401, 403].some(value => http === value || code === value) ||
      /non.?authorized|unauthorized|forbidden|permission denied|login required|权限不足|未登录|请登录/i.test(message)) return 'access';
    if (http === 402 || code === 402 ||
      /payment required|insufficient credits|upgrade (?:your|to)|subscription required|付费|升级套餐|点数不足|积分不足/i.test(message)) return 'payment';
    if (http === 429 || code === 429 ||
      /limit reached|rate limit|quota|too many requests|限额|达到上限|次数不足|请求过多/i.test(message)) return 'limit';
    if (!http || http >= 500) return 'network';
    if (http >= 400 || code !== 100) return 'rejected';
    return null;
  }

  function remember(meta, data) {
    const group = groupHere();
    const id = meta.url.searchParams.get(meta.path === LIST ? 'group_id' : 'id');
    if (!group || id !== group) return;
    if (meta.path === LIST && !Array.isArray(data?.avatar_looks)) return;
    if (meta.path !== LIST && data?.avatar_group?.id !== group) return;
    context = {group, space: meta.space, surface: meta.surface};
  }

  function rememberLibrary(meta, data) {
    const direct = data?.avatar_group;
    const entries = [data?.avatar_groups, data?.avatar_groups?.items, data?.groups, data?.avatar_group_list,
      data?.items, data?.list, Array.isArray(data) ? data : null]
      .find(Array.isArray) || [];
    const groups = (direct ? [direct] : entries).map(item => item?.avatar_group || item).filter(item =>
      validId(item?.id) && typeof item?.name === 'string' && (direct ||
        (typeof item.num_looks === 'number' && ('primary_look_id' in item || 'group_type' in item))));
    const hasContext = groups.length || (meta.path === LIST && Array.isArray(data?.avatar_looks));
    if (!hasContext) return;
    if (librarySession && librarySession.space !== meta.space) libraryGroups.clear();
    if (!librarySession || librarySession.space !== meta.space) {
      librarySession = {space: meta.space, surface: meta.surface};
    }
    for (const item of groups.slice(0, 500)) {
      if (item.is_public_group !== true) libraryGroups.set(item.id, {id: item.id, name: item.name.trim().slice(0, 150)});
    }
  }

  function directoryRoles() {
    const roles = new Map(libraryGroups);
    if (/^\/create-v4\/[\w-]+\/?$/.test(location.pathname)) {
      for (const dialog of document.querySelectorAll('[role="dialog"][data-state="open"]')) {
        const tab = [...dialog.querySelectorAll('[role="tab"][aria-selected="true"]')].find(node =>
          /^(我的虚拟形象|My Avatars)$/i.test(node.textContent.trim()));
        if (!tab) continue;
        for (const card of dialog.querySelectorAll('[data-atlas-id="avatar-card"][data-atlas-entity]')) {
          const id = card.getAttribute('data-atlas-entity');
          if (!validId(id) || roles.has(id)) continue;
          const name = card.querySelector('h2,h3,h4')?.textContent || card.innerText?.split('\n')[0] || '';
          const group = {id, name: name.trim().slice(0, 150)};
          roles.set(id, group);
          libraryGroups.set(id, group);
        }
      }
    }
    for (const node of document.querySelectorAll('a[href*="/avatar/my-avatars/"]')) {
      let url;
      try { url = new URL(node.href, location.href); } catch { continue; }
      if (url.origin !== location.origin) continue;
      const id = url.pathname.match(/^\/avatar\/my-avatars\/([\w-]+)\/?$/)?.[1];
      if (!validId(id) || roles.has(id)) continue;
      const name = (node.innerText?.trim() || node.getAttribute('aria-label') || node.querySelector('img[alt]')?.alt || '').trim();
      roles.set(id, {id, name: name.replace(/\s+/g, ' ').slice(0, 150)});
    }
    if (/^\/avatar\/my-avatars\/?$/.test(location.pathname)) {
      for (const node of document.querySelectorAll('[data-atlas-id][data-atlas-entity]')) {
        if (!/^(?:my-)?avatar(?:-group)?-card$/i.test(node.getAttribute('data-atlas-id'))) continue;
        const id = node.getAttribute('data-atlas-entity');
        if (!validId(id) || roles.has(id)) continue;
        const name = node.querySelector('h2,h3,h4,[data-atlas-id*="name"]')?.textContent || node.getAttribute('aria-label') || '';
        roles.set(id, {id, name: name.trim().slice(0, 150)});
      }
    }
    const current = groupHere();
    if (validId(current) && !roles.has(current)) {
      const name = document.querySelector('main main h2')?.textContent?.trim() || '';
      roles.set(current, {id: current, name: name.slice(0, 150)});
    }
    return roles;
  }

  function libraryImage(value) {
    try {
      if (typeof value !== 'string' || value.length > 6144) return null;
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password && /\.(heygen\.ai|heygen\.com)$/.test(url.hostname)) return url.href;
    } catch { /* a missing preview is allowed */ }
    return null;
  }

  async function loadLibrary({requestId, group}) {
    const respond = details => result({type: 'library-looks', requestId, group, ...details});
    if (!validId(group) || !directoryRoles().has(group)) { respond({kind: 'unlisted'}); return; }
    const session = librarySession;
    if (!session) { respond({kind: 'noContext'}); return; }
    if (libraryLoads.has(group)) { respond({kind: 'busy'}); return; }
    const controller = new AbortController();
    libraryLoads.set(group, controller);
    const headers = {};
    if (session.space) headers['x-space-id'] = session.space;
    if (session.surface) headers['x-client-surface'] = session.surface;
    const items = new Map();
    try {
      for (let page = 1; page <= 25; page++) {
        if (librarySession !== session) { respond({kind: 'noContext'}); return; }
        const query = new URLSearchParams({group_id: group, type: 'photo', page, limit: 20});
        const response = await nativeFetch.call(window, API + LIST + '?' + query,
          {credentials: 'include', redirect: 'error', headers, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])});
        const body = await response.json().catch(() => null);
        if (librarySession !== session) { respond({kind: 'noContext'}); return; }
        const kind = errorKind(response.status, body);
        if (kind) { respond({kind}); return; }
        const data = body?.data;
        if (!Array.isArray(data?.avatar_looks)) { respond({kind: 'shape'}); return; }
        for (const entry of data.avatar_looks.slice(0, 20)) {
          const look = entry?.look;
          if (!validId(look?.look_id) || (look.group_id && look.group_id !== group) ||
              (entry.look_type && entry.look_type !== 'photo') || look.is_enabled === false ||
              look.is_valid === false || (look.status && look.status !== 'completed')) continue;
          const label = [look.look_name, look.name].find(value => typeof value === 'string' && value.trim());
          items.set(look.look_id, {id: look.look_id, name: label?.trim().slice(0, 150) || '', image: libraryImage(look.image_url)});
        }
        if (data.avatar_looks.length < 20 || (Number.isInteger(data.total) && page * 20 >= data.total)) break;
      }
      respond({items: [...items.values()]});
    } catch {
      if (!controller.signal.aborted) respond({kind: 'network'});
    } finally {
      if (libraryLoads.get(group) === controller) libraryLoads.delete(group);
    }
  }

  function uploadTarget(raw) {
    try {
      const url = new URL(raw);
      return url.protocol === 'https:' ? url.origin + url.pathname : null;
    } catch {
      return null;
    }
  }

  function endpoint(method, raw) {
    const group = groupHere();
    let url;
    try { url = new URL(raw, location.href); } catch { return null; }
    if (method === 'PUT' && group && watch?.group === group && watch.storageTarget &&
      uploadTarget(url.href) === watch.storageTarget) return {path: STORAGE, started: performance.now()};
    if (url.origin !== API) return null;
    const path = url.pathname;
    if ((method === 'GET' && /^\/v[12]\/[a-z._/-]*avatar[a-z._/-]*$/.test(path)) ||
      (method === 'POST' && group && watch?.group === group && [UPLOAD, REGISTER, CREATE].includes(path))) {
      return {path, url, space: '', surface: '', started: performance.now()};
    }
    return null;
  }

  function validHeader(value) {
    return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : '';
  }

  function trace(active, event, meta, status, body, issue, extra = {}) {
    result({
      type: 'trace', token: active.token, row: active.row, event, httpStatus: status,
      apiCode: Number.isInteger(body?.code) ? body.code : undefined,
      elapsedMs: Math.round(performance.now() - meta.started), issue, ...extra,
    });
  }

  function observe(meta, request, status, body, atStart) {
    if (meta.path === STORAGE) {
      if (atStart && watch === atStart && atStart.group === groupHere()) {
        const issue = status >= 400 && status < 500 ? 'rejected' : status < 200 || status >= 300 ? 'network' : null;
        trace(atStart, STORAGE, meta, status, null, issue);
      }
      return;
    }
    const kind = errorKind(status, body);
    const data = body?.data;
    if (![UPLOAD, REGISTER, CREATE].includes(meta.path)) {
      if (!kind) {
        if (meta.path === LIST || meta.path === '/v2/avatar_group') remember(meta, data);
        rememberLibrary(meta, data);
      }
      return;
    }
    if (!atStart || watch !== atStart || atStart.group !== groupHere() || !request) return;
    const {token, row} = atStart;
    if (meta.path === UPLOAD) {
      if (request.purpose !== 'photo_avatar.photo') return;
      if (!kind && validId(data?.upload_id)) {
        atStart.upload = data.upload_id;
        atStart.storageTarget = uploadTarget(data.upload_url);
      }
      trace(atStart, 'upload_init', meta, status, body, kind);
    } else if (meta.path === REGISTER) {
      if (!atStart.upload || !Array.isArray(request.upload_ids) || !request.upload_ids.includes(atStart.upload)) return;
      if (!kind && Array.isArray(data?.temporary_user_photar_ids)) atStart.temporary = data.temporary_user_photar_ids.filter(validId);
      const moderation = data?.moderation_states?.[0];
      trace(atStart, 'photo_register', meta, status, body, kind, {
        moderation: ['checking', 'approved', 'rejected', 'blocked'].includes(moderation) ? moderation : undefined,
      });
    } else if (meta.path === CREATE) {
      if (!matchesCreate(request, atStart)) return;
      const look = data?.look_id;
      trace(atStart, 'look_create', meta, status, body, kind, {state: knownStatus(data?.status)});
      result({
        type: 'create', token, row, kind,
        look: !kind && validId(look) ? look : null,
        status: knownStatus(data?.status),
      });
      return;
    }
    if (kind) result({type: 'uploadError', token, row, kind});
  }

  function matchesCreate(request, active) {
    return request?.group_id === active.group && request.file_name === active.filename &&
      (!active.temporary?.length || active.temporary.includes(request.temporary_user_photar_id));
  }

  function reportCreateStart(meta, sent, active) {
    if (meta.path === CREATE && active && active === watch && matchesCreate(sent, active)) {
      result({type: 'createStarted', token: active.token, row: active.row});
    }
  }

  function requestBody(input, init) {
    if (typeof init?.body === 'string') return Promise.resolve(parse(init.body));
    if (!(input instanceof Request)) return Promise.resolve(null);
    return input.clone().text().then(parse, () => null);
  }

  window.fetch = function(input, init) {
    const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const meta = endpoint(method, input instanceof Request ? input.url : input);
    const atStart = watch;
    let request;
    if (meta) {
      if (method === 'GET') {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        meta.space = validHeader(headers.get('x-space-id'));
        meta.surface = validHeader(headers.get('x-client-surface'));
      } else if (meta.path !== STORAGE) {
        try { request = requestBody(input, init); } catch { /* let the page handle the request */ }
      }
    }
    const promise = Reflect.apply(nativeFetch, this, arguments);
    if (meta) {
      Promise.resolve(request).then(sent => reportCreateStart(meta, sent, atStart)).catch(() => {});
      promise.then(response => {
        if (response.redirected) return;
        if (meta.path === STORAGE) {
          observe(meta, null, response.status, null, atStart);
          return;
        }
        return Promise.all([request, response.clone().json().catch(() => null)])
          .then(([sent, body]) => observe(meta, sent, response.status, body, atStart));
      }, () => Promise.resolve(request).then(sent => observe(meta, sent, 0, null, atStart))).catch(() => {});
    }
    return promise;
  };

  XMLHttpRequest.prototype.open = function(method, url) {
    const meta = endpoint(String(method).toUpperCase(), url);
    xhrData.delete(this);
    const output = Reflect.apply(xhrOpen, this, arguments);
    if (meta) xhrData.set(this, meta);
    return output;
  };

  XMLHttpRequest.prototype.setRequestHeader = function(name, value) {
    const meta = xhrData.get(this);
    if (meta) {
      if (String(name).toLowerCase() === 'x-space-id') meta.space = validHeader(value);
      if (String(name).toLowerCase() === 'x-client-surface') meta.surface = validHeader(value);
    }
    return Reflect.apply(xhrHeader, this, arguments);
  };

  XMLHttpRequest.prototype.send = function(raw) {
    const meta = xhrData.get(this);
    const atStart = watch;
    if (meta) {
      meta.started = performance.now();
      const sent = meta.path === STORAGE ? null : parse(raw);
      reportCreateStart(meta, sent, atStart);
      this.addEventListener('loadend', () => {
        if (meta.url && this.responseURL && this.responseURL !== meta.url.href) return;
        if (meta.path === STORAGE) {
          if (!this.responseURL || uploadTarget(this.responseURL) === atStart?.storageTarget) {
            observe(meta, null, this.status, null, atStart);
          }
          return;
        }
        let body = null;
        if (this.responseType === 'json') body = this.response;
        if (!this.responseType || this.responseType === 'text') body = parse(this.responseText);
        observe(meta, sent, this.status, body, atStart);
      }, {once: true});
    }
    return Reflect.apply(xhrSend, this, arguments);
  };

  async function readLooks({token, requestId, group, items}) {
    if (group !== groupHere() || !validId(group) || !validId(token) || !validId(requestId) || !Array.isArray(items) ||
      !items.length || items.length > 3 || items.some(item => !validId(item?.row) || (item.look && !validId(item.look)))) return;
    items = items.map(({row, look}) => ({row, ...(look ? {look} : {})}));
    const begun = performance.now();
    let httpStatus;
    let apiCode;
    const report = outcomes => result({
      type: 'lookups', token, requestId, outcomes, httpStatus, apiCode,
      elapsedMs: Math.round(performance.now() - begun),
    });
    const reportError = kind => report(items.map(item => ({...item, kind})));
    if (!context || context.group !== group) {
      reportError('noContext');
      return;
    }
    if (reading) {
      reportError('network');
      return;
    }
    reading = true;
    const headers = {};
    if (context.space) headers['x-space-id'] = context.space;
    if (context.surface) headers['x-client-surface'] = context.surface;
    const pending = new Map(items.map(item => [item.row, item]));
    const outcomes = [];
    const signal = AbortSignal.timeout(12000);
    try {
      for (let page = 1; page <= 25 && group === groupHere(); page++) {
        const query = new URLSearchParams({group_id: group, type: 'all', page, limit: 20});
        const response = await nativeFetch.call(window, API + LIST + '?' + query, {
          credentials: 'include', redirect: 'error', cache: 'no-store',
          headers, signal,
        });
        const body = await response.json().catch(() => null);
        httpStatus = response.status;
        apiCode = Number.isInteger(body?.code) ? body.code : undefined;
        const kind = errorKind(response.status, body);
        if (kind) {
          reportError(kind);
          return;
        }
        const data = body?.data;
        if (!Array.isArray(data?.avatar_looks)) {
          reportError('shape');
          return;
        }
        for (const [row, item] of pending) {
          if (item.look) {
            const look = data.avatar_looks.find(entry => entry?.look?.look_id === item.look)?.look;
            if (!look) continue;
            outcomes.push({...item, status: knownStatus(look.status)});
          } else {
            const kind = !Number.isInteger(data.total) || data.total < 0 ? 'shape' : data.total >= 500 ? 'limit' : null;
            outcomes.push({...item, kind});
          }
          pending.delete(row);
        }
        if (!pending.size || !Number.isInteger(data.total) || data.total <= page * 20 || !data.avatar_looks.length) break;
      }
      report([...outcomes, ...pending.values()]);
    } catch {
      reportError('network');
    } finally {
      reading = false;
    }
  }

  document.addEventListener(BUS + ':command', event => {
    if (typeof event.detail !== 'string' || event.detail.length > 4096) return;
    const command = parse(event.detail);
    if (command?.type === 'library-groups' && validId(command.requestId)) {
      result({type: 'library-groups', requestId: command.requestId, groups: [...directoryRoles().values()].slice(0, 500)});
      return;
    }
    if (command?.type === 'library-looks' && validId(command.requestId)) {
      void loadLibrary(command);
      return;
    }
    if (command?.type === 'library-cancel' && validId(command.group)) {
      libraryLoads.get(command.group)?.abort();
      libraryLoads.delete(command.group);
      return;
    }
    if (!command || command.group !== groupHere()) return;
    if (command.type === 'watch' && validId(command.token) && validId(command.row) && typeof command.filename === 'string' &&
        command.filename.length <= 1024 && /\.(jpe?g|png)$/i.test(command.filename)) {
      const {token, row, group, filename} = command;
      watch = {token, row, group, filename};
    }
    if (command.type === 'unwatch' && watch?.token === command.token && watch.row === command.row) watch = undefined;
    if (command.type === 'read') void readLooks(command);
  });
})();
