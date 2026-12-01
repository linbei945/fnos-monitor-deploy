/* 飞牛主机监测管理后台 - 交互逻辑 */
(function () {
  'use strict';

  const ADMIN_API = '/api/admin/config';
  const STATUS_API = '/api/status';
  const TOKEN_KEY = 'fnos_monitor_admin_token';

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    initialized: false,
    config: null,
    status: null,
    page: 'overview',
    modal: null, // { type, ... }
  };

  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs = {}, children = []) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (v !== null && v !== undefined) node.setAttribute(k, v);
    }
    (Array.isArray(children) ? children : [children]).forEach((c) => {
      if (c) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);

  let toastTimer = null;
  function toast(message, type = '') {
    const t = $('toast');
    t.textContent = message;
    t.className = 'toast ' + type;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
  }

  // ---- API ----
  async function api(action, data = {}) {
    const resp = await fetch(`${ADMIN_API}?action=${encodeURIComponent(action)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': state.token },
      body: JSON.stringify(data),
    });
    let json;
    try { json = await resp.json(); } catch { throw new Error('服务器返回非 JSON（HTTP ' + resp.status + '）'); }
    if (!resp.ok || json.ok === false) throw new Error(json.error || ('HTTP ' + resp.status));
    return json;
  }

  async function fetchStatus() {
    const resp = await fetch(STATUS_API, { headers: { 'X-Admin-Token': state.token } });
    const json = await resp.json();
    if (!resp.ok || json.ok === false) throw new Error(json.error || ('HTTP ' + resp.status));
    return json;
  }

  // ---- 登录 / 初始化 / 改密 ----
  async function initAuth() {
    try {
      const res = await api('authStatus');
      state.initialized = !!res.initialized;
      $('setup-fields').classList.toggle('hidden', state.initialized);
      $('login-fields').classList.toggle('hidden', !state.initialized);
      $('login-btn').textContent = state.initialized ? '进入控制台' : '设置密码并进入';
      $('login-hint').textContent = state.initialized
        ? '管理密码以哈希形式保存在服务器 KV 中，可在「系统设置」里修改。'
        : '首次打开请设置管理密码（至少 8 位），以后可在后台修改。';
    } catch (e) {
      toast('认证状态获取失败：' + e.message, 'error');
    }
  }

  async function enterConsole(token) {
    state.token = token;
    localStorage.setItem(TOKEN_KEY, token);
    $('login-overlay').classList.add('hidden');
    $('app').classList.remove('hidden');
    await refreshAll();
  }

  async function login() {
    try {
      let token;
      if (!state.initialized) {
        const p = $('setup-password').value.trim();
        const p2 = $('setup-password2').value.trim();
        if (p.length < 8) return toast('密码至少 8 位', 'error');
        if (p !== p2) return toast('两次输入的密码不一致', 'error');
        token = (await api('setup', { password: p })).token;
        state.initialized = true;
      } else {
        const p = $('token-input').value.trim();
        if (!p) return toast('请输入管理密码', 'error');
        token = (await api('login', { password: p })).token;
      }
      if (!token) throw new Error('服务器未返回会话令牌，请确认已配置 SECRET_MASTER_KEY');
      await enterConsole(token);
      toast('登录成功', 'success');
    } catch (e) {
      toast('登录失败：' + e.message, 'error');
    }
  }

  async function changePassword() {
    const oldP = $('pwd-old').value.trim();
    const newP = $('pwd-new').value.trim();
    const newP2 = $('pwd-new2').value.trim();
    if (!oldP) return toast('请输入原密码', 'error');
    if (newP.length < 8) return toast('新密码至少 8 位', 'error');
    if (newP !== newP2) return toast('两次输入的新密码不一致', 'error');
    try {
      const res = await api('changePassword', { oldPassword: oldP, newPassword: newP });
      if (!res.token) throw new Error('服务器未返回新的会话令牌');
      ['pwd-old', 'pwd-new', 'pwd-new2'].forEach((id) => { $(id).value = ''; });
      await enterConsole(res.token);
      toast('密码已修改', 'success');
    } catch (e) {
      toast('修改失败：' + e.message, 'error');
    }
  }

  function logout() {
    localStorage.removeItem(TOKEN_KEY);
    state.token = '';
    state.config = null;
    state.status = null;
    $('app').classList.add('hidden');
    $('login-overlay').classList.remove('hidden');
    ['token-input', 'setup-password', 'setup-password2'].forEach((id) => { $(id).value = ''; });
    initAuth();
  }

  // ---- 数据刷新 ----
  async function refreshAll() {
    try {
      const [cfgRes, statusRes] = await Promise.all([api('get'), fetchStatus()]);
      state.config = cfgRes.config;
      state.status = statusRes;
      renderAll();
    } catch (e) {
      toast('刷新失败：' + e.message, 'error');
    }
  }

  function renderAll() {
    renderMode();
    renderWatchdog();
    renderOverview();
    renderDevices();
    renderChannels();
    renderSettings();
    fillDeviceSelects();
  }

  function renderMode() {
    const observe = !state.config.settings || state.config.settings.observeMode !== false;
    const badge = $('mode-badge');
    badge.textContent = observe ? '🔍 观察模式' : '🚨 告警模式';
    badge.className = 'badge ' + (observe ? 'badge-warning' : 'badge-danger');
    $('mode-observe').classList.toggle('active', observe);
    $('mode-alert').classList.toggle('active', !observe);
  }

  function renderWatchdog() {
    const w = state.status && state.status.watchdog;
    const badge = $('watchdog-badge');
    if (!w) { badge.textContent = '看门狗：无数据'; badge.className = 'watchdog'; return; }
    if (w.healthy) {
      badge.textContent = `看门狗：正常（${w.staleMin} 分钟前执行）`;
      badge.className = 'watchdog healthy';
    } else {
      badge.textContent = w.lastRunAt ? `看门狗：异常！${w.staleMin} 分钟未执行` : '看门狗：尚未执行';
      badge.className = 'watchdog stale';
    }
  }

  // ---- 概览 ----
  function renderOverview() {
    const devices = state.config.devices || [];
    const devStatus = state.status && state.status.devices ? state.status.devices : [];
    const statusMap = Object.fromEntries(devStatus.map((d) => [d.id, d]));

    $('stat-devices').textContent = devices.length;
    $('stat-mode').textContent = state.config.settings.observeMode === false ? '告警' : '观察';

    let alerting = 0, offline = 0;
    devStatus.forEach((d) => {
      if (d.state && d.state.alerting) alerting++;
      if (d.ok === false) offline++;
    });
    $('stat-alerting').textContent = alerting;
    $('stat-offline').textContent = offline;

    const banner = $('alert-banner');
    if (alerting > 0) {
      const names = devStatus.filter((d) => d.state && d.state.alerting).map((d) => (statusMap[d.id] && statusMap[d.id].name) || d.id);
      banner.textContent = `⚠️ 当前有 ${alerting} 台设备处于告警状态：${names.join('、')}`;
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }

    const container = $('device-cards');
    container.innerHTML = '';
    if (!devices.length) {
      container.appendChild(el('p', { class: 'empty', text: '暂无设备，请在「设备管理」中添加' }));
    }
    devices.forEach((dev) => {
      const st = statusMap[dev.id] || {};
      const s = st.state || {};
      let cls = 'device-card';
      if (dev.enabled === false) cls += ' disabled';
      else if (s.alerting) cls += ' offline';
      else if (st.ok === false) cls += ' warn';

      const probeRows = (st.probes || []).map((p) => el('div', { class: 'probe-row' }, [
        el('span', { text: (p.id || '') + (p.level ? ` (${p.level})` : '') }),
        el('span', { class: p.ok ? 'probe-ok' : 'probe-fail', text: p.ok ? '✓ 正常' : `✕ HTTP ${p.status || '-'}` }),
      ]));

      const card = el('div', { class: cls }, [
        el('h3', {}, [
          el('span', { text: dev.name }),
          el('span', { class: 'badge ' + (dev.enabled === false ? 'badge-gray' : s.alerting ? 'badge-danger' : st.ok === false ? 'badge-warning' : 'badge-success'),
            text: dev.enabled === false ? '已禁用' : s.alerting ? '告警中' : st.ok === false ? '探测失败' : '在线' }),
        ]),
        el('div', { class: 'device-meta', text: `ID: ${dev.id} · 探针 ${dev.probes.length} 个 · 渠道 ${(dev.channels || []).length} 个` }),
        ...probeRows,
        el('div', { class: 'device-meta', style: 'margin-top:10px',
          text: s.lastOkAt ? `最近成功：${fmtTime(s.lastOkAt)}` : '尚无探测记录' }),
      ]);
      container.appendChild(card);
    });

    // 日志设备下拉
    const logSelect = $('log-device');
    const cur = logSelect.value;
    logSelect.innerHTML = '';
    devices.forEach((d) => logSelect.appendChild(el('option', { value: d.id, text: d.name })));
    if (cur) logSelect.value = cur;
  }

  async function loadLogs() {
    const id = $('log-device').value;
    if (!id) return;
    try {
      const res = await fetch(STATUS_API + '?device=' + encodeURIComponent(id), { headers: { 'X-Admin-Token': state.token } });
      const json = await res.json();
      if (!res.ok || json.ok === false) throw new Error(json.error || '加载失败');
      const list = $('log-list');
      list.innerHTML = '';
      const logs = json.logs || [];
      if (!logs.length) { list.appendChild(el('p', { class: 'empty', text: '暂无日志' })); return; }
      logs.forEach((log) => {
        const reasons = (log.probes || []).filter((p) => !p.ok).map((p) => `${p.id}: ${(p.reasons || []).join('；')}`);
        const actionClass = log.action === 'alert' || log.action === 'repeat' ? 'badge-danger' : log.action === 'recover' ? 'badge-success' : 'badge-gray';
        list.appendChild(el('div', { class: 'log-entry' }, [
          el('span', { class: 'log-time', text: fmtTime(log.at) }),
          el('span', { class: 'log-action ' + actionClass, text: log.action || ('探测' + (log.ok ? '成功' : '失败')) }),
          el('div', { class: 'log-reasons', text: reasons.join(' | ') || log.reason || '' }),
        ]));
      });
    } catch (e) {
      toast('加载日志失败：' + e.message, 'error');
    }
  }

  function fmtTime(ms) {
    if (!ms) return '-';
    try {
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).format(new Date(Number(ms)));
    } catch { return String(ms); }
  }

  // ---- 设备管理 ----
  function renderDevices() {
    const container = $('device-list');
    container.innerHTML = '';
    const devices = state.config.devices || [];
    if (!devices.length) { container.appendChild(el('p', { class: 'empty', text: '暂无设备' })); return; }
    devices.forEach((dev) => {
      const probeTags = (dev.probes || []).map((p) => el('span', { class: 'tag', text: `${p.name || p.id} [${p.level || '-'}]` }));
      const channelTags = (dev.channels || []).map((c) => el('span', { class: 'tag', text: c }));
      container.appendChild(el('div', { class: 'item-card ' + (dev.enabled === false ? 'disabled' : '') }, [
        el('div', { class: 'item-header' }, [
          el('div', {}, [
            el('div', { class: 'item-title', text: dev.name }),
            el('div', { class: 'item-sub', text: `ID: ${dev.id} · ${dev.enabled === false ? '已禁用' : '已启用'}` }),
          ]),
          el('div', { class: 'item-actions' }, [
            el('button', { class: 'btn btn-secondary btn-sm', text: '编辑', onclick: () => openDeviceModal(dev) }),
            el('button', { class: 'btn btn-secondary btn-sm', text: dev.enabled === false ? '启用' : '禁用', onclick: () => toggleDevice(dev) }),
            el('button', { class: 'btn btn-danger btn-sm', text: '删除', onclick: () => deleteDevice(dev) }),
          ]),
        ]),
        el('div', { class: 'item-details' }, [
          el('div', {}, [el('span', { class: 'detail-label', text: '探针：' }), ...probeTags]),
          el('div', {}, [el('span', { class: 'detail-label', text: '绑定渠道：' }), ...channelTags]),
        ]),
      ]));
    });
  }

  function deviceToForm(dev) {
    return {
      id: dev.id, name: dev.name, enabled: dev.enabled !== false,
      probes: (dev.probes || []).map((p) => ({
        id: p.id, name: p.name || '', level: p.level || 'L3', url: p.url,
        timeoutMs: p.timeoutMs || 12000,
        status: (p.expect && p.expect.status) ? p.expect.status.join(',') : '200',
        bodyHasAny: (p.expect && p.expect.bodyHasAny) ? p.expect.bodyHasAny.join(',') : '',
        bodyNotAny: (p.expect && p.expect.bodyNotAny) ? p.expect.bodyNotAny.join(',') : '',
        jsonEquals: (p.expect && p.expect.jsonEquals)
          ? Object.entries(p.expect.jsonEquals).map(([k, v]) => ({ key: k, value: typeof v === 'object' ? JSON.stringify(v) : String(v) })) : [],
      })),
      channels: [...(dev.channels || [])],
    };
  }

  function formToDevice(form) {
    return {
      id: form.id.trim(), name: form.name.trim(), enabled: form.enabled,
      probes: form.probes.map((p) => {
        const expect = {
          status: p.status.split(',').map((s) => Number(s.trim())).filter((n) => !isNaN(n)),
        };
        if (p.bodyHasAny.trim()) expect.bodyHasAny = p.bodyHasAny.split(',').map((s) => s.trim()).filter(Boolean);
        if (p.bodyNotAny.trim()) expect.bodyNotAny = p.bodyNotAny.split(',').map((s) => s.trim()).filter(Boolean);
        if (p.jsonEquals.length) {
          expect.jsonEquals = {};
          p.jsonEquals.forEach((kv) => {
            if (!kv.key.trim()) return;
            let v = kv.value.trim();
            if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
            else if (v === 'true') v = true;
            else if (v === 'false') v = false;
            else if (/^[\[{]/.test(v)) { try { v = JSON.parse(v); } catch { /* 保留字符串 */ } }
            expect.jsonEquals[kv.key.trim()] = v;
          });
        }
        return {
          id: p.id.trim(), name: p.name.trim(), level: p.level, url: p.url.trim(),
          timeoutMs: Number(p.timeoutMs) || 12000, expect,
        };
      }),
      channels: form.channels,
    };
  }

  function openDeviceModal(dev) {
    const isEdit = !!dev;
    const form = deviceToForm(dev || {
      id: '', name: '', enabled: true, probes: [{
        id: 'web', name: '设备 Web 入口', level: 'L2', url: '', expect: { status: [200] },
      }], channels: [],
    });
    const body = $('modal-body');
    body.innerHTML = '';

    body.appendChild(el('div', { class: 'form-grid' }, [
      el('div', { class: 'form-group' }, [
        el('label', { html: '设备 ID <span class="required">*</span>' }),
        el('input', { type: 'text', id: 'f-id', value: form.id, readonly: isEdit ? 'readonly' : null, placeholder: '例如 linbei945（字母数字下划线）' }),
        el('small', { text: '创建后不可修改，作为设备唯一标识' }),
      ]),
      el('div', { class: 'form-group' }, [
        el('label', { html: '设备名称 <span class="required">*</span>' }),
        el('input', { type: 'text', id: 'f-name', value: form.name, placeholder: '例如 客厅飞牛主机' }),
      ]),
    ]));
    body.appendChild(el('div', { class: 'form-group' }, [
      el('label', { text: '启用状态' }),
      el('select', { id: 'f-enabled' }, [
        el('option', { value: 'true', text: '启用', selected: form.enabled ? 'selected' : null }),
        el('option', { value: 'false', text: '禁用', selected: !form.enabled ? 'selected' : null }),
      ]),
    ]));

    // 探针列表
    body.appendChild(el('h3', { class: 'section-title', text: '探测探针' }));
    const probesContainer = el('div', { id: 'f-probes' });
    body.appendChild(probesContainer);
    form.probes.forEach((p, i) => probesContainer.appendChild(buildProbeEditor(p, i)));
    body.appendChild(el('button', { class: 'btn btn-secondary btn-sm', text: '+ 添加探针', onclick: () => {
      const idx = probesContainer.children.length;
      probesContainer.appendChild(buildProbeEditor({ id: '', name: '', level: 'L3', url: '', timeoutMs: 12000, status: '200', bodyHasAny: '', bodyNotAny: '', jsonEquals: [] }, idx));
    } }));

    // 渠道绑定
    body.appendChild(el('h3', { class: 'section-title', text: '绑定推送渠道（按顺序，主渠道失败自动降级）' }));
    const channelsContainer = el('div', { id: 'f-channels' });
    Object.entries(state.config.channels).forEach(([cid, ch]) => {
      const checked = form.channels.includes(cid);
      channelsContainer.appendChild(el('label', { style: 'display:inline-flex;align-items:center;gap:6px;margin:4px 16px 4px 0;' }, [
        el('input', { type: 'checkbox', class: 'ch-check', value: cid, checked: checked ? 'checked' : null }),
        el('span', { text: `${ch.name || cid} (${cid})` }),
      ]));
    });
    body.appendChild(channelsContainer);

    state.modal = {
      type: 'device', isEdit, originalId: dev ? dev.id : null,
      collect: () => {
        const probes = [...probesContainer.children].map((node) => collectProbeEditor(node));
        return formToDevice({
          id: $('f-id').value, name: $('f-name').value,
          enabled: $('f-enabled').value === 'true', probes,
          channels: [...document.querySelectorAll('.ch-check:checked')].map((c) => c.value),
        });
      },
    };
    openModal(isEdit ? '编辑设备' : '添加设备');
  }

  function buildProbeEditor(p, idx) {
    const wrap = el('div', { class: 'probe-editor', 'data-probe': idx });
    wrap.appendChild(el('div', { class: 'probe-header' }, [
      el('span', { text: `探针 ${idx + 1}` }),
      el('button', { class: 'btn-icon', text: '✕', onclick: () => wrap.remove() }),
    ]));
    wrap.appendChild(el('div', { class: 'field-row three' }, [
      el('input', { class: 'p-id', type: 'text', value: p.id, placeholder: '探针ID (如 web)' }),
      el('input', { class: 'p-name', type: 'text', value: p.name, placeholder: '显示名称' }),
      el('select', { class: 'p-level' }, ['L1', 'L2', 'L3'].map((lv) =>
        el('option', { value: lv, text: lv, selected: p.level === lv ? 'selected' : null }))),
    ]));
    wrap.appendChild(el('div', { class: 'field-row' }, [
      el('input', { class: 'p-url', type: 'text', value: p.url, placeholder: 'https://... 探测 URL' }),
      el('input', { class: 'p-timeout', type: 'number', value: p.timeoutMs, placeholder: '超时(ms)' }),
    ]));
    wrap.appendChild(el('div', { class: 'field-row' }, [
      el('input', { class: 'p-status', type: 'text', value: p.status, placeholder: '期望状态码，如 200,302' }),
      el('input', { class: 'p-hasany', type: 'text', value: p.bodyHasAny, placeholder: '正文须含关键词（逗号分隔）' }),
    ]));
    wrap.appendChild(el('div', { class: 'field-row' }, [
      el('input', { class: 'p-notany', type: 'text', value: p.bodyNotAny, placeholder: '正文禁含关键词（逗号分隔）' }),
      el('span', {}),
    ]));

    const jeWrap = el('div', { class: 'json-equals-wrap' });
    wrap.appendChild(el('div', { class: 'probe-header', style: 'margin-top:8px' }, [
      el('span', { text: 'JSON 字段断言（可选）' }),
      el('button', { class: 'btn btn-secondary btn-sm', text: '+ 增加字段', onclick: () => jeWrap.appendChild(buildJsonEqualsRow({ key: '', value: '' })) }),
    ]));
    wrap.appendChild(jeWrap);
    p.jsonEquals.forEach((kv) => jeWrap.appendChild(buildJsonEqualsRow(kv)));
    return wrap;
  }

  function buildJsonEqualsRow(kv) {
    const row = el('div', { class: 'json-equals-row' }, [
      el('input', { class: 'je-key', type: 'text', value: kv.key, placeholder: '字段路径，如 code 或 data.serverGUID' }),
      el('input', { class: 'je-value', type: 'text', value: kv.value, placeholder: '期望值（数字/true/false/字符串）' }),
    ]);
    row.appendChild(el('button', { class: 'btn-icon', text: '✕', onclick: () => row.remove() }));
    return row;
  }

  function collectProbeEditor(node) {
    return {
      id: node.querySelector('.p-id').value,
      name: node.querySelector('.p-name').value,
      level: node.querySelector('.p-level').value,
      url: node.querySelector('.p-url').value,
      timeoutMs: Number(node.querySelector('.p-timeout').value) || 12000,
      status: node.querySelector('.p-status').value,
      bodyHasAny: node.querySelector('.p-hasany').value,
      bodyNotAny: node.querySelector('.p-notany').value,
      jsonEquals: [...node.querySelectorAll('.json-equals-row')].map((r) => ({
        key: r.querySelector('.je-key').value,
        value: r.querySelector('.je-value').value,
      })),
    };
  }

  async function saveDevice() {
    try {
      const dev = state.modal.collect();
      if (!/^[A-Za-z0-9_]+$/.test(dev.id)) throw new Error('设备 ID 只能包含字母、数字、下划线');
      if (!dev.name) throw new Error('设备名称必填');
      if (!dev.probes.length) throw new Error('至少需要一个探针');
      dev.probes.forEach((p) => {
        if (!/^[A-Za-z0-9_]+$/.test(p.id)) throw new Error('探针 ID 只能包含字母、数字、下划线：' + p.id);
        if (!/^https?:\/\//i.test(p.url)) throw new Error('探针 URL 必须以 http(s):// 开头：' + p.url);
      });
      await api(state.modal.isEdit ? 'updateDevice' : 'addDevice', { device: dev });
      closeModal();
      toast('设备已保存', 'success');
      await refreshAll();
    } catch (e) {
      toast('保存失败：' + e.message, 'error');
    }
  }

  async function toggleDevice(dev) {
    try {
      const updated = { ...dev, enabled: dev.enabled === false };
      await api('updateDevice', { device: updated });
      toast(`设备已${updated.enabled ? '启用' : '禁用'}`, 'success');
      await refreshAll();
    } catch (e) { toast('操作失败：' + e.message, 'error'); }
  }

  async function deleteDevice(dev) {
    if (!confirm(`确定删除设备「${dev.name}」？此操作不可恢复。`)) return;
    try {
      await api('deleteDevice', { id: dev.id });
      toast('设备已删除', 'success');
      await refreshAll();
    } catch (e) { toast('删除失败：' + e.message, 'error'); }
  }

  // ---- 渠道管理 ----
  function renderChannels() {
    const container = $('channel-list');
    container.innerHTML = '';
    const channels = state.config.channels || {};
    const entries = Object.entries(channels);
    if (!entries.length) { container.appendChild(el('p', { class: 'empty', text: '暂无渠道' })); return; }
    const typeNames = { wecom_webhook: '企业微信群机器人', pushplus: 'PushPlus', custom_webhook: '自定义 Webhook' };
    entries.forEach(([id, ch]) => {
      container.appendChild(el('div', { class: 'item-card ' + (ch.enabled === false ? 'disabled' : '') }, [
        el('div', { class: 'item-header' }, [
          el('div', {}, [
            el('div', { class: 'item-title', text: ch.name || id }),
            el('div', { class: 'item-sub', text: `ID: ${id} · 类型: ${typeNames[ch.type] || ch.type} · ${ch.enabled === false ? '已禁用' : '已启用'}` }),
          ]),
          el('div', { class: 'item-actions' }, [
            el('button', { class: 'btn btn-secondary btn-sm', text: '编辑', onclick: () => openChannelModal(id, ch) }),
            el('button', { class: 'btn btn-danger btn-sm', text: '删除', onclick: () => deleteChannel(id, ch) }),
          ]),
        ]),
        el('div', { class: 'item-details' }, [
          el('div', {}, [
            el('span', { class: 'detail-label', text: '密钥来源：' }),
            el('span', { class: 'tag', text: ch.hasValue ? '后台保存（加密，不回显）' : (ch.valueEnv ? `环境变量 ${ch.valueEnv}` : '未配置') }),
          ]),
          ch.type === 'custom_webhook' ? el('div', {}, [el('span', { class: 'detail-label', text: 'URL：' }), el('span', { class: 'tag', text: ch.url || '-' })]) : el('span', {}),
        ]),
      ]));
    });
  }

  function openChannelModal(id, ch) {
    const isEdit = !!ch;
    const form = ch || { type: 'wecom_webhook', name: '', enabled: true, valueEnv: '', url: '', method: 'POST', bodyTemplate: '' };
    const body = $('modal-body');
    body.innerHTML = '';
    body.appendChild(el('div', { class: 'form-grid' }, [
      el('div', { class: 'form-group' }, [
        el('label', { html: '渠道 ID <span class="required">*</span>' }),
        el('input', { type: 'text', id: 'c-id', value: id || '', readonly: isEdit ? 'readonly' : null, placeholder: '例如 wecom_main' }),
      ]),
      el('div', { class: 'form-group' }, [
        el('label', { html: '显示名称 <span class="required">*</span>' }),
        el('input', { type: 'text', id: 'c-name', value: form.name || '', placeholder: '例如 企业微信群机器人' }),
      ]),
    ]));
    body.appendChild(el('div', { class: 'form-grid' }, [
      el('div', { class: 'form-group' }, [
        el('label', { text: '渠道类型' }),
        el('select', { id: 'c-type' }, [
          el('option', { value: 'wecom_webhook', text: '企业微信群机器人', selected: form.type === 'wecom_webhook' ? 'selected' : null }),
          el('option', { value: 'pushplus', text: 'PushPlus', selected: form.type === 'pushplus' ? 'selected' : null }),
          el('option', { value: 'custom_webhook', text: '自定义 Webhook', selected: form.type === 'custom_webhook' ? 'selected' : null }),
        ]),
      ]),
      el('div', { class: 'form-group' }, [
        el('label', { text: '密钥环境变量名（可选）' }),
        el('input', { type: 'text', id: 'c-valueEnv', value: form.valueEnv || '', placeholder: '例如 WECOM_WEBHOOK_URL' }),
        el('small', { text: '若已在下方直接填写密钥，可留空' }),
      ]),
      el('div', { class: 'form-group' }, [
        el('label', { text: '或直接填写密钥值（推荐）' }),
        el('input', { type: 'password', id: 'c-value', placeholder: isEdit ? '留空表示不修改' : 'Webhook URL 或 token' }),
        el('small', { text: '保存后加密存入 KV，不再回显；留空保留原密钥' }),
      ]),
    ]));
    body.appendChild(el('div', { class: 'form-group' }, [
      el('label', { text: '启用状态' }),
      el('select', { id: 'c-enabled' }, [
        el('option', { value: 'true', text: '启用', selected: form.enabled !== false ? 'selected' : null }),
        el('option', { value: 'false', text: '禁用', selected: form.enabled === false ? 'selected' : null }),
      ]),
    ]));
    body.appendChild(el('div', { id: 'c-custom', class: (form.type === 'custom_webhook' ? '' : 'hidden') }, [
      el('div', { class: 'form-group' }, [
        el('label', { html: 'Webhook URL <span class="required">*</span>' }),
        el('input', { type: 'text', id: 'c-url', value: form.url || '', placeholder: 'https://...' }),
      ]),
      el('div', { class: 'form-group' }, [
        el('label', { text: 'HTTP 方法' }),
        el('input', { type: 'text', id: 'c-method', value: form.method || 'POST' }),
      ]),
      el('div', { class: 'form-group' }, [
        el('label', { text: 'Body 模板（{{title}} / {{content}} 占位符）' }),
        el('textarea', { id: 'c-bodyTemplate', placeholder: '{"title":"{{title}}","content":"{{content}}"}',
          text: form.bodyTemplate || '{"title":"{{title}}","content":"{{content}}"}' }),
      ]),
    ]));
    $('c-type').addEventListener('change', (e) => {
      $('c-custom').classList.toggle('hidden', e.target.value !== 'custom_webhook');
    });

    state.modal = {
      type: 'channel', isEdit, originalId: id, original: ch,
      collect: () => {
        const type = $('c-type').value;
        const channel = {
          type, name: $('c-name').value.trim(), enabled: $('c-enabled').value === 'true',
          valueEnv: $('c-valueEnv').value.trim(),
        };
        const secretValue = $('c-value').value.trim();
        if (secretValue) channel.value = secretValue;
        if (type === 'custom_webhook') {
          channel.url = $('c-url').value.trim();
          channel.method = $('c-method').value.trim() || 'POST';
          channel.bodyTemplate = $('c-bodyTemplate').value;
        }
        return { id: isEdit ? id : $('c-id').value.trim(), channel };
      },
    };
    openModal(isEdit ? '编辑渠道' : '添加渠道');
  }

  async function saveChannel() {
    try {
      const { id, channel } = state.modal.collect();
      if (!/^[A-Za-z0-9_]+$/.test(id)) throw new Error('渠道 ID 只能包含字母、数字、下划线');
      if (!channel.name) throw new Error('渠道名称必填');
      if (channel.valueEnv && !/^[A-Za-z0-9_]+$/.test(channel.valueEnv)) throw new Error('环境变量名只能包含字母、数字、下划线');
      if (!channel.valueEnv && !channel.value && !(state.modal.original && state.modal.original.hasValue)) {
        throw new Error('请填写密钥值，或填写密钥环境变量名');
      }
      if (channel.type === 'custom_webhook' && !/^https?:\/\//i.test(channel.url)) throw new Error('自定义 Webhook 的 URL 必须以 http(s):// 开头');
      if (channel.bodyTemplate) JSON.parse(channel.bodyTemplate); // 校验 JSON 合法性
      await api(state.modal.isEdit ? 'updateChannel' : 'addChannel', { id, channel });
      closeModal();
      toast('渠道已保存', 'success');
      await refreshAll();
    } catch (e) {
      toast('保存失败：' + e.message, 'error');
    }
  }

  async function deleteChannel(id, ch) {
    const usedBy = (state.config.devices || []).filter((d) => (d.channels || []).includes(id)).map((d) => d.name);
    const msg = `确定删除渠道「${ch.name || id}」？` + (usedBy.length ? `\n该渠道被以下设备使用，将自动解绑：${usedBy.join('、')}` : '');
    if (!confirm(msg)) return;
    try {
      await api('deleteChannel', { id });
      toast('渠道已删除', 'success');
      await refreshAll();
    } catch (e) { toast('删除失败：' + e.message, 'error'); }
  }

  // ---- 系统设置 ----
  function renderSettings() {
    const s = state.config.settings || {};
    $('set-alertDelayMin').value = s.alertDelayMin != null ? s.alertDelayMin : 10;
    $('set-repeatMin').value = s.repeatMin != null ? s.repeatMin : 60;
    $('set-recoverConfirmMin').value = s.recoverConfirmMin != null ? s.recoverConfirmMin : 0;
    fillDeviceSelects();
  }

  async function setMode(mode) {
    try {
      await api('setMode', { mode });
      toast(`已切换到${mode === 'alert' ? '告警' : '观察'}模式`, 'success');
      await refreshAll();
    } catch (e) { toast('切换失败：' + e.message, 'error'); }
  }

  async function saveSettings() {
    try {
      const settings = {
        alertDelayMin: Number($('set-alertDelayMin').value),
        repeatMin: Number($('set-repeatMin').value),
        recoverConfirmMin: Number($('set-recoverConfirmMin').value),
      };
      if (settings.alertDelayMin < 1 || settings.repeatMin < 5) throw new Error('参数值不合法');
      await api('setSettings', { settings });
      toast('参数已保存', 'success');
      await refreshAll();
    } catch (e) { toast('保存失败：' + e.message, 'error'); }
  }

  async function testNotify() {
    const id = $('test-device').value;
    if (!id) return toast('请选择设备', 'error');
    try {
      toast('正在发送测试消息…', '');
      const res = await api('testNotify', { id });
      const okCh = (res.attempts || []).filter((a) => a.ok).map((a) => a.id);
      const failCh = (res.attempts || []).filter((a) => !a.ok);
      if (res.delivered) toast(`测试消息已送达：${okCh.join('、')}`, 'success');
      else toast(`所有渠道均失败：${failCh.map((a) => `${a.id}(${a.error || a.detail})`).join('；')}`, 'error');
    } catch (e) { toast('测试失败：' + e.message, 'error'); }
  }

  function fillDeviceSelects() {
    ['test-device', 'log-device'].forEach((id) => {
      const sel = $(id);
      const cur = sel.value;
      sel.innerHTML = '';
      (state.config.devices || []).forEach((d) => sel.appendChild(el('option', { value: d.id, text: d.name })));
      if (cur) sel.value = cur;
    });
  }

  // ---- 模态框 ----
  function openModal(title) {
    $('modal-title').textContent = title;
    $('modal-overlay').classList.remove('hidden');
  }
  function closeModal() {
    $('modal-overlay').classList.add('hidden');
    state.modal = null;
  }

  // ---- 导航 ----
  const PAGE_TITLES = {
    overview: ['概览', '监测状态与最近探测记录'],
    devices: ['设备管理', '配置探测设备与探针规则'],
    channels: ['推送渠道', '配置通知渠道与主备降级'],
    settings: ['系统设置', '运行模式、告警参数与测试推送'],
  };
  function switchPage(page) {
    state.page = page;
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
    document.querySelectorAll('.page').forEach((s) => s.classList.add('hidden'));
    $('page-' + page).classList.remove('hidden');
    $('page-title').textContent = PAGE_TITLES[page][0];
    $('page-desc').textContent = PAGE_TITLES[page][1];
    if (page === 'overview') renderOverview();
    if (page === 'devices') renderDevices();
    if (page === 'channels') renderChannels();
    if (page === 'settings') renderSettings();
  }

  // ---- 事件绑定 ----
  $('login-btn').addEventListener('click', login);
  $('token-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });
  $('setup-password2').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });
  $('change-password-btn').addEventListener('click', changePassword);
  $('logout-btn').addEventListener('click', logout);
  $('refresh-btn').addEventListener('click', refreshAll);
  document.querySelectorAll('.nav-item').forEach((b) => b.addEventListener('click', () => switchPage(b.dataset.page)));
  $('load-logs-btn').addEventListener('click', loadLogs);
  $('add-device-btn').addEventListener('click', () => openDeviceModal(null));
  $('add-channel-btn').addEventListener('click', () => openChannelModal(null, null));
  $('mode-observe').addEventListener('click', () => setMode('observe'));
  $('mode-alert').addEventListener('click', () => setMode('alert'));
  $('save-settings-btn').addEventListener('click', saveSettings);
  $('test-notify-btn').addEventListener('click', testNotify);
  $('modal-close').addEventListener('click', closeModal);
  $('modal-cancel').addEventListener('click', closeModal);
  $('modal-overlay').addEventListener('click', (e) => { if (e.target === $('modal-overlay')) closeModal(); });
  $('modal-save').addEventListener('click', () => {
    if (!state.modal) return;
    if (state.modal.type === 'device') saveDevice();
    else if (state.modal.type === 'channel') saveChannel();
  });

  // 启动：先判断是否需要初始化密码，再尝试用本地会话自动登录
  initAuth();
  if (state.token) {
    api('get').then(() => enterConsole(state.token)).catch(() => {
      localStorage.removeItem(TOKEN_KEY);
      state.token = '';
      initAuth();
    });
  }
})();
