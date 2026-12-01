// KV 适配层
// EdgeOne KV 命名空间的变量名由控制台绑定时指定（例如 monitor_kv）。
// 运行时该命名空间作为全局变量注入，同时也可能出现在 env 上。
// 注意：EdgeOne KV 的 key 仅允许 数字 / 字母 / 下划线，长度 <= 512B。

const DEFAULT_BINDING = 'monitor_kv';

export function getKv(env = {}) {
  const binding = env.KV_BINDING || DEFAULT_BINDING;
  const kv = globalThis[binding] || env[binding];
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') {
    throw new Error(
      `KV 未绑定：请在 EdgeOne 控制台创建 KV 命名空间并绑定到项目，变量名 ${binding}`
    );
  }
  return kv;
}

// EdgeOne KV key 仅允许 [A-Za-z0-9_]，其余字符替换为下划线
export function safeKey(part) {
  return String(part).replace(/[^A-Za-z0-9_]/g, '_').slice(0, 120);
}

export async function getJson(kv, key) {
  const raw = await kv.get(key, { type: 'text' });
  if (raw == null) return null;
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

export async function putJson(kv, key, value) {
  await kv.put(key, JSON.stringify(value));
}

// 幂等合并：把数值字段更新为 max(旧值, 新值)，避免乱序覆盖导致的倒退
export async function mergeMax(kv, key, field, timestamp) {
  const current = (await getJson(kv, key)) || {};
  const prev = Number(current[field]) || 0;
  if (timestamp > prev) {
    current[field] = timestamp;
    await putJson(kv, key, current);
  }
  return Math.max(prev, Number(timestamp) || 0);
}

// 读取一个存在则保留原值的字段（用于 firstSeen 等只写一次的字段）
export async function setOnce(kv, key, field, value) {
  const current = (await getJson(kv, key)) || {};
  if (current[field] === undefined) {
    current[field] = value;
    await putJson(kv, key, current);
  }
  return current[field];
}
