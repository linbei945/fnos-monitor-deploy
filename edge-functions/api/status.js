// 状态查询接口：查看各设备当前状态、最近日志、看门狗健康度
// 鉴权同管理接口（避免设备状态与探针 URL 泄露）

import { getKv, safeKey, getJson } from '../../lib/kv.js';
import { ensureConfig } from '../../lib/config.js';
import { readState, stateKey } from '../../lib/state.js';
import { json, fail, ok } from '../../lib/response.js';
import { requireAdmin } from '../../lib/auth.js';

export async function onRequestGet(context) {
  const { request, env } = context;

  let kv;
  try {
    kv = getKv(env);
  } catch (err) {
    return fail(String(err.message || err), 500);
  }

  if (!(await requireAdmin(request, env, kv))) return fail('未授权：请先登录', 401);

  const cfg = await ensureConfig(kv);
  const url = new URL(request.url);
  const deviceId = url.searchParams.get('device');

  const lastRunAt = Number(await kv.get('sys_last_run')) || 0;
  const watchdog = {
    lastRunAt,
    staleMin: lastRunAt ? Math.round((Date.now() - lastRunAt) / 60000) : null,
    healthy: lastRunAt ? Date.now() - lastRunAt < 15 * 60 * 1000 : false,
  };

  if (deviceId) {
    const state = await readState(kv, deviceId);
    const prefix = `log_${safeKey(deviceId)}_`;
    const list = await kv.list({ prefix, limit: 20 });
    const logs = [];
    for (const item of list.keys.slice(-10).reverse()) {
      const entry = await getJson(kv, item.key);
      if (entry) logs.push(entry);
    }
    return ok({ device: deviceId, state, logs, watchdog, config: cfg.settings });
  }

  const devices = [];
  for (const d of cfg.devices) {
    devices.push({ id: d.id, name: d.name, enabled: d.enabled !== false, state: await readState(kv, d.id) });
  }
  return ok({ mode: cfg.settings.observeMode ? 'observe' : 'alert', watchdog, devices });
}

// 兼容只识别默认导出的部署形态
export default onRequestGet;
