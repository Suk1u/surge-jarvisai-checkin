// 贾维斯公益站（jarvisai.to）每日自动签到
// 流程：GET /perks/api/status 查询状态 -> 未签到则 POST /perks/api/checkin
//       access_token 失效（401）时用 refresh_token 调 /api/v1/auth/refresh 续期后重试一次
// 凭据由 jarvis-token-capture.js 写入 $persistentStore。

var PERKS_API = "https://jarvisai.to/perks/api";
var REFRESH_URL = "https://jarvisai.to/api/v1/auth/refresh";
var K_ACCESS = "jarvis_access_token";
var K_REFRESH = "jarvis_refresh_token";

var finished = false;

function log(msg) {
  console.log("[贾维斯签到] " + msg);
}

function finish() {
  if (finished) return;
  finished = true;
  $done();
}

function notify(subtitle, body) {
  $notification.post("贾维斯签到", subtitle || "", body || "");
}

function parseJSON(text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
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

function request(method, url, headers, body, cb) {
  var opts = {
    url: url,
    headers: headers || {},
    timeout: 15
  };
  if (body !== undefined && body !== null) opts.body = body;
  var done = function (err, resp, data) {
    cb(err || null, resp || {}, data === undefined || data === null ? "" : String(data));
  };
  if (method === "GET") {
    $httpClient.get(opts, done);
  } else if (method === "POST") {
    $httpClient.post(opts, done);
  } else {
    done("unsupported method " + method);
  }
}

function errorText(status, json, raw) {
  if (json && json.error) return "HTTP " + status + " · " + json.error;
  if (json && json.message) return "HTTP " + status + " · " + json.message;
  var snippet = String(raw || "").replace(/\s+/g, " ").slice(0, 120);
  return "HTTP " + status + (snippet ? " · " + snippet : "");
}

function apiCall(method, path, token, cb) {
  var headers = {
    "Authorization": "Bearer " + token,
    "Accept": "application/json"
  };
  request(method, PERKS_API + path, headers, null, function (err, resp, data) {
    cb(err, resp.status || 0, parseJSON(data), data);
  });
}

function refreshAccessToken(refreshToken, cb) {
  var headers = {
    "Content-Type": "application/json",
    "Accept": "application/json"
  };
  var body = JSON.stringify({ refresh_token: refreshToken });
  request("POST", REFRESH_URL, headers, body, function (err, resp, data) {
    if (err) {
      log("刷新请求失败: " + err);
      return cb(false);
    }
    if (resp.status !== 200) {
      log("刷新失败: " + errorText(resp.status || 0, parseJSON(data), data));
      return cb(false);
    }
    var tokens = findTokens(parseJSON(data), {});
    if (!tokens.access) {
      log("刷新响应中没有 access_token");
      return cb(false);
    }
    $persistentStore.write(tokens.access, K_ACCESS);
    if (tokens.refresh) $persistentStore.write(tokens.refresh, K_REFRESH);
    log("access_token 已刷新");
    cb(true, tokens.access, tokens.refresh || refreshToken);
  });
}

function doCheckin(accessToken) {
  apiCall("POST", "/checkin", accessToken, function (err, status, json, raw) {
    if (err) {
      log("签到请求失败: " + err);
      notify("签到失败", "网络请求出错：" + err);
      return finish();
    }
    if (status !== 200 || !json || json.error) {
      var msg = errorText(status, json, raw);
      log("签到失败: " + msg);
      notify("签到失败", msg);
      return finish();
    }
    var text;
    if (json.capped && !json.amount) {
      text = "签到额度已达上限 $" + json.cap + "，今日不加额度，连签照算（连续第 " + json.streak + " 天）。";
    } else {
      text = "签到成功，+$" + json.amount + "，已连续 " + json.streak + " 天。";
      if (json.capped) text += "（签到额度上限 $" + json.cap + "）";
    }
    log(text);
    notify("签到完成", text);
    finish();
  });
}

function attempt(accessToken, refreshToken, allowRefresh) {
  apiCall("GET", "/status", accessToken, function (err, status, json, raw) {
    if (err) {
      log("查询状态失败: " + err);
      notify("签到失败", "查询状态出错：" + err);
      return finish();
    }

    if (status === 401) {
      if (allowRefresh && refreshToken) {
        log("access_token 已失效，尝试刷新");
        return refreshAccessToken(refreshToken, function (ok, newAccess, newRefresh) {
          if (ok) return attempt(newAccess, newRefresh, false);
          notify("登录已失效", "请打开 https://jarvisai.to 重新登录一次，以更新签到凭据。");
          finish();
        });
      }
      notify("登录已失效", "请打开 https://jarvisai.to 重新登录一次，以更新签到凭据。");
      return finish();
    }

    if (status !== 200 || !json || !json.user || !json.checkin) {
      var msg = errorText(status, json, raw);
      log("查询状态异常: " + msg);
      notify("签到失败", "查询状态异常：" + msg);
      return finish();
    }

    if (json.user.banned) {
      log("账号已停用");
      notify("账号已停用", "站点提示账号被停用（同一人多账号），已跳过签到。");
      return finish();
    }

    var c = json.checkin;
    if (c.done) {
      var text = "今日已签到，已连续 " + c.streak + " 天" + (c.tomorrow !== undefined ? "，明天可领 $" + c.tomorrow : "") + "。";
      log(text);
      notify("今日已签到", text);
      return finish();
    }

    doCheckin(accessToken);
  });
}

(function main() {
  var access = $persistentStore.read(K_ACCESS) || "";
  var refresh = $persistentStore.read(K_REFRESH) || "";

  if (!access && !refresh) {
    log("未找到登录凭据");
    notify("未获取到登录凭据", "请开启 MITM 并信任证书后，打开 https://jarvisai.to 登录一次。");
    return finish();
  }

  if (!access) {
    // 只有 refresh_token 时先续期
    return refreshAccessToken(refresh, function (ok, newAccess, newRefresh) {
      if (ok) return attempt(newAccess, newRefresh, false);
      notify("登录已失效", "请打开 https://jarvisai.to 重新登录一次，以更新签到凭据。");
      finish();
    });
  }

  attempt(access, refresh, true);
})();
