// 通知渠道适配器：企业微信群机器人（主）、PushPlus（备）、通用 Webhook（扩展）
// 路由策略：按设备绑定的渠道顺序发送，主渠道失败自动降级到备用渠道。

const MAX_MARKDOWN_BYTES = 3800; // 企微 markdown 上限 4096 字节，留余量

function byteLength(str) {
  return new TextEncoder().encode(str).length;
}

function truncate(str, maxBytes = MAX_MARKDOWN_BYTES) {
  if (byteLength(str) <= maxBytes) return str;
  let out = '';
  for (const ch of str) {
    if (byteLength(out + ch) > maxBytes) break;
    out += ch;
  }
  return out + '\n…（内容过长已截断）';
}

function fmtTime(ts) {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString();
  }
}

// 生成告警 / 恢复的 markdown 内容
export function formatMessage(event, device, results, settings) {
  const lines = [];
  if (event === 'alert') {
    lines.push(`## 【飞牛主机告警】${device.name}`);
  } else if (event === 'repeat') {
    lines.push(`## 【持续故障】${device.name}`);
  } else if (event === 'recover') {
    lines.push(`## 【恢复通知】${device.name}`);
  } else {
    lines.push(`## 【测试消息】${device.name}`);
  }

  lines.push(`> 时间：${fmtTime(Date.now())}（北京时间）`);

  if (event === 'recover') {
    lines.push('> 状态：**已恢复**，连续探测成功');
  } else if (event !== 'test') {
    lines.push(`> 状态：**离线**（连续失败超过 ${settings.alertDelayMin || 10} 分钟）`);
    lines.push('> 证据：');
    (results || []).filter((r) => !r.ok).forEach((r) => {
      const ev = r.evidence || {};
      let detail = `HTTP ${r.status}`;
      if (ev.code !== undefined) detail += ` / code=${ev.code}`;
      if (ev.serverGUID) detail += ` / GUID=${String(ev.serverGUID).slice(0, 8)}…`;
      if (r.reasons && r.reasons.length) detail += ` / ${r.reasons.join('；')}`;
      lines.push(`> - ${r.name}（${r.level || '-'}）：${detail}`);
    });
    lines.push('> 推测：主机死机或网络中断，请检查设备电源/网络');
  }

  lines.push(`\n设备 ID：\`${device.id}\``);
  return truncate(lines.join('\n'));
}

// 获取渠道密钥（来自环境变量，避免写入 KV / 代码仓库）
import { decryptSecret } from './crypto.js';

async function channelValue(channel, env) {
  if (env && channel.valueEnv && env[channel.valueEnv]) return env[channel.valueEnv];
  if (channel.value) return await decryptSecret(channel.value, env);
  return '';
}

// 单个渠道发送
async function sendOne(channel, env, payload) {
  const value = await channelValue(channel, env);
  if (!value) return { ok: false, error: `环境变量 ${channel.valueEnv} 未配置` };

  try {
    if (channel.type === 'wecom_webhook') {
      const resp = await fetch(value, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ msgtype: 'markdown', markdown: { content: payload.content } }),
        signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
      });
      const data = await resp.json();
      return data.errcode === 0
        ? { ok: true, detail: '企微机器人已送达' }
        : { ok: false, error: `企微返回 errcode=${data.errcode} ${data.errmsg || ''}` };
    }

    if (channel.type === 'pushplus') {
      const resp = await fetch('https://www.pushplus.plus/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: value,
          title: payload.title,
          content: payload.content,
          template: 'markdown',
        }),
        signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
      });
      const data = await resp.json();
      return data.code === 200
        ? { ok: true, detail: 'PushPlus 已送达' }
        : { ok: false, error: `PushPlus 返回 code=${data.code} ${data.msg || ''}` };
    }

    if (channel.type === 'custom_webhook') {
      const body = (channel.bodyTemplate || '{"title":"{{title}}","content":"{{content}}"}')
        .replaceAll('{{title}}', payload.title)
        .replaceAll('{{content}}', payload.content.replace(/"/g, '\\"').replace(/\n/g, '\\n'));
      const resp = await fetch(channel.url, {
        method: channel.method || 'POST',
        headers: { 'content-type': 'application/json', ...(channel.headers || {}) },
        body,
        signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
      });
      return resp.ok
        ? { ok: true, detail: `自定义 Webhook HTTP ${resp.status}` }
        : { ok: false, error: `自定义 Webhook HTTP ${resp.status}` };
    }

    return { ok: false, error: `未知渠道类型：${channel.type}` };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
}

// 向设备绑定的渠道发送，主渠道失败自动降级
export async function notifyDevice(cfg, device, env, { event, results }) {
  const titleMap = {
    alert: `【离线】${device.name}`,
    repeat: `【持续故障】${device.name}`,
    recover: `【恢复】${device.name}`,
    test: `【测试】${device.name}`,
  };
  const payload = {
    title: titleMap[event] || `【通知】${device.name}`,
    content: formatMessage(event, device, results, cfg.settings || {}),
  };

  const channelIds = device.channels || Object.keys(cfg.channels);
  const attempts = [];
  for (const cid of channelIds) {
    const channel = cfg.channels[cid];
    if (!channel) continue;
    if (channel.enabled === false) {
      attempts.push({ id: cid, ok: false, error: '渠道已禁用' });
      continue;
    }
    const res = await sendOne(channel, env, payload);
    attempts.push({ id: cid, ok: res.ok, detail: res.detail, error: res.error });
    if (res.ok) break; // 成功即停止降级
  }

  return {
    delivered: attempts.some((a) => a.ok),
    attempts,
    payload,
  };
}
