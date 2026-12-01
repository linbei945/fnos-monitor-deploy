// 配置管理 API：增删设备、增删渠道、切换观察模式、测试推送
// 鉴权：请求头 X-Admin-Token 或 ?token=xxx，与环境变量 ADMIN_TOKEN 比对

import { getKv } from '../../lib/kv.js';
import { ensureConfig, saveConfig, upsertDevice, removeDevice, upsertChannel, removeChannel } from '../../lib/config.js';
import { checkAdmin, json, ok, fail } from '../../lib/response.js';
import { notifyDevice } from '../../lib/notify.js';

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  if (!checkAdmin(request, env)) return fail('未授权：ADMIN_TOKEN 不匹配', 401);

  let kv;
  try {
    kv = getKv(env);
  } catch (err) {
    return fail(String(err.message || err), 500);
  }

  const cfg = await ensureConfig(kv);
  const url = new URL(request.url);
  // Request body 只能读取一次，先读一次再取 action
  const body = request.method !== 'GET' ? await readBody(request) : {};
  const action = url.searchParams.get('action') || body.action;

  try {
    switch (action) {
      case 'get':
        return ok({ config: cfg });

      case 'addDevice': {
        upsertDevice(cfg, body.device, { replace: false });
        await saveConfig(kv, cfg);
        return ok({ message: '设备已添加/更新', device: body.device });
      }

      case 'updateDevice': {
        upsertDevice(cfg, body.device, { replace: true });
        await saveConfig(kv, cfg);
        return ok({ message: '设备已全量更新', device: body.device });
      }

      case 'deleteDevice': {
        const removed = removeDevice(cfg, body.id);
        if (!removed) return fail('未找到设备', 404);
        await saveConfig(kv, cfg);
        return ok({ message: `设备 ${body.id} 已删除` });
      }

      case 'addChannel': {
        upsertChannel(cfg, body.id, body.channel, { replace: false });
        await saveConfig(kv, cfg);
        return ok({ message: '渠道已添加/更新', id: body.id });
      }

      case 'updateChannel': {
        upsertChannel(cfg, body.id, body.channel, { replace: true });
        await saveConfig(kv, cfg);
        return ok({ message: '渠道已全量更新', id: body.id });
      }

      case 'deleteChannel': {
        const removed = removeChannel(cfg, body.id);
        if (!removed) return fail('未找到渠道', 404);
        await saveConfig(kv, cfg);
        return ok({ message: `渠道 ${body.id} 已删除` });
      }

      case 'setMode': {
        if (!['observe', 'alert'].includes(body.mode)) return fail('mode 必须是 observe 或 alert');
        cfg.settings.observeMode = body.mode === 'observe';
        await saveConfig(kv, cfg);
        return ok({ message: `已切换到${cfg.settings.observeMode ? '观察' : '告警'}模式` });
      }

      case 'setSettings': {
        cfg.settings = { ...cfg.settings, ...body.settings };
        await saveConfig(kv, cfg);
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
          actions: ['get', 'addDevice', 'updateDevice', 'deleteDevice', 'addChannel', 'updateChannel', 'deleteChannel', 'setMode', 'setSettings', 'testNotify'],
        });
    }
  } catch (err) {
    return fail(String(err && err.message || err), 400);
  }
}

// 兼容只识别默认导出的部署形态
export default onRequest;
