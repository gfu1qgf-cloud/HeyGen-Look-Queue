(() => {
  const MENU = 'sol-network-recorder';
  const incognito = chrome.extension?.inIncognitoContext === true;
  const storage = incognito ? chrome.storage.session : chrome.storage.local;
  const RECORD = incognito ? 'solNetworkRecordingIncognito' : 'solNetworkRecording';
  const RUN = incognito ? 'solNetworkActiveIncognito' : 'solNetworkActive';
  const targetKey = view => (incognito ? 'solNetworkTargetIncognito:' : 'solNetworkTarget:') + view;
  const viewerKey = id => (incognito ? 'solNetworkWindowIncognito:' : 'solNetworkWindow:') + id;
  const PAGE = chrome.runtime.getURL('network.html');
  const URLS = {urls: ['http://*/*', 'https://*/*']};
  const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  let operations = Promise.resolve();
  let writeTimer;
  let loaded = false;
  let record;
  let capture;
  let redact;
  let rows = new Map();

  function serial(action) {
    const next = operations.then(action);
    operations = next.catch(() => {});
    return next;
  }

  async function load() {
    if (loaded) return;
    const [local, session] = await Promise.all([storage.get(RECORD), chrome.storage.session.get(RUN)]);
    record = local[RECORD] ?? null;
    capture = session[RUN] ?? null;
    rows = new Map(record?.rows.map(row => [row.number, row]));
    loaded = true;
    if (!record?.active) return;
    if (!capture || capture.id !== record.id) {
      capture = null;
      await stop('browser_restarted');
      return;
    }
    redact = networkModel.anonymizer(capture.redactionKey);
  }

  async function persist() {
    clearTimeout(writeTimer);
    writeTimer = undefined;
    if (record) await storage.set({[RECORD]: record});
  }

  function scheduleWrite() {
    if (writeTimer !== undefined) return;
    writeTimer = setTimeout(() => void serial(persist).catch(() => {}), 250);
  }

  async function exportHar() {
    if (!record?.rows.length) return;
    const filename = 'HeyGen-Diagnostics/network-' + new Date(record.started).toISOString().replace(/[:.]/g, '-') +
      '-' + record.id.slice(0, 8) + '.har';
    try {
      const har = JSON.stringify(networkModel.toHar(record));
      await chrome.downloads.download({
        url: 'data:application/json;charset=utf-8,' + encodeURIComponent(har),
        filename, saveAs: false, conflictAction: 'uniquify',
      });
      record.exportState = 'requested';
    } catch {
      record.exportState = 'failed';
    }
    await persist();
  }

  async function stop(outcome) {
    if (!record?.active) return;
    record.active = false;
    record.outcome = outcome;
    record.revision++;
    for (const number of Object.values(record.pending)) {
      const row = rows.get(number);
      if (row?.state === 'pending') row.state = 'incomplete';
    }
    record.pending = {};
    capture = null;
    redact = null;
    await chrome.storage.session.remove(RUN);
    await persist();
    await exportHar();
  }

  async function openTarget(tab, fallbackUrl) {
    const url = networkModel.parse(tab?.url || fallbackUrl);
    if (!Number.isInteger(tab?.id) || !url) return;
    const view = crypto.randomUUID();
    const key = targetKey(view);
    const panel = await chrome.tabs.create({url: PAGE + '#' + view, windowId: tab.windowId});
    if (!Number.isInteger(panel.id)) return;
    await chrome.storage.session.set({
      [key]: {tabId: tab.id, origin: url.origin, viewerId: panel.id},
      [viewerKey(panel.id)]: key,
    });
  }

  async function targetExists(target) {
    try {
      const tab = await chrome.tabs.get(target.tabId);
      const current = networkModel.parse(tab.pendingUrl || tab.url);
      return !tab.discarded && Boolean(current && current.origin === target.origin);
    } catch {
      return false;
    }
  }

  async function start(target, view, viewerId, crossOrigin) {
    if (record?.active) return {error: '另一份录制仍在进行，请先停止。'};
    if (!Number.isInteger(viewerId) || !(await targetExists(target))) return {error: '目标标签页已关闭或切换网站。'};
    if (!(await chrome.permissions.contains({origins: networkModel.permissions(target.origin, crossOrigin)}))) {
      return {error: 'Chrome 尚未授予录制范围内的网站权限。'};
    }
    const id = crypto.randomUUID();
    capture = {id, origin: target.origin, tabId: target.tabId, viewerId, redactionKey: crypto.randomUUID() + crypto.randomUUID()};
    record = {
      id, view, version: chrome.runtime.getManifest().version, crossOrigin,
      started: Date.now(), active: true, next: 1, omitted: 0, revision: 0, pending: {}, rows: [],
    };
    rows = new Map();
    redact = networkModel.anonymizer(capture.redactionKey);
    await chrome.storage.session.set({[RUN]: capture});
    await persist();
    return {};
  }

  async function state(target, view) {
    const own = record?.view === view;
    return {
      origin: target.origin,
      available: own && record.active ? true : await targetExists(target),
      elsewhere: Boolean(record?.active && !own),
      capture: own ? {
        active: record.active, started: record.started, crossOrigin: record.crossOrigin, outcome: record.outcome,
        id: record.id, omitted: record.omitted, revision: record.revision, rows: record.rows, exportState: record.exportState,
      } : null,
    };
  }

  function observe(info, stage) {
    if (info.tabId < 0 || (loaded && (!record?.active || info.tabId !== capture?.tabId))) return;
    void serial(async () => {
      await load();
      if (!record?.active || info.tabId !== capture?.tabId || info.timeStamp < record.started) return;
      const destination = networkModel.parse(info.url);
      if (!destination) return;
      if (stage === 'begin' && info.type === 'main_frame' && destination.origin !== capture.origin) {
        await stop('site_changed');
        return;
      }
      if (!record.crossOrigin && !networkModel.sameScope(capture.origin, destination)) return;
      const request = String(info.requestId);
      if (stage === 'begin') {
        if (record.rows.length >= networkModel.MAX_ROWS) {
          record.omitted++;
          record.revision++;
          scheduleWrite();
          return;
        }
        const row = await networkModel.openRow(info, record.started, record.next++, redact);
        if (!row) return;
        record.rows.push(row);
        rows.set(row.number, row);
        record.pending[request] = row.number;
      } else {
        const row = rows.get(record.pending[request]);
        if (row) {
          networkModel.finishRow(row, info, stage, record.started);
          delete record.pending[request];
        }
        if (stage === 'redirect' && info.type === 'main_frame' &&
            networkModel.parse(info.redirectUrl)?.origin !== capture.origin) {
          await stop('site_changed');
          return;
        }
        if (!row) return;
      }
      record.revision++;
      scheduleWrite();
    }).catch(() => {});
  }

  chrome.webRequest.onBeforeRequest.addListener(info => observe(info, 'begin'), URLS);
  chrome.webRequest.onBeforeRedirect.addListener(info => observe(info, 'redirect'), URLS);
  chrome.webRequest.onCompleted.addListener(info => observe(info, 'complete'), URLS);
  chrome.webRequest.onErrorOccurred.addListener(info => observe(info, 'error'), URLS);

  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.create({id: MENU, title: '网络记录（当前标签页）', contexts: ['action']}, () => {
      void chrome.runtime.lastError;
    });
  });

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === MENU) void serial(() => openTarget(tab, info.pageUrl)).catch(() => {});
  });

  chrome.tabs.onRemoved.addListener(tabId => {
    void serial(async () => {
      await load();
      if (capture && [capture.tabId, capture.viewerId].includes(tabId)) {
        await stop(capture.tabId === tabId ? 'tab_closed' : 'panel_closed');
      }
      const key = viewerKey(tabId);
      const session = await chrome.storage.session.get(key);
      if (session[key]) await chrome.storage.session.remove([key, session[key]]);
    }).catch(() => {});
  });

  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (!change.url && change.status !== 'loading' && !change.discarded) return;
    if (loaded && (!record?.active || tabId !== capture?.tabId)) return;
    void serial(async () => {
      await load();
      if (!record?.active || tabId !== capture?.tabId) return;
      const destination = networkModel.parse(change.url || tab.pendingUrl || tab.url);
      if (!destination || destination.origin !== capture.origin || change.discarded) {
        await stop(change.discarded ? 'tab_discarded' : 'site_changed');
      }
    }).catch(() => {});
  });

  chrome.permissions.onRemoved.addListener(() => {
    void serial(async () => {
      await load();
      if (record?.active && !(await chrome.permissions.contains({
        origins: networkModel.permissions(capture.origin, record.crossOrigin),
      }))) await stop('permission_removed');
    }).catch(() => {});
  });

  chrome.runtime.onStartup.addListener(() => {
    void serial(load).catch(() => {});
  });

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    const view = message?.view;
    if (message?.tool !== 'network' || typeof view !== 'string' || !UUID.test(view) ||
        sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.url !== PAGE + '#' + view ||
        Boolean(sender.tab?.incognito) !== incognito ||
        !Number.isInteger(sender.tab?.id) || !['state', 'start', 'stop', 'export', 'clear'].includes(message.action)) return;
    serial(async () => {
      await load();
      const key = targetKey(view);
      const target = (await chrome.storage.session.get(key))[key];
      const viewer = viewerKey(sender.tab.id);
      if (!target || (target.viewerId !== sender.tab.id &&
          (target.viewerId !== undefined || (await chrome.storage.session.get(viewer))[viewer] !== key))) {
        return {error: '录制页面已失效，请在目标网页重新打开网络记录。'};
      }
      if (message.action === 'state') return state(target, view);
      if (message.action === 'start') return start(target, view, sender.tab?.id, message.crossOrigin === true);
      if (record?.view !== view) return {error: '没有可操作的录制。'};
      if (message.action === 'stop') await stop('stopped');
      if (message.action === 'export' && !record.active) await exportHar();
      if (message.action === 'clear') {
        record.rows = [];
        record.pending = {};
        record.omitted = 0;
        record.revision++;
        record.exportState = undefined;
        rows = new Map();
        await persist();
      }
      return {};
    }).then(reply, () => reply({error: '网络记录暂时不可用。'}));
    return true;
  });
})();
