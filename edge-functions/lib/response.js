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

// 恒定时间比较，避免 timing 攻击；token 来自环境变量 ADMIN_TOKEN
export function checkAdmin(request, env) {
  const expected = (env && env.ADMIN_TOKEN) || '';
  if (!expected) return false;
  const provided =
    request.headers.get('x-admin-token') ||
    new URL(request.url).searchParams.get('token') ||
    '';
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < provided.length; i++) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export function requireAdmin(request, env) {
  return checkAdmin(request, env);
}
