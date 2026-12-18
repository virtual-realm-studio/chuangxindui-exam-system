'use strict';

// 考试网址连通性与网络错误诊断：HTTP 检测在主进程执行，错误映射同时供考试窗口加载失败提示使用

const CHECK_TIMEOUT_MS = 8000;

const ERROR_RULES = [
  {
    test: /ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED|ENOTFOUND/i,
    kind: 'dns',
    message: '域名解析失败（DNS）：请检查网址域名拼写、DNS 或网络连接。'
  },
  {
    test: /ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT|ETIMEDOUT|AbortError|TimeoutError/i,
    kind: 'timeout',
    message: '连接超时：请检查网络连接、代理或防火墙设置后重试。'
  },
  {
    test: /ERR_CONNECTION_REFUSED|ECONNREFUSED/i,
    kind: 'refused',
    message: '连接被拒绝：请确认考试服务已启动，且网址与端口正确。'
  },
  {
    test: /ERR_CERT_|CERT_|certificate/i,
    kind: 'cert',
    message: '证书校验失败：请检查系统时间、网站证书或 HTTPS 代理设置。'
  },
  {
    test: /ERR_PROXY_|TUNNEL_CONNECTION_FAILED/i,
    kind: 'proxy',
    message: '代理连接失败：请检查系统代理设置或网络认证。'
  },
  {
    test: /ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED/i,
    kind: 'offline',
    message: '网络未连接或网络已切换：请恢复网络连接后重试。'
  },
  {
    test: /ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_EMPTY_RESPONSE/i,
    kind: 'reset',
    message: '连接被重置：请检查网络稳定性、代理或服务器状态后重试。'
  },
  {
    test: /ERR_ADDRESS_UNREACHABLE|ERR_ADDRESS_INVALID/i,
    kind: 'unreachable',
    message: '网络不可达：请检查网址、路由或本机网络配置。'
  }
];

// 把底层网络错误文本映射为可读的中文原因与类别
function describeNetworkError(raw) {
  const text = String(raw || '');
  for (const rule of ERROR_RULES) {
    if (rule.test.test(text)) {
      return { kind: rule.kind, message: rule.message };
    }
  }
  return {
    kind: 'unknown',
    message: '无法访问该网址，请检查网址是否正确以及网络连接是否正常。'
  };
}

// 检测考试网页是否可达：返回 { ok, status, latencyMs, message } 或 { ok:false, kind, message }
async function checkUrlReachable(rawUrl) {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  let parsed;
  try {
    parsed = new URL(url);
  } catch (err) {
    return { ok: false, kind: 'invalid', message: '请输入完整网址，例如 https://exam.example.com' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, kind: 'invalid', message: '仅支持 http:// 或 https:// 开头的网址' };
  }
  if (!parsed.hostname) {
    return { ok: false, kind: 'invalid', message: '请输入完整网址，例如 https://exam.example.com' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  const startedAt = Date.now();

  try {
    const { net } = require('electron');
    const response = await net.fetch(parsed.href, {
      method: 'GET',
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal
    });
    const latencyMs = Date.now() - startedAt;
    const status = response && typeof response.status === 'number' ? response.status : 0;

    if (status >= 500) {
      return {
        ok: false,
        kind: 'http',
        status,
        latencyMs,
        message: `服务器返回 HTTP ${status}，考试网页暂时异常，请稍后重试或联系管理员。`
      };
    }
    if (status >= 400) {
      return {
        ok: false,
        kind: 'http',
        status,
        latencyMs,
        message: `网址返回 HTTP ${status}，请检查考试地址是否正确。`
      };
    }
    return {
      ok: true,
      status,
      latencyMs,
      message: `网址可访问（HTTP ${status}，耗时 ${latencyMs} ms）`
    };
  } catch (err) {
    const name = err && err.name ? String(err.name) : '';
    const detail = err && err.message ? String(err.message) : String(err || '');
    if (name === 'AbortError' || /abort/i.test(detail)) {
      return {
        ok: false,
        kind: 'timeout',
        message: '连接超时：请检查网络连接、代理或防火墙设置后重试。'
      };
    }
    const described = describeNetworkError(detail);
    return { ok: false, kind: described.kind, message: described.message };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { describeNetworkError, checkUrlReachable };
