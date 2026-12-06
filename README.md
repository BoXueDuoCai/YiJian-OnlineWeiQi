# 弈间 · 在线围棋

一个清雅、轻量的中文围棋网站。暖木棋盘、黑白棋子、房间聊天，电脑和手机都能使用。**纯静态前端，可以部署到 GitHub Pages**；默认使用 PeerJS 公共信令，通过 WebRTC 连接两位棋友，无需注册或配置数据库。

## 已实现

| 功能 | 说明 |
| --- | --- |
| 创建／加入房间 | 六位数字房间号，支持复制房间号和邀请链接，每房间两位棋手 |
| 本地双人 | 无需联机，可在同一设备轮流落子 |
| 棋盘大小 | 9 路、13 路、19 路 |
| 贴目 | 中国数子法；新版黑贴 3¾ 子（分差相当于 7.5 目），旧版黑贴 2¾ 子（5.5 目）；另可选 6.5、0.5 或不贴目 |
| 执子方式 | 猜先、房主执黑／让先、房主执白、2–9 子固定让子；让子默认贴 0.5 目、白先 |
| 落子规则 | 提子、禁自杀、位置超级劫、落点合法性检查 |
| 停一手 | 双方连续停一手进入数子，支持恢复对局 |
| 数子终局 | 点击整组棋子标记死子，双方确认后结算；死子修改会清除确认，过期版本不能确认 |
| 形势判断 | 本地距离与围空启发式估算、领地标记、黑白分差条 |
| 计时 | **默认不限时**；可开启每方总用时，超时判负；不是读秒制 |
| 悔棋 | 本地立即撤回一手；在线需对方同意；已用时间不退还 |
| 其他 | 认输、再来一局、聊天、提子数、落子记录、坐标开关、手数开关、可选落子音效 |
| 棋谱 | 导出标准 SGF，包含贴目、棋手、让子、停一手及结果 |
| 键盘与手机 | 方向键移动落点、回车／空格落子；适配手机、平板、桌面 |

## 在本机运行

推荐 Node.js 24。进入项目目录后运行：

```bash
npm install
npm run dev
```

打开终端显示的地址（默认 `http://localhost:5173`）。也可使用项目自带锁文件对应的 pnpm：

```bash
npx pnpm@11.28.5 install
npx pnpm@11.28.5 dev
```

生产构建与预览：

```bash
npm run build
npm run preview
```

构建产物在 `dist/`。请通过 HTTP/HTTPS 服务访问，不能直接双击 `index.html` 运行模块化前端。

## 部署到 GitHub Pages

仓库已包含 `.github/workflows/deploy.yml`，会自动安装依赖、运行规则测试、构建并发布。

1. 在 GitHub 新建仓库，将项目源代码上传或推送到 **main** 分支。无需上传 `node_modules/` 或 `dist/`。
2. 进入仓库 **Settings → Pages → Build and deployment**，将 **Source** 设为 **GitHub Actions**。
3. 打开 **Actions → Deploy to GitHub Pages**，等待自动工作流完成；也可以选择 **Run workflow** 手动运行。
4. 打开工作流部署结果提供的网址，通常为 `https://你的用户名.github.io/仓库名/`。
5. 一人创建房间，另一人使用同一个网站输入房间号即可。

Vite 使用相对资源路径，支持普通项目仓库子目录，也支持自定义域名。也可把 `dist/` 部署到 Cloudflare Pages、Netlify、Vercel 或任意静态网站服务，构建命令为 `pnpm build`，输出目录为 `dist`。

本项目尚未关联或发布到你的 GitHub 账号；已有完整可部署代码与工作流。

## 联机原理与可用范围

```text
GitHub Pages / 静态主机
          │ 提供网页
     ┌────┴────┐
   房主浏览器   棋友浏览器
     └─ WebRTC 数据通道 ─┘
       ↑ 公共 PeerJS 信令协助发现与建立连接
       ↑ NAT 无法直连时尝试 ICE 中的 TURN 中继
```

- 房主浏览器持有棋局，校验客方操作并同步快照；客方不能替另一方落子或修改规则。游戏和聊天只向已入座的对手同步，额外来客会收到满员提示。
- 默认复制 PeerJS 1.5.5 的 ICE 配置（含其公共 TURN），再补充 Google／Cloudflare STUN。**公共服务可达性、容量和双方网络会影响连接，不能保证所有网络都能连上**。严格 NAT、校园网、公司防火墙等环境可能需要自建信令或可用 TURN。
- 仅信令掉线且已有数据通道仍正常时，对局可继续；真正对手断线时冻结计时。异常断线通过每 2 秒心跳检测，约 8–10 秒无响应后暂停；设备休眠或后台严重限速也可能触发断开。当前不支持断线后恢复身份、房主迁移或离线继续原局，请先导出棋谱后重新开房。
- 对局和聊天保存在房主浏览器内存，刷新／关闭页面会离开房间。昵称和对局偏好保存在本机浏览器。
- 六位房间号用于找到房间，不是账号认证。此版本适合朋友间对弈；房主是可信裁判，不是防作弊竞赛服务器。
- 局内形势判断**不是专业 AI**，不分析复杂死活、劫争与双活。终局需玩家确认死子；有争议请恢复对局继续确认。数子法计算活子与围住的空点，不重复加入提子数。
- 计时以房主浏览器为准。浏览器休眠、后台限速或设备时钟变动会影响精度，不适合严肃比赛。

## 可选：自建信令与 TURN

默认无需配置。需要时将 `.env.example` 复制为 `.env.local`，填入服务信息后重新运行／构建：

```dotenv
VITE_PEER_HOST=peer.example.com
VITE_PEER_PORT=443
VITE_PEER_PATH=/peerjs
VITE_PEER_SECURE=true
VITE_ICE_SERVERS=[{"urls":"stun:stun.cloudflare.com:3478"},{"urls":"turn:turn.example.com:3478","username":"demo-user","credential":"short-lived-credential"}]
```

`VITE_ICE_SERVERS` 是一行 JSON 数组，设置后**完整替换**默认 ICE 列表。仅自建信令并不能解决所有 NAT 问题，还需要正确配置 TURN 中继。

GitHub Actions 部署时，在仓库 **Settings → Secrets and variables → Actions → Variables** 添加同名变量；工作流已将这些值传给构建。`VITE_` 变量最终会公开在前端包中，不要放私钥或后端密钥。HTTPS 网页应使用 HTTPS/WSS 信令，外网联机请使用安全页面或 localhost。

## 验证

规则与同步协议测试：

```bash
npm test
npm run build
```

目前包含 27 项单元测试：吃单子与整组、禁自杀、劫与跨 pass 超级劫、悔棋恢复、让子、计分、SGF 转义、快照完整恢复以及 500 手棋局的数据大小。最终验证中，27 项单元测试、7 项浏览器集成测试与生产构建均已通过。

真实浏览器测试：

```bash
npx playwright install chromium
npm run test:e2e
```

测试会启动仅供本机验证的 PeerJS 信令（`127.0.0.1:9001`）与测试页面（`127.0.0.1:5173`），用不同浏览器上下文实际建立 WebRTC 连接，覆盖对弈、聊天、悔棋、死子共识、房间满员、断线计时和手机布局。测试不依赖公共信令，无法代表所有公网 NAT 环境。

也可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定本机 Chromium 路径。运行浏览器测试前，请关闭占用 5173 端口的开发服务，避免复用未加载测试信令配置的页面。

## 项目结构

```text
src/
  App.tsx                 中文界面、弹窗和对局操作
  styles.css              响应式界面样式
  components/Board.tsx     SVG 棋盘和键盘交互
  lib/go.ts               不可变围棋规则、计分、SGF
  lib/useMatch.ts          房主裁决、计时、聊天、双方确认
  lib/room.ts              PeerJS 房间传输与连接清理
  lib/protocol.ts          棋局快照压缩和恢复
  main.tsx                React 入口
tests/
  go.test.ts              围棋规则测试
  protocol.test.ts        快照与长棋局测试
  e2e/app.spec.ts          浏览器集成测试
  signal-server.ts        仅用于测试的本地信令
.github/workflows/
  deploy.yml              GitHub Pages 自动发布
```

技术栈：React + TypeScript + Vite + PeerJS + Lucide。MIT 许可。
