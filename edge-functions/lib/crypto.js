// 加密工具：AES-GCM 加密渠道密钥 + HMAC 签发会话令牌
// 注意：主密钥来自环境变量 SECRET_MASTER_KEY，不写入 KV。
// KV 中只存密文；没有主密钥时无法解密，这是有意设计。

const enc = new TextEncoder();
const dec = new TextDecoder();

export function bytesToB64url(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlToBytes(str) {
  let s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function masterBytes(env) {
  const key = env && env.SECRET_MASTER_KEY;
  if (!key) {
    throw new Error('缺少环境变量 SECRET_MASTER_KEY：请在 EdgeOne 项目环境变量中配置一个长随机字符串');
  }
  return enc.encode(key);
}

async function importHmacKey(env) {
  return crypto.subtle.importKey('raw', masterBytes(env), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function importAesKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', masterBytes(env));
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

// ---- 渠道密钥加密 / 解密 ----

export async function encryptSecret(value, env) {
  if (value === null || value === undefined || value === '') return value;
  const plain = String(value);
  // 未配置主密钥时降级为明文存储（不推荐，文档会提示）
  if (!env || !env.SECRET_MASTER_KEY) return { v: 'plain', value: plain };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await importAesKey(env);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plain));
  return { v: 'aes-gcm', iv: bytesToB64url(iv), data: bytesToB64url(cipher) };
}

export async function decryptSecret(stored, env) {
  if (stored === null || stored === undefined) return '';
  if (typeof stored === 'string') return stored; // 旧版明文配置兼容
  if (stored.v === 'plain') return stored.value || '';
  if (stored.v === 'aes-gcm') {
    if (!env || !env.SECRET_MASTER_KEY) {
      throw new Error('缺少环境变量 SECRET_MASTER_KEY，无法解密已加密的渠道密钥');
    }
    const key = await importAesKey(env);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64urlToBytes(stored.iv) },
      key,
      b64urlToBytes(stored.data)
    );
    return dec.decode(plain);
  }
  return '';
}

// ---- 会话令牌 HMAC 签名 / 校验 ----

export async function signToken(payload, env) {
  const body = bytesToB64url(enc.encode(JSON.stringify(payload)));
  const key = await importHmacKey(env);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  return `${body}.${bytesToB64url(sig)}`;
}

export async function verifyToken(token, env) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 2) return null;
    const [body, sigPart] = parts;
    const key = await importHmacKey(env);
    const ok = await crypto.subtle.verify('HMAC', key, b64urlToBytes(sigPart), enc.encode(body));
    if (!ok) return null;
    return JSON.parse(dec.decode(b64urlToBytes(body)));
  } catch {
    return null;
  }
}
