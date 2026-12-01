importScripts('vault.js', 'diagnostics.js', 'network-model.js', 'network-recorder.js');

const incognito = chrome.extension?.inIncognitoContext === true;
const ALARM = incognito ? 'heygen-queue-incognito' : 'heygen-queue';
const JOB = incognito ? 'jobIncognito' : 'job';
const HEYGEN = 'https://app.heygen.com';
const GROUP = /^\/avatar\/my-avatars\/[\w-]{1,128}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
let timer;
let ticking = false;
let expedited = false;
let changes = Promise.resolve();
let sampledWindow;
let diagnosticTab;

async function getJob() {
  return (await chrome.storage.session.get(JOB))[JOB];
}

function changeJob(action) {
  const next = changes.then(async () => {
    const job = await getJob();
    return action(job);
  });
  changes = next.catch(() => {});
  return next;
}

async function removeJob(job, outcome) {
  clearTimeout(timer);
  await chrome.storage.session.remove(JOB);
  await chrome.alarms.clear(ALARM);
  await diagnostics.end(job, outcome).catch(() => {});
}

function wake(delay = 1300) {
  clearTimeout(timer);
  timer = setTimeout(() => void pulse().catch(() => {}), delay);
}

function nudge() {
  if (ticking) expedited = true;
  else wake(0);
}

async function pulse() {
  if (ticking) return;
  ticking = true;
  try {
    const job = await getJob();
    if (!job) return;
    let tab;
    try {
      tab = await chrome.tabs.get(job.tabId);
    } catch {
      await changeJob(current => current?.token === job.token && removeJob(current, 'tab_unavailable'));
      return;
    }
    if (tab.discarded || (tab.url && new URL(tab.url).origin !== 'https://app.heygen.com')) {
      await changeJob(current => current?.token === job.token &&
        removeJob(current, tab.discarded ? 'tab_unavailable' : 'page_changed'));
      return;
    }
    const window = await chrome.windows.get(tab.windowId);
    let timeout;
    try {
      const minimized = window.state === 'minimized';
      const result = await Promise.race([
        chrome.tabs.sendMessage(job.tabId, {type: 'pulse', job, minimized}, {frameId: 0}),
        new Promise(resolve => { timeout = setTimeout(resolve, 7000); }),
      ]);
      if (sampledWindow?.token !== job.token || sampledWindow.minimized !== minimized || result?.diagnostics?.length) {
        await diagnostics.update(job, minimized, result?.diagnostics).then(() => {
          sampledWindow = {token: job.token, minimized};
        }, () => {});
      }
      if (result?.stop) {
        await changeJob(async current => {
          if (current?.token !== job.token) return;
          await removeJob(current, result.outcome || (current.paused ? 'paused' : 'stopped'));
          await chrome.tabs.sendMessage(job.tabId, {type: 'idle'}, {frameId: 0}).catch(() => {});
        });
      }
      if (result?.rush) expedited = true;
    } catch {
      // Reloads can temporarily disconnect the tab. Its stored phase is recovered on reconnect.
    } finally {
      clearTimeout(timeout);
    }
  } finally {
    const hasJob = Boolean(await getJob().catch(() => false));
    const delay = expedited ? 0 : undefined;
    expedited = false;
    ticking = false;
    if (hasJob) wake(delay);
  }
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM) void pulse().catch(() => {});
});

chrome.tabs.onRemoved.addListener(tabId => {
  void changeJob(job => job?.tabId === tabId && removeJob(job, 'tab_closed')).catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'}).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  void changeJob(job => diagnostics.recover(job)).catch(() => {});
});

chrome.downloads.onChanged.addListener(delta => {
  if (!delta.state) return;
  void diagnostics.changed(delta.id).then(ownDownload => {
    if (ownDownload && diagnosticTab) return chrome.tabs.sendMessage(diagnosticTab, {type: 'diagnostic-status'});
  }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !Number.isInteger(sender.tab?.id) ||
      Boolean(sender.tab.incognito) !== incognito ||
      (sender.origin && sender.origin !== HEYGEN) || (sender.documentLifecycle && sender.documentLifecycle !== 'active')) return;
  let url;
  try { url = new URL(sender.url); } catch { return; }
  if (url.origin !== HEYGEN) return;
  const group = url.pathname.replace(/\/$/, '');
  if (!GROUP.test(group)) return;
  if (!['state', 'claim', 'pause', 'nudge', 'clear-local'].includes(message?.type)) return;

  changeJob(async job => {
    const here = job?.tabId === sender.tab.id && job.group === group;
    if (message.type === 'state') return {
      job: here ? job : null, elsewhere: Boolean(job && !here),
      sameGroupBusy: job?.group === group,
      diagnostic: await diagnostics.status().catch(() => null),
    };
    if (message.type === 'nudge') {
      if (here && job.token === message.token) nudge();
      return {};
    }
    if (message.type === 'pause') {
      if (here) {
        job.paused = true;
        await chrome.storage.session.set({[JOB]: job});
        nudge();
      }
      return {job: here ? job : null};
    }
    if (message.group !== group) return {error: '形象已切换，请回到照片所属的形象。'};
    if (message.type === 'clear-local') {
      if (job?.group === group) return {error: '此形象的队列仍在运行，请暂停并等当前操作结束。'};
      return await chrome.tabs.sendMessage(sender.tab.id, {type: 'clear-local', group}, {frameId: 0}) ||
        {error: '无法清空本地记录，请刷新当前形象页后重试。'};
    }
    if (job) return {error: here ? '当前照片仍在处理。' : '另一个标签页的队列仍在运行。'};
    if (!['auto', 'all', 'one', 'retry', 'check'].includes(message.mode)) return {error: '无法识别队列操作。'};
    if (message.mode === 'auto' && (typeof message.batch !== 'string' || !UUID.test(message.batch))) {
      return {error: '没有找到本次新加入的照片。'};
    }
    const specific = message.mode === 'retry' || message.mode === 'check';
    if (specific && (typeof message.rowId !== 'string' || !UUID.test(message.rowId))) return {error: '请选择照片。'};
    if (message.mode === 'retry' && message.duplicateConfirmed !== true) return {error: '请先确认重传可能重复。'};
    job = {
      tabId: sender.tab.id,
      group,
      mode: message.mode,
      rowId: specific ? message.rowId : undefined,
      batch: message.mode === 'auto' ? message.batch : undefined,
      duplicateConfirmed: message.duplicateConfirmed === true,
      token: crypto.randomUUID(),
    };
    await chrome.storage.session.set({[JOB]: job});
    try {
      await chrome.alarms.create(ALARM, {periodInMinutes: 0.5});
    } catch (error) {
      await removeJob(job, 'page_error');
      throw error;
    }
    diagnosticTab = job.tabId;
    await diagnostics.begin(job).catch(() => {});
    wake(0);
    return {job};
  }).then(reply, () => reply({error: 'Chrome 后台暂时不可用。'}));
  return true;
});

chrome.action.onClicked.addListener(async tab => {
  const sent = tab.id && tab.url?.startsWith('https://app.heygen.com/') &&
    await chrome.tabs.sendMessage(tab.id, {type: 'toggle'}).then(() => true, () => false);
  if (tab.id) await chrome.action.setBadgeText({tabId: tab.id, text: sent ? '' : '刷新'});
});

const DRAFT_MENU = 'sol-draft-fill';
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: DRAFT_MENU, title: '角色造型与台词', contexts: ['action'],
    documentUrlPatterns: ['https://app.heygen.com/*'],
  }, () => { void chrome.runtime.lastError; });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === DRAFT_MENU && Number.isInteger(tab?.id)) {
    void chrome.tabs.sendMessage(tab.id, {type: 'draft-toggle'}, {frameId: 0}).catch(() => {});
  }
});
