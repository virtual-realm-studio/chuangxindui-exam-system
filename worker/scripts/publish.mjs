#!/usr/bin/env node
/**
 * 把 electron-builder 产物上传到 R2（供 exam-updates Worker 分发）
 *
 * 用法：
 *   node worker/scripts/publish.mjs --channel allusers --dir d:\创新队考试系统\dist
 *
 * 参数：
 *   --channel <allusers|currentuser>  必填，目标通道（R2 目录）
 *   --dir <path>                      产物目录，默认 <cwd>/dist
 *   --bucket <name>                   R2 桶名，默认 exam-updates
 *   --dry-run                         只打印上传计划，不执行
 *   --no-prune                        跳过发布后的旧版本清理
 *
 * 清理说明：上传完成后默认删除同通道下除 latest.yml、当前安装包与 blockmap 之外的所有对象。
 * 清理依赖 CLOUDFLARE_API_TOKEN 与 CLOUDFLARE_ACCOUNT_ID（GitHub Actions 已注入）；
 * 本地未设置时只打印警告并跳过，不影响发布结果。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const VALID_CHANNELS = ['allusers', 'currentuser'];

// Cloudflare REST API 根地址，用于列举与删除 R2 对象（wrangler 无 list 子命令）
const API_BASE = 'https://api.cloudflare.com/client/v4';

const opts = {
  channel: '',
  dir: path.join(process.cwd(), 'dist'),
  bucket: 'exam-updates',
  dryRun: false,
  noPrune: false,
};

// ---------- 参数解析 ----------
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];

  if (arg === '--dry-run') {
    opts.dryRun = true;
    continue;
  }

  if (arg === '--no-prune') {
    opts.noPrune = true;
    continue;
  }

  // 同时支持 --key value 与 --key=value
  const eq = arg.indexOf('=');
  const flag = eq === -1 ? arg : arg.slice(0, eq);
  const inlineValue = eq === -1 ? undefined : arg.slice(eq + 1);

  if (flag === '--channel' || flag === '--dir' || flag === '--bucket') {
    const value = inlineValue !== undefined ? inlineValue : argv[++i];
    if (value === undefined || value === '') fail(`参数 ${flag} 缺少取值`);
    if (flag === '--channel') opts.channel = value;
    if (flag === '--dir') opts.dir = value;
    if (flag === '--bucket') opts.bucket = value;
    continue;
  }

  fail(`未知参数：${arg}`);
}

if (!opts.channel) fail('缺少必填参数 --channel（allusers | currentuser）');
if (!VALID_CHANNELS.includes(opts.channel)) {
  fail(`--channel 只能是 ${VALID_CHANNELS.join(' | ')}，当前为 ${opts.channel}`);
}

// 统一成绝对路径，避免中文路径 / 相对路径出错
const distDir = path.resolve(opts.dir);
const ymlPath = path.join(distDir, 'latest.yml');

if (!existsSync(ymlPath)) fail(`找不到 ${ymlPath}`);

// ---------- 解析 latest.yml ----------
const ymlText = readFileSync(ymlPath, 'utf8');
const version = pickField(ymlText, /^version:[ \t]*(.+)$/m);
const fileName = pickField(ymlText, /^path:[ \t]*(.+)$/m);

if (!version) fail(`latest.yml 未解析出 version：${ymlPath}`);
if (!fileName) fail(`latest.yml 未解析出 path：${ymlPath}`);

const exePath = path.join(distDir, fileName);
const blockmapPath = `${exePath}.blockmap`;

if (!existsSync(exePath)) fail(`找不到安装包：${exePath}`);
if (!existsSync(blockmapPath)) {
  console.warn(`[警告] 找不到 blockmap：${blockmapPath}（将跳过，增量更新可能退化为全量下载）`);
}

// ---------- 组装上传计划 ----------
const YAML_TYPE = 'text/yaml';
const BIN_TYPE = 'application/octet-stream';

const plan = [
  { local: ymlPath, name: 'latest.yml', contentType: YAML_TYPE },
  { local: exePath, name: fileName, contentType: BIN_TYPE },
];
if (existsSync(blockmapPath)) {
  plan.push({ local: blockmapPath, name: `${fileName}.blockmap`, contentType: BIN_TYPE });
}

console.log('');
console.log(`发布通道：${opts.channel}`);
console.log(`目标 R2  ：${opts.bucket}/${opts.channel}/`);
console.log(`版本号   ：${version}`);
console.log(`产物目录 ：${distDir}`);
console.log('上传计划：');
for (const item of plan) {
  const size = statSync(item.local).size;
  const key = `${opts.bucket}/${opts.channel}/${item.name}`;
  console.log(`  - ${item.name}  (${formatSize(size)})  ->  ${key}  [${item.contentType}]`);
}
console.log('');

if (opts.dryRun) {
  console.log('--dry-run 已启用，未执行上传与清理。');
  process.exit(0);
}

// ---------- 依次上传 ----------
for (const item of plan) {
  const key = `${opts.bucket}/${opts.channel}/${item.name}`;
  console.log(`上传 ${item.name} ...`);

  // shell: true 用于在 Windows 上定位 wrangler.cmd；路径含空格时补引号
  const result = spawnSync(
    'wrangler',
    [
      'r2',
      'object',
      'put',
      quoteArg(key),
      '--file',
      quoteArg(path.resolve(item.local)),
      '--content-type',
      item.contentType,
      '--remote',
    ],
    { stdio: 'inherit', shell: true },
  );

  if (result.error) fail(`调用 wrangler 失败：${result.error.message}`);
  if (result.status !== 0) fail(`上传 ${item.name} 失败（退出码 ${result.status}）`);
}

console.log('');
console.log(`全部完成：${plan.length} 个对象已上传到 ${opts.bucket}/${opts.channel}/`);

// ---------- 清理旧版本 ----------
if (opts.noPrune) {
  console.log('已指定 --no-prune，跳过旧版本清理。');
} else {
  await pruneOldVersions(plan.map((item) => `${opts.channel}/${item.name}`));
}

// ---------- 清理与 API 工具 ----------
/**
 * 删除同通道下不属于当前版本的对象，只保留本次上传的 latest.yml、安装包与 blockmap。
 * 缺少凭据或调用失败时只告警，不影响已完成的发布。
 */
async function pruneOldVersions(keepKeys) {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const prefix = `${opts.channel}/`;

  if (!token || !accountId) {
    console.warn('[跳过清理] 未设置 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID，R2 中的旧版本文件仍会保留');
    return;
  }

  console.log(`清理旧版本：列举 ${opts.bucket}/${prefix} ...`);

  let objects;
  try {
    objects = await listObjects(accountId, token, prefix);
  } catch (err) {
    console.warn(`[清理失败] 列举对象出错：${err.message}（上传已完成，旧文件未删除）`);
    return;
  }

  const keep = new Set(keepKeys);
  const stale = objects.filter((obj) => obj.key.startsWith(prefix) && !keep.has(obj.key));

  if (stale.length === 0) {
    console.log('没有需要清理的旧版本文件。');
    return;
  }

  let deleted = 0;
  let freed = 0;
  for (const obj of stale) {
    try {
      await deleteObject(accountId, token, obj.key);
      deleted += 1;
      freed += obj.size || 0;
      console.log(`  已删除 ${obj.key}${obj.size ? `（${formatSize(obj.size)}）` : ''}`);
    } catch (err) {
      console.warn(`  删除失败 ${obj.key}：${err.message}`);
    }
  }

  console.log(`清理完成：删除 ${deleted}/${stale.length} 个旧文件，释放 ${formatSize(freed)}`);
}

/** 按前缀分页列举通道下的所有对象 */
async function listObjects(accountId, token, prefix) {
  const collected = [];
  let cursor = '';

  for (;;) {
    const params = new URLSearchParams({ prefix, per_page: '1000' });
    if (cursor) params.set('cursor', cursor);

    const url = `${API_BASE}/accounts/${accountId}/r2/buckets/${encodeURIComponent(opts.bucket)}/objects?${params}`;
    const payload = await requestJson(url, token, 'GET');

    if (Array.isArray(payload.result)) collected.push(...payload.result);

    const info = payload.result_info || {};
    if (!info.is_truncated || !info.cursor) break;
    cursor = info.cursor;
  }

  return collected;
}

async function deleteObject(accountId, token, key) {
  const url = `${API_BASE}/accounts/${accountId}/r2/buckets/${encodeURIComponent(opts.bucket)}/objects/${encodeObjectKey(key)}`;
  await requestJson(url, token, 'DELETE');
}

/** 调用 Cloudflare API 并校验 success 字段 */
async function requestJson(url, token, method) {
  const response = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // 非 JSON 响应按失败处理
  }

  if (!response.ok || !payload || payload.success !== true) {
    const message = (payload && payload.errors && payload.errors[0] && payload.errors[0].message) || `HTTP ${response.status}`;
    throw new Error(message);
  }

  return payload;
}

/** 对象键中的斜杠必须保留原样，其余保留字符逐个编码 */
function encodeObjectKey(key) {
  return key.split('/').map(encodeURIComponent).join('/');
}

// ---------- 工具函数 ----------
function pickField(text, regex) {
  const match = regex.exec(text);
  if (!match) return '';
  return match[1].trim().replace(/^['"]/, '').replace(/['"]$/, '');
}

function quoteArg(value) {
  return /\s/.test(value) ? `"${value}"` : value;
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function fail(message) {
  console.error(`[错误] ${message}`);
  console.error('用法：node worker/scripts/publish.mjs --channel <allusers|currentuser> [--dir <产物目录>] [--bucket exam-updates] [--dry-run] [--no-prune]');
  process.exit(1);
}
