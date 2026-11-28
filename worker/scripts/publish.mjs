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
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const VALID_CHANNELS = ['allusers', 'currentuser'];

const opts = {
  channel: '',
  dir: path.join(process.cwd(), 'dist'),
  bucket: 'exam-updates',
  dryRun: false,
};

// ---------- 参数解析 ----------
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];

  if (arg === '--dry-run') {
    opts.dryRun = true;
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
  console.log('--dry-run 已启用，未执行任何上传。');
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
  console.error('用法：node worker/scripts/publish.mjs --channel <allusers|currentuser> [--dir <产物目录>] [--bucket exam-updates] [--dry-run]');
  process.exit(1);
}
