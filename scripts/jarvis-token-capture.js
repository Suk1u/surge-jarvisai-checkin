// 贾维斯公益站（jarvisai.to）登录凭据捕获脚本
// 由模块以 http-request 与 http-response 两种类型复用：
//   1. http-request：从发往主站 /api/v1/ 或签到页 /perks/api/ 的请求头中捕获 Authorization Bearer Token
//   2. http-response：从 /api/v1/auth/ 登录、注册、刷新等响应体中捕获 access_token / refresh_token
// 只读取，不修改任何请求或响应。
// 首次捕获或登录产生新 refresh_token 时发送通知（受模块参数 NOTIFY 控制，60 秒内去重）；
// 日常的 Token 轮换/刷新静默更新，不打扰。

var K_ACCESS = "JARVIS_ACCESS_TOKEN";
var K_REFRESH = "JARVIS_REFRESH_TOKEN";
var K_NOTIFY_AT = "JARVIS_CAPTURE_NOTIFIED_AT";
var K_NOTIFY = "JARVIS_NOTIFY";

function readStore(key) {
  try {
    var v = $persistentStore.read(key);
    return v === null || v === undefined ? "" : String(v);
  } catch (e) {
    return "";
  }
}

function writeStore(key, value) {
  try {
    $persistentStore.write(value, key);
    return true;
  } catch (e) {
    return false;
  }
}

function parseNotifyArgument(raw) {
  var arg = "";
  if (typeof raw === "string" && raw) {
    var pairs = raw.split("&");
    for (var i = 0; i < pairs.length; i++) {
      var pair = pairs[i];
      var idx = pair.indexOf("=");
      if (idx < 0) continue;
      var key = pair.slice(0, idx).trim();
      if (key !== "notify") continue;
      var val = pair.slice(idx + 1);
      try {
        val = decodeURIComponent(val.replace(/\+/g, "%20"));
      } catch (e) {
        /* 保留原始值 */
      }
      arg = val.trim().toLowerCase();
      break;
    }
  }
  if (arg) return !(arg === "0" || arg === "false" || arg === "no" || arg === "off");
  var stored = readStore(K_NOTIFY).trim().toLowerCase();
  if (stored) return !(stored === "0" || stored === "false" || stored === "no" || stored === "off");
  return true;
}

function notifyCapture(subtitle, body) {
  try {
    if (!parseNotifyArgument(typeof $argument === "string" ? $argument : "")) {
      console.log("[贾维斯] 通知已关闭，跳过捕获通知");
      return;
    }
    var last = parseInt(readStore(K_NOTIFY_AT) || "0", 10);
    if (last && Date.now() - last < 60000) return;
    writeStore(K_NOTIFY_AT, String(Date.now()));
    if (typeof $notification !== "undefined" && $notification && typeof $notification.post === "function") {
      $notification.post("[贾维斯] 凭据已捕获", subtitle || "", body || "");
    }
  } catch (e) {
    console.log("[贾维斯] 发送捕获通知失败: " + e);
  }
}

function findTokens(obj, out) {
  out = out || {};
  if (!obj || typeof obj !== "object") return out;
  if (Array.isArray(obj)) {
    for (var i = 0; i < obj.length; i++) findTokens(obj[i], out);
    return out;
  }
  for (var k in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    var v = obj[k];
    if (typeof v === "string" && v) {
      if (k === "access_token" && !out.access) out.access = v;
      else if (k === "refresh_token" && !out.refresh) out.refresh = v;
    } else if (v && typeof v === "object") {
      findTokens(v, out);
    }
  }
  return out;
}

function handleRequest() {
  try {
    var headers = $request.headers || {};
    var auth = "";
    for (var k in headers) {
      if (String(k).toLowerCase() === "authorization") {
        auth = String(headers[k] || "");
        break;
      }
    }
    var m = auth.match(/^Bearer\s+(\S+)/i);
    if (m && m[1]) {
      var token = m[1].trim();
      if (token && token !== "null" && token !== "undefined") {
        var prevAccess = readStore(K_ACCESS);
        var prevRefresh = readStore(K_REFRESH);
        if (prevAccess !== token) {
          writeStore(K_ACCESS, token);
          console.log("[贾维斯] 已捕获 access_token");
          if (!prevAccess && !prevRefresh) {
            notifyCapture("access_token", "已自动保存登录凭据，定时签到无需手动配置。");
          }
        }
      }
    }
  } catch (e) {
    console.log("[贾维斯] 捕获请求 Token 异常: " + e);
  }
  $done({});
}

function handleResponse() {
  try {
    if (!$response || !$response.body) {
      return $done({});
    }
    var json = JSON.parse($response.body);
    var t = findTokens(json, {});
    var prevAccess = readStore(K_ACCESS);
    var prevRefresh = readStore(K_REFRESH);
    var url = String(($request && $request.url) || "");
    var isRefreshUrl = /\/auth\/refresh(\?|$|\/)/i.test(url);
    var changedAccess = !!t.access && t.access !== prevAccess;
    var changedRefresh = !!t.refresh && t.refresh !== prevRefresh;

    if (t.access) writeStore(K_ACCESS, t.access);
    if (t.refresh) writeStore(K_REFRESH, t.refresh);

    if (changedAccess || changedRefresh) {
      console.log("[贾维斯] 已从登录/刷新响应捕获凭据");
      var firstAny = !prevAccess && !prevRefresh;
      var newLoginRefresh = !!t.refresh && (!prevRefresh || (!isRefreshUrl && changedRefresh));
      if (firstAny) {
        notifyCapture(
          t.refresh ? "access_token + refresh_token" : "access_token",
          "已自动保存登录凭据，定时签到无需手动配置。"
        );
      } else if (newLoginRefresh) {
        notifyCapture("refresh_token 已更新", "已保存新的登录凭据，定时签到将继续自动运行。");
      }
    }
  } catch (e) {
    console.log("[贾维斯] 捕获响应 Token 异常: " + e);
  }
  $done({});
}

if ($script.type === "http-request") {
  handleRequest();
} else if ($script.type === "http-response") {
  handleResponse();
} else {
  $done({});
}
