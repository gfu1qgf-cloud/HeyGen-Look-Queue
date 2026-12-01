const networkModel = (() => {
  const MAX_ROWS = 2400;
  const PUBLIC_HOSTS = new Set(['app.heygen.com', 'api.heygen.com', 'api2.heygen.com',
    'www.heygen.com', 'heygen.com', 'upload.heygen.com', 'help.heygen.com']);
  const ROUTE_WORDS = new Set((
    'api app assets avatar avatar_group avatars avtr auth batch cache callback create delete download edit exports file files fonts ' +
    'generate get group groups health history home image images info items list load look looks media metadata model models ' +
    'my new pacific photo photar photos preview profile projects public register render request resource results search session ' +
    'settings slot slot_info state status static submit temp token update upload uploaded uploads user validate video videos ' +
    'voice voices workspace workspaces'
  ).split(' '));
  const QUERY_KEYS = new Set(['id', 'group_id', 'look_id', 'page', 'limit', 'type', 'cursor', 'offset',
    'sort', 'order', 'status', 'locale', 'lang', 'format', 'version']);
  const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE']);
  const TYPES = new Set(['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
    'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other']);
  const encoder = new TextEncoder();

  function parse(value) {
    try {
      const url = new URL(value);
      return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url : null;
    } catch {
      return null;
    }
  }

  const isHeyGen = url => url.protocol === 'https:' &&
    (url.hostname === 'heygen.com' || url.hostname.endsWith('.heygen.com'));

  function permissions(origin, crossOrigin) {
    const url = parse(origin);
    if (!url) return [];
    if (crossOrigin) return ['https://*/*', 'http://*/*'];
    return [isHeyGen(url) ? 'https://*.heygen.com/*' : url.protocol + '//' + url.hostname + '/*'];
  }

  function sameScope(origin, destination) {
    const source = parse(origin);
    return Boolean(source && (destination.origin === source.origin || (isHeyGen(source) && isHeyGen(destination))));
  }

  function safeSegment(value) {
    return /^v\d{1,2}$/.test(value) ||
      (value.length <= 42 && /^[a-z][a-z_.-]*$/.test(value) &&
        (ROUTE_WORDS.has(value) || value.split(/[.-]/).every(word => ROUTE_WORDS.has(word))));
  }

  function anonymizer(key) {
    const signing = crypto.subtle.importKey('raw', encoder.encode(key), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    const aliases = new Map();
    function alias(value) {
      if (aliases.has(value)) return aliases.get(value);
      const digest = signing.then(secret => crypto.subtle.sign('HMAC', secret, encoder.encode(value)))
        .then(bytes => Array.from(new Uint8Array(bytes).slice(0, 6), octet => octet.toString(16).padStart(2, '0')).join(''));
      if (aliases.size > 1000) aliases.clear();
      aliases.set(value, digest);
      return digest;
    }
    return async url => {
      const publicService = url.protocol === 'https:' && !url.port && PUBLIC_HOSTS.has(url.hostname);
      const host = publicService ? url.hostname : 'host-' + await alias('host:' + url.host) + '.invalid';
      const rawSegments = url.pathname.split('/').slice(0, 19);
      const parts = await Promise.all(rawSegments.map(async part => {
        if (!part || (publicService && safeSegment(part))) return part;
        return 'part-' + await alias('path:' + part.slice(0, 2048));
      }));
      if (url.pathname.split('/').length > 19) parts.push('more');
      const query = [...new Set([...url.searchParams.keys()].slice(0, 40).map(name =>
        QUERY_KEYS.has(name) ? name : 'redacted'))].sort();
      return {host, path: parts.join('/') || '/', scheme: url.protocol, query};
    };
  }

  async function openRow(info, started, index, redact) {
    const url = parse(info.url);
    if (!url) return null;
    return {
      number: index, ...(await redact(url)),
      method: METHODS.has(info.method) ? info.method : 'OTHER',
      type: TYPES.has(info.type) ? info.type : 'other',
      atMs: Math.max(0, Math.round(info.timeStamp - started)),
      ms: null, status: null, state: 'pending',
    };
  }

  function finishRow(row, info, state, started) {
    row.ms = Math.max(0, Math.round(info.timeStamp - started - row.atMs));
    row.status = Number.isInteger(info.statusCode) && info.statusCode >= 100 && info.statusCode <= 599 ? info.statusCode : null;
    row.state = state;
    if (info.fromCache === true) row.cache = true;
    if (state === 'error') row.error = /^net::ERR_[A-Z0-9_]{1,55}$/.test(info.error) ? info.error : 'network_error';
  }

  function toHar(record) {
    const harTypes = {xmlhttprequest: 'xhr', main_frame: 'document', sub_frame: 'document'};
    return {
      log: {
        version: '1.2',
        creator: {name: 'SOL 网络记录', version: record.version},
        entries: record.rows.map(row => {
          const duration = row.ms ?? 0;
          const query = row.query.map(name => ({name, value: '[redacted]'}));
          const suffix = query.length ? '?' + new URLSearchParams(query.map(item => [item.name, item.value])) : '';
          return {
            startedDateTime: new Date(record.started + row.atMs).toISOString(),
            time: duration,
            request: {
              method: row.method, url: row.scheme + '//' + row.host + row.path + suffix, httpVersion: '',
              headers: [], queryString: query, cookies: [], headersSize: -1, bodySize: -1,
            },
            response: {
              status: row.status ?? 0, statusText: '', httpVersion: '', headers: [], cookies: [],
              content: {size: -1, mimeType: ''}, redirectURL: '', headersSize: -1, bodySize: -1,
            },
            cache: {},
            timings: {send: 0, wait: duration, receive: 0},
            _resourceType: harTypes[row.type] || row.type,
            _solState: row.state,
            ...(row.cache ? {_fromCache: true} : {}),
            ...(row.error ? {_solError: row.error} : {}),
          };
        }),
        _sol: {
          omitted: record.omitted, scope: record.crossOrigin ? 'cross-origin' : 'site',
          outcome: record.outcome, durationOnly: true, bodiesAndHeaders: 'omitted',
        },
      },
    };
  }

  return {MAX_ROWS, parse, permissions, sameScope, anonymizer, openRow, finishRow, toHar};
})();
