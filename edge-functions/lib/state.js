// 状态机：只用「幂等时间戳」表达状态，不做 read-modify-write 计数器
// 这样可以容忍 KV 最终一致（最长 60s）和乱序执行，不会丢状态或重复告警。
//
// 语义：
//   lastOkAt   最近一次探测成功的时间
//   lastFailAt 最近一次探测失败的时间
//   lastAlertAt 最近一次发出告警的时间
//   lastRecoverAt 最近一次发出恢复通知的时间
//   alerting   当前是否处于告警态（true/false，只由本状态机写入）
//
// 判定：
//   告警  = lastFailAt > lastOkAt && now - lastOkAt >= alertDelay
//           && (now - lastAlertAt >= repeatMin) && !alerting
//   重发  = alerting && now - lastAlertAt >= repeatMin
//   恢复  = alerting && lastOkAt > lastFailAt && now - lastOkAt >= recoverConfirm
//
// 平台降级(L1 失败)或出口自检失败(L0 失败)时冻结判定，不推进失败时间。

import { safeKey, getJson, putJson, mergeMax, setOnce } from './kv.js';

export function stateKey(deviceId) {
  return `dev_${safeKey(deviceId)}_state`;
}

export function logKey(deviceId, ts) {
  return `log_${safeKey(deviceId)}_${String(ts).padStart(14, '0')}`;
}

export async function readState(kv, deviceId) {
  return (await getJson(kv, stateKey(deviceId))) || {};
}

// 初始化设备状态基线
export async function initState(kv, deviceId, now) {
  const key = stateKey(deviceId);
  const firstSeen = await setOnce(kv, key, 'firstSeenAt', now);
  const st = await getJson(kv, key);
  if (!st.lastOkAt || st.lastOkAt === 0) {
    // 新设备不因首次探测失败立刻告警，以 firstSeen 作为基线
    await mergeMax(kv, key, 'lastOkAt', firstSeen);
  }
  return { key, firstSeen };
}

export async function recordSuccess(kv, deviceId, now) {
  await mergeMax(kv, stateKey(deviceId), 'lastOkAt', now);
}

export async function recordFailure(kv, deviceId, now) {
  await mergeMax(kv, stateKey(deviceId), 'lastFailAt', now);
}

export async function setAlerting(kv, deviceId, value, now) {
  const key = stateKey(deviceId);
  const st = (await getJson(kv, key)) || {};
  st.alerting = !!value;
  if (value) {
    st.lastAlertAt = Math.max(Number(st.lastAlertAt) || 0, now);
  } else {
    st.lastRecoverAt = Math.max(Number(st.lastRecoverAt) || 0, now);
  }
  await putJson(kv, key, st);
}

// 本轮决策：返回 { action: 'none'|'alert'|'repeat'|'recover'|'frozen'|'skipped', reason }
export async function decide(kv, deviceId, { now, settings, probeOk, platformDegraded, selfOk }) {
  if (!selfOk) return { action: 'skipped', reason: 'L0 出口自检失败，本轮结果作废' };
  if (platformDegraded) return { action: 'frozen', reason: 'L1 飞牛平台降级，冻结设备判定' };

  const st = await readState(kv, deviceId);
  const alertDelayMs = (Number(settings.alertDelayMin) || 10) * 60 * 1000;
  const repeatMs = (Number(settings.repeatMin) || 60) * 60 * 1000;
  const recoverConfirmMs = (Number(settings.recoverConfirmMin) || 0) * 60 * 1000;

  const lastOkAt = Number(st.lastOkAt) || 0;
  const lastFailAt = Number(st.lastFailAt) || 0;
  const lastAlertAt = Number(st.lastAlertAt) || 0;
  const alerting = !!st.alerting;

  if (probeOk) {
    if (!alerting) return { action: 'none', reason: '探测正常' };
    if (now - lastOkAt < recoverConfirmMs) {
      return { action: 'none', reason: '恢复确认等待中' };
    }
    return { action: 'recover', reason: '连续探测成功，服务已恢复' };
  }

  // 当前探测失败
  const failDuration = now - lastOkAt;
  if (!alerting && failDuration < alertDelayMs) {
    return { action: 'none', reason: `失败未达阈值（${Math.floor(failDuration / 60000)}/${settings.alertDelayMin} 分钟）` };
  }
  if (now - lastAlertAt < repeatMs) {
    return { action: 'none', reason: '告警冷却期内' };
  }
  return {
    action: alerting ? 'repeat' : 'alert',
    reason: alerting ? '持续故障，重发提醒' : '连续失败达到告警阈值',
  };
}

// 写日志（append-only key，避免覆盖冲突）
export async function appendLog(kv, deviceId, entry) {
  const key = logKey(deviceId, entry.at || Date.now());
  await putJson(kv, key, entry);
  return key;
}

// 清理过期日志：保留最近 keep 条
export async function pruneLogs(kv, deviceId, keep = 120) {
  const prefix = `log_${safeKey(deviceId)}_`;
  let cursor;
  const all = [];
  do {
    const res = await kv.list({ prefix, limit: 256, cursor });
    all.push(...res.keys.map((k) => k.key));
    cursor = res.cursor;
  } while (cursor && all.length < 1000);
  if (all.length > keep) {
    const stale = all.sort().slice(0, all.length - keep);
    for (const k of stale) await kv.delete(k);
  }
}
