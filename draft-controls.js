const draftControls = (() => {
  const SCRIPT = 'textarea,[contenteditable="true"],[contenteditable="plaintext-only"]';
  const EDITOR_NAME = /\bscript\b|台词|脚本|输入文稿|输入讲稿|输入文案/i;
  const EXTENSION = '#sol-heygen-draft-fill,#sol-heygen-look-queue';
  const ATTRIBUTES = ['data-atlas-id', 'data-testid', 'name', 'aria-label', 'placeholder', 'data-placeholder', 'id'];
  const LOOK_PARAMS = ['look_id', 'lookId', 'avatar_id', 'avatarId'];
  const TIMELINE = '[data-atlas-id="studio-timeline"]';
  const SCENE = '[data-scene-item="true"][data-scene-id]';
  const SCENE_PREVIEW = '[data-pacific-component="TimelineScenePreview"]';
  const ADD_SCENE = '[data-atlas-id="studio-timeline-add-scene"]';
  const AVATAR_PANEL = '[data-atlas-id="studio-panel-scene"]';
  const SIDE_LIST = AVATAR_PANEL + ' [data-pacific-component="SimpleLooksPageContent"]';
  const STUDIO_DIALOG = '[role="dialog"][data-state="open"]';
  const ROLE_CARD = '[data-atlas-id="avatar-card"][data-atlas-entity]';
  const PHOTO_CARD = '[data-pacific-component="PrivatePhotoAvatarCard"]';
  const SCENE_AVATAR = '[data-pacific-component="AvatarSelectorButton"] button';
  const SWITCHER = 'button[data-pacific-component="SceneAvatarSwitcherHeader"]';
  const LOOK_BUTTON = 'button[aria-label]';
  const SCENE_SCRIPT = '[data-pacific-component="SegmentComponent"]';
  const SCRIPT_CONTENT = '[data-node-view-content-react]';
  const DRAFT_ID = /^\/create-v4\/([\w-]+)\/?$/;
  const normalize = value => (value || '').replace(/\r\n?/g, '\n').trim();

  function visible(node) {
    return node?.isConnected && node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility === 'visible' && !node.closest('[inert],[aria-hidden="true"],[hidden]');
  }

  function isScript(node) {
    return node?.matches(SCRIPT) && visible(node) && !node.closest(EXTENSION) && !node.disabled && !node.readOnly &&
      node.getAttribute('aria-disabled') !== 'true' && node.getAttribute('aria-readonly') !== 'true';
  }

  const unique = values => values.length === 1 ? values[0] : null;
  const within = (node, selector) => [...(node?.querySelectorAll(selector) || [])];
  const enabled = node => visible(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true';
  const studio = () => location.pathname.match(DRAFT_ID)?.[1];

  function assetIdentity(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password ||
        !/\.(heygen\.ai|heygen\.com)$/.test(url.hostname)) return null;
      const photo = url.pathname.match(/\/(talking_photo|temporary_user_photar)\/([\w-]{1,128}\/[\w.-]{1,160})$/);
      if (!photo) return null;
      return photo[1] === 'talking_photo' ? photo[2] : photo[1] + '/' + photo[2];
    } catch { return null; }
  }

  function imageAsset(image) {
    return assetIdentity(image.getAttribute('src')) || assetIdentity(image.currentSrc);
  }

  function matchesAsset(image, look) {
    const asset = imageAsset(image);
    return Boolean(asset && (asset === look.asset ||
      (!asset.startsWith('temporary_user_photar/') && asset.split('/')[0] === look.id)));
  }

  function scenes() {
    return within(document, SCENE);
  }

  function sceneIds() {
    const timeline = scenes().map(node => node.getAttribute('data-scene-id'));
    const script = [...new Set(within(studioScriptRoot(), SCENE_SCRIPT)
      .map(node => node.querySelector('[data-scene-id]')?.getAttribute('data-scene-id'))
      .filter(Boolean))];
    if (script.length <= timeline.length) return timeline;
    const present = new Set(timeline);
    return script.filter(id => present.has(id)).join('|') === timeline.join('|') ? script : timeline;
  }

  function selectedScene() {
    return unique(scenes().filter(node =>
      node.querySelector(SCENE_PREVIEW + '.tw-outline-current')))
      ?.getAttribute('data-scene-id');
  }

  function sceneMatches(id, look) {
    const image = sceneImage(id);
    return Boolean(image && matchesAsset(image, look));
  }

  function sceneThumbnail(id, look) {
    const image = sceneImage(id);
    return image && matchesAsset(image, look) ? image.getAttribute('src') : null;
  }

  function sceneImage(id) {
    const scene = scenes().find(node => node.getAttribute('data-scene-id') === id);
    return unique(within(scene, 'img').filter(imageAsset));
  }

  function studioLookState(look, id) {
    if (!id || selectedScene() !== id) return 'unknown';
    const canvas = unique(within(document, '#heygen_canvas img').filter(imageAsset));
    if (!canvas) return 'unknown';
    const timeline = sceneImage(id);
    const sidebar = studioPanel(id, 'home', true) &&
      unique(within(avatarHomeSection(), 'img').filter(imageAsset));
    const evidence = [timeline, sidebar].filter(Boolean);
    if (matchesAsset(canvas, look)) return evidence.some(image => matchesAsset(image, look)) ? 'match' : 'unknown';
    if (evidence.some(image => matchesAsset(image, look))) return 'unknown';
    return evidence.some(image => imageAsset(image) === imageAsset(canvas)) ? 'different' : 'unknown';
  }

  function studioMatches(look) {
    return studioLookState(look, selectedScene()) === 'match';
  }

  function locate(selector) {
    try { return selector ? unique([...document.querySelectorAll(selector)]) : null; }
    catch { return null; }
  }

  function locateScript(binding) {
    if (binding) {
      const exact = locate(binding);
      return isScript(exact) ? exact : null;
    }
    return unique([...document.querySelectorAll(SCRIPT)].filter(node => {
      if (!isScript(node)) return false;
      const attrs = ATTRIBUTES.map(key => node.getAttribute(key)?.replace(/[-_]/g, ' '));
      const labels = [...(node.labels || [])].map(label => label.textContent);
      for (const id of (node.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) {
        labels.push(document.getElementById(id)?.textContent);
      }
      return EDITOR_NAME.test([...attrs, ...labels].filter(Boolean).join(' '));
    }));
  }

  function identifyScript(node) {
    const script = node.closest(SCRIPT);
    if (!isScript(script)) return null;
    for (const attribute of ATTRIBUTES) {
      const value = script.getAttribute(attribute);
      if (!value || value.length > 130 || (attribute === 'id' && (value.includes(':') || /^radix-/i.test(value)))) continue;
      const selector = script.localName + '[' + attribute + '="' + CSS.escape(value) + '"]';
      if (locate(selector) === script) return selector;
    }
    return locate(SCRIPT) === script ? SCRIPT : null;
  }

  function matchesLook(look) {
    if (!look || !/^[A-Za-z0-9_-]{1,128}$/.test(look.id)) return false;
    if (studio()) return studioMatches(look);
    const params = new URL(location.href).searchParams;
    const group = params.get('group_id') || params.get('groupId');
    if (group && look.group && group !== look.group) return false;
    const selector = '[data-look-id="' + CSS.escape(look.id) + '"], [data-atlas-entity="' + CSS.escape(look.id) + '"]';
    const selected = '[aria-selected="true"],[aria-checked="true"],[data-selected="true"],[data-state="checked"]';
    if ([...document.querySelectorAll(selector)].some(node => visible(node) && !node.closest(EXTENSION) && node.matches(selected))) return true;
    const visiblePicker = [...document.querySelectorAll('[role="option"][data-look-id],[role="option"][data-atlas-entity]')]
      .some(node => visible(node) && !node.closest(EXTENSION) && node.matches(selected));
    return !visiblePicker && LOOK_PARAMS.map(key => params.get(key)).find(Boolean) === look.id;
  }

  function editorPage() {
    const url = new URL(location.href);
    if (studio()) return url.origin + url.pathname.replace(/\/$/, '');
    for (const key of LOOK_PARAMS) url.searchParams.delete(key);
    return url.href;
  }

  function selectLook(look) {
    if (matchesLook(look)) return true;
    if (!look || !/^[A-Za-z0-9_-]{1,128}$/.test(look.id)) return false;
    const id = CSS.escape(look.id);
    const selector = '[role="option"][data-look-id="' + id + '"],[role="option"][data-atlas-entity="' + id + '"]';
    const option = unique([...document.querySelectorAll(selector)].filter(node => visible(node) &&
      !node.closest(EXTENSION) && node.getAttribute('aria-disabled') !== 'true'));
    if (!option) return false;
    option.click();
    return true;
  }

  function scriptText(node) {
    return normalize(node.matches('textarea') ? node.value : node.innerText);
  }

  function writeScript(node, text) {
    const expected = normalize(text);
    if (!isScript(node) || !expected) return false;
    if (scriptText(node) === expected) return true;
    if (node.matches('textarea')) {
      if (node.maxLength >= 0 && expected.length > node.maxLength) return false;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(node, expected);
      node.dispatchEvent(new InputEvent('input', {bubbles: true, data: expected, inputType: 'insertReplacementText'}));
    } else {
      const selection = window.getSelection();
      if (!selection) return false;
      const range = document.createRange();
      range.selectNodeContents(node);
      node.focus({preventScroll: true});
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand('insertText', false, expected);
      selection.collapseToEnd();
    }
    return scriptText(node) === expected;
  }

  function studioNotice() {
    const nodes = within(document, '[role="alert"],[role="alertdialog"],[data-sonner-toast],[role="dialog"][data-state="open"]');
    const picker = avatarDialog();
    for (const node of nodes) {
      if (!visible(node) || node === picker || node.closest(EXTENSION) || node.matches('[data-state="closed"]')) continue;
      const dialog = node.matches('[role="dialog"],[role="alertdialog"]');
      const heading = dialog && node.querySelector('h1,h2,[role="heading"],[data-slot="dialog-title"]');
      const description = dialog && node.querySelector('[data-slot="dialog-description"],[aria-describedby] p,p');
      const text = normalize(dialog ? [heading?.textContent, description?.textContent].filter(Boolean).join(' ') : node.textContent);
      if (/请先?登录|登录已过期|重新登录|确认身份|sign in to|log in to|session (?:has )?expired|verify your (?:identity|account)/i.test(text)) {
        return 'HeyGen 要求登录或验证身份。';
      }
      if (/权限不足|没有权限|无权访问|access denied|permission denied|not authori[sz]ed/i.test(text)) return 'HeyGen 拒绝了当前账号的操作权限。';
      if (/达到(?:了)?(?:场景|数量|使用|账户|每日)?上限|场景.{0,10}(?:上限|最多|过多)|限额|请求过多|quota|rate limit|maximum (?:number of )?scenes|scene limit|too many (?:requests|scenes)/i.test(text)) {
        return 'HeyGen 提示已达到操作或场景限额。';
      }
      if (/付费后|需要付费|积分不足|点数不足|升级(?:.{0,10})套餐|insufficient credits|payment required|upgrade (?:your|to)|paid plan/i.test(text)) {
        return 'HeyGen 提示需要付费、积分或升级套餐。';
      }
      if (node.matches('[role="alertdialog"],[data-sonner-toast][data-type="error"]') ||
        (dialog && (heading || description)) || (!dialog && /无法|失败|审核|error|failed/i.test(text))) {
        return (dialog ? 'HeyGen 打开了需要处理的弹窗。' : 'HeyGen 显示了错误提示。') +
          (text ? '\n网页提示：' + text.replace(/https?:\/\/\S+/g, '[链接]').slice(0, 125) : '');
      }
    }
    return '';
  }

  function blocked() {
    if (studio()) return Boolean(studioNotice());
    return [...document.querySelectorAll('[role="alert"],[role="alertdialog"],[data-sonner-toast][data-type="error"]')].some(node =>
      visible(node) && !node.closest(EXTENSION) && (node.matches('[role="alertdialog"]') ||
        /无法|失败|审核|付费|限额|达到上限|升级套餐|权限不足|确认身份|请登录|error|failed|upgrade|quota|rate limit|insufficient|verify/i.test(node.textContent)));
  }

  function studioWait(page, predicate, scene, timeout = 9000) {
    return new Promise(resolve => {
      const observer = new MutationObserver(check);
      const timer = setTimeout(() => finish(null), timeout);
      function finish(result) {
        observer.disconnect();
        document.removeEventListener('load', check, true);
        clearTimeout(timer);
        resolve(result);
      }
      function check() {
        if (editorPage() !== page || blocked()) return finish(null);
        const active = scene && selectedScene();
        if (active && active !== scene) return finish(null);
        if (scene && !active) return;
        const found = predicate();
        if (found) finish(found);
      }
      observer.observe(document.documentElement, {subtree: true, childList: true, attributes: true, characterData: true});
      document.addEventListener('load', check, true);
      check();
    });
  }

  function timelineViewport(tile) {
    const timeline = locate(TIMELINE);
    let node = tile?.parentElement || scenes()[0]?.parentElement;
    while (timeline && node && timeline.contains(node)) {
      if (node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 2 &&
        /^(auto|scroll)$/.test(getComputedStyle(node).overflowX)) return node;
      node = node.parentElement;
    }
    return null;
  }

  async function findTimelineTile(id, page) {
    const target = () => unique(scenes().filter(item => item.getAttribute('data-scene-id') === id && enabled(item)));
    const existing = target();
    if (existing) return existing;
    const viewport = timelineViewport();
    if (!viewport) return studioWait(page, target, null, 1400);
    const ids = sceneIds();
    const index = ids.indexOf(id);
    if (index >= 0 && ids.length > 1) {
      const left = (viewport.scrollWidth - viewport.clientWidth) * index / (ids.length - 1);
      viewport.scrollTo({left, behavior: 'instant'});
      const found = await studioWait(page, target, null, 500);
      if (found) return found;
    }
    viewport.scrollTo({left: 0, behavior: 'instant'});
    for (let step = 0; step < 100 && editorPage() === page && !blocked() && viewport.isConnected; step++) {
      const found = await studioWait(page, target, null, 140);
      if (found) return found;
      if (viewport.scrollLeft + viewport.clientWidth >= viewport.scrollWidth - 2) break;
      const left = viewport.scrollLeft + Math.max(1, Math.floor(viewport.clientWidth * 0.85));
      viewport.scrollTo({left, behavior: 'instant'});
    }
    return null;
  }

  async function activateScene(id, page) {
    if (editorPage() !== page || blocked()) return false;
    if (selectedScene() === id) return true;
    await closeAvatarDialog(page);
    const tile = await findTimelineTile(id, page);
    const confirmed = () => selectedScene() === id;
    if (tile && editorPage() === page && !blocked()) {
      const preview = tile.querySelector(SCENE_PREVIEW);
      const control = enabled(preview) ? preview : tile;
      const viewport = timelineViewport(tile);
      if (viewport) {
        const card = control.getBoundingClientRect();
        const clip = viewport.getBoundingClientRect();
        if (card.left < clip.left || card.right > clip.right) {
          const left = viewport.scrollLeft + (card.left + card.right - clip.left - clip.right) / 2;
          viewport.scrollTo({left, behavior: 'instant'});
        }
      }
      if (confirmed()) return true;
      if (enabled(control)) control.click();
      if (await studioWait(page, confirmed, null, 1500)) return true;
    }
    if (editorPage() !== page || blocked()) return false;
    const editor = studioScript(id);
    if (!editor) return false;
    const selection = window.getSelection();
    if (!selection) return false;
    editor.content.scrollIntoView({block: 'nearest', inline: 'nearest'});
    editor.root.focus({preventScroll: true});
    if (editorPage() !== page || blocked() || studioScript(id)?.content !== editor.content) return false;
    const range = document.createRange();
    range.selectNodeContents(editor.content);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    editor.content.click();
    return Boolean(await studioWait(page, confirmed, null, 5000));
  }

  async function verifyStudioLook(look, page, id, afterSelection = false) {
    const state = () => {
      const value = studioLookState(look, id);
      return value !== 'unknown' && (!afterSelection || value === 'match') ? value : null;
    };
    const quick = await studioWait(page, state, id, 1400);
    if (quick) return quick;
    if (blocked() || editorPage() !== page || selectedScene() !== id) return 'unknown';
    if (!avatarDialog() && !studioPanel(id, 'home', true)) {
      const button = sceneAvatarButton(id);
      if (button) button.click();
    }
    return await studioWait(page, state, id, 5500) || 'unknown';
  }

  async function closeAvatarDialog(page) {
    const picker = avatarDialog();
    if (picker && new URL(location.href).searchParams.get('subPanel') === 'looks') {
      const close = unique(within(picker, 'button').filter(node => enabled(node) &&
        /^(Close|关闭)$/i.test((node.getAttribute('aria-label') || node.textContent).trim())));
      if (!close) throw new Error('请关闭 HeyGen 的造型选择器，再继续添加场景。');
      close.click();
      if (!await studioWait(page, () => !avatarDialog())) throw new Error('HeyGen 的造型选择器未关闭，无法操作时间轴。');
    }
  }

  async function addScene(page, before) {
    await closeAvatarDialog(page);
    const last = before.at(-1);
    if (!last || !await activateScene(last, page)) throw new Error(studioNotice() || '无法选中末尾场景。');
    const unchanged = () => sceneIds().join('|') === before.join('|') && selectedScene() === last;
    const button = await studioWait(page, () => {
      const candidate = locate(ADD_SCENE);
      return unchanged() && enabled(candidate) && candidate;
    }, last, 3500);
    if (!unchanged() || blocked() || editorPage() !== page) throw new Error(studioNotice() || '时间轴已变化，未点击「添加场景」加号。');
    if (!enabled(button)) throw new Error('时间轴的「添加场景」加号目前不可用，请查看 HeyGen 提示。');
    button.click();
    const id = await studioWait(page, () => {
      const ids = sceneIds();
      return ids.length === before.length + 1 && ids.slice(0, -1).join('|') === before.join('|') && ids.at(-1);
    });
    if (!id) throw new Error(studioNotice() || '已触发时间轴加号，但 HeyGen 未确认出现新场景。请核对时间轴后再继续。');
    return id;
  }

  function avatarHomeSection() {
    return unique(within(document, AVATAR_PANEL + ' [data-pacific-component="SceneSubSection"]')
      .filter(node => /^(虚拟形象|Avatar)$/i.test(node.firstElementChild?.textContent.trim())));
  }

  function avatarHomeButton() {
    return unique(within(avatarHomeSection(), 'button').filter(enabled));
  }

  function avatarDialog() {
    return unique(within(document, STUDIO_DIALOG).filter(node =>
      visible(node) && (node.querySelector('[role="tab"]') ||
        node.querySelector('button[aria-label="返回"],button[aria-label="Back"]'))));
  }

  function nativeLook(scope, look) {
    return unique(within(scope, LOOK_BUTTON).filter(button => {
      if (!enabled(button)) return false;
      const image = unique(within(button.parentElement, 'img'));
      return image && matchesAsset(image, look);
    }));
  }

  function studioPanel(id, name, strict = false) {
    const params = new URL(location.href).searchParams;
    const bound = params.get('sceneId');
    return params.get('panel') === 'scene' && (bound === id || (!strict && !bound)) && params.get('subPanel') === name;
  }

  function sceneAvatarButton(id) {
    const area = document.querySelector(SCENE_SCRIPT + ' [data-scene-id="' + CSS.escape(id) + '"]');
    return unique(within(area, SCENE_AVATAR).filter(enabled));
  }

  function sidebarList() {
    return unique(within(document, SIDE_LIST).filter(visible));
  }

  function sidebarSwitcher() {
    return unique(within(document, AVATAR_PANEL + ' ' + SWITCHER).filter(enabled));
  }

  async function showLooks(page, id) {
    const ready = () => sidebarList() || (studioPanel(id, 'looks') && sidebarSwitcher());
    const control = await studioWait(page, () => ready() || avatarHomeButton() || sceneAvatarButton(id), id);
    if (!control) return null;
    if (ready()) return ready();
    if (control === sceneAvatarButton(id)) {
      control.click();
      const next = await studioWait(page, () => ready() || avatarHomeButton(), id);
      if (!next || ready()) return ready();
    }
    const home = avatarHomeButton();
    if (!enabled(home)) return null;
    home.click();
    return studioWait(page, ready, id);
  }

  function scrollable(node) {
    return node.clientHeight > 0 && node.scrollHeight > node.clientHeight + 2 &&
      ['auto', 'scroll'].includes(getComputedStyle(node).overflowY);
  }

  function cardViewport(scope, selector) {
    if (!scope) return null;
    if (scrollable(scope)) return scope;
    const card = scope?.querySelector(selector);
    for (let node = card?.parentElement; node && scope.contains(node); node = node.parentElement) {
      if (scrollable(node)) return node;
    }
    return null;
  }

  async function findCard(page, id, scope, selector, find, viewportFor = () => cardViewport(scope(), selector)) {
    const target = () => find(scope());
    const ready = await studioWait(page, () => target() || scope()?.querySelector(selector), id);
    if (!ready) return null;
    const direct = target();
    if (direct) return direct;
    const viewport = viewportFor();
    if (!viewport) return studioWait(page, target, id, 3500);
    const scrollTo = offset => viewport.scrollTo({top: offset, behavior: 'instant'});
    const origin = viewport.scrollTop;
    let wrapped = origin <= 2;
    for (let attempt = 0; attempt < 200; attempt++) {
      if (blocked() || editorPage() !== page || selectedScene() !== id || !scope() || !viewport.isConnected) return null;
      const found = target();
      if (found) return found;
      const previous = viewport.scrollTop;
      const height = viewport.scrollHeight;
      const edge = wrapped && origin > 2 ? Math.min(origin, height - viewport.clientHeight) : height - viewport.clientHeight;
      const position = Math.min(edge, previous + Math.max(1, Math.floor(viewport.clientHeight * 0.85)));
      const moved = position > previous + 2;
      const last = within(scope(), selector).at(-1);
      if (moved) scrollTo(position);
      const match = await studioWait(page, () => target() || viewport.scrollHeight > height ||
        within(scope(), selector).at(-1) !== last, id, moved ? 160 : 3000);
      if (target()) return target();
      if (moved || match) continue;
      if (wrapped) break;
      wrapped = true;
      scrollTo(0);
    }
    return null;
  }

  function revealLook(button, viewport) {
    if (!viewport) return;
    const bounds = viewport.getBoundingClientRect();
    const item = button.getBoundingClientRect();
    if (item.top >= bounds.top && item.bottom <= bounds.bottom) return;
    const offset = (item.top + item.bottom - bounds.top - bounds.bottom) / 2;
    viewport.scrollTo({top: viewport.scrollTop + offset, behavior: 'instant'});
  }

  function studioError(page, id, detail) {
    const notice = studioNotice();
    if (notice) throw new Error(notice);
    if (editorPage() !== page || selectedScene() !== id) throw new Error('当前草稿或场景已变化。');
    throw new Error(detail);
  }

  async function applyStudioLook(look, page, id, refreshIdentity) {
    const fail = detail => studioError(page, id, detail);
    if (editorPage() !== page || selectedScene() !== id || blocked()) return fail('无法确认当前场景。');
    if (studioMatches(look)) return true;
    const confirmOption = async (option, scope) => {
      if (!enabled(option) || !scope()?.contains(option) || blocked() || editorPage() !== page || selectedScene() !== id) {
        return fail('造型选择器已切换场景，未点击。');
      }
      option.click();
      if (await verifyStudioLook(look, page, id, true) !== 'match') {
        return fail('已选择造型，但画布和时间轴还未确认同一张图片。请核对当前场景后再继续。');
      }
      return true;
    };
    let dialog = avatarDialog();
    if (dialog && !studioPanel(id, 'looks')) return fail('请先关闭已打开的角色目录，再从当前场景继续。');
    if (!dialog) {
      if (!await showLooks(page, id)) return fail('当前场景的右侧没有加载造型列表。');
      if (sidebarList()) {
        if (!look.asset && refreshIdentity) await refreshIdentity(look, 'sidebar');
        let sideLook = await findCard(page, id, sidebarList, LOOK_BUTTON, scope => nativeLook(scope, look));
        if (sideLook) {
          revealLook(sideLook, cardViewport(sidebarList(), LOOK_BUTTON));
          sideLook = nativeLook(sidebarList(), look);
          if (sideLook) return confirmOption(sideLook, sidebarList);
          return fail('滚动后右侧造型列表发生变化，请在同一场景继续。');
        }
      }
      const switcher = sidebarSwitcher();
      if (!switcher || blocked() || selectedScene() !== id || editorPage() !== page) return fail('右侧未找到造型，也无法打开角色目录。');
      switcher.click();
      dialog = await studioWait(page, avatarDialog, id);
    }
    if (!dialog) return fail('未打开当前场景的角色目录。');
    const tabs = () => within(avatarDialog(), '[role="tab"]');
    if (!tabs().length) {
      const back = unique(within(dialog, 'button[aria-label="返回"],button[aria-label="Back"]').filter(enabled));
      if (!back) return fail('无法返回角色目录。');
      back.click();
      if (!await studioWait(page, () => tabs().length > 0, id)) return fail('角色目录没有加载。');
    }
    const privateTab = () => unique(tabs().filter(node => enabled(node) && /^(我的虚拟形象|My Avatars)$/i.test(node.textContent.trim())));
    const roleTab = privateTab();
    if (!roleTab) return fail('找不到「我的虚拟形象」标签。');
    if (roleTab.getAttribute('aria-selected') !== 'true') roleTab.click();
    const privateDialog = () => privateTab()?.getAttribute('aria-selected') === 'true' ? avatarDialog() : null;
    const card = await findCard(page, id, privateDialog, ROLE_CARD, scope => unique(within(scope,
      '[data-atlas-id="avatar-card"][data-atlas-entity="' + CSS.escape(look.group) + '"]').filter(enabled)));
    if (!card || !privateDialog()?.contains(card)) return fail('当前工作区的「我的虚拟形象」里找不到这个角色。');
    if (!look.asset && refreshIdentity) await refreshIdentity(look, 'directory');
    if (!enabled(card) || editorPage() !== page || selectedScene() !== id || blocked()) return fail('角色目录已变化。');
    card.click();
    if (!look.asset && refreshIdentity && await studioWait(page, () => avatarDialog()?.querySelector(PHOTO_CARD), id, 4500)) {
      await refreshIdentity(look, 'looks');
    }
    const option = await findCard(page, id, avatarDialog, PHOTO_CARD, scope => nativeLook(scope, look));
    if (!option) return fail(look.asset ? '这个角色的造型目录里没有找到同一张图片。' :
      '缺少这张造型的图片标识。请打开该角色的资料页刷新造型，再回草稿继续，原勾选会保留。');
    return confirmOption(option, avatarDialog);
  }

  function studioScriptRoot() {
    const roots = within(document, '[role="textbox"][contenteditable="true"]').filter(node =>
      isScript(node) && EDITOR_NAME.test(node.getAttribute('aria-label')));
    return unique(roots);
  }

  function studioScript(id) {
    const root = studioScriptRoot();
    const segments = within(root, SCENE_SCRIPT).filter(node =>
      node.querySelector('[data-scene-id="' + CSS.escape(id) + '"]'));
    const content = unique(within(unique(segments), SCRIPT_CONTENT));
    return content && !content.querySelector('[contenteditable="false"]') ? {root, content} : null;
  }

  function studioScriptText(id) {
    const editor = studioScript(id);
    return editor ? scriptComparable(editor.content.innerText) : null;
  }

  const scriptComparable = text => normalize(text).replace(/\u00a0/g, ' ');

  function inlineScriptHtml(text) {
    const content = document.createElement('span');
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index++) {
      if (index) content.append(document.createElement('br'));
      content.append(document.createTextNode(lines[index]));
    }
    return content.innerHTML;
  }

  async function writeStudioScript(id, text, page, look, previous) {
    const expected = scriptComparable(text);
    const ready = () => editorPage() === page && selectedScene() === id && !blocked() && studioMatches(look);
    if (!expected || !ready()) return false;
    if (studioScriptText(id) === expected) return true;
    const editor = await studioWait(page, () => studioScript(id), id, 1800);
    if (!editor) return false;
    editor.root.focus({preventScroll: true});
    const target = await studioWait(page, () => {
      const current = studioScript(id);
      return current && document.activeElement === current.root && current;
    }, id, 1800);
    if (!target || !ready()) return false;
    if (studioScriptText(id) === expected) return true;
    if (previous !== undefined && studioScriptText(id) !== scriptComparable(previous)) return false;
    const selection = window.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(target.content);
    selection.removeAllRanges();
    selection.addRange(range);
    if (!ready() || studioScript(id)?.content !== target.content ||
      !target.content.contains(selection.anchorNode) || !target.content.contains(selection.focusNode)) return false;
    if (expected.includes('\n')) document.execCommand('insertHTML', false, inlineScriptHtml(normalize(text)));
    else document.execCommand('insertText', false, normalize(text));
    // The site can replace the editing node or redraw the canvas in response to input.
    await new Promise(resolve => setTimeout(resolve, 0));
    return Boolean(await studioWait(page, () => studioScriptText(id) === expected, null, 6000));
  }

  function waitForLook(look, page) {
    if (matchesLook(look)) return Promise.resolve(true);
    return new Promise(resolve => {
      const check = () => {
        if (blocked() || editorPage() !== page) finish(false);
        else if (matchesLook(look)) finish(true);
      };
      const observer = new MutationObserver(check);
      const timer = setTimeout(() => finish(false), 4500);
      function finish(value) {
        observer.disconnect();
        clearTimeout(timer);
        resolve(value);
      }
      observer.observe(document.documentElement, {subtree: true, childList: true, attributes: true,
        attributeFilter: ['aria-selected', 'aria-checked', 'data-selected', 'data-state', 'data-look-id', 'data-atlas-entity']});
    });
  }

  return {normalize, locateScript, identifyScript, editorPage, matchesLook, selectLook, waitForLook, scriptText, writeScript, blocked,
    studio, assetIdentity, sceneIds, selectedScene, sceneMatches, sceneThumbnail, activateScene, addScene, applyStudioLook,
    studioScriptText, scriptComparable, writeStudioScript, studioNotice, verifyStudioLook};
})();
