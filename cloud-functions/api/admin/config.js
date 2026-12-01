// 配置管理 API：认证、增删设备、增删渠道、切换模式、测试推送
// 认证：优先后台设置的密码（Blob 中 PBKDF2 哈希 + HMAC 会话令牌），兼容旧版 ADMIN_TOKEN 环境变量

import { getStore } from '../../lib/blob.js';
import { ensureConfig, saveConfig, upsertDevice, removeDevice, upsertChannel, removeChannel } from '../../lib/config.js';
import { encryptSecret } from '../../lib/crypto.js';
import { authStatus, setupPassword, login, changePassword, requireAdmin } from '../../lib/auth.js';
import { json, ok, fail } from '../../lib/response.js';
import { notifyDevice } from '../../lib/notify.js';

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

// 返回给后台的配置要脱敏：绝不回传渠道密钥（明文或密文）
function sanitizeConfig(cfg) {
  const copy = JSON.parse(JSON.stringify(cfg || {}));
  if (copy.channels && typeof copy.channels === 'object') {
    for (const ch of Object.values(copy.channels)) {
      const hasValue = ch.value !== undefined && ch.value !== null && ch.value !== '';
      delete ch.value;
      ch.hasValue = hasValue;
    }
  }
  return copy;
}

// 保存渠道时：新填的密钥先加密；留空则保留原有密钥
async function prepareChannel(channel, existing, env) {
  const next = { ...channel };
  if (typeof next.value === 'string' && next.value.trim() === '') delete next.value;
  if (!next.value && existing && existing.value) next.value = existing.value;
  if (next.value) next.value = await encryptSecret(next.value, env);
  return next;
}

const PUBLIC_ACTIONS = ['authStatus', 'setup', 'login'];

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  // Request body 只能读取一次，先读一次再取 action
  const body = request.method !== 'GET' ? await readBody(request) : {};
  const action = url.searchParams.get('action') || body.action;

  let store;
  try {
    store = await getStore();
  } catch (err) {
    return fail(String(err.message || err), 500);
  }

  try {
    if (!PUBLIC_ACTIONS.includes(action)) {
      if (!(await requireAdmin(request, env, store))) return fail('未授权：请先登录或输入正确的管理令牌', 401);
    }

    const cfg = await ensureConfig(store);

    switch (action) {
      case 'authStatus':
        return ok(await authStatus(store));

      case 'setup': {
        const res = await setupPassword(store, body.password, env);
        return ok(res);
      }

      case 'login': {
        const res = await login(store, body.password, env);
        return ok(res);
      }

      case 'changePassword': {
        const res = await changePassword(store, body.oldPassword, body.newPassword, env);
        return ok(res);
      }

      case 'get':
        return ok({ config: sanitizeConfig(cfg) });

      case 'addDevice': {
        upsertDevice(cfg, body.device, { replace: false });
        await saveConfig(store, cfg);
        return ok({ message: '设备已添加/更新', device: body.device });
      }

      case 'updateDevice': {
        upsertDevice(cfg, body.device, { replace: true });
        await saveConfig(store, cfg);
        return ok({ message: '设备已全量更新', device: body.device });
      }

      case 'deleteDevice': {
        const removed = removeDevice(cfg, body.id);
        if (!removed) return fail('未找到设备', 404);
        await saveConfig(store, cfg);
        return ok({ message: `设备 ${body.id} 已删除` });
      }

      case 'addChannel': {
        const channel = await prepareChannel(body.channel || {}, cfg.channels[body.id], env);
        upsertChannel(cfg, body.id, channel, { replace: false });
        await saveConfig(store, cfg);
        return ok({ message: '渠道已添加/更新', id: body.id });
      }

      case 'updateChannel': {
        const channel = await prepareChannel(body.channel || {}, cfg.channels[body.id], env);
        upsertChannel(cfg, body.id, channel, { replace: true });
        await saveConfig(store, cfg);
        return ok({ message: '渠道已全量更新', id: body.id });
      }

      case 'deleteChannel': {
        const removed = removeChannel(cfg, body.id);
        if (!removed) return fail('未找到渠道', 404);
        await saveConfig(store, cfg);
        return ok({ message: `渠道 ${body.id} 已删除` });
      }

      case 'setMode': {
        if (!['observe', 'alert'].includes(body.mode)) return fail('mode 必须是 observe 或 alert');
        cfg.settings.observeMode = body.mode === 'observe';
        await saveConfig(store, cfg);
        return ok({ message: `已切换到${cfg.settings.observeMode ? '观察' : '告警'}模式` });
      }

      case 'setSettings': {
        cfg.settings = { ...cfg.settings, ...body.settings };
        await saveConfig(store, cfg);
        return ok({ message: '全局参数已更新', settings: cfg.settings });
      }

      case 'testNotify': {
        const device = cfg.devices.find((d) => d.id === body.id);
        if (!device) return fail('未找到设备', 404);
        const results = await notifyDevice(cfg, device, env, { event: 'test', results: [] });
        return ok({ message: '测试推送完成', ...results, note: 'content 为实际发出的 markdown，可据此检查格式' });
      }

      default:
        return fail('未知 action', 400, {
          actions: ['authStatus', 'setup', 'login', 'changePassword', 'get', 'addDevice', 'updateDevice', 'deleteDevice', 'addChannel', 'updateChannel', 'deleteChannel', 'setMode', 'setSettings', 'testNotify'],
        });
    }
  } catch (err) {
    return fail(String(err && err.message || err), 400);
  }
}

// 兼容只识别默认导出的部署形态
export default onRequest;
