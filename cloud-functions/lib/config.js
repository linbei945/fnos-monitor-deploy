// 配置读写与校验：多设备、多渠道，全部存放在 Blob 的单个 JSON 对象中
import { readJson, writeJson } from './blob.js';

export const CONFIG_KEY = 'config_main';
export const CONFIG_VERSION = 1;

// 首次部署的默认配置：已按实测结果预置 linbei945 设备
export function defaultConfig() {
  const now = Date.now();
  return {
    version: CONFIG_VERSION,
    createdAt: now,
    updatedAt: now,
    settings: {
      intervalSec: 300,          // 期望探测间隔（仅说明用，实际由 edgeone.json 控制）
      alertDelayMin: 10,         // 连续失败超过 10 分钟才告警（≈2 个探测周期）
      repeatMin: 60,             // 持续故障每 60 分钟重发一次
      recoverConfirmMin: 0,      // 恢复确认延迟（分钟），0 表示首次成功即恢复
      observeMode: true,         // 观察模式：只记录不推送，标定完成后改为 false
    },
    devices: [
      {
        id: 'linbei945',
        name: '客厅飞牛主机',
        enabled: true,
        probes: [
          {
            id: 'platform',
            name: '飞牛云服务',
            level: 'L1',
            url: 'https://fnos.net/linbei945',
            expect: { status: [200], bodyHasAny: ['FN Connect', 'fnOS', '飞牛'] },
          },
          {
            id: 'web',
            name: '设备 Web 入口',
            level: 'L2',
            url: 'https://linbei945.fnos.net/',
            expect: { status: [200], bodyHasAny: ['fnOS', '飞牛'] },
          },
          {
            id: 'music_api',
            name: '影视后端服务',
            level: 'L3',
            url: 'https://linbei945.fnos.net/music/api/v1/sys/config',
            expect: {
              status: [200],
              jsonEquals: { code: 0, 'data.serverGUID': 'e6bd1a993c9949b4b6d84472aa13b511' },
            },
          },
        ],
        channels: ['wecom_main', 'pushplus_backup'],
      },
    ],
    channels: {
      wecom_main: {
        type: 'wecom_webhook',
        name: '企业微信群机器人（主）',
        enabled: true,
        valueEnv: 'WECOM_WEBHOOK_URL',
      },
      pushplus_backup: {
        type: 'pushplus',
        name: 'PushPlus（备用）',
        enabled: true,
        valueEnv: 'PUSHPLUS_TOKEN',
      },
    },
  };
}

export async function loadConfig(store) {
  const cfg = await readJson(store, CONFIG_KEY);
  if (!cfg || !Array.isArray(cfg.devices) || typeof cfg.channels !== 'object') {
    return null;
  }
  return cfg;
}

export async function ensureConfig(store) {
  let cfg = await loadConfig(store);
  if (!cfg) {
    cfg = defaultConfig();
    await saveConfig(store, cfg);
  }
  return cfg;
}

export async function saveConfig(store, cfg) {
  cfg.updatedAt = Date.now();
  cfg.version = CONFIG_VERSION;
  await writeJson(store, CONFIG_KEY, cfg);
  return cfg;
}

// ---- 校验 ----

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

export function validateDevice(device, cfg) {
  assert(device && typeof device === 'object', '设备必须是对象');
  assert(device.id && /^[A-Za-z0-9_]+$/.test(device.id), '设备 id 只能包含字母、数字、下划线');
  assert(device.name && typeof device.name === 'string', '设备 name 必填');
  assert(Array.isArray(device.probes) && device.probes.length > 0, '设备至少需要一个探针');
  device.probes.forEach((p, i) => {
    assert(p.id && /^[A-Za-z0-9_]+$/.test(p.id), `探针 ${i} 的 id 只能包含字母、数字、下划线`);
    assert(/^https?:\/\//i.test(p.url || ''), `探针 ${p.id} 的 url 必须以 http(s):// 开头`);
    assert(p.expect && Array.isArray(p.expect.status), `探针 ${p.id} 缺少 expect.status`);
  });
  if (device.channels !== undefined) {
    assert(Array.isArray(device.channels), 'channels 必须是数组');
    device.channels.forEach((cid) => {
      assert(cfg.channels[cid], `未知渠道：${cid}`);
    });
  }
  return true;
}

export function validateChannel(channel) {
  assert(channel && typeof channel === 'object', '渠道必须是对象');
  assert(
    ['wecom_webhook', 'pushplus', 'custom_webhook'].includes(channel.type),
    '渠道 type 必须是 wecom_webhook / pushplus / custom_webhook'
  );
  assert(channel.name && typeof channel.name === 'string', '渠道 name 必填');
  const hasEnv = !!channel.valueEnv;
  const hasValue = channel.value !== undefined && channel.value !== null && channel.value !== '';
  assert(
    hasEnv || hasValue || channel.hasValue === true,
    '渠道必须填写密钥值，或填写存放密钥的环境变量名 valueEnv'
  );
  if (hasEnv) {
    assert(/^[A-Za-z0-9_]+$/.test(channel.valueEnv), 'valueEnv 只能包含字母、数字、下划线');
  }
  if (channel.type === 'custom_webhook') {
    assert(/^https?:\/\//i.test(channel.url || ''), 'custom_webhook 需要 url');
  }
  return true;
}

// ---- 设备 CRUD ----

export function upsertDevice(cfg, device, { replace = false } = {}) {
  validateDevice(device, cfg);
  const idx = cfg.devices.findIndex((d) => d.id === device.id);
  if (idx === -1) {
    cfg.devices.push(device);
  } else if (replace) {
    cfg.devices[idx] = device;
  } else {
    cfg.devices[idx] = { ...cfg.devices[idx], ...device };
  }
  return cfg;
}

export function removeDevice(cfg, deviceId) {
  const before = cfg.devices.length;
  cfg.devices = cfg.devices.filter((d) => d.id !== deviceId);
  return cfg.devices.length < before;
}

// ---- 渠道 CRUD ----

export function upsertChannel(cfg, id, channel, { replace = false } = {}) {
  validateChannel(channel);
  assert(/^[A-Za-z0-9_]+$/.test(id), '渠道 id 只能包含字母、数字、下划线');
  if (!replace && cfg.channels[id]) {
    cfg.channels[id] = { ...cfg.channels[id], ...channel };
  } else {
    cfg.channels[id] = { id, ...channel };
  }
  // 同步更新设备上的渠道引用（若 id 变更场景）
  return cfg;
}

export function removeChannel(cfg, channelId) {
  if (!cfg.channels[channelId]) return false;
  delete cfg.channels[channelId];
  cfg.devices.forEach((d) => {
    d.channels = (d.channels || []).filter((c) => c !== channelId);
  });
  return true;
}
