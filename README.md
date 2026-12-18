# 贾维斯公益站（jarvisai.to）定时签到模块

每天定时调用 `https://jarvisai.to/perks/api/checkin` 完成签到，并把结果（奖励、连续天数、当前余额）发到 Surge 通知。

## 文件

| 文件 | 作用 |
|---|---|
| `jarvisai-checkin.sgmodule` | 模块本体：参数表、定时签到 cron、Token 捕获脚本、MITM 主机名 |
| `scripts/jarvis-checkin.js` | 定时签到主脚本：刷新 Token、查询/执行签到、查询余额、重试与通知 |
| `scripts/jarvis-token-capture.js` | 从主站登录/刷新/请求流量中自动捕获 `access_token` 和 `refresh_token`（只读，不改包） |

## 功能特性

- **自动捕获 Token**：开启 MITM 后，从主站请求头与 `/api/v1/auth/` 登录/刷新响应中捕获凭据并写入 Surge 持久化存储；首次捕获或登录产生新 `refresh_token` 时发送「凭据已捕获」通知（受 `NOTIFY` 控制，60 秒内去重；日常 Token 轮换静默更新）。
- **自动续期**：每次运行优先用 `refresh_token` 换新 `access_token`（并保存轮换后的 `refresh_token`）；接口返回 401 时自动刷新并重试一次。
- **两种凭据来源**：不想开 MITM 时，可在模块参数 `REFRESH_TOKEN` / `ACCESS_TOKEN` 手动填写。
- **可配置**：定时时间、任务名、出站策略/策略组、请求超时、站点域名、通知开关均可在模块参数里调整。
- **网络健壮性**：TLS 握手失败/超时/连接中断自动重试（指数退避）；遇到 Cloudflare/WAF 返回 HTML 挑战页时重试。
- **通知**：成功时显示获得额度、连续天数与当前余额（余额来自 `/api/v1/auth/me`，失败不影响签到结果）。

## 接口

| 用途 | 请求 |
|---|---|
| 刷新 Token | `POST /api/v1/auth/refresh`，body `{"refresh_token":"..."}` |
| 查询状态 | `GET /perks/api/status` |
| 执行签到 | `POST /perks/api/checkin` |
| 查询余额 | `GET /api/v1/auth/me` |

以上请求均带 `Authorization: Bearer <access_token>`。

## 模块参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `TIME` | `0 9 * * *` | 定时时间，cron 表达式（设备本地时区） |
| `TASK_NAME` | `贾维斯签到` | 定时任务名；改成单个 `#` 可注释掉整行以关闭定时签到 |
| `REFRESH_TOKEN` | `未配置` | 可选。浏览器登录 jarvisai.to 后控制台执行 `localStorage.getItem('refresh_token')` 获取 |
| `ACCESS_TOKEN` | `未配置` | 可选。短效 access_token，仅在无法刷新时使用 |
| `POLICY` | `未配置` | 出站策略或策略组；保持 `未配置` 表示按分流规则；接口反复 TLS 握手失败时可指定稳定节点 |
| `TIMEOUT` | `20` | 单次请求超时秒数 |
| `BASE_URL` | `jarvisai.to` | 站点域名，只填域名，不要带 `https://` |
| `NOTIFY` | `true` | 是否发送结果通知 |

> 所有参数都必须有值，留空会导致模块无法加载；不需要的参数保留默认值（`未配置` 会被脚本当作未设置）。

## 安装

模块地址（也可直接导入 `jarvisai-checkin.sgmodule`）：

```
https://raw.githubusercontent.com/Suk1u/surge-jarvisai-checkin/refs/heads/main/jarvisai-checkin.sgmodule
```

### 方式一：自动捕获（推荐）

1. 开启 Surge 的 MITM 并安装/信任证书，确认 `jarvisai.to` 在 MITM 主机名中（模块会自动 `%APPEND%`）。
2. 安装并启用模块。模块的 `script-path` 直接引用本仓库 `refs/heads/main` 的 GitHub Raw 地址，Surge 会自动下载并每 24 小时检查更新；仓库里的 `scripts/` 是脚本源码。
3. 用浏览器打开 `https://jarvisai.to` 并保持登录，随便点开几个页面（如 `/custom/perks`），让捕获脚本拿到 Token。可在 Surge 脚本日志中确认出现 `[贾维斯] 已捕获 access_token`。
4. 之后每天 09:00 自动签到。想改时间或任务名，点模块右侧「编辑参数」。

### 方式二：手动填 Token（不需要 MITM）

1. 浏览器登录 `https://jarvisai.to`，打开开发者工具控制台执行：
   ```js
   localStorage.getItem('refresh_token')
   ```
2. 把得到的值填入模块参数 `REFRESH_TOKEN`。
3. 安装并启用模块即可；此时 MITM 捕获脚本不会生效，但不影响定时签到。

### 网络访问不畅时

若 `raw.githubusercontent.com` 无法访问，可把模块里的 `script-path` 换成 jsDelivr 直链：

```
https://cdn.jsdelivr.net/gh/Suk1u/surge-jarvisai-checkin@main/scripts/jarvis-checkin.js
https://cdn.jsdelivr.net/gh/Suk1u/surge-jarvisai-checkin@main/scripts/jarvis-token-capture.js
```

## 手动测试

- Mac：`surge-cli script run 贾维斯签到`（若改过 `TASK_NAME`，换成对应名字）
- 或把模块参数 `TIME` 临时改成下一分钟等它触发，测完改回。
- 需要详细日志时，在脚本行尾补 `,debug=true`。

## 通知说明

| 通知标题 | 含义 |
|---|---|
| `[贾维斯] 凭据已捕获` | 自动捕获脚本首次保存 Token，或登录/注册响应带来新的 `refresh_token`；日常刷新轮换不会重复通知 |
| `[贾维斯] 签到成功` | 签到成功，显示获得额度、连续天数；达到签到额度上限时会说明；第二行显示当前余额 |
| `[贾维斯] 签到结果` | 今日已签到，或签到额度已达上限（连签照算） |
| `[贾维斯] 签到失败` | 未获取到凭据、账号停用、Token 失效、网络错误或接口异常，正文带原因与处理提示 |

## 卸载

停用/删除模块。如需清理已保存的凭据，可在 Surge 持久化存储中删除 `JARVIS_ACCESS_TOKEN`、`JARVIS_REFRESH_TOKEN`、`JARVIS_CAPTURE_NOTIFIED_AT` 三个键。

## 验证情况

- `surge_module_lint.py --strict`：0 error / 0 warning。
- 两个 JS 通过 Node 语法检查，并在模拟 Surge 环境（mock `$httpClient` / `$persistentStore` / `$notification` / `$done`）下覆盖：无凭据、刷新后签到、仅 access_token、刷新失败回退、401 二次刷新重试、已签到、账号停用、额度上限、HTML/WAF 重试、网络错误重试、模块参数透传（policy/timeout/accessToken）、关闭通知、Token 捕获及捕获通知（首次捕获、登录更新、刷新轮换静默、去重、关闭通知）等分支，全部通过。
- **未在 Surge 真机和真实账号上验证**：MITM 捕获、cron 实际触发、远程脚本加载和接口真实返回需要你安装后确认。接口路径和字段来自 `https://jarvisai.to/perks/` 页面源码、主站前端代码与公开响应探测（无 Token 时返回 401 JSON）。
