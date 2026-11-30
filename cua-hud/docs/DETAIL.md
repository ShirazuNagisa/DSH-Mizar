# CUA 窗口卡片

在 DSH Web 界面右下角显示一张「agent 正在操作的窗口」浮动卡片。卡片为 177 px 宽、8 px 圆角，带截图、居中的 62 px 图标块和右下角的绿色 ✓ 徽标。agent 开始操作时淡入（150 ms `opacity` 过渡），当前操作结束并保留最后一帧 3 秒后淡出。整个表面只使用 `--dsw-alias-*` 主题 token，不覆盖页面 DOM。

## 数据从哪来

1. 桌面端（AGI Mizar）在 `~/.agi-mizar/endpoint.json` 里发布 `{ port, token }`。
2. 宿主插件 `index.js` 每 250 ms 请求 `http://127.0.0.1:<port>/api/v1/computer-use/pip`，带 `Authorization: Bearer <token>`，期望的 JSON 形状是：

   ```json
   {
     "activity": {
       "identity": { "sessionId": "…", "turn": "…", "callId": "…", "rootCallId": "…" },
       "tool": "…",
       "phase": "running",
       "appBundleId": "…",
       "windowId": 1
     },
     "frames": [
       {
         "sessionId": "…",
         "windowId": 1,
         "width": 1280,
         "height": 800,
         "scale": 2,
         "jpegBase64": "…",
         "capturedAtUnixMs": 0
       }
     ]
   }
   ```

3. 宿主把状态机和最新一帧通过认证过的 `GET /api/cua-hud/live` SSE 推给浏览器：先发 `event: hello`，之后每 250 ms 发 `event: state` 和 `event: frame`，并每 15 s 加一次心跳。相同的截图只重复发送元数据，不重复发送 base64。
4. 客户端 `client.js` 用 `EventSource` 订阅该路由（断线 2 秒后重连），并把卡片注册进 `shell.overlay`。

## 状态

- `activity` 为空 → `idle`，卡片淡出。
- `phase` 为 `awaiting_approval` / `running` → `active`，卡片淡入并显示最新帧。
- `phase` 为 `completed` / `failed` → 保留最后一帧 3 秒，然后回到 `idle`。
- 桌面端不可达时静默降级：每 2 秒重试，不写日志。

## 限制

- 依赖桌面端尚未实现的 `GET /api/v1/computer-use/pip`；该端点不可用时卡片保持 `idle`。
- 窗口图标没有随帧下发，卡片使用内置的显示器图形。
