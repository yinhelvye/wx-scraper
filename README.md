# 微信编辑器

基于Next.js + Tailwind CSS + Shadcn/UI的微信编辑器项目，支持多平台模板互通。

## 功能特点

- 支持多平台模板互通（135编辑器、96编辑器、公众号）
- 现代化UI界面，支持响应式设计
- 基于React和TypeScript开发
- 使用Tailwind CSS进行样式设计
- 组件库基于Shadcn/UI 

## 技术栈

- [Next.js](https://nextjs.org/) - React框架
- [Tailwind CSS](https://tailwindcss.com/) - CSS框架
- [Shadcn/UI](https://ui.shadcn.com/) - 可复用UI组件库
- [TypeScript](https://www.typescriptlang.org/) - 类型检查
- [PNPM](https://pnpm.io/) - 包管理工具

## 开始使用

1. 克隆项目

```bash
git clone https://your-repository-url.git
cd wx-editor
```

2. 安装依赖

```bash
pnpm install
```

3. 启动开发服务器

```bash
pnpm dev
```

4. 在浏览器中打开 [http://localhost:3000](http://localhost:3000)

## 项目页面

- 首页跳转到 `/edit`，管理入口为 `/admin`
- 模板选择页：用于选择和提取不同平台的模板

## 添加更多Shadcn/UI组件

```bash
pnpm dlx shadcn@latest add [component-name]
```

例如：

```bash
pnpm dlx shadcn@latest add dialog dropdown-menu
```

## 构建生产版本

```bash
pnpm build
```

## 启动生产服务器

```bash
pnpm start
```

## 许可证

MIT
## 🚀 快速启动 (推荐)

本项目已提供一键启动脚本，小白也能无痛运行：
1. 双击运行项目根目录下的 `start.bat`
2. 脚本会自动安装所需依赖并启动本地服务器
3. 服务完全就绪后将自动在浏览器中打开使用界面操作

---

## 💻 手动开发指南

1. 安装依赖

```bash
pnpm install
```

2. 启动开发服务器

```bash
pnpm dev
```

3. 在浏览器中打开 [http://localhost:3000](http://localhost:3000)

## 🌟 核心功能

1. **直接提取源码 (New)**：无需保存到任何编辑器，一键获取目标模板的底层 HTML 纯净源码并复制。
2. **账号保存互通**：支持通过配置账号将 A 平台的优秀模板提取并无缝保存到您绑定的 B 平台账号下。
3. **多平台支持**：内置对135编辑器、96编辑器以及原生微信公众号文章的适配解析。

## 服务端配置

请为各环境分配独立的存储实例，所有密钥均由运行环境注入。缺少配置时相关功能拒绝执行。

| 用途 | 变量 |
| --- | --- |
| Redis REST | `UPSTASH_REDIS_REST_URL`、`UPSTASH_REDIS_REST_TOKEN` |
| 任务签名、访问码标识和会话隔离 | `TASK_HMAC_SECRET`，至少 32 字节的独立随机密钥，各实例一致 |
| 管理页面、管理脚本、定时心跳 | 分别为 `ACCESS_CODE_ADMIN_PASSWORD`、`ACCESS_CODE_ADMIN_SECRET`、`CRON_SECRET` |
| 135 导出 | `LOGIN_135_EMAIL`、`LOGIN_135_PASSWORD` |
| 96 导出 | `LOGIN_96_PHONE`、`LOGIN_96_PASSWORD`、`LOGIN_96_AUTH_COOKIE_NAME`，最后一项仅填写能证明认证的字段名 |

恢复服务前应轮换历史暴露的令牌和口令，撤销旧会话，检查存量数据、日志与历史副本。轮换任务密钥会使既有任务签名无法校验，需先完成对账、归档和索引隔离。

上线前核验两家渠道的回执契约。登录需明确的 JSON 成功码和有效认证字段。135 保存需返回模板编号，转交还需返回匹配的收件人。96 保存需返回编号和目标账号。缺少证明时停止自动交付。

详见[发码管理](docs/access-code-admin-page.md)、[任务协议](docs/access-code-prd.md)、[记录与恢复](docs/extract-records-page.md)和[登录调度](docs/auto-login-admin-page.md)。

## 离线验证

安装锁定依赖后使用 `pnpm exec tsc --noEmit --incremental false` 和 `pnpm test`。测试将实际 Redis Lua 脚本放入内存解释器，使用合成配置与 HTTP 替身。

## 许可证

MIT
