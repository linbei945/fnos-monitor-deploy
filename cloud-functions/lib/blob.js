// Blob 数据访问模块（原生语义）
// 直接使用 @edgeone/pages-blob 的 Store：set / get / delete / list。
// 命名空间 fnos-monitor 由 getStore() 首次调用时自动创建，无需在控制台申请或绑定。
//
// 所有读取强制传 consistency: 'strong'，保证状态机读到的是刚写入的最新值。
// 所有读取锁死在单个 store 上，不再有任何 KV 兼容层或最终一致假设。

const STORE_NAME = 'fnos-monitor';

// 依赖注入：仅用于本地自测，注入一个实现原生 Blob 接口的 mock store。
// 生产环境走真实 SDK（动态 import，便于在无依赖环境下跑测试）。
let injectedStore = null;
export function setTestStore(store) { injectedStore = store; }

export async function getStore() {
  if (injectedStore) return injectedStore;
  const { getStore: sdkGetStore } = await import('@edgeone/pages-blob');
  return sdkGetStore(STORE_NAME);
}

// ---- 原生读写封装（保留强一致语义）----

export async function readText(store, key) {
  return store.get(key, { type: 'text', consistency: 'strong' });
}

export async function readJson(store, key) {
  const raw = await store.get(key, { type: 'json', consistency: 'strong' });
  return raw == null ? null : raw;
}

export async function writeText(store, key, value) {
  await store.set(key, String(value));
}

export async function writeJson(store, key, value) {
  await store.set(key, JSON.stringify(value));
}

export async function remove(store, key) {
  await store.delete(key);
}

// 列出指定前缀下的所有 key（Blob 的 list 默认自动聚合全部分页）。
// 返回字典序排序的字符串数组：key 内含时间戳，字典序即时间序。
export async function listKeys(store, prefix = '') {
  const res = await store.list({ prefix, consistency: 'strong' });
  return (res.blobs || []).map((b) => b.key).sort();
}

// ---- 领域级幂等合并（业务语义，非存储适配）----

// 把数值字段更新为 max(旧值, 新值)，避免乱序覆盖导致状态倒退。
export async function mergeMax(store, key, field, timestamp) {
  const current = (await readJson(store, key)) || {};
  const prev = Number(current[field]) || 0;
  if (timestamp > prev) {
    current[field] = timestamp;
    await writeJson(store, key, current);
  }
  return Math.max(prev, Number(timestamp) || 0);
}

// 读取一个存在则保留原值的字段（用于 firstSeen 等只写一次的字段）。
export async function setOnce(store, key, field, value) {
  const current = (await readJson(store, key)) || {};
  if (current[field] === undefined) {
    current[field] = value;
    await writeJson(store, key, current);
  }
  return current[field];
}

// 保持与旧版一致的 key 命名约定（数字/字母/下划线），便于排序与兼容。
export function safeKey(part) {
  return String(part).replace(/[^A-Za-z0-9_]/g, '_').slice(0, 120);
}
