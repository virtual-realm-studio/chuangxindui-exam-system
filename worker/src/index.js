/**
 * 创新队考试系统更新服务（Cloudflare Worker + R2）
 *
 * 只读接口：
 *   GET  /health
 *   GET  /config
 *   GET  /update/latest.yml
 *   GET|HEAD /update/:file
 *
 * 兼容旧版客户端：带通道的 /config/:channel 与 /update/:channel/... 一律 302 到无通道地址。
 *
 * R2 键结构：latest.yml、<安装包或 blockmap 文件名>
 */

// 所有响应统一附加的 CORS 头
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 预检请求直接放行
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...CORS_HEADERS } });
    }

    // 只允许读取类方法，其余统一 405
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json(405, { error: 'method not allowed' });
    }

    const segments = url.pathname.split('/').filter((s) => s.length > 0);

    // GET /health
    if (segments.length === 1 && segments[0] === 'health') {
      return json(200, { ok: true });
    }

    // GET /config 与旧版 GET /config/:channel
    if (segments[0] === 'config') {
      if (segments.length === 1) {
        return getConfig(request, env);
      }
      if (segments.length === 2) {
        return redirectTo(url, '/config');
      }
    }

    // GET|HEAD /update/latest.yml、/update/:file 与旧版 /update/:channel/...
    if (segments[0] === 'update') {
      if (segments.length === 2) {
        const name = safeDecode(segments[1]);

        // 旧版客户端可能直接请求 /update/<channel>，统一回到新的更新根地址
        if (name === 'allusers' || name === 'currentuser') {
          return redirectTo(url, '/update');
        }

        if (name === 'latest.yml') {
          return getLatestYml(request, env);
        }
        return getFile(request, env, name);
      }

      if (segments.length === 3) {
        // 旧版带通道文件地址：保留原编码，直接改为无通道地址
        return redirectTo(url, `/update/${segments[2]}`);
      }
    }

    return json(404, { error: '未知路径' });
  },
};

/** 读取根目录 latest.yml 并解析出 electron-updater 需要的信息 */
async function getConfig(request, env) {
  const obj = await env.UPDATES.get('latest.yml');
  if (!obj) return json(404, { error: 'latest.yml 不存在' });

  const text = await obj.text();
  const version = pickField(text, /^version:[ \t]*(.+)$/m);
  const filePath = pickField(text, /^path:[ \t]*(.+)$/m);
  const releaseDate = pickField(text, /^releaseDate:[ \t]*(.+)$/m);

  if (!version) return json(404, { error: 'latest.yml 未解析出 version' });

  const origin = new URL(request.url).origin;
  const feedUrl = `${origin}/update`;
  const downloadUrl = filePath ? `${feedUrl}/${encodeURIComponent(filePath)}` : null;

  return json(200, {
    version,
    notes: '',
    feedUrl,
    downloadUrl,
    releasedAt: releaseDate || '',
  });
}

/** 原样返回 latest.yml（不缓存，避免客户端拿到旧版本号） */
async function getLatestYml(request, env) {
  const obj = await env.UPDATES.get('latest.yml');
  if (!obj) return json(404, { error: 'latest.yml 不存在' });

  const text = await obj.text();
  const headers = {
    ...CORS_HEADERS,
    'Content-Type': 'text/yaml; charset=utf-8',
    'Cache-Control': 'no-store',
  };

  return new Response(request.method === 'HEAD' ? null : text, { status: 200, headers });
}

/** 返回安装包 / blockmap，支持 Range 断点续传 */
async function getFile(request, env, fileName) {
  if (!isSafeFileName(fileName)) return json(400, { error: '非法文件名' });

  const rangeHeader = request.headers.get('Range');

  // HEAD：只取元信息
  if (request.method === 'HEAD') {
    const meta = await env.UPDATES.head(fileName);
    if (!meta) return json(404, { error: '文件不存在', fileName });

    return new Response(null, { status: 200, headers: fileHeaders(meta.size, meta.httpEtag) });
  }

  // 无 Range：整文件返回
  if (!rangeHeader) {
    const obj = await env.UPDATES.get(fileName);
    if (!obj) return json(404, { error: '文件不存在', fileName });

    return new Response(obj.body, { status: 200, headers: fileHeaders(obj.size, obj.httpEtag) });
  }

  // 带 Range：先取总长度，再按区间读取
  const meta = await env.UPDATES.head(fileName);
  if (!meta) return json(404, { error: '文件不存在', fileName });

  const total = meta.size;
  const range = parseRange(rangeHeader, total);
  if (!range) {
    return new Response(null, {
      status: 416,
      headers: {
        ...CORS_HEADERS,
        'Content-Range': `bytes */${total}`,
        'Accept-Ranges': 'bytes',
      },
    });
  }

  const obj = await env.UPDATES.get(fileName, {
    range: { offset: range.start, length: range.length },
  });
  if (!obj) return json(404, { error: '文件不存在', fileName });

  const headers = fileHeaders(range.length, meta.httpEtag);
  headers['Content-Range'] = `bytes ${range.start}-${range.end}/${total}`;

  return new Response(obj.body, { status: 206, headers });
}

/** 302 到无通道地址，保留原查询参数 */
function redirectTo(url, pathname) {
  return new Response(null, {
    status: 302,
    headers: {
      ...CORS_HEADERS,
      Location: `${url.origin}${pathname}${url.search}`,
      'Cache-Control': 'no-store',
    },
  });
}

/** 文件类响应的公共头 */
function fileHeaders(size, etag) {
  const headers = {
    ...CORS_HEADERS,
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(size),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=31536000, immutable',
  };
  if (etag) headers.ETag = etag;
  return headers;
}

/**
 * 解析单区间 Range 头，支持 bytes=start-end、bytes=start-、bytes=-suffix
 * 返回 { start, end, length }，非法或越界返回 null
 */
function parseRange(header, total) {
  if (total <= 0) return null;

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return null;

  let start;
  let end;

  if (rawStart === '') {
    // 后缀区间：最后 N 个字节
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(total - suffix, 0);
    end = total - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? total - 1 : Number(rawEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    if (start > end) return null;
    if (start >= total) return null;
    end = Math.min(end, total - 1);
  }

  return { start, end, length: end - start + 1 };
}

/** 拒绝路径穿越类文件名 */
function isSafeFileName(name) {
  if (!name) return false;
  if (name.includes('..')) return false;
  if (name.includes('/')) return false;
  if (name.includes('\\')) return false;
  return true;
}

/** decodeURIComponent 的安全版本（中文文件名必须能解出） */
function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 取 yml 单行字段值，去掉首尾空白与引号 */
function pickField(text, regex) {
  const match = regex.exec(text);
  if (!match) return '';
  return match[1].trim().replace(/^['"]/, '').replace(/['"]$/, '');
}

/** 统一 JSON 响应 */
function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
