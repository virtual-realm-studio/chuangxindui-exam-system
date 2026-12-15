'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const { test, expect } = require('@playwright/test');

// Worker 源码是 ESM，测试进程是 CJS，用 file URL 动态导入
const WORKER_MODULE = pathToFileURL(
  path.join(__dirname, '..', '..', 'worker', 'src', 'index.js')
).href;

const INSTALLER_NAME = '创新队考试系统-安装包-2.1.3.exe';
const LATEST_YML = [
  'version: 2.1.3',
  `path: ${INSTALLER_NAME}`,
  'sha512: abcdef',
  'releaseDate: 2026-12-14T00:00:00.000Z'
].join('\n');

// 以内存 Map 模拟 R2 绑定，覆盖 get（含 Range）与 head 两种读取方式
function createBucket(seed = {}) {
  const objects = new Map();

  for (const [key, value] of Object.entries(seed)) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
    // ETag 必须是 ASCII，否则 Node 的 Response 会拒绝非 Latin-1 头
    const etag = `"${Buffer.from(key, 'utf8').toString('hex').slice(0, 16)}"`;
    objects.set(key, { bytes, etag });
  }

  return {
    async get(key, options) {
      const object = objects.get(key);
      if (!object) {
        return null;
      }

      if (options && options.range) {
        const { offset, length } = options.range;
        const slice = object.bytes.subarray(offset, offset + length);
        return {
          body: new Response(slice).body,
          size: slice.length,
          httpEtag: object.etag
        };
      }

      return {
        body: new Response(object.bytes).body,
        size: object.bytes.length,
        httpEtag: object.etag,
        text: async () => object.bytes.toString('utf8')
      };
    },

    async head(key) {
      const object = objects.get(key);
      if (!object) {
        return null;
      }
      return { size: object.bytes.length, httpEtag: object.etag };
    }
  };
}

let worker;

test.beforeAll(async () => {
  worker = (await import(WORKER_MODULE)).default;
});

function dispatch(bucket, pathname, init) {
  return worker.fetch(new Request(`https://ks.example.com${pathname}`, init), {
    UPDATES: bucket
  });
}

function seededBucket() {
  return createBucket({
    'latest.yml': LATEST_YML,
    [INSTALLER_NAME]: Buffer.from('0123456789abcdef')
  });
}

test('健康检查、预检请求与非读取方法', async () => {
  const bucket = seededBucket();

  const health = await dispatch(bucket, '/health');
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ ok: true });
  expect(health.headers.get('Access-Control-Allow-Origin')).toBe('*');
  expect(health.headers.get('Cache-Control')).toBe('no-store');

  const preflight = await dispatch(bucket, '/health', { method: 'OPTIONS' });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get('Access-Control-Allow-Methods')).toBe('GET, HEAD, OPTIONS');

  const post = await dispatch(bucket, '/health', { method: 'POST' });
  expect(post.status).toBe(405);
  expect(await post.json()).toEqual({ error: 'method not allowed' });
});

test('未知路径返回 404', async () => {
  const bucket = seededBucket();

  const unknownPath = await dispatch(bucket, '/not-found');
  expect(unknownPath.status).toBe(404);
  expect(await unknownPath.json()).toEqual({ error: '未知路径' });
});

test('旧版带通道地址 302 到无通道地址', async () => {
  const bucket = seededBucket();

  const config = await dispatch(bucket, '/config/allusers');
  expect(config.status).toBe(302);
  expect(config.headers.get('Location')).toBe('https://ks.example.com/config');
  expect(config.headers.get('Access-Control-Allow-Origin')).toBe('*');

  const latest = await dispatch(bucket, '/update/allusers/latest.yml');
  expect(latest.status).toBe(302);
  expect(latest.headers.get('Location')).toBe('https://ks.example.com/update/latest.yml');

  const filePath = `/update/currentuser/${encodeURIComponent(INSTALLER_NAME)}`;
  const file = await dispatch(bucket, filePath);
  expect(file.status).toBe(302);
  expect(file.headers.get('Location')).toBe(
    `https://ks.example.com/update/${encodeURIComponent(INSTALLER_NAME)}`
  );

  const channelOnly = await dispatch(bucket, '/update/allusers?from=old');
  expect(channelOnly.status).toBe(302);
  expect(channelOnly.headers.get('Location')).toBe('https://ks.example.com/update?from=old');

  const configWithQuery = await dispatch(bucket, '/config/currentuser?x=1');
  expect(configWithQuery.status).toBe(302);
  expect(configWithQuery.headers.get('Location')).toBe('https://ks.example.com/config?x=1');
});

test('配置接口解析 latest.yml 并生成更新地址', async () => {
  const bucket = seededBucket();

  const response = await dispatch(bucket, '/config');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    version: '2.1.3',
    notes: '',
    feedUrl: 'https://ks.example.com/update',
    downloadUrl: `https://ks.example.com/update/${encodeURIComponent(INSTALLER_NAME)}`,
    releasedAt: '2026-12-14T00:00:00.000Z'
  });
});

test('配置接口对缺失 latest.yml 或缺失 version 返回 404', async () => {
  const missing = await dispatch(createBucket(), '/config');
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: 'latest.yml 不存在' });

  const invalid = await dispatch(
    createBucket({ 'latest.yml': 'path: setup.exe' }),
    '/config'
  );
  expect(invalid.status).toBe(404);
  expect(await invalid.json()).toEqual({ error: 'latest.yml 未解析出 version' });
});

test('latest.yml 原样返回且不缓存，HEAD 不带正文', async () => {
  const bucket = seededBucket();

  const getResponse = await dispatch(bucket, '/update/latest.yml');
  expect(getResponse.status).toBe(200);
  expect(await getResponse.text()).toBe(LATEST_YML);
  expect(getResponse.headers.get('Content-Type')).toBe('text/yaml; charset=utf-8');
  expect(getResponse.headers.get('Cache-Control')).toBe('no-store');

  const headResponse = await dispatch(bucket, '/update/latest.yml', {
    method: 'HEAD'
  });
  expect(headResponse.status).toBe(200);
  expect(await headResponse.text()).toBe('');
  expect(headResponse.headers.get('Content-Type')).toBe('text/yaml; charset=utf-8');
});

test('文件下载返回完整内容、长度与缓存头', async () => {
  const bucket = seededBucket();
  const filePath = `/update/${encodeURIComponent(INSTALLER_NAME)}`;

  const response = await dispatch(bucket, filePath);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('0123456789abcdef');
  expect(response.headers.get('Content-Length')).toBe('16');
  expect(response.headers.get('Accept-Ranges')).toBe('bytes');
  expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
  expect(response.headers.get('ETag')).toMatch(/^".+"$/);
});

test('文件 HEAD 只返回元信息', async () => {
  const bucket = seededBucket();

  const response = await dispatch(bucket, '/update/exam.exe', { method: 'HEAD' });
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: '文件不存在', fileName: 'exam.exe' });

  const headResponse = await dispatch(
    bucket,
    `/update/${encodeURIComponent(INSTALLER_NAME)}`,
    { method: 'HEAD' }
  );
  expect(headResponse.status).toBe(200);
  expect(await headResponse.text()).toBe('');
  expect(headResponse.headers.get('Content-Length')).toBe('16');
  expect(headResponse.headers.get('ETag')).toMatch(/^".+"$/);
});

test('Range 支持闭区间、开放区间与后缀区间', async () => {
  const bucket = seededBucket();
  const filePath = `/update/${encodeURIComponent(INSTALLER_NAME)}`;

  const closed = await dispatch(bucket, filePath, { headers: { Range: 'bytes=0-3' } });
  expect(closed.status).toBe(206);
  expect(await closed.text()).toBe('0123');
  expect(closed.headers.get('Content-Range')).toBe('bytes 0-3/16');
  expect(closed.headers.get('Content-Length')).toBe('4');

  const open = await dispatch(bucket, filePath, { headers: { Range: 'bytes=10-' } });
  expect(open.status).toBe(206);
  expect(await open.text()).toBe('abcdef');

  const suffix = await dispatch(bucket, filePath, { headers: { Range: 'bytes=-4' } });
  expect(suffix.status).toBe(206);
  expect(await suffix.text()).toBe('cdef');
  expect(suffix.headers.get('Content-Range')).toBe('bytes 12-15/16');
});

test('非法或越界 Range 返回 416', async () => {
  const bucket = seededBucket();
  const filePath = `/update/${encodeURIComponent(INSTALLER_NAME)}`;

  const cases = ['bytes=20-', 'bytes=5-2', 'bytes=abc', 'bytes='];
  for (const range of cases) {
    const response = await dispatch(bucket, filePath, { headers: { Range: range } });
    expect(response.status).toBe(416);
    expect(response.headers.get('Content-Range')).toBe('bytes */16');
  }
});

test('拒绝路径穿越类文件名', async () => {
  const bucket = seededBucket();

  const slash = await dispatch(bucket, '/update/..%2Fsecret');
  expect(slash.status).toBe(400);
  expect(await slash.json()).toEqual({ error: '非法文件名' });

  const backslash = await dispatch(bucket, '/update/..%5Csecret');
  expect(backslash.status).toBe(400);
  expect(await backslash.json()).toEqual({ error: '非法文件名' });

  const missing = await dispatch(bucket, '/update/missing.exe');
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: '文件不存在', fileName: 'missing.exe' });
});
