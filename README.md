# 贾维斯公益站（jarvisai.to）定时签到模块

每天定时调用 `https://jarvisai.to/perks/api/checkin` 完成签到，并把结果发到 Surge 通知。

## 文件

| 文件 | 作用 |
|---|---|
| `jarvisai-checkin.sgmodule` | 模块本体：2 个 Token 捕获脚本 + 1 个每日签到 cron + MITM 主机名 |
| `scripts/jarvis-token-capture.js` | 从主站登录/刷新/请求流量中捕获 `access_token` 和 `refresh_token` |
| `scripts/jarvis-checkin.js` | 定时签到；access_token 过期时自动用 refresh_token 续期并重试 |

## 工作原理

1. 主站登录后，`/api/v1/auth/login` 的响应里有 `access_token` 和 `refresh_token`，之后的请求头带 `Authorization: Bearer <access_token>`。
2. 模块通过 MITM 读取这些流量（只读，不改请求/响应），把凭据存入 Surge `$persistentStore`。
3. 每天 08:05（设备本地时间）cron 触发：
   - `GET https://jarvisai.to/perks/api/status`
   - 未签到则 `POST https://jarvisai.to/perks/api/checkin`
   - 若返回 401，则 `POST https://jarvisai.to/api/v1/auth/refresh` 续期后重试一次
4. 结果通过 `$notification.post` 通知。

## 安装

1. 开启 Surge 的 MITM 并安装/信任证书，确认 `jarvisai.to` 在 MITM 主机名中（模块会自动 `%APPEND%`）。
2. **放置脚本**：`script-path` 是相对 **profile 目录**（当前生效 `.conf` 所在目录）解析的，不是相对模块文件所在目录。把本目录下的 `scripts/` 整个复制到 profile 目录，使其变为：
   ```
   <profile 目录>/scripts/jarvis-token-capture.js
   <profile 目录>/scripts/jarvis-checkin.js
   ```
   - 不想放本地文件时，也可以把两个 JS 上传到任意 HTTPS 地址（如 GitHub Raw / Gist），再把模块里两处 `script-path=scripts/...` 改成对应 URL。
3. 安装并启用 `jarvisai-checkin.sgmodule`。
4. **登录一次**：用浏览器打开 `https://jarvisai.to` 并保持登录，随便点开几个页面（如 `/custom/perks`），让捕获脚本拿到 Token。可在 Surge 请求查看器/脚本日志中确认出现 `[贾维斯] 已捕获 access_token`。
5. 之后每天 08:05 自动签到。想改时间，修改模块里的 `cronexp="5 8 * * *"`（标准 5 段 cron，本地时区）。

## 手动测试

- Mac：`surge-cli script run Jarvis-Daily-Checkin`
- 或把模块里的 `cronexp` 临时改成下一分钟（如 `cronexp="30 14 * * *"`）等它触发，测完改回。
- iOS 没有 `surge-cli`，可用临时 cronexp 或 Surge 脚本编辑器手动运行。

## 通知含义

| 通知 | 含义 |
|---|---|
| 签到完成 | 签到成功，显示获得额度和连续天数；达到签到额度上限时会说明 |
| 今日已签到 | 当天已经签过（例如手动签过），无需重复 |
| 未获取到登录凭据 | 还没捕获到 Token：检查 MITM 是否开启、证书是否信任、是否登录过主站 |
| 登录已失效 | access_token 和 refresh_token 都失效，重新打开主站登录一次即可 |
| 账号已停用 | 站点提示账号被停用（同一人多账号），脚本跳过签到 |
| 签到失败 | 网络错误或接口返回异常，通知里带 HTTP 状态和接口错误信息 |

## 卸载

停用/删除模块；如需清理已保存的凭据，可在 Surge 的持久化存储中删除 `jarvis_access_token`、`jarvis_refresh_token` 两个键。

## 验证情况

- `surge_module_lint.py --strict`：0 error / 0 warning。
- 两个 JS 已用 Node 语法检查，并在模拟的 Surge 环境（mock `$httpClient` / `$persistentStore` / `$notification` / `$done`）下覆盖了：无凭据、正常签到、Token 过期自动刷新、已签到、刷新失败、额度上限、网络错误、Token 捕获等分支，全部通过。
- **未在 Surge 真机和真实账号上验证**：MITM 捕获、cron 实际触发、接口真实返回需要你安装后确认。接口路径和字段来自 `https://jarvisai.to/perks/` 页面源码与公开响应探测（无 Token 时返回 401 JSON）。
