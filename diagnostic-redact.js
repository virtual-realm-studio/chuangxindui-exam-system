'use strict';

// 诊断包脱敏管道：仅做字符串/对象级纯变换，不读写文件、不发起网络请求。
// 规则顺序：user-home → username → hostname → unc-host → url → credentials → ip → mac。

const os = require('os');

const REDACTION_VERSION = 1;
const MAX_STRING_LENGTH = 64 * 1024;
const MAX_DEPTH = 8;
const RULES = [
  'user-home',
  'username',
  'hostname',
  'unc-host',
  'ip',
  'mac',
  'credentials',
  'url'
];

const SENSITIVE_KEYS = new Set([
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'apikey',
  'authorization',
  'auth',
  'cookie',
  'setcookie',
  'credential',
  'credentials',
  'privatekey',
  'sessionid',
  'accesskey',
  'secretkey',
  'clientsecret',
  'userinfo',
  'passphrase'
]);

const SENSITIVE_KEY_SUFFIX = /(?:password|passwd|secret|token|apikey|privatekey|cookie|credential|sessionid|accesskey|secretkey|passphrase)$/;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function createContext(options) {
  const opts = options && typeof options === 'object' ? options : {};
  let username = '';
  let homedir = '';
  let hostname = '';
  if (typeof opts.username === 'string') {
    username = opts.username;
  } else {
    try {
      username = os.userInfo().username || '';
    } catch (err) {
      username = '';
    }
  }
  if (typeof opts.homedir === 'string') {
    homedir = opts.homedir;
  } else {
    try {
      homedir = os.homedir() || '';
    } catch (err) {
      homedir = '';
    }
  }
  if (typeof opts.hostname === 'string') {
    hostname = opts.hostname;
  } else {
    try {
      hostname = os.hostname() || '';
    } catch (err) {
      hostname = '';
    }
  }
  const envHostname = typeof opts.envHostname === 'string'
    ? opts.envHostname
    : (process.env.COMPUTERNAME || '');
  return {
    username: String(username || '').trim(),
    homedir: String(homedir || '').trim(),
    hostname: String(hostname || '').trim(),
    envHostname: String(envHostname || '').trim()
  };
}

function replaceHome(text, ctx) {
  let out = text;
  const home = ctx.homedir;
  if (home) {
    const encoded = home
      .replace(/:/g, '%3A')
      .replace(/\\/g, '%5C')
      .replace(/\//g, '%2F');
    const variants = new Set([
      home,
      home.replace(/\\/g, '/'),
      home.replace(/\//g, '\\'),
      home.replace(/\\/g, '\\\\'),
      encoded
    ]);
    const list = Array.from(variants)
      .filter((item) => item && item.length >= 2)
      .sort((a, b) => b.length - a.length);
    for (const variant of list) {
      const re = new RegExp(escapeRegExp(variant), 'gi');
      out = out.replace(re, '<USER_HOME>');
    }
  }
  // 通用用户目录（即使 os.homedir() 与日志中的路径不一致，或日志来自其他机器）
  // 同时覆盖反斜杠、正斜杠与 URL 编码分隔符形式
  out = out.replace(
    /[A-Za-z](?::|%3A)(?:\\|\/|%5C|%2F)+(?:Users|Documents(?: and |%20and%20|\+and\+)Settings)(?:\\|\/|%5C|%2F)+[^\\/\s"'<>:|*?%]+/gi,
    '<USER_HOME>'
  );
  out = out.replace(
    /(?<![\w.-])(?:\/|%2F)(?:home|Users)(?:\/|%2F)[^\\/\s"'<>%]+/gi,
    '<USER_HOME>'
  );
  out = out.replace(/%USERPROFILE%/gi, '<USER_HOME>');
  return out;
}

function replaceUsername(text, ctx) {
  const name = ctx.username;
  if (!name) {
    return text;
  }
  const escaped = escapeRegExp(name);
  if (Array.from(name).length >= 2) {
    // 不匹配已生成的占位符（如 <USER>、<COMPUTERNAME>）内部文本
    const re = new RegExp(
      `(?<![A-Za-z0-9_<])${escaped}(?![A-Za-z0-9_>])`,
      'gi'
    );
    return text.replace(re, '<USER>');
  }
  // 单字符用户名仅替换路径段/独立字段，避免破坏正文
  let out = text.replace(
    new RegExp(`([\\\\/])${escaped}(?=[\\\\/]|$|\\s)`, 'gi'),
    '$1<USER>'
  );
  if (out === name) {
    out = '<USER>';
  }
  return out;
}

function replaceHostname(text, ctx) {
  const names = new Set();
  const push = (value) => {
    const trimmed = String(value || '').trim();
    if (!trimmed || trimmed.toLowerCase() === 'localhost') {
      return;
    }
    names.add(trimmed);
    const short = trimmed.split('.')[0];
    if (short && short.length >= 2 && short.toLowerCase() !== 'localhost') {
      names.add(short);
    }
  };
  push(ctx.hostname);
  push(ctx.envHostname);
  let out = text;
  const list = Array.from(names).sort((a, b) => b.length - a.length);
  for (const name of list) {
    if (Array.from(name).length < 2) {
      continue;
    }
    const re = new RegExp(
      `(?<![A-Za-z0-9_<-])${escapeRegExp(name)}(?![A-Za-z0-9_>-])`,
      'gi'
    );
    out = out.replace(re, '<COMPUTERNAME>');
  }
  return out;
}

function replaceUncHost(text) {
  return text.replace(/\\\\([^\\/\s"'<>]+)/g, '\\\\<HOST>');
}

function cleanUrlMatch(raw) {
  let url = raw;
  let trailing = '';
  // URL 末尾的标点在自由文本中不属于地址本身
  while (/[.,;:!?)\]}，。；：！？）】]$/.test(url)) {
    if (/[)\]]$/.test(url)) {
      const open = url.endsWith(')') ? (url.match(/\(/g) || []).length : (url.match(/\[/g) || []).length;
      const close = url.endsWith(')') ? (url.match(/\)/g) || []).length : (url.match(/\]/g) || []).length;
      if (open >= close) {
        break;
      }
    }
    trailing = url.slice(-1) + trailing;
    url = url.slice(0, -1);
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return raw;
    }
    // 仅保留 scheme://host[:port]/path；去掉 userinfo、query、fragment
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}${trailing}`;
  } catch (err) {
    let fallback = url.replace(/[?#].*$/, '');
    fallback = fallback.replace(/^(https?:\/\/)[^/@]*@/i, '$1');
    return fallback + trailing;
  }
}

function replaceUrls(text) {
  // 允许匹配已被替换的占位符（如 <USER>、<COMPUTERNAME>），否则 userinfo 中的占位符会截断 URL 匹配
  return text.replace(/\bhttps?:\/\/[^\s"']+/gi, (match) => cleanUrlMatch(match));
}

const TEXT_CREDENTIAL_KEY = '(?:password|passwd|pwd|secret|token|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|authorization|auth|cookie|set[_-]?cookie|credential|credentials|private[_-]?key|session[_-]?id|access[_-]?key|secret[_-]?key|client[_-]?secret|passphrase)';

function replaceCredentialsText(text) {
  let out = text;
  out = out.replace(
    /\b(Authorization)\s*:\s*(?:Bearer|Basic|Digest|Token)?\s*[A-Za-z0-9\-._~+/=]+/gi,
    '$1: <REDACTED>'
  );
  out = out.replace(/\b(Set-Cookie|Cookie)\s*:\s*[^\r\n]+/gi, '$1: <REDACTED>');
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/=]{4,}/gi, '$1 <REDACTED>');
  // 自由文本中的 JSON 形态凭据（如损坏日志行里的 "password":"xxx"），值统一替换为 <REDACTED>
  const quotedKeyRe = new RegExp(
    `(["'])(${TEXT_CREDENTIAL_KEY})\\1(\\s*:\\s*)((?:"(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|[^\\s,}\\]]+))`,
    'gi'
  );
  out = out.replace(
    quotedKeyRe,
    (match, quote, key, sep) => `${quote}${key}${quote}${sep}${quote}<REDACTED>${quote}`
  );
  // 自由文本中的 敏感键=值 / 敏感键: 值
  const pairRe = new RegExp(
    `\\b(${TEXT_CREDENTIAL_KEY})\\b(\\s*[=:]\\s*)("[^"]*"|'[^']*'|[^\\s&;,"'<>]+)`,
    'gi'
  );
  out = out.replace(pairRe, '$1$2<REDACTED>');
  return out;
}

function isValidIPv6(value) {
  const str = String(value || '');
  if (!str || !str.includes(':') || /[^0-9A-Fa-f:]/.test(str)) {
    return false;
  }
  const firstDouble = str.indexOf('::');
  if (firstDouble !== -1 && str.indexOf('::', firstDouble + 1) !== -1) {
    return false;
  }
  const parts = firstDouble !== -1 ? str.split('::') : [str];
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length > 1 && parts[1] ? parts[1].split(':') : [];
  const groups = left.concat(right);
  if (groups.some((group) => !/^[0-9A-Fa-f]{1,4}$/.test(group))) {
    return false;
  }
  if (firstDouble !== -1) {
    return groups.length <= 7;
  }
  return groups.length === 8;
}

function replaceIps(text) {
  let out = text.replace(/\[([0-9A-Fa-f:]{2,})\]/g, (match, inner) => {
    if (isValidIPv6(inner)) {
      return '[<IP>]';
    }
    return match;
  });
  out = out.replace(
    /(?<![0-9A-Za-z:.])\[?[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}\]?(?![0-9A-Za-z:.])/g,
    (match) => {
      const bracketed = match.startsWith('[') && match.endsWith(']');
      const inner = bracketed ? match.slice(1, -1) : match;
      if (!isValidIPv6(inner)) {
        return match;
      }
      return bracketed ? '[<IP>]' : '<IP>';
    }
  );
  out = out.replace(
    /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g,
    '<IP>'
  );
  return out;
}

function replaceMacs(text) {
  let out = text.replace(
    /(?<![0-9A-Fa-f])(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f])/g,
    '<MAC>'
  );
  out = out.replace(
    /(?<![0-9A-Fa-f])(?:[0-9A-Fa-f]{2}-){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f])/g,
    '<MAC>'
  );
  out = out.replace(
    /(?<![0-9A-Fa-f])[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}(?![0-9A-Fa-f])/g,
    '<MAC>'
  );
  return out;
}

function truncateString(text) {
  if (Buffer.byteLength(text, 'utf8') <= MAX_STRING_LENGTH) {
    return text;
  }
  const cut = Buffer.from(text, 'utf8')
    .subarray(0, MAX_STRING_LENGTH)
    .toString('utf8')
    .replace(/\uFFFD+$/, '');
  return cut + '…[truncated]';
}

function redactString(value, context) {
  const ctx = context || createContext();
  let out = typeof value === 'string' ? value : String(value == null ? '' : value);
  out = replaceHome(out, ctx);
  out = replaceUsername(out, ctx);
  out = replaceHostname(out, ctx);
  out = replaceUncHost(out);
  out = replaceUrls(out);
  out = replaceCredentialsText(out);
  out = replaceIps(out);
  out = replaceMacs(out);
  return truncateString(out);
}

function isSensitiveKey(key) {
  const normalized = String(key == null ? '' : key)
    .toLowerCase()
    .replace(/[_\-\s]/g, '');
  if (!normalized) {
    return false;
  }
  if (SENSITIVE_KEYS.has(normalized)) {
    return true;
  }
  return SENSITIVE_KEY_SUFFIX.test(normalized);
}

function redactValue(value, context, depth) {
  const ctx = context || createContext();
  const level = Number.isFinite(depth) ? depth : 0;
  if (level > MAX_DEPTH) {
    return '…[truncated]';
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    return redactString(value, ctx);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, ctx, level + 1));
  }
  if (typeof value === 'object') {
    if (level >= MAX_DEPTH) {
      return '…[truncated]';
    }
    const result = {};
    for (const key of Object.keys(value)) {
      if (isSensitiveKey(key)) {
        continue;
      }
      const safeKey = redactString(key, ctx);
      result[safeKey] = redactValue(value[key], ctx, level + 1);
    }
    return result;
  }
  return value;
}

module.exports = {
  REDACTION_VERSION,
  RULES,
  MAX_STRING_LENGTH,
  MAX_DEPTH,
  createContext,
  isSensitiveKey,
  redactString,
  redactValue
};
