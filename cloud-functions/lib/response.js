// 统一响应工具

const JSON_HEADERS = {
  'content-type': 'application/json; charset=UTF-8',
  'cache-control': 'no-store',
};

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

export function ok(data = { ok: true }) {
  return json(data, 200);
}

export function fail(message, status = 400, extra = {}) {
  return json({ ok: false, error: message, ...extra }, status);
}

// 允许 GET /api/status 等只读接口被浏览器直接查看
export function withCors(resp) {
  resp.headers.set('Access-Control-Allow-Origin', '*');
  return resp;
}

// 恒定时间比较，避免 timing 攻击
export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// 后台管理令牌（来自首次设置的管理密码派生的会话，或旧版 ADMIN_TOKEN 环境变量）
export function checkAdmin(request, env) {
  const expected = (env && env.ADMIN_TOKEN) || '';
  if (!expected) return false;
  const provided =
    request.headers.get('x-admin-token') ||
    new URL(request.url).searchParams.get('token') ||
    '';
  return constantTimeEqual(provided, expected);
}

export function requireAdmin(request, env) {
  return checkAdmin(request, env);
}

// 定时任务鉴权：配置了 CRON_TOKEN 才校验（兼容未配置时公网手动触发）
// 外部定时器（如腾讯云 SCF）通过 header 或 query 传递
export function checkCron(request, env) {
  const expected = (env && env.CRON_TOKEN) || '';
  if (!expected) return { required: false, ok: true };
  const provided =
    request.headers.get('x-cron-token') ||
    new URL(request.url).searchParams.get('cron_token') ||
    '';
  return { required: true, ok: constantTimeEqual(provided, expected) };
}
