const diagnostics = (() => {
  const incognito = chrome.extension?.inIncognitoContext === true;
  const scope = incognito ? chrome.storage.session : chrome.storage.local;
  const ACTIVE = incognito ? 'heygenDiagnosticActiveIncognito' : 'heygenDiagnosticActive';
  const LATEST = incognito ? 'heygenDiagnosticLatestIncognito' : 'heygenDiagnosticLatest';
  const MAX_EVENTS = 1800;
  const HTTP = {
    upload_init: ['POST', '/v2/uploads'],
    image_put: ['PUT', '/<temporary-upload>'],
    photo_register: ['POST', '/v1/avatar_group/photo/temp.register'],
    look_create: ['POST', '/v1/pacific/photar.upload'],
    preflight: ['GET', '/v2/avatar_group/look.list'],
    look_query: ['GET', '/v2/avatar_group/look.list'],
  };
  const PHASES = ['preflight', 'choose', 'file', 'preview', 'face', 'submit', 'check'];
  const PHOTO_STATES = ['pending', 'working', 'committing', 'ok', 'failed', 'unknown'];
  const LOOK_STATES = ['pending', 'processing', 'completed', 'failed', 'rejected', 'cancelled', 'canceled'];
  const ISSUES = ['access', 'payment', 'limit', 'network', 'noContext', 'shape', 'rejected', 'warning',
    'no_look_id', 'duplicate_look_id', 'processing_failed', 'processing_timeout', 'submit_timeout',
    'dialog_timeout', 'paused', 'interrupted', 'invalid_photo'];
  const RESULTS = ['finished', 'paused', 'stopped', 'account_stop', 'previous_pending', 'page_changed',
    'tab_closed', 'tab_unavailable', 'page_error', 'browser_restarted'];
  const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  let operations = Promise.resolve();

  function run(action) {
    const next = operations.then(action);
    operations = next.catch(() => {});
    return next;
  }

  async function get(key) {
    return (await scope.get(key))[key];
  }

  function append(record, event, observedAt = Date.now()) {
    record.events.push({atMs: Math.max(0, observedAt - record.started), ...event});
    if (record.events.length > MAX_EVENTS) {
      record.events.shift();
      record.omitted++;
    }
  }

  const safeInteger = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;

  function addPacket(record, packet, minimized) {
    if (!packet || typeof packet.row !== 'string' || !UUID.test(packet.row)) return false;
    const event = packet.event;
    if (typeof event !== 'string') return false;
    const request = Object.hasOwn(HTTP, event) ? HTTP[event] : null;
    if (!request && !['phase', 'photo_result'].includes(event)) return false;
    let photo = record.photos[packet.row];
    if (!photo) {
      if (record.nextPhoto > 600) return false;
      photo = record.photos[packet.row] = {photo: 'photo-' + record.nextPhoto++, status: 'working'};
    }
    const info = {event, photo: photo.photo};
    if (packet.hasLook === true && ['phase', 'look_query', 'photo_result'].includes(event)) {
      photo.look = 'look-' + photo.photo.slice(6);
    }
    if (photo.look) info.look = photo.look;
    if (request) {
      [info.method, info.path] = request;
      if (safeInteger(packet.httpStatus, 599)) info.httpStatus = packet.httpStatus;
      if (safeInteger(packet.apiCode, 999999)) info.apiCode = packet.apiCode;
      if (safeInteger(packet.elapsedMs, 600000)) info.elapsedMs = packet.elapsedMs;
      if (LOOK_STATES.includes(packet.state)) info.state = packet.state;
      if (event === 'photo_register' && ['checking', 'approved', 'rejected', 'blocked'].includes(packet.moderation)) {
        info.moderation = packet.moderation;
      }
    }
    if (event === 'phase' && PHASES.includes(packet.phase)) {
      info.phase = packet.phase;
      photo.status = packet.phase === 'check' ? 'committing' : 'working';
    }
    if (event === 'photo_result' && PHOTO_STATES.includes(packet.status)) {
      info.status = photo.status = packet.status;
      info.windowMinimized = minimized;
      photo.resultWindowMinimized = minimized;
    }
    if (ISSUES.includes(packet.issue)) info.issue = packet.issue;
    const observedAt = Number.isInteger(packet.observedAt) && packet.observedAt >= record.started && packet.observedAt <= Date.now() ?
      packet.observedAt : Date.now();
    append(record, info, observedAt);
    return true;
  }

  async function downloadLatest(latest) {
    if (!latest || latest.state === 'complete' || latest.state === 'downloading') return latest;
    try {
      const data = JSON.stringify(latest.report, null, 2);
      latest.downloadId = await chrome.downloads.download({
        url: 'data:application/json;charset=utf-8,' + encodeURIComponent(data),
        filename: latest.filename, saveAs: false, conflictAction: 'uniquify',
      });
      latest.state = 'downloading';
      await scope.set({[LATEST]: latest});
      return refreshDownload(latest);
    } catch {
      latest.state = 'failed';
      await scope.set({[LATEST]: latest});
      return latest;
    }
  }

  async function refreshDownload(latest) {
    if (!latest || latest.state === 'complete' || !Number.isInteger(latest.downloadId)) return latest;
    const [item] = await chrome.downloads.search({id: latest.downloadId});
    const state = item?.state === 'complete' ? 'complete' : item?.state === 'in_progress' ? 'downloading' : 'failed';
    if (state !== latest.state) {
      latest.state = state;
      await scope.set({[LATEST]: latest});
    }
    return latest;
  }

  async function finalize(record, outcome) {
    const began = new Date(record.started).toISOString();
    const safeOutcome = RESULTS.includes(outcome) ? outcome : 'stopped';
    const filename = 'HeyGen-Diagnostics/heygen-' + began.replace(/[:.]/g, '-') + '-' + record.token.slice(0, 8) + '.json';
    const events = record.events.sort((first, second) => first.atMs - second.atMs);
    const latest = {
      filename,
      state: 'pending',
      report: {
        format: 'SOL HeyGen upload diagnostics',
        formatVersion: 1,
        extensionVersion: record.version,
        startedAt: began,
        elapsedMs: outcome === 'browser_restarted' ? events.at(-1)?.atMs ?? 0 : Math.max(0, Date.now() - record.started),
        mode: record.mode,
        outcome: safeOutcome,
        omittedEvents: record.omitted,
        photos: Object.values(record.photos),
        events,
      },
    };
    await scope.set({[LATEST]: latest});
    await scope.remove(ACTIVE);
    await downloadLatest(latest);
  }

  return {
    begin: job => run(async () => {
      const previous = await get(ACTIVE);
      if (previous && previous.token !== job.token) await finalize(previous, 'browser_restarted');
      const mode = ['auto', 'all', 'one', 'retry', 'check'].includes(job.mode) ? job.mode : 'all';
      await scope.set({[ACTIVE]: {
        token: job.token, started: Date.now(), mode, version: chrome.runtime.getManifest().version,
        nextPhoto: 1, photos: {}, events: [], omitted: 0, minimized: null,
      }});
    }),
    update: (job, minimized, packets) => run(async () => {
      const record = await get(ACTIVE);
      if (!record || record.token !== job.token) return;
      let dirty = false;
      if (record.minimized !== minimized) {
        record.minimized = minimized;
        append(record, {event: 'window_sample', windowMinimized: minimized});
        dirty = true;
      }
      if (Array.isArray(packets)) {
        for (const packet of packets.slice(0, 120)) dirty = addPacket(record, packet, minimized) || dirty;
      }
      if (dirty) await scope.set({[ACTIVE]: record});
    }),
    end: (job, outcome) => run(async () => {
      const record = await get(ACTIVE);
      if (record?.token === job.token) await finalize(record, outcome);
    }),
    recover: job => run(async () => {
      const record = await get(ACTIVE);
      if (record && record.token !== job?.token) {
        await finalize(record, 'browser_restarted');
        return;
      }
      const latest = await refreshDownload(await get(LATEST));
      if (latest?.state === 'failed' || latest?.state === 'pending') await downloadLatest(latest);
    }),
    changed: id => run(async () => {
      const latest = await get(LATEST);
      if (latest?.downloadId !== id) return false;
      await refreshDownload(latest);
      return true;
    }),
    status: () => run(async () => {
      const latest = await get(LATEST);
      if (latest) return {filename: latest.filename, state: latest.state};
      return null;
    }),
  };
})();
