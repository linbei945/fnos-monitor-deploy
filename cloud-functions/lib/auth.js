// 后台认证：密码首次设置 / 登录 / 修改密码，均存 Blob（PBKDF2 哈希，不存明文）
// 会话令牌为 HMAC 签名，无需在 Blob 中写入 session，读取走强一致，避免 401 抖动。
// 兼容旧版：若仍配置环境变量 ADMIN_TOKEN，继续接受它作为管理员令牌。

import { readJson, writeJson } from './blob.js';
import { signToken, verifyToken, bytesToB64url, b64urlToBytes } from './crypto.js';
import { checkAdmin } from './response.js';

const AUTH_KEY = 'sys_admin_auth';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PBKDF2_ITERATIONS = 60000;
const enc = new TextEncoder();

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function validatePassword(password) {
  assert(typeof password === 'string' && password.length >= 8, '密码至少 8 位');
  assert(password.length <= 128, '密码不能超过 128 位');
}

async function derive(password, saltBytes) {
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    baseKey,
    256
  );
  return bytesToB64url(bits);
}

function extractToken(request) {
  const url = new URL(request.url);
  const auth = request.headers.get('authorization') || '';
  return (
    request.headers.get('x-admin-token') ||
    (auth.startsWith('Bearer ') ? auth.slice(7).trim() : '') ||
    url.searchParams.get('token') ||
    ''
  );
}

function readAuth(store) {
  return readJson(store, AUTH_KEY);
}

export async function authStatus(store) {
  const rec = await readAuth(store);
  return { initialized: !!(rec && rec.hash) };
}

export async function createSession(rec, env) {
  const now = Date.now();
  return signToken({ iat: now, exp: now + SESSION_TTL_MS, ver: rec.hash }, env);
}

export async function setupPassword(store, password, env) {
  assert(!(await authStatus(store)).initialized, '管理密码已初始化，请使用登录或修改密码');
  validatePassword(password);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt);
  const rec = {
    salt: bytesToB64url(salt),
    hash,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await writeJson(store, AUTH_KEY, rec);
  return { token: await createSession(rec, env), message: '管理密码已设置' };
}

export async function login(store, password, env) {
  const rec = await readAuth(store);
  assert(rec && rec.hash, '尚未设置管理密码，请先完成初始化');
  const hash = await derive(password || '', b64urlToBytes(rec.salt));
  assert(hash === rec.hash, '密码错误');
  return { token: await createSession(rec, env), message: '登录成功' };
}

export async function changePassword(store, oldPassword, newPassword, env) {
  const rec = await readAuth(store);
  assert(rec && rec.hash, '尚未设置管理密码');
  const oldHash = await derive(oldPassword || '', b64urlToBytes(rec.salt));
  assert(oldHash === rec.hash, '原密码错误');
  validatePassword(newPassword);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(newPassword, salt);
  const updated = { ...rec, salt: bytesToB64url(salt), hash, updatedAt: Date.now() };
  await writeJson(store, AUTH_KEY, updated);
  // 旧令牌中的 ver 与新 hash 不一致，自动失效
  return { token: await createSession(updated, env), message: '密码已修改' };
}

export async function verifySession(store, token, env) {
  const payload = await verifyToken(token, env);
  if (!payload || !payload.exp || payload.exp < Date.now()) return false;
  const rec = await readAuth(store);
  return !!(rec && rec.hash && rec.hash === payload.ver);
}

export async function requireAdmin(request, env, store) {
  if (await verifySession(store, extractToken(request), env)) return true;
  // 兼容旧版环境变量令牌
  return checkAdmin(request, env);
}
