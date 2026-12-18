/**
 * 贾维斯公益站（jarvisai.to）每日自动签到 —— Surge 原生模块版
 *
 * 站点：https://jarvisai.to
 * 接口：
 *   POST /api/v1/auth/refresh    用 refresh_token 换 access_token（会轮换 refresh_token）
 *   GET  /perks/api/status       查询签到状态（user / checkin）
 *   POST /perks/api/checkin      执行签到（返回 amount / streak / capped）
 *   GET  /api/v1/auth/me         账户信息（balance 为美元余额）
 *
 * 配置优先级：
 *   Token：持久化存储（自动捕获 / 轮换后的新值） > 模块参数
 *   其他：模块参数 > 持久化存储（BoxJS） > 文件内 DEFAULT_CONFIG
 *
 *   模块参数名 / 持久化键名：
 *     refreshToken / JARVIS_REFRESH_TOKEN    sub2api 的 refresh_token（推荐）
 *     accessToken  / JARVIS_ACCESS_TOKEN     access_token（短效，可选）
 *     baseUrl      / JARVIS_BASE_URL         站点域名，默认 jarvisai.to
 *     policy       / JARVIS_POLICY           出站策略 / 策略组
 *     timeout      / JARVIS_TIMEOUT          单次请求超时秒数，默认 20
 *     notify       / JARVIS_NOTIFY           是否发送通知，默认 true
 *
 * 安全提示：refresh_token 等同于账号登录态，请只填在 Surge 模块参数或持久化存储里，
 *           不要提交到公开仓库。脚本只会把它发送到 baseUrl 指定的站点。
 */

"use strict";

/* ============================ 默认配置 ============================ */

const DEFAULT_CONFIG = {
  baseUrl: "https://jarvisai.to",
  refreshToken: "",
  accessToken: "",
  policy: "",
  timeoutSeconds: 20,
  notify: true
};

/* ============================ 接口与常量 ============================ */

const API_AUTH_REFRESH = "/api/v1/auth/refresh";
const API_AUTH_ME = "/api/v1/auth/me";
const API_PERKS_STATUS = "/perks/api/status";
const API_PERKS_CHECKIN = "/perks/api/checkin";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";

const STORE_REFRESH = "JARVIS_REFRESH_TOKEN";
const STORE_ACCESS = "JARVIS_ACCESS_TOKEN";

const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 800;

let finished = false;
let notifyEnabled = true;

/* ============================ 基础工具 ============================ */

function finish() {
  if (finished) return;
  finished = true;
  if (typeof $done === "function") $done();
}

function pad2(n) {
  return ("0" + n).slice(-2);
}

function formatTime(date) {
  const d = date || new Date();
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " +
    pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
}

function log(message) {
  console.log("[" + formatTime() + "] " + message);
}

function errText(err) {
  if (err && typeof err === "object") {
    return String(err.message || err.error || JSON.stringify(err));
  }
  return String(err === null || err === undefined ? "未知错误" : err);
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function trim(value) {
  if (typeof value === "string") return value.trim();
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function parseBool(value, fallback) {
  if (typeof value === "boolean") return value;
  const s = trim(value).toLowerCase();
  if (s === "1" || s === "true" || s === "yes" || s === "on") return true;
  if (s === "0" || s === "false" || s === "no" || s === "off") return false;
  return fallback;
}

function isTlsHandshakeError(text) {
  return /TLS handshake|WRONG_VERSION_NUMBER|SSL routines|OPENSSL_internal|handshake failed/i.test(text);
}

function summarizeNetworkError(err) {
  const text = errText(err);
  if (isTlsHandshakeError(text)) return "TLS 握手失败（出站节点或网络异常）";
  if (/timeout|timed out|超时/i.test(text)) return "请求超时";
  if (/refused|reset|EOF|broken pipe|Connection/i.test(text)) return "连接被中断";
  return text;
}

/**
 * Surge 模块参数不允许留空（会报「参数声明格式错误」），
 * 所以模块里用「未配置」之类的占位默认值表示"没填"。
 */
const PLACEHOLDER_VALUES = [
  "未配置", "未设置", "未填写", "请填写", "无", "空",
  "none", "null", "nil", "n/a", "-", "—", "?"
];

function isPlaceholder(value) {
  const s = trim(value);
  if (!s) return true;
  if (s.indexOf("{{{") >= 0 || s.indexOf("}}}") >= 0) return true;
  return PLACEHOLDER_VALUES.indexOf(s.toLowerCase()) >= 0;
}

function postNotify(title, body, subtitle) {
  if (!notifyEnabled) {
    log("[通知已关闭] " + title + " | " + (body || ""));
    return;
  }
  try {
    if (typeof $notification !== "undefined" && $notification && typeof $notification.post === "function") {
      $notification.post(title, subtitle || "", body || "");
    } else {
      log("[通知] " + title + " | " + (body || ""));
    }
  } catch (e) {
    log("通知发送失败（不影响签到）: " + errText(e));
  }
}

/* ============================ 持久化与配置 ============================ */

function readStore(key) {
  try {
    if (typeof $persistentStore !== "undefined" && $persistentStore && typeof $persistentStore.read === "function") {
      const v = $persistentStore.read(key);
      return v === null || v === undefined ? "" : String(v);
    }
    if (typeof $prefs !== "undefined" && $prefs && typeof $prefs.valueForKey === "function") {
      const v = $prefs.valueForKey(key);
      return v === null || v === undefined ? "" : String(v);
    }
  } catch (e) {
    log("读取持久化配置失败 [" + key + "]: " + errText(e));
  }
  return "";
}

function writeStore(key, value) {
  try {
    if (typeof $persistentStore !== "undefined" && $persistentStore && typeof $persistentStore.write === "function") {
      $persistentStore.write(value, key);
      return true;
    }
    if (typeof $prefs !== "undefined" && $prefs && typeof $prefs.setValueForKey === "function") {
      $prefs.setValueForKey(value, key);
      return true;
    }
  } catch (e) {
    log("写入持久化配置失败 [" + key + "]: " + errText(e));
  }
  return false;
}

/** 解析 Surge 模块 argument："a=b&c=d" */
function parseArguments(raw) {
  const out = {};
  if (!raw || typeof raw !== "string") return out;
  raw.split("&").forEach(function (pair) {
    if (!pair) return;
    const idx = pair.indexOf("=");
    const key = trim(idx < 0 ? pair : pair.slice(0, idx));
    if (!key) return;
    let value = idx < 0 ? "" : pair.slice(idx + 1);
    try {
      value = decodeURIComponent(value.replace(/\+/g, "%20"));
    } catch (e) {
      /* 保留原始值 */
    }
    out[key] = value;
  });
  return out;
}

function resolveConfig() {
  const args = parseArguments(typeof $argument === "string" ? $argument : "");

  function pickArg(argKey) {
    return args[argKey] !== undefined && !isPlaceholder(args[argKey]) ? trim(args[argKey]) : "";
  }

  let baseUrl = pickArg("baseUrl") || trim(readStore("JARVIS_BASE_URL")) || DEFAULT_CONFIG.baseUrl;
  baseUrl = String(baseUrl).replace(/\/+$/, "");
  if (baseUrl && !/^https?:\/\//i.test(baseUrl)) baseUrl = "https://" + baseUrl;

  const timeoutValue = Number(pickArg("timeout") || trim(readStore("JARVIS_TIMEOUT")) || String(DEFAULT_CONFIG.timeoutSeconds));
  const timeoutSeconds = Number.isFinite(timeoutValue) && timeoutValue > 0 ? timeoutValue : DEFAULT_CONFIG.timeoutSeconds;

  // 自动捕获 / 轮换后的 Token 存在持久化存储里，优先级高于模块参数（参数里的 refresh_token 会因轮换而过期）
  const storedRefresh = trim(readStore(STORE_REFRESH));
  const refreshToken = storedRefresh || pickArg("refreshToken");
  const storedAccess = trim(readStore(STORE_ACCESS));
  const accessToken = storedAccess || pickArg("accessToken");

  return {
    baseUrl: baseUrl,
    refreshToken: refreshToken,
    accessToken: accessToken,
    policy: pickArg("policy") || trim(readStore("JARVIS_POLICY")) || DEFAULT_CONFIG.policy,
    timeoutSeconds: timeoutSeconds,
    notify: parseBool(pickArg("notify") || trim(readStore("JARVIS_NOTIFY")), DEFAULT_CONFIG.notify)
  };
}

/* ============================ HTTP 封装（Surge $httpClient） ============================ */

function headerValues(headers, name) {
  const target = name.toLowerCase();
  const out = [];
  if (!headers) return out;
  if (Array.isArray(headers)) {
    headers.forEach(function (item) {
      if (!item || String(item.field || "").toLowerCase() !== target) return;
      if (Array.isArray(item.value)) {
        for (let i = 0; i < item.value.length; i++) out.push(item.value[i]);
      } else if (item.value !== undefined && item.value !== null) {
        out.push(item.value);
      }
    });
    return out;
  }
  Object.keys(headers).forEach(function (key) {
    if (key.toLowerCase() !== target) return;
    const value = headers[key];
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) out.push(value[i]);
    } else if (value !== undefined && value !== null) {
      out.push(value);
    }
  });
  return out;
}

function getHeader(headers, name) {
  const values = headerValues(headers, name);
  return values.length ? String(values[0]) : "";
}

function httpRequest(options, cfg) {
  return new Promise(function (resolve, reject) {
    if (typeof $httpClient === "undefined" || !$httpClient) {
      reject(new Error("当前环境不支持 $httpClient，请在 Surge 中运行本脚本"));
      return;
    }
    const method = String(options.method || "GET").toLowerCase();
    const fn = $httpClient[method];
    if (typeof fn !== "function") {
      reject(new Error("当前环境不支持 HTTP 方法: " + method.toUpperCase()));
      return;
    }

    const opts = {
      url: options.url,
      headers: options.headers || {},
      timeout: cfg.timeoutSeconds,
      "auto-redirect": true,
      "auto-cookie": false,
      "full-header-mode": true
    };
    if (options.body !== undefined && options.body !== null) opts.body = options.body;
    if (cfg.policy) opts.policy = cfg.policy;

    let settled = false;
    const guard = setTimeout(function () {
      if (settled) return;
      settled = true;
      reject(new Error("请求超时（" + cfg.timeoutSeconds + " 秒）"));
    }, (cfg.timeoutSeconds + 5) * 1000);

    fn.call($httpClient, opts, function (error, response, data) {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      if (error) {
        reject(new Error(errText(error)));
        return;
      }
      resolve({
        status: Number((response && (response.status || response.statusCode)) || 0),
        headers: (response && response.headers) || {},
        body: typeof data === "string" ? data : (data === undefined || data === null ? "" : String(data))
      });
    });
  });
}

function looksLikeHtml(res) {
  const contentType = getHeader(res.headers, "content-type").toLowerCase();
  if (contentType.indexOf("text/html") >= 0) return true;
  return /^\s*<(!doctype|html)/i.test(String(res.body || ""));
}

async function httpRequestWithRetry(options, cfg, label, opts) {
  opts = opts || {};
  const htmlRetries = opts.retryOnHtml ? (opts.htmlRetries === undefined ? 2 : opts.htmlRetries) : 0;
  let lastError = null;
  let transportAttempts = 0;
  let htmlAttempts = 0;

  while (true) {
    let res;
    try {
      res = await httpRequest(options, cfg);
    } catch (e) {
      lastError = e;
      log((label || "请求") + " 失败: " + summarizeNetworkError(e) + " | 原始错误: " + errText(e));
      if (/不支持/.test(errText(e))) break;
      if (transportAttempts >= MAX_RETRIES) break;
      transportAttempts++;
      const wait = RETRY_DELAY_MS * Math.pow(2, transportAttempts - 1);
      log((label || "请求") + " 第 " + transportAttempts + " 次重试（等待 " + wait + "ms）");
      await sleep(wait);
      continue;
    }

    if (htmlRetries > 0 && looksLikeHtml(res) && htmlAttempts < htmlRetries) {
      htmlAttempts++;
      const snippet = String(res.body || "").replace(/\s+/g, " ").slice(0, 120);
      log((label || "请求") + " 返回 HTML（HTTP " + res.status + "，疑似 WAF/Cloudflare 挑战，第 " + htmlAttempts + " 次重试）: " + snippet);
      await sleep(1200 * htmlAttempts);
      continue;
    }

    return res;
  }
  throw lastError;
}

function parseJson(res, label) {
  if (looksLikeHtml(res)) {
    const snippet = String(res.body || "").replace(/\s+/g, " ").slice(0, 160);
    log(label + " 返回 HTML（HTTP " + res.status + "）片段: " + snippet);
    throw new Error(label + "返回 HTML（HTTP " + res.status + "），可能被 Cloudflare/WAF 拦截");
  }
  try {
    return JSON.parse(res.body);
  } catch (e) {
    throw new Error(label + "返回非 JSON（HTTP " + res.status + "）");
  }
}

/* ============================ 接口调用 ============================ */

function authHeaders(cfg, token, refererPath) {
  return {
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "User-Agent": USER_AGENT,
    "Authorization": "Bearer " + token,
    "Origin": cfg.baseUrl,
    "Referer": cfg.baseUrl + (refererPath || "/")
  };
}

function authError(message) {
  const e = new Error(message);
  e.isAuth = true;
  return e;
}

async function refreshAccessToken(cfg) {
  if (!cfg.refreshToken) throw new Error("未配置 REFRESH_TOKEN");
  const res = await httpRequestWithRetry({
    url: cfg.baseUrl + API_AUTH_REFRESH,
    method: "POST",
    headers: {
      "Accept": "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
      "Origin": cfg.baseUrl,
      "Referer": cfg.baseUrl + "/"
    },
    body: JSON.stringify({ refresh_token: cfg.refreshToken })
  }, cfg, "刷新 Token", { retryOnHtml: true });

  const payload = parseJson(res, "刷新 Token");
  if (!payload || payload.code !== 0 || !payload.data || !payload.data.access_token) {
    const msg = payload && (payload.message || payload.code);
    throw new Error("刷新 Token 失败: " + (msg || ("HTTP " + res.status)));
  }

  cfg.accessToken = payload.data.access_token;
  writeStore(STORE_ACCESS, cfg.accessToken);

  const nextRefresh = payload.data.refresh_token;
  if (nextRefresh && nextRefresh !== cfg.refreshToken) {
    cfg.refreshToken = nextRefresh;
    const saved = writeStore(STORE_REFRESH, nextRefresh);
    log("已轮换 refresh_token" + (saved ? "并写入持久化存储" : "，但持久化写入失败，请留意下次运行"));
  }
  return cfg.accessToken;
}

async function ensureAccessToken(cfg) {
  if (cfg.refreshToken) {
    try {
      return await refreshAccessToken(cfg);
    } catch (e) {
      if (cfg.accessToken) {
        log("刷新 Token 失败，改用 ACCESS_TOKEN: " + summarizeNetworkError(e));
        return cfg.accessToken;
      }
      throw e;
    }
  }
  if (cfg.accessToken) return cfg.accessToken;
  throw new Error("未配置 REFRESH_TOKEN 或 ACCESS_TOKEN");
}

/** 401 时自动刷新一次并重试 */
async function withAuthRetry(cfg, token, fn) {
  try {
    return await fn(token);
  } catch (e) {
    if (e && e.isAuth && cfg.refreshToken) {
      log("Access Token 失效，尝试刷新后重试");
      const next = await refreshAccessToken(cfg);
      return await fn(next);
    }
    throw e;
  }
}

async function getStatus(cfg, token) {
  const res = await httpRequestWithRetry({
    url: cfg.baseUrl + API_PERKS_STATUS,
    method: "GET",
    headers: authHeaders(cfg, token, "/custom/perks")
  }, cfg, "查询签到状态", { retryOnHtml: true });
  if (res.status === 401) throw authError("签到状态接口返回 401");
  const payload = parseJson(res, "签到状态");
  if (res.status !== 200) {
    const msg = payload && (payload.error || payload.message);
    throw new Error("查询签到状态失败: " + (msg || ("HTTP " + res.status)));
  }
  return payload;
}

async function claim(cfg, token) {
  const res = await httpRequestWithRetry({
    url: cfg.baseUrl + API_PERKS_CHECKIN,
    method: "POST",
    headers: authHeaders(cfg, token, "/custom/perks")
  }, cfg, "执行签到", { retryOnHtml: true });
  if (res.status === 401) throw authError("签到接口返回 401");
  const payload = parseJson(res, "签到");
  if (res.status !== 200) {
    const msg = (payload && (payload.error || payload.message)) || ("HTTP " + res.status);
    if (/已签到|已经签到|重复|already/i.test(String(msg))) {
      const e = new Error(String(msg));
      e.isAlready = true;
      throw e;
    }
    throw new Error("签到失败: " + msg);
  }
  return payload;
}

async function fetchAccount(cfg, token) {
  try {
    const res = await httpRequestWithRetry({
      url: cfg.baseUrl + API_AUTH_ME,
      method: "GET",
      headers: authHeaders(cfg, token, "/")
    }, cfg, "查询账户信息", { retryOnHtml: true });
    if (res.status === 401) return null;
    const payload = parseJson(res, "账户信息");
    if (payload && payload.code === 0 && payload.data) return payload.data.user || payload.data;
  } catch (e) {
    log("查询账户信息失败: " + summarizeNetworkError(e));
  }
  return null;
}

/* ============================ 业务逻辑 ============================ */

function moneyText(value) {
  if (value === undefined || value === null || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return "$" + (Math.round(n * 100) / 100).toFixed(2);
}

async function main() {
  log("贾维斯公益站自动签到启动");

  const cfg = resolveConfig();
  notifyEnabled = cfg.notify;

  if (!cfg.refreshToken && !cfg.accessToken) {
    const message = "未获取到登录凭据：请开启 MITM 并信任证书后打开 https://jarvisai.to 登录一次；" +
      "或在模块参数 REFRESH_TOKEN 填入浏览器 localStorage 的 refresh_token。";
    log(message);
    postNotify("[贾维斯] 签到失败", message);
    return;
  }

  const token = await ensureAccessToken(cfg);

  const status = await withAuthRetry(cfg, token, function (t) { return getStatus(cfg, t); });
  if (!status || typeof status !== "object") throw new Error("查询签到状态返回空响应");
  if (status.error) throw new Error("查询签到状态失败: " + status.error);

  const user = status.user || {};
  const checkin = status.checkin || {};

  if (user.banned) {
    const message = "账号已停用（站点提示同一人多账号），已跳过签到";
    log(message);
    postNotify("[贾维斯] 签到失败", message);
    return;
  }

  let message = "";
  let title = "[贾维斯] 签到结果";

  if (checkin.done) {
    message = "今日已签到，已连续 " + (checkin.streak !== undefined ? checkin.streak : "?") + " 天" +
      (checkin.tomorrow !== undefined && checkin.tomorrow !== null ? "，明天可领 $" + checkin.tomorrow : "");
  } else {
    let claimPayload = null;
    try {
      claimPayload = await withAuthRetry(cfg, cfg.accessToken || token, function (t) { return claim(cfg, t); });
    } catch (e) {
      if (e && e.isAlready) {
        message = "今日已签到";
      } else {
        throw e;
      }
    }
    if (claimPayload) {
      if (claimPayload.capped && !claimPayload.amount) {
        message = "签到额度已达上限 $" + claimPayload.cap + "，今日不加额度，连签照算（连续第 " + claimPayload.streak + " 天）";
      } else {
        title = "[贾维斯] 签到成功";
        message = "签到成功，+$" + claimPayload.amount + "，已连续 " + claimPayload.streak + " 天";
        if (claimPayload.capped) message += "（签到额度上限 $" + claimPayload.cap + "）";
      }
    }
  }

  // 顺带查询余额（失败不影响签到结果）
  let balanceText = "";
  try {
    const me = await fetchAccount(cfg, cfg.accessToken || token);
    if (me && me.balance !== undefined && me.balance !== null) {
      const formatted = moneyText(me.balance);
      if (formatted) balanceText = "当前余额: " + formatted;
    }
  } catch (ignored) {
    /* fetchAccount 内部已记录 */
  }

  const summary = message + (balanceText ? "\n" + balanceText : "");
  log(title + " | " + message + (balanceText ? " | " + balanceText : ""));
  postNotify(title, summary);
}

main()
  .catch(function (e) {
    let message = "脚本异常: " + summarizeNetworkError(e);
    if (/刷新 Token|401|登录|身份校验|未配置/.test(message)) {
      message += "（请重新打开 https://jarvisai.to 登录一次以更新凭据，或检查模块参数 REFRESH_TOKEN）";
    }
    log(message + " | 原始错误: " + errText(e));
    try {
      postNotify("[贾维斯] 签到失败", message);
    } catch (ignored) {
      /* 通知失败不影响收尾 */
    }
  })
  .then(finish);
