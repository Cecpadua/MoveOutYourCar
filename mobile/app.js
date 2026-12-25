'use strict';

const $ = id => document.getElementById(id);
const desktopBridge = window.desktop?.request ? window.desktop : null;
const form = $('control-form');
const tokenKey = 'moveout-lan-token';
const allowedToken = /^[a-f0-9]{32}$/i;
const blankCar = { license: '', brand: '', model: '', color: '' };
const optionNames = ['displayId', 'position', 'fontSize', 'interval', 'fontFamily', 'color', 'backgroundColor'];
const strFields = ['position', 'fontFamily', 'color', 'backgroundColor'];
const dirtyFields = new Set();
let dirtyCars = false;
let snapshot = null;
let token = '';
let connected = false;
let pending = false;
let authGeneration = 0;
let stateVersion = 0;
let latestPoll = 0;
let mode = 'live';
let draftStartedAt = Date.now();
let clockDelta = 0;
let netTimer = null;
let lanSnapshot = null;
let lanBusy = false;
let checkedLan = false;
let pairingBusy = false;

function writeToken(value) {
  try {
    if (value) sessionStorage.setItem(tokenKey, value);
    else sessionStorage.removeItem(tokenKey);
  } catch { /* Older in-app browsers may disable storage. */ }
}

function announce(text, error = false) {
  const box = $('message');
  box.textContent = text;
  box.dataset.error = String(error);
  box.hidden = !text;
}

function status(ready, text) {
  connected = ready;
  $('connection').dataset.state = ready ? 'ready' : (snapshot ? 'lost' : '');
  $('connection-text').textContent = text;
  updateButtons();
}

function selectedDisplays(displays, choices, previous, labelKey = 'id', preferred = '') {
  const key = String(previous !== '' && previous != null ? previous : preferred ?? '');
  const list = choices.length ? choices : [{ [labelKey]: '', label: labelKey === 'id' ? '无可用屏幕' : '未找到局域网地址' }];
  const sig = JSON.stringify(list.map(v => [String(v[labelKey]), v.label]));
  if (displays.dataset.signature !== sig) {
    displays.replaceChildren(...list.map(v => new Option(labelKey === 'host' && v.host ? v.host + (v.label ? ' · ' + v.label : '') : v.label || String(v[labelKey]), String(v[labelKey]))));
    displays.dataset.signature = sig;
  }
  if (key && list.some(v => String(v[labelKey]) === key)) displays.value = key;
  else if (preferred != null && list.some(v => String(v[labelKey]) === String(preferred))) displays.value = String(preferred);
  else if (!displays.value && list.length) displays.selectedIndex = 0;
}

function addCar(data = blankCar) {
  const item = $('car-template').content.firstElementChild.cloneNode(true);
  for (const input of item.querySelectorAll('input')) input.value = data[input.dataset.field] ?? '';
  $('cars').appendChild(item);
  return item;
}

function renumberCars() {
  const items = [...$('cars').children];
  items.forEach((item, index) => {
    const title = '车辆 ' + (index + 1);
    item.querySelector('.car-title').textContent = title;
    const remove = item.querySelector('.remove');
    remove.disabled = items.length < 2;
    remove.setAttribute('aria-label', '移除' + title);
  });
  $('add-car').disabled = items.length >= 30;
}

function draftValues() {
  const f = form.elements;
  const opts = Object.fromEntries(strFields.map(k => [k, f[k].value]));
  opts.displayId = f.displayId.value === '' ? null : Number(f.displayId.value);
  opts.fontSize = f.fontSize.value.trim() ? Number(f.fontSize.value) : null;
  opts.interval = f.interval.value.trim() ? Math.round(Number(f.interval.value) * 1000) : null;
  opts.carList = [...$('cars').children].map(item => Object.fromEntries(
    [...item.querySelectorAll('input')].map(input => [input.dataset.field, input.value.trim()])
  ));
  return opts;
}

function updateDraftStatus() {
  $('draft-status').textContent = dirtyCars || dirtyFields.size ? '有未投放的改动' : '';
}

function updateButtons() {
  const available = !!snapshot?.displays?.length;
  $('show').disabled = !connected || !available || pending;
  $('save-settings').disabled = !connected || !available || pending || dirtyFields.size === 0;
  $('stop').disabled = !connected || !snapshot?.active || pending;
  $('show').textContent = snapshot?.active ? '更新投放' : '开始投放';
  $('pair-button').disabled = pairingBusy;
}

function applyState(state, sentAt = Date.now()) {
  if (!state || typeof state !== 'object' || !Array.isArray(state.displays) || !state.options) throw new Error('投影软件返回了无法识别的状态。');
  snapshot = state;
  if (Number.isFinite(state.serverTime)) clockDelta = state.serverTime - (sentAt + Date.now()) / 2;
  const o = state.options;
  const fields = form.elements;
  selectedDisplays(fields.displayId, state.displays, dirtyFields.has('displayId') ? fields.displayId.value : '', 'id', o.displayId);
  for (const name of optionNames.filter(name => name !== 'displayId')) {
    if (dirtyFields.has(name) || o[name] === undefined || o[name] === null) continue;
    const value = name === 'interval' ? Number(o[name]) / 1000 : o[name];
    if (name === 'fontFamily' && ![...fields.fontFamily.options].some(el => el.value === value)) {
      fields.fontFamily.add(new Option(String(value), String(value)));
    }
    if (fields[name].value !== String(value)) fields[name].value = value;
  }
  if (!dirtyCars) {
    const incoming = Array.isArray(o.carList) ? o.carList : [];
    const key = JSON.stringify(incoming);
    if ($('cars').dataset.syncedQueue !== key || !$('cars').children.length) {
      $('cars').replaceChildren();
      for (const car of incoming.length ? incoming : [blankCar]) addCar(car);
      $('cars').dataset.syncedQueue = key;
      renumberCars();
    }
  }
  $('pairing').hidden = true;
  $('console').hidden = false;
  status(true, desktopBridge ? '本机连接' : '已连接');
  updateDraftStatus();
  renderPreview();
}

function setMode(next) {
  mode = next;
  if (mode === 'draft') draftStartedAt = Date.now();
  $('live-tab').setAttribute('aria-pressed', String(mode === 'live'));
  $('draft-tab').setAttribute('aria-pressed', String(mode === 'draft'));
  renderPreview();
}

function renderPreview() {
  if (!snapshot) return;
  const isDraft = mode === 'draft';
  const o = isDraft ? draftValues() : snapshot.options;
  const cars = (o.carList || []).filter(c => c.license);
  const showing = (isDraft || snapshot.active) && cars.length > 0;
  const interval = Math.max(1000, Number(o.interval) || 3000);
  const clock = isDraft ? Date.now() : Date.now() + clockDelta;
  const start = isDraft ? draftStartedAt : (Number(snapshot.startedAt) || clock);
  const i = showing ? Math.floor(Math.max(0, clock - start) / interval) % cars.length : 0;
  const banner = $('banner');
  const stage = $('preview');
  const [y, x] = String(o.position || 'top|center').split('|');
  stage.dataset.mode = mode;
  banner.dataset.x = x;
  banner.dataset.y = y;
  banner.hidden = !showing;
  $('empty').hidden = showing;
  $('empty').textContent = isDraft ? '填写车牌后即可预览' : snapshot.active ? '当前没有车辆' : '当前未投放';
  if (showing) {
    const c = cars[i];
    const label = [c.brand, c.model, c.color, c.license, '请挪车'].filter(Boolean).join(' ');
    if (banner.textContent !== label) banner.textContent = label;
    const actual = snapshot.displays.find(d => String(d.id) === String(o.displayId));
    const font = Math.max(5, (Number(o.fontSize) || 48) * (stage.clientWidth || 320) / (actual?.width || 1280));
    banner.style.fontSize = font + 'px';
    banner.style.color = o.color;
    banner.style.backgroundColor = o.backgroundColor;
    banner.style.fontFamily = o.fontFamily;
  } else banner.textContent = '';
  $('preview-description').textContent = isDraft ? '草稿效果，不会自动上屏' : (!connected ? '上次收到的状态，连接已断开' : (snapshot.active ? '投影屏幕正在显示' : '投影屏幕未显示通知'));
  $('preview-display').textContent = snapshot.displays.find(d => String(d.id) === String(o.displayId))?.label || '未选择屏幕';
  $('preview-counter').textContent = showing ? (i + 1) + ' / ' + cars.length : '';
}

async function request(path, body) {
  if (desktopBridge) return desktopBridge.request(path, body);
  const headers = { Authorization: 'Bearer ' + token };
  const opts = { headers, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout?.(5500) };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    opts.method = 'POST';
    opts.body = JSON.stringify(body);
  }
  const response = await fetch(path, opts);
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(value.error || '请求未完成（' + response.status + '）。');
    error.status = response.status;
    throw error;
  }
  return value;
}

function resetPair(message = '') {
  authGeneration++;
  snapshot = null;
  token = '';
  connected = false;
  pending = false;
  pairingBusy = false;
  dirtyFields.clear();
  dirtyCars = false;
  $('cars').replaceChildren();
  form.reset();
  writeToken('');
  $('console').hidden = true;
  $('pairing').hidden = false;
  $('pair-token').value = '';
  status(false, '未连接');
  announce(message, !!message);
}

async function pair(value) {
  if (pairingBusy) return;
  if (!allowedToken.test(value)) {
    announce('请输入电脑端显示的 32 位配对码。', true);
    return;
  }
  token = value;
  pairingBusy = true;
  const generation = ++authGeneration;
  status(false, '正在连接');
  try {
    const state = await request('/api/state');
    if (authGeneration !== generation) return;
    applyState(state);
    writeToken(value);
    announce('');
  } catch (e) {
    if (authGeneration !== generation) return;
    if (e.status === 401 || e.status === 403) resetPair('配对码无效或已更换，请获取新的配对链接。');
    else resetPair('暂时无法连接，请确认手机和电脑在同一 Wi-Fi，且电脑端已启用手机遥控。');
  } finally {
    if (authGeneration === generation) {
      pairingBusy = false;
      updateButtons();
    }
  }
}

async function poll() {
  if ((!desktopBridge && !token) || pending || pairingBusy) return;
  const generation = authGeneration;
  const version = stateVersion;
  const pollId = ++latestPoll;
  const sentAt = Date.now();
  try {
    const state = await request('/api/state');
    if (generation !== authGeneration || pending || version !== stateVersion || pollId !== latestPoll) return;
    applyState(state, sentAt);
    if (!snapshot.active && $('message').textContent === '暂时无法读取投影状态，正在重试。') announce('');
  } catch (e) {
    if (generation !== authGeneration || pending || version !== stateVersion || pollId !== latestPoll) return;
    if (!desktopBridge && (e.status === 401 || e.status === 403)) resetPair('配对已失效，请从电脑端获取新的配对链接。');
    else {
      status(false, '连接中断');
      if (!snapshot) announce('暂时无法读取投影状态，正在重试。', true);
      renderPreview();
    }
  }
}

async function mutate(path, body, success) {
  if (pending || !connected) return;
  const generation = authGeneration;
  pending = true;
  stateVersion++;
  updateButtons();
  try {
    const state = await request(path, body);
    if (generation !== authGeneration) return;
    if (path === '/api/show' || path === '/api/settings') {
      const current = draftValues();
      for (const key of optionNames) if (Object.is(current[key], body[key])) dirtyFields.delete(key);
      if (path === '/api/show' && JSON.stringify(current.carList) === JSON.stringify(body.carList)) {
        dirtyCars = false;
        $('cars').dataset.syncedQueue = '';
      }
    }
    applyState(state);
    setMode(path === '/api/settings' && !state.active ? 'draft' : 'live');
    announce(success);
  } catch (e) {
    if (generation !== authGeneration) return;
    if (!desktopBridge && (e.status === 401 || e.status === 403)) resetPair('配对已失效，请从电脑端获取新的配对链接。');
    else announce(e.message || '操作未完成，请重试。', true);
  } finally {
    if (generation === authGeneration) {
      pending = false;
      updateButtons();
    }
  }
}

function dirtyChange(e) {
  if (e.target.closest('#cars')) dirtyCars = true;
  else if (optionNames.includes(e.target.name)) dirtyFields.add(e.target.name);
  else return;
  if (mode !== 'draft') setMode('draft');
  else renderPreview();
  updateDraftStatus();
  updateButtons();
}

form.addEventListener('input', dirtyChange);
form.addEventListener('change', dirtyChange);
$('live-tab').addEventListener('click', () => setMode('live'));
$('draft-tab').addEventListener('click', () => setMode('draft'));
$('pair-form').addEventListener('submit', event => { event.preventDefault(); pair($('pair-token').value.trim().toLowerCase()); });
$('disconnect').addEventListener('click', () => resetPair());
$('add-car').addEventListener('click', () => {
  if ($('cars').children.length >= 30) return;
  dirtyCars = true;
  const item = addCar();
  renumberCars();
  setMode('draft');
  updateDraftStatus();
  item.querySelector('input').focus();
});
$('cars').addEventListener('click', e => {
  const remove = e.target.closest('.remove');
  if (!remove || $('cars').children.length < 2) return;
  const item = remove.closest('.car');
  const next = item.nextElementSibling || item.previousElementSibling;
  item.remove();
  dirtyCars = true;
  renumberCars();
  setMode('draft');
  updateDraftStatus();
  next?.querySelector('input')?.focus();
});
form.addEventListener('submit', e => {
  e.preventDefault();
  const o = draftValues();
  if (o.carList.some(c => !c.license)) {
    announce('每辆车都需要填写车牌。', true);
    [...$('cars').querySelectorAll('[data-field="license"]')].find(input => !input.value.trim())?.focus();
    return;
  }
  mutate('/api/show', o, '已发送投放。');
});
$('save-settings').addEventListener('click', () => {
  const values = draftValues();
  for (const key of dirtyFields) if (!form.elements[key].reportValidity()) return;
  const changed = Object.fromEntries([...dirtyFields].map(k => [k, values[k]]));
  if (Object.keys(changed).length) mutate('/api/settings', changed, '投放参数已应用。');
});
$('stop').addEventListener('click', () => mutate('/api/stop', {}, '投放已取消。'));

function drawLan(value) {
  lanSnapshot = value;
  selectedDisplays($('lan-host'), value.addresses || [], $('lan-host').value, 'host', value.host);
  $('lan-host').disabled = !!value.enabled || lanBusy;
  $('lan-toggle').disabled = lanBusy || (!value.enabled && !$('lan-host').value);
  $('lan-toggle').textContent = value.enabled ? '关闭手机遥控' : '启用手机遥控';
  $('lan-status').textContent = value.enabled ? '已启用' : '未启用';
  $('lan-link').hidden = !value.enabled || !value.url || !value.token;
  if (!$('lan-link').hidden) {
    const url = new URL(value.url);
    url.hash = 'token=' + value.token;
    $('lan-url').value = url.href;
  } else $('lan-url').value = '';
}

async function updateLan(set) {
  if (lanBusy) return;
  lanBusy = true;
  $('lan-toggle').disabled = true;
  try {
    const result = set === undefined ? await desktopBridge.lan() : await desktopBridge.lan({ host: set });
    lanBusy = false;
    drawLan(result);
    checkedLan = true;
    if (set !== undefined) announce(result.enabled ? '手机遥控已启用。' : '手机遥控已关闭。');
  } catch (e) {
    lanBusy = false;
    if (lanSnapshot) drawLan(lanSnapshot);
    announce(e.message || '未能更新手机遥控，请重试。', true);
  }
}

async function init() {
  if (desktopBridge) {
    $('subtitle').textContent = '桌面控制台';
    desktopBridge.onState?.(() => poll());
    $('pairing').hidden = true;
    $('disconnect').parentElement.hidden = true;
    if (desktopBridge.lan) {
      $('lan-panel').hidden = false;
      $('lan-panel').addEventListener('toggle', () => { if ($('lan-panel').open && !checkedLan) updateLan(); });
      $('lan-toggle').addEventListener('click', () => updateLan(lanSnapshot?.enabled ? null : $('lan-host').value));
      $('lan-copy').addEventListener('click', async () => {
        try {
          await desktopBridge.copy($('lan-url').value);
          announce('配对链接已复制。');
        } catch { announce('无法自动复制，请手动复制链接。', true); }
      });
      $('lan-url').addEventListener('focus', e => e.target.select());
    }
    await poll();
  } else {
    let saved = '';
    try { saved = sessionStorage.getItem(tokenKey) || ''; } catch { /* no storage */ }
    const fragment = new URLSearchParams(location.hash.slice(1));
    const supplied = fragment.get('token');
    if (supplied !== null) history.replaceState(null, '', location.pathname + location.search);
    if (supplied !== null || saved) await pair((supplied ?? saved).toLowerCase());
  }
  const next = async () => { await poll(); netTimer = setTimeout(next, 1200); };
  netTimer = setTimeout(next, 1200);
}
setInterval(renderPreview, 250);
window.addEventListener('resize', renderPreview);
window.addEventListener('pagehide', () => clearTimeout(netTimer));
window.addEventListener('pageshow', event => { if (event.persisted) init(); });
init();
