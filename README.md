# 飞牛 fnOS 主机在线监测（EdgeOne Makers）

基于 EdgeOne Makers 的 **Cloud Functions（Node.js）+ Blob 存储** 实现：**云端每 5 分钟主动探测**，无需在 NAS 安装任何心跳脚本。支持多设备、自定义探针、自定义推送渠道及主备降级。

存储使用 Blob 的**强一致读取**，无需申请 KV、无需绑定命名空间——部署后首次请求会自动创建存储。

> ⚠️ **定时触发由腾讯云 SCF 承担**：EdgeOne 免费版的 `schedules` 最小间隔是 1 天，无法每 5 分钟触发（会导致构建失败）。因此 `edgeone.json` 不含定时任务，改由腾讯云 SCF 每 5 分钟 POST `/api/cron/check`。详见 `scf-timer/部署说明.md`。

## 工作原理

```
SCF 定时触发(5min) ──POST──> /api/cron/check
                      ↓
                 L0 出口自检 → 逐设备探测(L1 平台 / L2 入口 / L3 影视后端)
                      ↓ 平台降级则冻结判定
                幂等时间戳状态机 → 观察模式记日志 / 告警模式推送
                      ↓ 主渠道失败
                   备用渠道降级
```

- **L0**：探测百度，确认云端函数出口网络正常，异常时本轮结果作废（避免误报，也避免发不出通知）。
- **L1**：探测 `https://fnos.net/<FNID>`，飞牛平台自身故障时**冻结判定**，不算设备离线。
- **L2**：探测 `https://<FNID>.fnos.net/`，确认设备 Web 入口可达。
- **L3**：探测 `https://<FNID>.fnos.net/music/api/v1/sys/config`，断言 `code=0` 且 `serverGUID` 匹配，确认影视后端服务活着（这是实测下来最可靠的探针）。
- **状态机**：只存时间戳（`lastOkAt` / `lastFailAt` / `lastAlertAt` / `lastRecoverAt`），用 `max` 幂等合并；读取统一走 Blob 强一致，既不丢计数也不会读到旧值。
- **看门狗**：`sys_last_run` 记录定时任务最近执行时间，超过 15 分钟未更新视为监控自身停摆。

## 一、部署步骤

### 1. 配置环境变量

在项目 → 环境变量中添加（Blob 存储无需申请、无需绑定，首次请求自动创建）：

| 变量名 | 说明 | 示例 |
|---|---|---|
| `SECRET_MASTER_KEY` | 主密钥：加密渠道密钥 + 签发后台会话令牌。必须配置，生成一个长随机串 | `openssl rand -hex 32` |
| `CRON_TOKEN` | （推荐）定时请求校验令牌，和 SCF 侧保持一致。不配则 `/api/cron/check` 公网开放 | `openssl rand -hex 24` |

> 管理密码在**首次打开后台时设置**，保存在 Blob 中（PBKDF2 哈希），无需 `ADMIN_TOKEN`。企业微信 / PushPlus 等渠道密钥在后台「推送渠道」里直接填写，保存时 AES-GCM 加密后写入 Blob，接口返回时脱敏、不回显。旧版 `ADMIN_TOKEN` 仍兼容，但不推荐使用。

### 2. 部署项目

请使用 **Git 导入** 部署（仓库：`https://github.com/linbei945/fnos-monitor-deploy.git`），构建配置保持默认。`edgeone.json` 现在**不含 `schedules`**——EdgeOne 免费版定时任务最小间隔为 1 天，配置短间隔会导致构建失败。定时改由下一步的腾讯云 SCF 承担。

部署后首次运行会自动创建名为 `fnos-monitor` 的 Blob store，并写入 `config.example.json` 等价的默认配置，**默认是观察模式，只记录不推送**。

### 3. 部署定时触发器（腾讯云 SCF，必做）

EdgeOne 部署完成后，按 `scf-timer/部署说明.md` 创建一个 SCF 函数，每 5 分钟 POST `https://你的域名/api/cron/check`。要点：

- 运行环境 Node.js 18+，入口 `index.main_handler`，代码用 `scf-timer/index.js`
- 环境变量 `CHECK_URL` = `https://你的域名/api/cron/check`，`CRON_TOKEN` = 上面配的同一个值
- 定时触发器七段式 cron：`0 */5 * * * * *`（每 5 分钟）

不做这一步，监控不会自动运行。SCF 每月约 8640 次调用，完全在免费额度内。

## 二、可视化管理后台

部署后直接访问项目根路径（例如 `https://你的域名/`）即可打开可视化管理后台。**首次打开会要求设置管理密码**（至少 8 位），密码以 PBKDF2 哈希保存在 Blob 中；以后用该密码登录，会话令牌保存在浏览器本地，无需重复输入。可在「系统设置 → 修改管理密码」中随时改密，改密后旧会话立即失效。

功能一览：

- **概览**：设备总数/离线数/告警数统计、每台设备各探针的实时状态、看门狗健康度、按设备查看最近 10 条探测日志。
- **设备管理**：可视化添加/编辑/删除设备，动态增减探针，图形化配置探针的期望状态码、正文关键词、JSON 字段断言；一键启用/禁用设备。
- **推送渠道**：可视化添加/编辑/删除渠道（企微机器人 / PushPlus / 自定义 Webhook），直接填写密钥（加密存入 Blob，不回显）或改用环境变量名，配置主备顺序；删除渠道时自动从所有设备解绑。
- **系统设置**：一键切换观察/告警模式、修改告警参数、修改管理密码、向指定设备发送测试推送（实时显示每个渠道的送达结果）。

后台是纯静态页面（`index.html` + `assets/` 位于项目根目录），不依赖构建工具，所有操作通过调用上述管理 API 完成，与直接 curl 调用等价。部署采用 Git 导入，push 后自动重新部署。具体见《部署操作手册.md》。

## 三、上线前标定流程（重要）

1. 部署后等待 30 分钟，用状态接口查看探测日志：
   ```
   # 先在浏览器登录后台，从 localStorage 的 fnos_monitor_admin_token 取出会话令牌
   curl -H "X-Admin-Token: 你的会话令牌" "https://你的域名/api/status"
   ```
   确认三探针在设备正常时均为 `ok: true`。
2. 故意关机或拔网线一次，观察日志中失败证据是否符合预期。
3. 测试推送链路：
   ```
   curl -X POST -H "X-Admin-Token: 你的TOKEN" \
     "https://你的域名/api/admin/config?action=testNotify" \
     -H "Content-Type: application/json" -d '{"id":"linbei945"}'
   ```
   确认企业微信收到测试消息，再验证主渠道失效时能降级到 PushPlus。
4. 一切正常后切换到告警模式：
   ```
   curl -X POST -H "X-Admin-Token: 你的TOKEN" \
     "https://你的域名/api/admin/config?action=setMode" \
     -H "Content-Type: application/json" -d '{"mode":"alert"}'
   ```

## 四、管理 API 参考

除 `authStatus` / `setup` / `login` 外，所有请求需带 `X-Admin-Token: 会话令牌`（浏览器登录后保存在 localStorage 的 `fnos_monitor_admin_token`；也可用 `?token=xxx`）。旧版 `ADMIN_TOKEN` 环境变量仍兼容。

| action | 方法 | 说明 | 请求体示例 |
|---|---|---|---|
| `authStatus` | POST | 查询是否已设置管理密码（无需鉴权） | — |
| `setup` | POST | 首次设置管理密码（无需鉴权） | `{"password":"至少8位"}` |
| `login` | POST | 密码登录，返回 token（无需鉴权） | `{"password":"..."}` |
| `changePassword` | POST | 修改管理密码，返回新 token | `{"oldPassword":"...","newPassword":"..."}` |
| `get` | GET | 查看当前完整配置（渠道密钥已脱敏） | — |
| `addDevice` | POST | 添加/部分更新设备 | `{"device": {...}}` |
| `updateDevice` | POST | 全量替换设备 | `{"device": {...}}` |
| `deleteDevice` | POST | 删除设备 | `{"id":"linbei945"}` |
| `addChannel` | POST | 添加/部分更新渠道 | `{"id":"my_bot","channel":{...}}` |
| `updateChannel` | POST | 全量替换渠道 | `{"id":"my_bot","channel":{...}}` |
| `deleteChannel` | POST | 删除渠道（自动解绑） | `{"id":"my_bot"}` |
| `setMode` | POST | 切换 observe / alert | `{"mode":"alert"}` |
| `setSettings` | POST | 修改全局参数 | `{"settings":{"alertDelayMin":10}}` |
| `testNotify` | POST | 测试某设备的推送链路 | `{"id":"linbei945"}` |

示例调用：

```bash
BASE="https://你的域名/api/admin/config"
TOKEN="你的会话令牌"

# 查看配置
curl -H "X-Admin-Token: $TOKEN" "$BASE?action=get"

# 添加第二台设备（FNID 为 abc123，假设其 serverGUID 为 xxx）
curl -X POST -H "X-Admin-Token: $TOKEN" -H "Content-Type: application/json" \
  "$BASE?action=addDevice" -d '{
  "device": {
    "id": "abc123", "name": "书房 NAS", "enabled": true,
    "probes": [
      {"id":"platform","name":"飞牛云服务","level":"L1","url":"https://fnos.net/abc123","expect":{"status":[200],"bodyHasAny":["FN Connect","fnOS","飞牛"]}},
      {"id":"web","name":"设备 Web 入口","level":"L2","url":"https://abc123.fnos.net/","expect":{"status":[200],"bodyHasAny":["fnOS","飞牛"]}},
      {"id":"music_api","name":"影视后端服务","level":"L3","url":"https://abc123.fnos.net/music/api/v1/sys/config","expect":{"status":[200],"jsonEquals":{"code":0,"data.serverGUID":"替换为实际GUID"}}}
    ],
    "channels": ["wecom_main", "pushplus_backup"]
  }
}'

# 添加一个自定义 Webhook 渠道（钉钉/飞书/Bark 等支持 JSON POST 的服务）
curl -X POST -H "X-Admin-Token: $TOKEN" -H "Content-Type: application/json" \
  "$BASE?action=addChannel" -d '{
  "id": "dingtalk",
  "channel": {
    "type": "custom_webhook", "name": "钉钉机器人", "enabled": true,
    "valueEnv": "DINGTALK_TOKEN",
    "url": "https://oapi.dingtalk.com/robot/send?access_token=xxx",
    "method": "POST",
    "bodyTemplate": "{\"msgtype\":\"markdown\",\"markdown\":{\"title\":\"{{title}}\",\"text\":\"{{content}}\"}}"
  }
}'
```

> `custom_webhook` 的 `bodyTemplate` 中 `{{title}}` 和 `{{content}}` 会被替换为实际通知内容，可适配任意接受 JSON POST 的推送服务。

## 五、全局参数说明（`setSettings`）

| 参数 | 默认值 | 说明 |
|---|---|---|
| `alertDelayMin` | 10 | 连续失败超过多少分钟才告警（5 分钟探测一次，约 2 个周期） |
| `repeatMin` | 60 | 持续故障每隔多少分钟重发一次 |
| `recoverConfirmMin` | 0 | 恢复确认延迟，0 表示首次探测成功即发恢复通知 |
| `observeMode` | true | 观察模式（只记日志不推送） |

## 六、本地自测

```bash
npm test
```

模拟原生 Blob store 与网络，覆盖 23 项测试：配置 CRUD、探针断言、状态机判定与幂等性、通知主备降级、定时任务端到端、CRON_TOKEN 鉴权、密码与密钥加密。

## 七、文件结构

```
cloud-functions/
├── api/
│   ├── cron/check.js        # 探测入口（SCF 每5分钟 POST 触发，CRON_TOKEN 鉴权）
│   ├── admin/config.js      # 配置管理 API
│   └── status.js            # 状态查询 API
└── lib/
    ├── blob.js              # Blob 原生数据访问（set/get/list/delete，读取强制强一致）
    ├── response.js          # 响应工具
    ├── crypto.js            # AES-GCM 加密与 HMAC 会话签名
    ├── auth.js              # 后台密码、登录、改密与鉴权
    ├── config.js            # 配置模型与校验
    ├── probe.js             # 探测与断言
    ├── state.js             # 状态机与日志
    └── notify.js            # 通知渠道适配器
index.html                   # 可视化管理后台页面（站点根）
assets/
├── style.css                # 后台样式
└── app.js                   # 后台交互逻辑
edgeone.json                 # Cloud Functions 配置（无 schedules，见下方说明）
scf-timer/
├── index.js                 # 腾讯云 SCF 定时触发器代码
├── package.json             # SCF 运行时声明（CommonJS）
└── 部署说明.md              # SCF 创建、cron、环境变量步骤
package.json                 # 项目描述（含 @edgeone/pages-blob 依赖）
config.example.json          # 配置结构参考
test/local-test.mjs          # 本地自测
部署操作手册.md              # 详细部署步骤（以 Git 导入为主）
.gitignore                   # 忽略 node_modules、部署包与临时文件
```

## 八、已知限制

- Blob 读取统一走强一致（`consistency: 'strong'`），状态机不会读到旧值；时间戳仍用 max 幂等合并，容忍定时任务偶发乱序执行。
- **EdgeOne 免费版不支持短间隔定时**（最小 1 天）。`schedules` 已移除，必须部署 `scf-timer/` 的腾讯云 SCF 函数才能真正每 5 分钟触发；否则后台看门狗会显示停摆。
- `/api/cron/check` 默认公网可达；配置 `CRON_TOKEN` 后仅接受带正确 token 的请求，防止被滥用。
- Cloud Functions 运行在 Node.js 20，部署时建议选择「含中国大陆」的加速区域，降低对国内飞牛服务与通知渠道的探测误报。
- 企微机器人限制 20 条/分钟、markdown 4096 字节，代码已做截断到 3800 字节。
- 若飞牛平台自身故障（L1 失败），本轮冻结判定、不告警，避免误报；但此时也无法确认设备真实状态。
