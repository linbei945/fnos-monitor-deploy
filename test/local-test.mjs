// 本地自测：模拟原生 Blob store 与 fetch，验证核心逻辑（不访问真实服务）
import assert from 'node:assert/strict';

// ---- 模拟原生 Blob store（实现 @edgeone/pages-blob Store 的 set/get/delete/list）----
// 记录每次读取的一致性参数，用于验证所有读取都走强一致
const consistencyLog = [];
class MockBlobStore {
  constructor() { this.data = new Map(); }
  async set(key, value) { this.data.set(key, String(value)); }
  async setJSON(key, value) { this.data.set(key, JSON.stringify(value)); }
  async get(key, opts = {}) {
    consistencyLog.push(opts.consistency || 'eventual');
    const raw = this.data.get(key);
    if (raw == null) return null;
    if (opts.type === 'json') {
      try { return JSON.parse(raw); } catch { return null; }
    }
    return raw;
  }
  async delete(key) { this.data.delete(key); }
  async list({ prefix = '', consistency } = {}) {
    consistencyLog.push(consistency || 'eventual');
    const blobs = [...this.data.keys()]
      .filter((k) => k.startsWith(prefix))
      .sort()
      .map((key) => ({ key, etag: 'mock-etag' }));
    return { blobs, directories: [], complete: true, cursor: null };
  }
}

// ---- 导入被测模块（基于 Blob 原生语义，已无 KV 兼容层）----
const blobMod = await import('../cloud-functions/lib/blob.js');
const configMod = await import('../cloud-functions/lib/config.js');
const stateMod = await import('../cloud-functions/lib/state.js');
const probeMod = await import('../cloud-functions/lib/probe.js');
const notifyMod = await import('../cloud-functions/lib/notify.js');
const checkMod = await import('../cloud-functions/api/cron/check.js');
const adminMod = await import('../cloud-functions/api/admin/config.js');
const cryptoMod = await import('../cloud-functions/lib/crypto.js');

// 注入主 store（原生 Blob 接口），上层统一持有它
const mainStore = new MockBlobStore();
blobMod.setTestStore(mainStore);
const store = mainStore;

// ---- 模拟 fetch ----
const MUSIC_BODY = JSON.stringify({
  code: 0,
  data: { serverGUID: 'e6bd1a993c9949b4b6d84472aa13b511', serverName: 'NAS' },
});
const sentMessages = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('qyapi.weixin.qq.com')) {
    sentMessages.push({ channel: 'wecom', body: JSON.parse(opts.body) });
    return { status: 200, ok: true, json: async () => ({ errcode: 0, errmsg: 'ok' }), text: async () => '{"errcode":0}' };
  }
  if (u.includes('pushplus.plus')) {
    sentMessages.push({ channel: 'pushplus', body: JSON.parse(opts.body) });
    return { status: 200, ok: true, json: async () => ({ code: 200, msg: '请求成功' }), text: async () => '{"code":200}' };
  }
  if (u.includes('www.baidu.com')) {
    return { status: 200, ok: true, json: async () => ({}), text: async () => '<html>百度一下</html>' };
  }
  if (u.includes('music/api/v1/sys/config')) {
    return {
      status: globalThis.__deviceDown ? 502 : 200,
      ok: !globalThis.__deviceDown,
      json: async () => JSON.parse(MUSIC_BODY),
      text: async () => (globalThis.__deviceDown ? 'Bad Gateway' : MUSIC_BODY),
    };
  }
  if (u.includes('linbei945.fnos.net')) {
    return {
      status: globalThis.__deviceDown ? 502 : 200,
      ok: !globalThis.__deviceDown,
      json: async () => ({}),
      text: async () => (globalThis.__deviceDown ? 'Bad Gateway' : '<html>fnOS 飞牛</html>'),
    };
  }
  if (u.includes('fnos.net/linbei945')) {
    return {
      status: globalThis.__platformDown ? 502 : 200,
      ok: !globalThis.__platformDown,
      json: async () => ({}),
      text: async () => (globalThis.__platformDown ? 'Bad Gateway' : 'FN Connect 远程访问'),
    };
  }
  throw new Error('unexpected url: ' + u);
};

const env = {
  ADMIN_TOKEN: 'test-admin-token',
  WECOM_WEBHOOK_URL: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test',
  PUSHPLUS_TOKEN: 'test-pushplus-token',
};
// 定时入口的 mock request（checkCron 需要 request.headers / request.url）
const cronReq = (token) => new Request('https://test.local/api/cron/check', {
  method: 'POST',
  headers: token ? { 'x-cron-token': token } : {},
});

let passed = 0;
function t(name, fn) { fn(); passed++; console.log('  ✓ ' + name); }
async function ta(name, fn) { await fn(); passed++; console.log('  ✓ ' + name); }

console.log('\n[0] Blob 原生访问层（无 KV 兼容层）');
await ta('所有读取强制使用 strong 一致性', async () => {
  consistencyLog.length = 0;
  await blobMod.readText(store, 'probe_key');
  await configMod.loadConfig(store);
  await blobMod.listKeys(store, 'log_');
  assert.ok(consistencyLog.length >= 3, '应记录到多次读取');
  assert.ok(consistencyLog.every((c) => c === 'strong'), `存在非强一致读取：${consistencyLog.join(',')}`);
});
await ta('writeJson/readJson 字符串往返', async () => {
  await blobMod.writeJson(store, 'roundtrip', { a: 1 });
  const val = await blobMod.readJson(store, 'roundtrip');
  assert.deepEqual(val, { a: 1 });
});
await ta('listKeys 返回原生 blobs 的 key 且有序', async () => {
  await blobMod.writeText(store, 'list_b', '1');
  await blobMod.writeText(store, 'list_a', '2');
  const keys = await blobMod.listKeys(store, 'list_');
  assert.deepEqual(keys, ['list_a', 'list_b']);
});

console.log('\n[1] 配置与设备/渠道 CRUD');
await ta('默认配置预置 linbei945 与两个渠道', async () => {
  const cfg = await configMod.ensureConfig(store);
  assert.equal(cfg.devices.length, 1);
  assert.equal(cfg.devices[0].id, 'linbei945');
  assert.equal(cfg.devices[0].probes.length, 3);
  assert.ok(cfg.channels.wecom_main && cfg.channels.pushplus_backup);
});
await ta('添加/删除设备', async () => {
  const cfg = await configMod.loadConfig(store);
  configMod.upsertDevice(cfg, {
    id: 'nas2', name: '卧室 NAS', enabled: true,
    probes: [{ id: 'web', url: 'https://example.com', expect: { status: [200] } }],
    channels: ['wecom_main'],
  });
  configMod.removeDevice(cfg, 'nas2');
  assert.equal(cfg.devices.length, 1);
});
await ta('删除渠道时同步清理设备绑定', async () => {
  const cfg = await configMod.loadConfig(store);
  configMod.removeChannel(cfg, 'pushplus_backup');
  assert.deepEqual(cfg.devices[0].channels, ['wecom_main']);
  configMod.upsertChannel(cfg, 'pushplus_backup', {
    type: 'pushplus', name: 'PushPlus（备用）', enabled: true, valueEnv: 'PUSHPLUS_TOKEN',
  });
  cfg.devices[0].channels.push('pushplus_backup');
  await configMod.saveConfig(store, cfg);
});

console.log('\n[2] 探针断言');
await ta('健康设备三探针全部通过', async () => {
  const cfg = await configMod.loadConfig(store);
  const results = await probeMod.probeDevice(cfg.devices[0]);
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  const api = results.find((r) => r.id === 'music_api');
  assert.equal(api.evidence.code, 0);
});
await ta('设备 502 时探针失败并给出证据', async () => {
  globalThis.__deviceDown = true;
  const cfg = await configMod.loadConfig(store);
  const results = await probeMod.probeDevice(cfg.devices[0]);
  const api = results.find((r) => r.id === 'music_api');
  assert.equal(api.ok, false);
  assert.equal(api.status, 502);
  assert.ok(api.reasons.length > 0);
  globalThis.__deviceDown = false;
});

console.log('\n[3] 幂等时间戳状态机');
await ta('连续失败未达阈值不告警', async () => {
  const now = Date.now();
  await stateMod.initState(store, 'linbei945', now - 5 * 60000);
  await stateMod.recordSuccess(store, 'linbei945', now - 5 * 60000);
  const d = await stateMod.decide(store, 'linbei945', {
    now, settings: { alertDelayMin: 10, repeatMin: 60 },
    probeOk: false, platformDegraded: false, selfOk: true,
  });
  assert.equal(d.action, 'none');
});
await ta('连续失败超过阈值触发告警', async () => {
  const now = Date.now();
  const d = await stateMod.decide(store, 'linbei945', {
    now: now + 6 * 60000, settings: { alertDelayMin: 10, repeatMin: 60 },
    probeOk: false, platformDegraded: false, selfOk: true,
  });
  assert.equal(d.action, 'alert');
});
await ta('平台降级时冻结判定', async () => {
  const d = await stateMod.decide(store, 'linbei945', {
    now: Date.now() + 99 * 60000, settings: { alertDelayMin: 10, repeatMin: 60 },
    probeOk: false, platformDegraded: true, selfOk: true,
  });
  assert.equal(d.action, 'frozen');
});
await ta('L0 自检失败时跳过判定', async () => {
  const d = await stateMod.decide(store, 'linbei945', {
    now: Date.now(), settings: {}, probeOk: false, platformDegraded: false, selfOk: false,
  });
  assert.equal(d.action, 'skipped');
});
await ta('时间戳幂等合并：旧值不会覆盖新值', async () => {
  const key = stateMod.stateKey('idem_test');
  await stateMod.recordSuccess(store, 'idem_test', 1000);
  await stateMod.recordSuccess(store, 'idem_test', 500);
  const st = await stateMod.readState(store, 'idem_test');
  assert.equal(st.lastOkAt, 1000);
  assert.ok(key.startsWith('dev_idem_test_'));
});
await ta('pruneLogs 只保留最近 N 条', async () => {
  const now = Date.now();
  for (let i = 0; i < 5; i++) {
    await stateMod.appendLog(store, 'prune_test', { at: now + i, n: i });
  }
  await stateMod.pruneLogs(store, 'prune_test', 2);
  const keys = await blobMod.listKeys(store, 'log_prune_test_');
  assert.equal(keys.length, 2);
});

console.log('\n[4] 通知渠道降级');
await ta('主渠道成功时不发备用渠道', async () => {
  sentMessages.length = 0;
  const cfg = await configMod.loadConfig(store);
  const device = cfg.devices[0];
  const res = await notifyMod.notifyDevice(cfg, device, env, { event: 'alert', results: [] });
  assert.equal(res.delivered, true);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].channel, 'wecom');
});
await ta('主渠道密钥缺失时自动降级到 PushPlus', async () => {
  sentMessages.length = 0;
  const envNoWecom = { ...env, WECOM_WEBHOOK_URL: '' };
  const cfg = await configMod.loadConfig(store);
  const res = await notifyMod.notifyDevice(cfg, cfg.devices[0], envNoWecom, { event: 'recover', results: [] });
  assert.equal(res.delivered, true);
  assert.equal(sentMessages[0].channel, 'pushplus');
});
await ta('告警 markdown 含证据且在 3800 字节内', async () => {
  const cfg = await configMod.loadConfig(store);
  const results = [{ ok: false, name: '影视后端服务', level: 'L3', status: 502, reasons: ['HTTP 502'], evidence: { code: undefined } }];
  const msg = notifyMod.formatMessage('alert', cfg.devices[0], results, cfg.settings);
  assert.ok(msg.includes('飞牛主机告警'));
  assert.ok(msg.includes('HTTP 502'));
  assert.ok(new TextEncoder().encode(msg).length <= 3800);
});

console.log('\n[5] 定时任务端到端');
await ta('观察模式：探测正常不推送', async () => {
  sentMessages.length = 0;
  const cfg = await configMod.loadConfig(store);
  cfg.settings.observeMode = true;
  await configMod.saveConfig(store, cfg);
  const resp = await checkMod.onRequestPost({ env, request: cronReq() });
  const data = await resp.json();
  assert.equal(data.ok, true);
  assert.equal(data.mode, 'observe');
  assert.equal(data.devices[0].ok, true);
  assert.equal(sentMessages.length, 0);
});
await ta('告警模式：持续故障触发推送', async () => {
  const cfg = await configMod.loadConfig(store);
  cfg.settings.observeMode = false;
  cfg.settings.alertDelayMin = 0; // 测试用：立即达到阈值
  await configMod.saveConfig(store, cfg);
  const stKey = stateMod.stateKey('linbei945');
  const st = await blobMod.readJson(store, stKey);
  st.lastOkAt = Date.now() - 20 * 60000;
  st.lastAlertAt = 0;
  st.alerting = false;
  await blobMod.writeJson(store, stKey, st);

  globalThis.__deviceDown = true;
  sentMessages.length = 0;
  const resp = await checkMod.onRequestPost({ env, request: cronReq() });
  const data = await resp.json();
  globalThis.__deviceDown = false;

  assert.equal(data.devices[0].ok, false);
  assert.equal(data.devices[0].action, 'alert');
  assert.equal(data.devices[0].notified, true);
  assert.equal(sentMessages.length, 1);
});
await ta('看门狗时间戳已写入', async () => {
  const lastRun = Number(await blobMod.readText(store, 'sys_last_run'));
  assert.ok(lastRun > 0 && Date.now() - lastRun < 60000);
});
await ta('CRON_TOKEN 校验：错误 token 被拒绝、正确 token 放行', async () => {
  const envCron = { ...env, CRON_TOKEN: 'secret-cron-token-xyz' };
  const bad = await checkMod.onRequestPost({ env: envCron, request: cronReq('wrong-token') });
  assert.equal(bad.status, 401);
  const good = await checkMod.onRequestPost({ env: envCron, request: cronReq('secret-cron-token-xyz') });
  assert.equal(good.status, 200);
});

console.log('\n[6] 后台密码与渠道密钥加密');
// 切换到独立的 Blob store，隔离认证测试数据
const authStore = new MockBlobStore();
blobMod.setTestStore(authStore);
const envAuth = { SECRET_MASTER_KEY: 'unit-test-master-key-123' };
const adminReq = (action, body, token) => new Request(`https://test.local/api/admin/config?action=${action}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { 'x-admin-token': token } : {}) },
  body: JSON.stringify(body || {}),
});
await ta('首次设置密码、登录并修改密码', async () => {
  const s0 = await adminMod.onRequest({ request: adminReq('authStatus'), env: envAuth });
  assert.equal((await s0.json()).initialized, false);
  const s1 = await adminMod.onRequest({ request: adminReq('setup', { password: 'StrongPass123' }), env: envAuth });
  const token = (await s1.json()).token;
  assert.ok(token);
  const s2 = await adminMod.onRequest({ request: adminReq('login', { password: 'StrongPass123' }), env: envAuth });
  assert.ok((await s2.json()).token);
  const s3 = await adminMod.onRequest({ request: adminReq('changePassword', { oldPassword: 'StrongPass123', newPassword: 'NewStrongPass456' }, token), env: envAuth });
  assert.ok((await s3.json()).token);
  const s4 = await adminMod.onRequest({ request: adminReq('login', { password: 'StrongPass123' }), env: envAuth });
  assert.equal(s4.status, 400);
});
await ta('渠道密钥加密存储且配置返回时脱敏', async () => {
  const token = (await (await adminMod.onRequest({ request: adminReq('login', { password: 'NewStrongPass456' }), env: envAuth })).json()).token;
  const secret = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=super-secret';
  const add = await adminMod.onRequest({ request: adminReq('addChannel', {
    id: 'encrypted_ch', channel: { type: 'wecom_webhook', name: '加密测试', value: secret },
  }, token), env: envAuth });
  assert.equal(add.status, 200);
  const cfg = await configMod.loadConfig(authStore);
  assert.notEqual(cfg.channels.encrypted_ch.value, secret);
  assert.equal(await cryptoMod.decryptSecret(cfg.channels.encrypted_ch.value, envAuth), secret);
  const get = await adminMod.onRequest({ request: adminReq('get', {}, token), env: envAuth });
  const returned = (await get.json()).config;
  assert.equal(returned.channels.encrypted_ch.value, undefined);
  assert.equal(returned.channels.encrypted_ch.hasValue, true);
});

console.log(`\n全部通过：${passed} 项测试 ✅\n`);
