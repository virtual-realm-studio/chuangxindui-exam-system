'use strict';

// 严格时间窗口可信时间：只读考试 URL 的 HTTP Date 响应头（优先 HEAD，失败回退 GET），
// 不加载页面脚本、不读取页面存储 / DOM / Cookie，不修改 URL；取不到可信时间不回退本机时间。

const TIME_CHECK_TIMEOUT_MS = 8000;
const CLOCK_SKEW_LIMIT_MS = 5 * 60 * 1000;
const WINDOW_MODES = ['advisory', 'strict'];

function parseDateHeader(headers) {
  if (!headers || typeof headers !== 'object') return null;
  let rawValue = null;
  for (const key of Object.keys(headers)) {
    if (String(key).toLowerCase() === 'date') {
      const raw = headers[key];
      rawValue = Array.isArray(raw) ? raw[0] : raw;
      break;
    }
  }
  if (!rawValue) return null;
  const parsed = Date.parse(String(rawValue));
  return Number.isFinite(parsed) ? parsed : null;
}

function createResult(base, extra) {
  return { ...base, ...(extra || {}) };
}

function requestServerTime(url, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const method = opts.method === 'GET' ? 'GET' : 'HEAD';
  const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) ? Math.max(1, Number(opts.timeoutMs)) : TIME_CHECK_TIMEOUT_MS;
  const netImpl = opts.netImpl;
  const localNow = Number.isFinite(Number(opts.localNow)) ? Number(opts.localNow) : Date.now();

  return new Promise((resolve) => {
    if (!netImpl || typeof netImpl.request !== 'function') {
      resolve({ ok: false, reason: 'network', method, error: '无法发起可信时间请求' });
      return;
    }
    let settled = false;
    let timer = null;
    let request = null;
    let timedOut = false;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    try {
      const requestOptions = {
        method,
        url,
        redirect: 'follow',
        cache: 'no-store',
        useSessionCookies: false
      };
      if (method === 'GET') {
        requestOptions.headers = { Range: 'bytes=0-0' };
      }
      request = netImpl.request(requestOptions);
    } catch (err) {
      finish({ ok: false, reason: 'network', method, error: err && err.message ? String(err.message) : '无法发起可信时间请求' });
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      try {
        request.abort();
      } catch (err) {
        // 忽略中止失败
      }
      finish({ ok: false, reason: 'timeout', method, error: '获取考试站点时间超时' });
    }, timeoutMs);

    request.on('response', (response) => {
      const headers = (response && response.headers) || {};
      const statusCode = Number(response && response.statusCode);
      const serverTime = parseDateHeader(headers);
      if (Number.isFinite(statusCode) && statusCode >= 400) {
        finish({ ok: false, reason: 'http-status', statusCode, method });
      } else if (serverTime === null) {
        const hasDate = Object.keys(headers).some((key) => String(key).toLowerCase() === 'date');
        finish({ ok: false, reason: hasDate ? 'invalid-date' : 'no-date', method });
      } else {
        const skewMs = localNow - serverTime;
        finish({
          ok: true,
          serverTime,
          localNow,
          skewMs,
          skewExceeded: Math.abs(skewMs) > CLOCK_SKEW_LIMIT_MS,
          timeSource: 'exam-server',
          method
        });
      }
      // 仅读取响应头后立即中止响应流，不读取正文、不加载页面
      try {
        if (response && typeof response.destroy === 'function') {
          response.destroy();
        }
        request.abort();
      } catch (err) {
        // 忽略中止失败
      }
    });

    request.on('error', (err) => {
      if (timedOut) return;
      finish({
        ok: false,
        reason: 'network',
        method,
        error: err && err.message ? String(err.message) : '无法连接考试站点'
      });
    });

    request.on('abort', () => {
      if (timedOut) return;
      // 主动 abort 可能发生在已读取响应头之后；此时 finish 已 settled
      finish({ ok: false, reason: 'network', method, error: '请求被中止' });
    });

    try {
      request.end();
    } catch (err) {
      finish({ ok: false, reason: 'network', method, error: '无法发起可信时间请求' });
    }
  });
}

async function resolveTrustedNow(exam, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const localNow = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const url = exam && typeof exam === 'object'
    ? (typeof exam.url === 'string' ? exam.url.trim() : '')
    : (typeof exam === 'string' ? exam.trim() : '');

  if (typeof opts.override === 'function') {
    const result = await opts.override({ exam, localNow, timeoutMs: opts.timeoutMs || TIME_CHECK_TIMEOUT_MS });
    if (result && result.ok && Number.isFinite(Number(result.serverTime))) {
      const serverTime = Number(result.serverTime);
      const skewMs = localNow - serverTime;
      return {
        ok: true,
        serverTime,
        localNow,
        skewMs,
        skewExceeded: Math.abs(skewMs) > CLOCK_SKEW_LIMIT_MS,
        timeSource: 'exam-server',
        method: result.method || 'HEAD'
      };
    }
    return {
      ok: false,
      reason: result && result.reason ? String(result.reason) : 'unavailable',
      timeSource: 'unavailable',
      localNow,
      error: result && result.error ? String(result.error) : ''
    };
  }

  if (!url || !/^https?:\/\//i.test(url)) {
    return { ok: false, reason: 'invalid-url', timeSource: 'unavailable', localNow };
  }

  let netImpl = opts.netImpl;
  if (!netImpl) {
    try {
      netImpl = require('electron').net;
    } catch (err) {
      netImpl = null;
    }
  }
  if (!netImpl) {
    return { ok: false, reason: 'network', timeSource: 'unavailable', localNow, error: '无法读取网络接口' };
  }

  const totalTimeout = Number.isFinite(Number(opts.timeoutMs))
    ? Math.max(1, Number(opts.timeoutMs))
    : TIME_CHECK_TIMEOUT_MS;
  const startedAt = Date.now();
  const remaining = () => {
    if (Number.isFinite(Number(opts.timeoutMs))) {
      return Math.max(1, totalTimeout - (Date.now() - startedAt));
    }
    return Math.max(1, totalTimeout - (Date.now() - startedAt));
  };

  const head = await requestServerTime(url, {
    method: 'HEAD',
    netImpl,
    localNow,
    timeoutMs: remaining()
  });
  if (head.ok) return head;

  const left = remaining();
  if (left <= 1) {
    return {
      ok: false,
      reason: 'timeout',
      timeSource: 'unavailable',
      localNow,
      method: 'HEAD',
      error: head.error || '获取考试站点时间超时'
    };
  }
  const getResult = await requestServerTime(url, {
    method: 'GET',
    netImpl,
    localNow,
    timeoutMs: left
  });
  if (getResult.ok) return getResult;
  return {
    ok: false,
    reason: getResult.reason || head.reason || 'unavailable',
    timeSource: 'unavailable',
    localNow,
    method: 'GET',
    error: getResult.error || head.error || ''
  };
}

function normalizeTimeWindow(window) {
  if (!window || typeof window !== 'object' || Array.isArray(window)) return null;
  const start = typeof window.start === 'string' ? window.start.trim() : '';
  const end = typeof window.end === 'string' ? window.end.trim() : '';
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  const mode = WINDOW_MODES.includes(window.mode) ? window.mode : 'advisory';
  return { start, end, mode, startMs, endMs };
}

// 判断可信时间相对窗口的位置：before-start / in-window / after-end
function evaluateWindow(window, serverTime) {
  const normalized = normalizeTimeWindow(window);
  if (!normalized) return { valid: false };
  const now = Number(serverTime);
  if (!Number.isFinite(now)) return { valid: false };
  if (now < normalized.startMs) return { valid: true, inWindow: false, reason: 'before-start', window: normalized };
  if (now > normalized.endMs) return { valid: true, inWindow: false, reason: 'after-end', window: normalized };
  return { valid: true, inWindow: true, reason: '', window: normalized };
}

function formatWindowTime(iso) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(String(iso || ''));
  if (!match) return String(iso || '');
  const offset = match[3] === 'Z' ? '+00:00' : match[3];
  return `${match[1]} ${match[2]}（UTC${offset}）`;
}

function formatWindowRange(window) {
  const normalized = normalizeTimeWindow(window);
  if (!normalized) return '未设置';
  return `${formatWindowTime(normalized.start)} 至 ${formatWindowTime(normalized.end)}`;
}

function formatTrustedTime(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(new Date(value));
  const map = {};
  parts.forEach((part) => {
    map[part.type] = part.value;
  });
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}:${map.second}（UTC+08:00）`;
}

module.exports = {
  TIME_CHECK_TIMEOUT_MS,
  CLOCK_SKEW_LIMIT_MS,
  parseDateHeader,
  requestServerTime,
  resolveTrustedNow,
  normalizeTimeWindow,
  evaluateWindow,
  formatWindowTime,
  formatWindowRange,
  formatTrustedTime
};
