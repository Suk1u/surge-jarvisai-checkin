// 贾维斯公益站（jarvisai.to）登录凭据捕获脚本
// 由模块以 http-request 与 http-response 两种类型复用：
//   1. http-request：从发往主站 /api/v1/ 或签到页 /perks/api/ 的请求头中捕获 Authorization Bearer Token
//   2. http-response：从 /api/v1/auth/ 登录、注册、刷新等响应体中捕获 access_token / refresh_token
// 只读取，不修改任何请求或响应。

var K_ACCESS = "JARVIS_ACCESS_TOKEN";
var K_REFRESH = "JARVIS_REFRESH_TOKEN";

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
        if ($persistentStore.read(K_ACCESS) !== token) {
          $persistentStore.write(token, K_ACCESS);
          console.log("[贾维斯] 已捕获 access_token");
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
    if ($response && $response.body) {
      var json = JSON.parse($response.body);
      var t = findTokens(json, {});
      if (t.access) $persistentStore.write(t.access, K_ACCESS);
      if (t.refresh) $persistentStore.write(t.refresh, K_REFRESH);
      if (t.access || t.refresh) console.log("[贾维斯] 已从登录/刷新响应捕获凭据");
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
