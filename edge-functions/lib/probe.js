// 探测器：对单个 URL 发起请求并按 expect 规则断言

const DEFAULT_TIMEOUT_MS = 12000;

function getByPath(obj, path) {
  if (!path) return obj;
  return String(path)
    .split('.')
    .reduce((cur, key) => (cur == null ? undefined : cur[key]), obj);
}

function checkExpect(expect, { status, text, json }) {
  const reasons = [];

  if (Array.isArray(expect.status) && !expect.status.includes(status)) {
    reasons.push(`HTTP ${status}，期望 ${expect.status.join('/')}`);
  }
  if (expect.statusMin != null && status < expect.statusMin) {
    reasons.push(`HTTP ${status} < 期望最小值 ${expect.statusMin}`);
  }
  if (expect.bodyHasAny && Array.isArray(expect.bodyHasAny)) {
    const hit = expect.bodyHasAny.some((kw) => text.includes(kw));
    if (!hit) reasons.push(`正文不含关键词：${expect.bodyHasAny.join(' / ')}`);
  }
  if (expect.bodyNotAny && Array.isArray(expect.bodyNotAny)) {
    const hit = expect.bodyNotAny.find((kw) => text.includes(kw));
    if (hit) reasons.push(`正文含禁用关键词：${hit}`);
  }
  if (expect.jsonEquals && typeof expect.jsonEquals === 'object') {
    if (json == null) {
      reasons.push('响应不是合法 JSON');
    } else {
      for (const [path, expected] of Object.entries(expect.jsonEquals)) {
        const actual = getByPath(json, path);
        if (actual !== expected) {
          reasons.push(`${path}=${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
        }
      }
    }
  }

  return reasons;
}

// 对单个探针执行一次探测
export async function runProbe(probe, options = {}) {
  const timeoutMs = options.timeoutMs || probe.timeoutMs || DEFAULT_TIMEOUT_MS;
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let status = 0;
  let text = '';
  let json = null;
  let fetchError = null;

  try {
    const resp = await fetch(probe.url, {
      method: probe.method || 'GET',
      redirect: probe.redirect || 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': 'fnos-edge-monitor/1.0',
        accept: '*/*',
        ...(probe.headers || {}),
      },
    });
    status = resp.status;
    text = await resp.text();
    if (text.length > 200000) text = text.slice(0, 200000); // 防止超大响应占用内存
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  } catch (err) {
    fetchError = err && err.name === 'AbortError' ? `超时 >${timeoutMs}ms` : String(err && err.message || err);
  } finally {
    clearTimeout(timer);
  }

  const elapsedMs = Date.now() - started;
  const reasons = fetchError ? [fetchError] : checkExpect(probe.expect || {}, { status, text, json });
  const ok = reasons.length === 0;

  return {
    id: probe.id,
    name: probe.name || probe.id,
    level: probe.level || '',
    url: probe.url,
    ok,
    status,
    elapsedMs,
    reasons,
    // 关键证据：JSON 接口优先回传 code/serverGUID，便于告警文案
    evidence: json
      ? { code: json.code, serverGUID: json.data && json.data.serverGUID }
      : { snippet: text.slice(0, 80) },
  };
}

// 对一台设备的全部探针执行探测
export async function probeDevice(device, options = {}) {
  const results = [];
  for (const probe of device.probes) {
    results.push(await runProbe(probe, options));
  }
  return results;
}

// L0 自检：确认云端函数出口网络正常（失败则本轮作废，不告警）
export async function selfCheck(options = {}) {
  const probe = {
    id: 'l0_self',
    url: options.url || 'https://www.baidu.com',
    expect: { statusMin: 200, bodyHasAny: ['百度', 'baidu', 'Baidu'] },
    timeoutMs: 8000,
  };
  return runProbe(probe);
}

// 汇总设备探测结果：L1 失败视为平台降级（冻结判定）
export function summarize(results) {
  const l1 = results.filter((r) => r.level === 'L1');
  const platformDegraded = l1.length > 0 && l1.some((r) => !r.ok);
  const deviceFailed = results.some((r) => !r.ok);
  return { platformDegraded, deviceFailed, allOk: !deviceFailed };
}
