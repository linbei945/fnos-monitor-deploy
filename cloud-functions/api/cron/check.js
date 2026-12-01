// 定时任务入口：每 5 分钟由 edgeone.json schedules 触发
// 处理流程：L0 出口自检 -> 加载配置 -> 逐设备探测 -> 状态判定 -> 观测日志 / 告警推送

import { getStore, writeText } from '../../lib/blob.js';
import { ensureConfig } from '../../lib/config.js';
import { runProbe, probeDevice, summarize, selfCheck } from '../../lib/probe.js';
import {
  initState, recordSuccess, recordFailure, decide, setAlerting, appendLog, pruneLogs,
} from '../../lib/state.js';
import { notifyDevice } from '../../lib/notify.js';
import { json, checkCron } from '../../lib/response.js';

export async function onRequestPost(context) {
  const { request, env } = context;

  // 外部定时器鉴权：配置 CRON_TOKEN 后必须提供，防止端点被公网滥用
  const cron = checkCron(request, env);
  if (!cron.ok) {
    return json({ ok: false, error: '未授权：cron token 无效' }, 401);
  }

  const now = Date.now();
  let store;
  try {
    store = await getStore();
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 500);
  }

  // 看门狗：记录本轮执行时间，用于发现定时任务自身停摆
  await writeText(store, 'sys_last_run', now);

  const cfg = await ensureConfig(store);
  const settings = cfg.settings || {};
  const observe = settings.observeMode !== false; // 默认观察模式，防止未标定就误报

  // L0 自检：出口网络异常时本轮作废，避免误判设备离线
  const l0 = await selfCheck();
  if (!l0.ok) {
    await writeText(store, 'sys_last_selfcheck_fail', JSON.stringify({ at: now, reasons: l0.reasons }));
    return json({ ok: false, skipped: true, reason: 'L0 出口自检失败', l0 });
  }

  const summary = { ok: true, at: now, mode: observe ? 'observe' : 'alert', devices: [] };

  for (const device of cfg.devices) {
    if (device.enabled === false) {
      summary.devices.push({ id: device.id, skipped: true, reason: '设备已禁用' });
      continue;
    }

    try {
      await initState(store, device.id, now);

      const results = await probeDevice(device);
      const { platformDegraded, allOk } = summarize(results);
      const decision = await decide(store, device.id, {
        now, settings, probeOk: allOk, platformDegraded, selfOk: l0.ok,
      });

      const logEntry = {
        at: now,
        ok: allOk,
        action: decision.action,
        reason: decision.reason,
        probes: results.map((r) => ({ id: r.id, level: r.level, ok: r.ok, status: r.status, reasons: r.reasons })),
      };
      await appendLog(store, device.id, logEntry);
      await pruneLogs(store, device.id, 120);

      let notifyResult = null;
      if (!observe) {
        // 只有非观察模式才推进告警状态并发送通知
        if (allOk) {
          await recordSuccess(store, device.id, now);
          if (decision.action === 'recover') {
            await setAlerting(store, device.id, false, now);
            notifyResult = await notifyDevice(cfg, device, env, { event: 'recover', results });
          }
        } else if (!platformDegraded) {
          await recordFailure(store, device.id, now);
          if (decision.action === 'alert' || decision.action === 'repeat') {
            await setAlerting(store, device.id, true, now);
            notifyResult = await notifyDevice(cfg, device, env, { event: decision.action, results });
          }
        }
      } else {
        // 观察模式：仅记录时间戳，不改变告警态、不推送
        if (allOk) await recordSuccess(store, device.id, now);
        else if (!platformDegraded) await recordFailure(store, device.id, now);
      }

      summary.devices.push({
        id: device.id,
        name: device.name,
        ok: allOk,
        platformDegraded,
        action: decision.action,
        reason: decision.reason,
        notified: notifyResult ? notifyResult.delivered : false,
        probes: results.map((r) => ({ id: r.id, ok: r.ok, status: r.status, elapsedMs: r.elapsedMs })),
      });
    } catch (err) {
      summary.devices.push({ id: device.id, error: String(err && err.message || err) });
    }
  }

  return json(summary);
}

// 支持手动触发（浏览器或 curl 访问），便于部署后立即验证
export const onRequestGet = onRequestPost;

// 兼容只识别默认导出的部署形态
export default onRequestPost;
