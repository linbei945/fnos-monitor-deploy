// 腾讯云 SCF 定时触发器：每 5 分钟调用 EdgeOne 的 /api/cron/check
// 运行时：Node.js 18+（内置 fetch）。入口：index.main_handler
// 只做一件事：POST 目标 URL，带 x-cron-token；记录结果。判定逻辑全在 EdgeOne 侧。

const https = require('https');
const http = require('http');

/**
 * SCF 入口函数
 * @param {object} event  定时触发事件（内容不用管）
 * @param {object} context SCF 上下文
 */
exports.main_handler = async (event, context) => {
  const url = process.env.CHECK_URL || '';
  const token = process.env.CRON_TOKEN || '';

  if (!url) {
    console.error('[fnos-timer] CHECK_URL 未配置');
    return { ok: false, error: 'CHECK_URL 未配置' };
  }

  const body = JSON.stringify({
    source: 'scf-timer',
    requestId: context && context.requestId ? context.requestId : '',
    triggerTime: new Date().toISOString(),
  });

  const headers = {
    'content-type': 'application/json',
    'user-agent': 'fnos-monitor-timer/1.0',
  };
  if (token) headers['x-cron-token'] = token;

  try {
    const { statusCode, responseBody } = await post(url, body, headers);
    console.log(`[fnos-timer] ${new Date().toISOString()} HTTP ${statusCode} ${responseBody.slice(0, 500)}`);

    // 非 2xx 视为失败，让 SCF 日志可见（配合云监控告警可进一步通知）
    if (statusCode < 200 || statusCode >= 300) {
      console.error(`[fnos-timer] 目标返回异常状态 ${statusCode}`);
      return { ok: false, statusCode, body: responseBody.slice(0, 1000) };
    }

    let parsed = null;
    try { parsed = JSON.parse(responseBody); } catch (e) { /* 保留原文 */ }
    return {
      ok: !!(parsed && parsed.ok),
      statusCode,
      devices: parsed && Array.isArray(parsed.devices)
        ? parsed.devices.map((d) => ({ id: d.id, ok: d.ok, action: d.action }))
        : [],
      raw: responseBody.slice(0, 1000),
    };
  } catch (err) {
    console.error('[fnos-timer] 请求失败：' + (err && err.message || err));
    return { ok: false, error: String(err && err.message || err) };
  }
};

function post(url, body, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || undefined,
      path: u.pathname + (u.search || ''),
      method: 'POST',
      headers: { ...headers, 'content-length': Buffer.byteLength(body) },
      timeout: 50000,
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; if (data.length > 200000) req.destroy(); });
      res.on('end', () => resolve({ statusCode: res.statusCode, responseBody: data }));
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}
