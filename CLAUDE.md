# Silk Road AI Portal — Claude Code Project Context

> 这份文档由 Claude Code 自动加载,作为项目永久上下文。
> 每次启动 `claude` 时都会读取,不需要重复说项目背景。

---

## 项目身份

- **名字**: Silk Road AI Portal (silkroadai-portal)
- **GitHub**: https://github.com/yexioy/silkroadai
- **角色**: new-api 客户层(Customer Portal)— W2 D3 已切到 B3 路线
- **来源**: Fork 自 [touwaeriol/sub2apipay](https://github.com/touwaeriol/sub2apipay)(已归档)
- **目标域名**: portal.silkroadai.io

---

## 项目核心定位 — **必读**

这是一个**给 new-api 套客户层**的项目。new-api 本身**一个字不改**(AGPL),我们只在前面套一层:

- 客户在 portal 注册 / 登录 / 充值 / 拿 API Key / 看用量
- portal 在背后调 new-api Admin API:创建 user → login as user → rotate access_token → create token → 拿 sk-xxx
- 充值 = 调 `POST /api/user/manage` `add_quota` 给 user(**user.quota 是单点预算门**,token 永远 unlimited_quota)
- new-api 是模型路由后端(117 个模型,跨 SiliconFlow / Anthropic / OpenAI / Sub2API 等),客户感知不到它的存在

**历史**:W1 走 LiteLLM 路线(15 个模型)。W2 D3 用户决定切到 B3:new-api 后端 + 自写前端 + Chat UI。LiteLLM 客户端代码现在保留在 `src/lib/litellm.archive/` 作 W1 参考,`src/lib/litellm/client.ts` 是 thin shim 让老 routes 编译。详见 `_bootstrap/docs/PROJECT-PLAN-B3.md`。

**禁止做的事**:

- ❌ 不要建议 fork 或修改 new-api **后端**源码(AGPL)。**前端例外(2026-10-22 起)**:operator 拍板把 portal 整体改为 AGPL-3.0,new-api 的模型广场前端已 vendored 到 `src/vendor/newapi-web/`(见其 `NOTICE.md`);该目录保持上游风格、eslint/prettier/vitest 均忽略,改动只做 shim 不做重写,升级时按 NOTICE 里的改动清单重放
- ❌ 不要在 portal 里实现"模型路由"逻辑(new-api 已经做了)
- ❌ 不要尝试调 SiliconFlow / Anthropic / OpenAI 上游(走 new-api)
- ❌ 不要再调 LiteLLM(W3 D1 在 VPS 关停)— 任何 `@/lib/litellm/client` import 都是 R3 stub,不是真后端

---

## 技术栈

- **Frontend / Backend**: Next.js 16 (App Router) + React 19 + TypeScript 5
- **Styling**: TailwindCSS 4
- **Database**: PostgreSQL 16 + Prisma 7 ORM
- **Auth**: 自建 JWT(`jose` 库),bcrypt 密码哈希
- **Payments**: easypay(易支付,主)/ Alipay / WeChat Pay / Stripe
- **Validation**: Zod
- **Test**: Vitest
- **Package manager**: pnpm
- **Container**: Docker + docker-compose

---

## 目录结构

```
silkroadai/
├── prisma/
│   ├── schema.prisma            ← 数据库 schema(本项目最重要的文件之一)
│   └── migrations/              ← 自动生成的 SQL migration
├── src/
│   ├── app/
│   │   ├── api/                 ← API route handlers
│   │   │   ├── auth/            ← 注册/登录/找回密码(W2)
│   │   │   ├── user/            ← 客户用户信息
│   │   │   ├── orders/          ← 充值订单(从 Sub2ApiPay 继承,几乎不动)
│   │   │   ├── easy-pay/notify/ ← 易支付 callback(几乎不动)
│   │   │   └── admin/           ← 管理员后台 API
│   │   ├── pay/                 ← 支付页面 UI(继承,几乎不动)
│   │   ├── portal/              ← 客户后台 UI(W3 新增)
│   │   └── (auth)/              ← 登录/注册页面 UI(W2 新增)
│   ├── lib/
│   │   ├── litellm/             ← ⭐ LiteLLM client(原 sub2api/)
│   │   │   ├── client.ts        ← 12 个 Admin API 函数封装
│   │   │   └── types.ts
│   │   ├── auth/                ← JWT + session(W1 D4-5 新增)
│   │   ├── easy-pay/            ← 易支付 SDK(继承,不动)
│   │   ├── payment/             ← 支付提供方注册器(继承,不动)
│   │   ├── order/
│   │   │   └── service.ts       ← ⭐ 订单状态机(W2 大改:把 Sub2API 充值改成 LiteLLM update_budget)
│   │   ├── admin-auth.ts        ← 管理员鉴权(W1 D4 改)
│   │   └── prisma.ts            ← Prisma client singleton
│   └── components/              ← React 组件
├── docker-compose.yml           ← 生产部署(VPS 上跑)
├── docker-compose.dev.yml       ← 本地开发
├── .env.example                 ← 环境变量模板
└── _bootstrap/                  ← Claude Code 别动这个目录,这是辅助资源
```

---

## 当前进度(实时更新)

⚠️ **每次 commit 时,如果完成了 WEEK1-CHECKLIST 或 WEEK2-CHECKLIST 里的某天,请更新这个区域**

### W1(LiteLLM 路线,已归档)

- [x] D1 — 项目重命名 + dev server 跑起来 ✅
- [x] D2 — Prisma schema 完成(User / LiteLLMKey / RechargeLog 三张新表)✅
- [x] D3 — LiteLLM client 烟雾测试通过 ✅
- [x] D4-5 — 替换 admin-auth + user/route 的 Sub2API 老调用 ✅ (R3 决策:订阅 stub,UI 留壳)
- [x] D6-7 — 注册接口端到端跑通 ✅ (W1 完成 🎉)

### W2(B3 路线 — new-api 切换,已合并)

- [x] D1-D2 — VPS 部署 new-api + 配置上游渠道 ✅ (在 VPS 上完成)
- [x] D3 — \_bootstrap 切到 B3 包 + 新分支 `feat/b3-newapi-switch` ✅
- [x] D4 — Prisma schema 切到 new-api 集成 ✅ (LiteLLMKey → NewApiToken)
- [x] D5 — `src/lib/newapi/client.ts` + 烟雾测试通过(117 模型) ✅
- [x] D6 — 注册接口切 new-api,端到端跑通(deepseek-v4-flash 真实调用) ✅
- [x] D7 — README + CLAUDE.md 更新 + push + PR ✅
- [x] **W2 PR #1 merged at `6c4b422`(2026-05-02)** 🎉

### W3(Auth 完善 + LiteLLM 关停)

- [x] D1 — VPS 收尾(2026-05-02):LiteLLM 容器停 + Caddy `api.silkroadai.io` 切到 new-api `:3000` + 3 个渠道配齐(SiliconFlow OpenAI / sub2api-claude Anthropic / sub2api-openai OpenAI)+ 117 模型可调 ✅
- [x] D2 — portal e2e 验证 ✅(2026-05-03,见 `docs/W3-D2-VERIFICATION.md`)— 注册 → sk-xxx → 三格式真实模型调用 → 用量回查全链路 200
- [x] D2.5 — SiliconFlow 短名 model_mapping 修复 ✅(2026-05-03,见 `scripts/rebuild-channel-model-mapping.ts` + gotcha #15 修复段)
- [x] D3 — login 端点上线 ✅(2026-05-03,见 `docs/W3-D3-LOGIN-VERIFICATION.md`)— `POST /api/auth/login` cookie session(JWT httpOnly SameSite=Lax 7d)+ apiKey 在 response,timing 防御 + banned 拒绝;6/6 单测 + 4 e2e 状态码全对 + cookie 反解 + apiKey 真打 ai.silkroadai.io 200
- [x] D4 — forgot password + reset password ✅(2026-05-03,见 `docs/W3-D4-FORGOT-PASSWORD-VERIFICATION.md`)— `POST /api/auth/{forgot,reset}-password` + 独立 `PasswordResetToken` 表 + 邮件基础设施 `src/lib/email/*` + JWT `session_token_version` 踢登机制 + `/reset-password` UI 页;14 单测 + 6 jwt 单测 + 7 真实 e2e PASS;SMTP 凭据 F1 已修(SMTP_HOST 配错成个人 QQ 邮箱,改成 `smtp.exmail.qq.com` + verify=true + 真实送达 1226627765@qq.com 收到)
- [x] D5 — register 邮箱验证(soft-block)✅(2026-05-03,见 `docs/W3-D5-EMAIL-VERIFICATION-VERIFICATION.md`)— `POST /api/auth/{verify-email,resend-verification}` + 独立 `EmailVerificationToken` 表 + register 注册时异步发邮件 + `/verify-email?token=` UI 页(自动 POST + StrictMode 防双消)+ User 加 `email_verified_at` 时间戳;同 migration 一并 drop W1 sub2apipay 4 个 stale 字段 + backfill 已有 user 视为已验证;21 新单测 + 6 真实 e2e 步骤 PASS;login 未改,**敏感操作 enforcement 留 W4 客户后台**
- [x] D6 — Google OAuth(OIDC)✅(2026-05-02,见 `docs/W3-D6-GOOGLE-OAUTH-VERIFICATION.md`)— `GET /api/auth/oauth/google/{start,callback}` + 新表 `oauth_accounts(provider, provider_account_id)` unique + `User.password_hash` 改 nullable;DIY with `jose`(零新依赖,不引 `openid-client`);state CSRF + S256 PKCE 双 cookie;5-branch email 冲突策略(login / link-verified / bootstrap-unverified / fresh-signup-with-provision-rollback / sub-conflict);15 单测 PASS,348 全套 PASS,**真实浏览器 smoke 待用户跑**(F4)
- [x] D7 — GitHub OAuth(原生 OAuth2)✅(2026-05-02,见 `docs/W3-D7-GITHUB-OAUTH-VERIFICATION.md`)— `GET /api/auth/oauth/github/{start,callback}` 复用 D6 的 `oauth_accounts` 表(`provider='github'`);**纯 fetch 实现,零新依赖**(没 id_token / 没 PKCE);state CSRF cookie 单守门;email 走 `/user/emails` 挑 `primary && verified`,无则拒;5-branch 冲突逻辑抽出共用 helper `src/lib/auth/oauth/account-link.ts`,GitHub callback 调用之,**Google callback 暂未改造**(D7 brief 不动 google,F1 sweep 留 W4-W5);39 新单测 + 全套 389/390 PASS / **0 fail**;**真实浏览器 smoke 待用户跑**

### W4-1(充值流改造 — portal-internal /pay + new-api add_quota)

- [x] D1 — `executeRecharge` 切 new-api `applyTopup` ✅(2026-05-03)— 删 W1 LiteLLM `createAndRedeem` stub(W3 D6 起会 throw deprecation,导致每个支付成功的 order 都 PAID→FAILED);CAS lock(PAID/FAILED → RECHARGING → COMPLETED)做主 idempotency,RechargeLog `findFirst` by `(order_id, source='payment')` 做二级 dedup(防"上轮 add_quota 成功但 status flip 前 crash");balance_before/after 用 `getUser(newapi_user_id).quota` 读,失败 fallback before+delta;9 新 `execute-recharge.test.ts` PASS
- [x] D2 — `createOrder` + `/api/orders` cookie auth + portal `/pay` `/login` 页 ✅(2026-05-03)— `createOrder` 切 `prisma.user.findUnique`(替 litellm shim getUser);新错误码 `AUTH_REQUIRED` 401 / `USER_NOT_FOUND` 404 / `USER_INACTIVE` 403(banned/disabled);`/api/orders` POST 改 cookie session(`getCurrentUser(req)`)删 `token` 字段;新 `/pay/page.tsx` server component 守门 + `/pay/pay-form.tsx` 5-tier(¥10/30/100/300/1000)+ custom amount + provider radio + window.location 跳网关;新 `/login/page.tsx` + `/login/login-form.tsx` 邮箱密码 + Google + GitHub 三选一(白名单 next 防 open-redirect);W1 1160 行 `/pay/page.tsx` 重命名 `page.legacy.tsx`(Next 自动忽略,留 reference);`src/app/page.tsx` forward 全 query(原仅 lang,影响 OAuth `?oauth_error=` 穿透);20 新单测(create-order auth 5 + /api/orders POST 6 + pay/login UI SSR smoke 9)
- [x] D3 — 集成测 + Google sweep + 易支付 sig alert ✅(2026-05-04,见 `docs/W4-1-RECHARGE-VERIFICATION.md`)— 5 集成测 `recharge-flow.test.ts`(happy / duplicate / defensive dedup / sig fail / applyTopup throw),用 `vi.hoisted()` + 内存 prisma mock + 真签名验证(`generateSign` 测试 pkey);Google callback refactored 改用共用 `linkOrCreateOAuthUser` helper(335→138 行,删 createUserFromGoogle + inline 5-branch),与 GitHub callback 走同一 code path,**D6 全套 15/15 仍 PASS 证明行为等价**;易支付 `verifyNotification` 失败现 `console.warn('[easy-pay/notify] signature verification failed', { instId, out_trade_no, pid, signPrefix })` + body `'success'`(silent ignore + ops 信号,W6 接 Sentry);全套 vitest **43 files / 423 PASS / 1 skip / 0 fail**;**真实易支付沙箱 ¥10 smoke 待用户跑**

### W4-2(客户后台 MVP — `(authenticated)` route group + Keys / Balance / Usage)

- [x] D4 — layout + Sidebar + Header + UnverifiedBanner + `/api/auth/logout` ✅(2026-05-04)— `src/app/(authenticated)/` route group 单点 auth 守门(layout 顶层 `getCurrentUser` null → `redirect /login?next=` 透传 path),共享 Header(logo + email + 退出)+ Sidebar(4 nav 高亮 + 充值 CTA)+ 主区(soft-block yellow banner 当 `email_verified=false`);`/dashboard /keys /balance /usage` 4 占位页(D5-D7 替换为实页);`POST /api/auth/logout` 单设备登出(清 cookie 不动 `session_token_version`,gotcha #16);15 新单测;W1 `/portal/*` 不存在,fresh build
- [x] D5 — `/keys` API key 管理页 + 3 endpoints ✅(2026-05-04)— `/api/portal/keys/{,[id],[id]/key}` 三 REST 端点(cookie auth + IDOR 401 防 enum);列表 / 创建(限 5)/ 撤销 / reveal-with-mask(10s auto-mask);创建走 3 步 new-api 流(createTokenForCustomer → list 反查 id → getTokenKey)+ Prisma create 双向回滚;撤销走 new-api delete + Prisma `status='disabled'` 软删(Order/RechargeLog FK refs 默认 RESTRICT 不能 hard delete);reveal **不调** new-api(Prisma 直读,gotcha #11+#13 警觉);token 永远 `unlimited_quota=true`(gotcha #12);27 新单测
- [x] D6 — `/balance` 页 + `getQuotaWithCache` 4 路径 + `executeRecharge` cache bust ✅(2026-05-04)— `src/lib/newapi/quota-cache.ts` helper:hit(60s 内)/ miss(refetch + write-back)/ live / fallback(new-api 短暂不可用 + 有 stale cache → 返 stale + `console.warn '[quota-cache] new-api unreachable'`)/ hard fail;`executeRecharge` 事务内加 4th op `prisma.user.update({...nullify newapi_quota_cache 三字段...})`,充值成功原子性 cache bust;UI 两张大卡(可用余额 / 累计消费)CNY 主显 + USD/raw quota 副 + `+ 充值` CTA + 充值流水表(zh-CN 本地化 + 友好类型 label + 8 字符 order id 截断)+ fallback yellow banner + error 红 alert(隐藏卡片);**Cache 字段实际命名**:`User.newapi_quota_cache` / `newapi_used_quota_cache` / `newapi_cached_at`(W2 D4 与其他 newapi\_ 列对齐,brief 假设的 NewApiToken 风格 `cached_remain_quota` 等不准);24 新单测
- [x] D7 — `/usage` 页 + `getCurrentUser` cache() dedup + `/reset-password` fired guard ✅(2026-05-04,见 `docs/W4-2-DASHBOARD-VERIFICATION.md`)— `/usage` 页 `?period=7d|30d|all` 默认 30d(parsePeriod 白名单防注入)+ 服务端聚合 by-model top 5 + 最近 50 条表格 + 空状态指 `/keys` CTA;`queryLogs` 加 `user_id?: number` 参数(修 W3 D2 F2 username filter 0-result bug),portal 业务路径全部用 user_id;`getCurrentUser` 包 React `cache()` 内层 `_resolveUserFromCookie(cookieValue)` keyed by 字符串,layout + nested page + 内层 helper 共享同 cookie → 1 verify + 1 DB read per request(structural test + 5 behavioral test);`/reset-password` form 加 `useRef(false)` fired 同步 guard(防 React 19 + 双击 race,镜像 W3 D5 verify-email-runner pattern);全套 vitest **54 files / 494 PASS / 1 skip / 0 fail**;**真实浏览器 5 步 smoke 待用户跑**

### W5(Ops Hardening + Legal + 易支付 QR)— 见对应 verification doc 系列

- [x] D1-D6 — Sentry / last_login_ip / DB backup cron / 法律页 / 易支付 QR display 等(详见 `docs/W5-DEPLOY-RUNBOOK.md` + 各 PR)

### W6(Client Polish + Retention Sprint — 5-day stack)

- [x] D1 — 首充 20% bonus ✅(2026-05-05,PR #17)— `executeRecharge` 加 interactive `prisma.$transaction` 包 CAS-claim + applyTopup + finalize:`tx.user.updateMany WHERE first_recharge_bonus_granted=false` 拿到 row lock + flip true,`applyTopup` 加 `extraBonusQuota` 参数(raw quota,不经汇率);失败回滚整个 tx,bonus claim 也回滚;`/pay` 加 yellow banner(仅 `granted=false` 时渲染);schema `User.first_recharge_bonus_granted Boolean default false` + `RechargeLog.bonus_quota_added BigInt? default 0`;20 新单测
- [x] D2 — 余额低提醒 + 阈值配置 ✅(2026-05-05,PR #18,见 `docs/W6-CLIENT-POLISH-VERIFICATION.md`)— `BalanceAlertScheduler`(1h 镜像 W4-2 Order timeout 模式)+ `sendBalanceAlertEmail` 复用 W3 D4 SMTP + W5 D4 Sentry + 5-state form on `/balance` + `POST /api/portal/balance-alert-threshold`(zod 0-1000 整数 + IDOR-safe);CAS-claim `WHERE last_sent IS NULL OR last_sent < now-24h` 防多实例双发;`executeRecharge` 事务尾加一行 `balance_alert_last_sent_at: null` 让充值后立即可重发提醒;26 新单测;**首次部署即触发 3 现有用户邮件**(spec 行为,F2)
- [x] D3 — 公开 /models 双级分组 ✅(2026-05-05,PR #19,见 verification doc)— `categorize.ts`(type × vendor 规则 + filter helpers,纯函数)+ `/models` server page(`revalidate=60` ISR)+ `ModelsBrowser` client(200ms debounce + useMemo)+ Footer/Sidebar 模型清单链接;OpenAI 厂商规则比 brief 略宽(F3)— 加上 dall-e/sora/whisper/tts/text-embedding;**正则 `(^|[\/-])` 字符类边界匹配 dall-e-3 失败**(F4)→ 重写 `startsWith`/`includes` 链;40 新单测;公网 200 + 379 模型 9 厂商
- [x] D4 — 多 key + 每 key 用量 ✅(2026-05-05,PR #20,见 verification doc)— `MAX_TOKENS_PER_USER 5→10` + `token-usage.ts` 60s row cache 镜像 W4-2 D6 4 路径;`queryLogs` 加 `token_id?` query param 转发(F5 best-effort,client 侧 post-filter 兜底);`/keys` server 并行 `Promise.all` per-token usage fetch + per-row try/catch;UI subline `累计 ¥X.XX · 最近调用 N 天前`(grey 11px,不抢主信息);alias 命名建议 placeholder `prod-openai / test-claude / dev-mobile` + `env-purpose` 小提示;migration 含手工 `UPDATE ... SET 0 WHERE NULL` 后 `SET NOT NULL`;16 新单测
- [x] D5 — usage server-side aggregator + dashboard 真内容 + W6 收尾 ✅(2026-05-05,PR #21,见 `docs/W6-CLIENT-POLISH-VERIFICATION.md`)— `usage-aggregate.ts`(5min cache 4 路径 + paging 1-50 页 × 1000 行 = 50k hard-cap;F6/F7 已知)替代 W4-2 D7 客户端 200-cap aggregate(W3 D2 F3 长尾失真);新表 `usage_aggregate_cache(user_id, period)` PK 复合;period 支持 `7d / 30d / all / last_month`(自然月 UTC,Date.UTC(y,-1,1) 跨年 OK);`periodToTimeRange` 4 case 单测全 PASS;/dashboard 4 张真卡(当前余额 / 上月消费 / 累计调用 / Top 3 模型)+ 4 quick links 替代 W4-2 D5 占位;`Promise.allSettled` 4 并行 fetch + 单卡降级独立;tx 内 `applyTopup` HTTP 持有 DB 连接 ~10s 已知(F1);**W6 全周累积 = 67 files / 642 PASS / 1 skip / 0 fail**

### W7(Brand + Landing + Pricing + GPU + Launch Polish — 见各 PR)

- [x] PR-A..PR-O — brand identity / 落地页 / pricing / promo / SF 旗舰 / logo / 促销日期 等(PR #22..#43)
- [x] PR-P — 公开 /gpu 算力租赁页(2026-05-07,PR #44)— H100 / H200 / B300 三 SKU + 4 步流程 + 客户类型 + 询价 CTA
- [x] PR-Q — GPU 入口位置调整 + nav 简化(2026-05-07,PR #45)— GPU 租赁 outline 钮上 landing header,/gpu 页 nav 收敛单 CTA
- [x] PR-R — 4 项 launch 前 UX 改进(2026-05-09,PR #46)— (A)landing header 删 `登录` / (B)landing 删 in-page Trust prose row 由 global Footer 单点担纲 / (C)`/keys` 拆掉 PR-G 的 per-row `KeyHowtoPanel`,改成底部统一 `KeysSnippetsPanel`(`YOUR_API_KEY` placeholder + curl/Python/Node SDK tabs + 复制按钮 + base URL chips)/ (D)`/models` `/docs` `/gpu` 公开页 hero 上方加 `← 返回首页`;**deploy 实测发现 CLAUDE.md 写的 `CI 触发自动部署` 不准 — 实际无 deploy step,必须手动 SSH 上 VPS**(本次顺手修)

### W8(launch 后第 2 周 — 维护 + 客户支援)

- [x] D1 — `/docs` 加 OpenAI Codex 集成教程上线 ✅(2026-05-21,PR #63 merge `4d2afc0` + PR #64 merge `178abbc`)— 客户场景:用 Codex(CLI / VS Code / Cursor / Windsurf / JetBrains IDE 插件 / 桌面 app `codex app`)连 ai.silkroadai.io。三客户端共享 `~/.codex/config.toml`,核心是**自定义 `wire_api = "chat"` 的 provider** 旁路 Codex 内置 `openai` provider 默认 `wire_api = "responses"` 撞上 sub2api passthrough 非空 instructions 校验的问题(详见 gotcha #18 + 同日 task #8 / #11 完整诊断);IDE 插件强调**点 "Use API Key" 不点 "Sign in with ChatGPT"**(后者走 OpenAI OAuth 与 portal sk-xxx 不通)+ `~/.codex/auth.json` 凭据清理提示;单文件 `src/app/docs/page.tsx`,无 DB / 无 deps;VPS `/opt/silkroadai-portal` 手动 `git pull + docker compose --build portal` 部署;公网 `silkroadai.io/docs#codex-cli` 后验证 200,9 章节关键字 + 编号 01-09 + `wire_api` × 10 全到位
- [x] D1.5 — 新定价永久替换 ✅(2026-05-21,PR #XX merge `<填>`)— 替换 W7 D2 `PROMO_DISCOUNT = 0.5` 这个 50% 促销,改为 **ChatGPT 系 ¥0.5 / 官方 $1**(mr × 0.5/7 = 0.0714,e.g. gpt-5.5 mr=0.357)+ **Claude 系 ¥1.5 / 官方 $1**(mr × 1.5/7 = 0.2143,e.g. opus-4-7 mr=3.214);per-channel `model_ratio` + `completion_ratio` PUT 到 new-api channel id=2(Anthropic 6 SKU)+ id=3(OpenAI 14 SKU),不动 global ModelRatio;`completion_ratio = retail_out / retail_in` 沿用官方比例(opus 5/sonnet 5/haiku 5,gpt-5.4 4/gpt-5.5 5);scripts/apply-new-pricing-2026-05-21.mjs dry-run + --apply + verify 20/20 entries 全 match;portal `src/app/page.tsx` `PRICING_ROWS` 同步:Claude/GPT 行切 `cnyIn/cnyOut` ¥ 格式(¥22.5/¥112.5 for opus-4-7 等)+ `promoActive` 硬编码 false 替代 `isPromoActive()`(promo 机器代码留着待后 PR 清理,Gemini 行保留 $ 因 channel 未动);`_bootstrap/apply-w7-pricing.ts` + `exit-w7-promo.ts` 标 OBSOLETE(永久价后不存在 6/9 退场动作);landing-page.test.tsx 删 promo-ACTIVE describe 块 + INACTIVE 块更新价格断言;**operator 拿货价 ~1/10 of new retail,毛利 ~90%**;SiliconFlow 渠道(118 模型)+ Gemini 渠道不动

### W9(Portal Proxy Layer — 自有 /v1/\* 代理)

- [x] D1 — portal `/v1/*` catch-all 代理上线 + Caddy 按路径分流 ✅(2026-06-05,PR #73 [#44 land WIP] merge `a9c92e8` + PR #74 [PR-A proxy] merge `71ef053`,详见 `docs/W9-D1-PORTAL-PROXY-DEPLOY.md`)— 新文件 `src/app/v1/[...path]/route.ts`:Branch 1 Gemini image(2.5-flash 1K / 3.1-flash 2K / 3-pro 4K)把 `/v1/chat/completions` 翻译成 new-api native `/v1beta/...:generateContent` 注入 `imageConfig.imageSize` 再转回 OpenAI 形(头 `X-Silkroadai-Translated`)→ **OpenAI SDK 客户端也能拿真 2K/4K**;Branch 2 `claude-*` 且 `max_tokens>4096` 钳到 4096(头 `X-Silkroadai-Clamped`);Branch 3 + 其余路径原样透传(SSE 不缓冲)。Caddy `ai.silkroadai.io` 加 `@portalv1 path /v1/*` → portal :3002,其余(含 `/v1beta` native Gemini)留 new-api :3000(备份 `/etc/caddy/Caddyfile.bak-w9d1`)。#73 顺带把长期红的 main CI 修绿。Gate 1/2/3 + smoke 5/5 全过(Gemini 2K→2048²、Claude clamp 头、GPT streaming、`/v1beta` 200、`/balance` 307)。**Phase 2(multimodal `image_url` 入参 + 图片 R2 上传)未开始,待 operator 绿灯。**
- [x] D2 — proxy `image_url` 入参 + 自动 R2 上传返 URL ✅(2026-06-05,PR #75 merge `4a0bb85`,详见 `docs/W9-D2-PROXY-IMAGE-URL-R2.md`)— proxy Branch 1 加两件:(1) **入参** 支持 OpenAI multimodal `content` array 的 `image_url`(data URL 直解 / 外部 http(s) URL portal fetch→base64,SSRF 基础守门 = 协议白名单 + 私网 IP 字面量拒,15s 超时 + 20MB 上限,fetch 失败 → 400 invalid_request_error)翻译成 Gemini `inlineData`;(2) **出图** 改传 R2(`gen/{uuid}.{ext}`,复用 `src/lib/r2/client.ts` uploadImage),`content` 返公网 `https://images.silkroadai.io/gen/...` URL(不再内联 base64),R2 故障降级回 data URL + 头 `X-Silkroadai-R2-Fallback`。smoke 5/5:image_url(data URL + picsum 外部)→ R2 **2048²**、text-only → R2、坏 URL → 400、Claude clamp / GPT 透传无回归;R2 无降级。**已知**:`gen/` 不在 image-cleanup cron 管辖(operator 建议 R2 配 lifecycle rule);wikimedia 等对 VPS datacenter IP 回 400/403(proxy 正确 400,非 bug)。**Phase 3(自定义 OSS)待 operator 绿灯,未开始。**
- [x] D3 — 客户自定义 OSS 配置上线 ✅(2026-06-05,PR #76 merge `89545c5`,详见 `docs/W9-D3-CUSTOMER-OSS-CONFIG.md`)— 客户可在 `/settings/storage` 配自己的 S3 兼容存储(R2 / 阿里 OSS / 腾讯 COS / AWS S3 / 自建),proxy 生图按 user OSS 配置传客户 bucket、返客户公网前缀 URL;无配置 / 任何故障 → 三级降级回平台 R2(客户请求不失败)。新表 `user_oss_configs`(`user_id` unique,secret 用 AES-256-GCM 加密存,key = `PORTAL_OSS_ENC_KEY` env,**投产后不可换**);新 API `GET/PUT/DELETE /api/portal/oss`(GET 永不回显 secret)+ `POST /api/portal/oss/test-connection`;新页 `/settings/storage`。**W9 首个 DB migration** `20260605140000_add_user_oss_configs` —— prod `migrate deploy` 已 apply、表已建。Step 0a 本地用 throwaway temp DB 验证 migration 干净 apply + 表 schema 与模型一致(Prisma AI-guard 挡了破坏性 `migrate reset`,改用非破坏性 temp-DB 验证);Step 0b 发现 prod .env 遗留占位符 `PORTAL_OSS_ENC_KEY=<64字符>` 与新生成真 key 重复,**停下报告 → operator 拍板留真 key 删占位符**(已备份 `.env.bak-w9d3`)。smoke 1-4 过(无 OSS 配置 → 平台 R2 回归、OSS API 未登录 401、`/settings/storage` 307、Claude clamp / GPT 透传回归);**smoke 5 真实 R2 e2e + /docs 自定义 OSS 客户章节待 operator 验证后补。**
- [x] D4 — DALL·E 兼容 `/v1/images/{edits,generations}`(代码完成,待 operator 部署)✅(2026-06-08,分支 `feat/b3-images-dalle-compat`,详见 `W9-D4-images-dalle-brief.md`)— proxy `handleRequest` 新增拦截这两条路径:model 命中 `GEMINI_IMAGE_MODELS`(`gemini-2.5-flash-image` 1K / `gemini-3.1-flash-image-preview` 2K / `gemini-3-pro-image-preview` 4K)→ 翻译到 native `generateContent` 注入 `imageConfig.imageSize` + `aspectRatio`,响应包成 DALL·E 形 `{ created, data:[{url|b64_json}] }`;**multipart/form-data**(对标 gpt-best「Nano-banana Edits」)与 **JSON** 两种 body 都收,多参考图 `form.getAll('image')` / JSON 数组按序转 inlineData。`aspect_ratio` 按 Gemini 官方全集分档白名单校验(pro 档独有 `1:4`/`1:8`/`8:1`),空串默认 `1:1`,非法 → 400 不打上游。非 Gemini model(`gpt-image-2` 等)→ 透传(multipart 走 `forwardMultipart` 重建 FormData + 删 content-type 让 fetch 重生 boundary;JSON 走 `forwardToNewApi`)。图床三级降级(客户 OSS → 平台 R2 → data URL)抽出共享 `storeGeneratedImage`,chat + images 两路复用(现有 chat 测试全过证抽取等价)。`response_format=b64_json` 直返 base64 不走图床;上游无图 → 502。已知取舍写进代码注释:`n>1` 忽略(Gemini 单次 1 图)、`size` 忽略(分辨率由档位定、比例由 `aspect_ratio` 定)。**唯一改动文件** `src/app/v1/[...path]/route.ts`(+ `__tests__/proxy.test.ts`),无 DB / 无 deps;`tsc` + `lint` 0 error,`vitest src/app/v1` 34/34(11 新)+ 全套 1523 PASS / 1 skip。**已 merge #92 + 手动部署 2026-06-08(VPS HEAD `383629c`;smoke:bad-ratio→400 `invalid_request_error` / good-ratio→401 `new_api_error` 证新码生效)。`/docs` DALL·E 接入章节另起 PR。**
- [x] D4-hotfix — `aspect_ratio="auto"`/空 误判 400 修复 ✅(2026-06-08,分支 `fix/images-aspect-ratio-auto`,详见 `hotfix-aspect-ratio-auto-brief.md`)— 客户 Java 工作流 `ApiWorkflowExecutorServiceImpl` 调 `/v1/images/edits` 带 `aspect_ratio=auto`(业界客户端常用默认,对标 OpenAI gpt-image `size:"auto"`)被 #92 的白名单校验逐字 400。改正语义:`""` / `auto`(大小写不限)= **"不指定"** → 不往 Gemini 注入 `aspectRatio`,让模型自动(edits 跟随输入图,不再被硬塞 `1:1` 裁成方图);显式非法值(`7:3`)仍 400(白名单保留)。§2 一并把 chat `handleGeminiImage` 硬编码 `aspectRatio:'1:1'` 去掉(同模型走 `/chat/completions` 与 `/images/*` 行为一致);删 unused `DEFAULT_ASPECT_RATIO`。+2 测试(auto / 大小写 AUTO 均不注入)+ 改 2 旧断言(空串/缺省 → 不注入),`vitest src/app/v1` 36/36 + 全套 1525 PASS。**merge #93 + 部署 2026-06-08(VPS HEAD `66c8aaf`;smoke:auto→401 `new_api_error` 穿过校验 / 7:3→400 回归)。**
- [x] D4-hotfix-2 — multipart 输入翻译后 Content-Type 串台修复 ✅(2026-06-08,分支 `fix/proxy-multipart-translate-content-type`,详见 `hotfix-multipart-content-type-brief.md`)— `/v1/images/edits` 用 **multipart** + 正确 Gemini 模型 → new-api 返 `500 multipart: NextPart: bufio: buffer full`。根因:`handleImagesDalle`/`handleGeminiImage` 翻译到 `:generateContent` 时 body 换成 `JSON.stringify(...)` 但 `headers: forwardHeaders(req)` **不剥 `Content-Type`**,原 multipart CT(`multipart/form-data; boundary=...`)被带给 JSON body → new-api 拿 JSON 当 multipart 解析找不到 boundary 读爆缓冲。修复:新增 `jsonForwardHeaders(req)`(= forwardHeaders + 强制 `content-type: application/json`),两处翻译 fetch 改用之;透传 `forwardToNewApi`(JSON 原样)+ `forwardMultipart`(已 delete CT 重生 boundary)不动。chat 路径同写法(只因输入恒 JSON 没暴露)一并修,防 Phase 2 multimodal 复发。见 gotcha #21。+2 测试(multipart→generateContent CT=`application/json` 核心守护 + chat 路径同断言),`vitest src/app/v1` 38/38 + 全套 1527 PASS。**W9 D4 images 任务线闭环 = #92 + #93(auto)+ 本 hotfix(multipart CT)。**
- [x] D5 — pro 生图 `size` 可选 + **2K 折扣 SKU `gemini-3-pro-image-preview-2k` @ ¥0.30** ✅(2026-06-13,分支 `feat/pro-image-size-select`,brief `feat-pro-image-size-select-brief.md`,PR #127)— **两部分**:(1) **size 参数**:`gemini-3-pro-image-preview` 认 `size`(`2K`/`4K` 大小写不限,或 `2048x2048`/`4096x4096`),默认仍 4K;其余生图模型忽略 size 维持固定档(2.5→1K / 3.1→2K)。三入口:`/v1/chat/completions`(`body.size`)+ `/v1/images/{edits,generations}`(JSON / multipart)。**注意 size 不改价**(见下)。(2) **2K 折扣 SKU**:新别名 `gemini-3-pro-image-preview-2k` = pro 锁 2K(size 对它无效)、new-api 单独计 **¥0.30**(4K 原名仍 ¥0.50)。new-api 配置(`scripts/configure-pro-2k-sku.mjs`,dry-run→apply→verify):全局 option `ModelPrice[别名]=0.04286`(=¥0.30/7)+ `ModelRatio`/`CompletionRatio`=0(image 惯例 ModelPrice 接管);ch#24「gemini 1.2」(真 Google,priority 1)+ ch#17「t3 1.4」(nexaxis,priority 0)各加 `models`+`model_mapping`(别名→真名给上游),全 additive 保留现有(两渠道原 mapping 皆空)。proxy:别名进 `GEMINI_IMAGE_MODELS`('2K')+ `GEMINI_ASPECT_RATIOS`(复用 pro 档),翻译 native 时 URL 用**别名**(new-api 据此计 ¥0.30 再 model_mapping 翻真名)。**唯一改动文件** `src/app/v1/[...path]/route.ts`(+ `__tests__/proxy.test.ts` 13 新测 = 9 size + 4 SKU),无 DB / 无 deps。**计费实测(native 直打 prod throwaway user,量 quota delta,已清理)**:① new-api **零售**按模型名计:pro@2K==pro@4K==¥0.50(71430)、别名@2K=¥0.30(42860,实测真出 2816×1536 真 2K 图、4K 原名 5632×3072 无回归)。② **上游真实成本**(nexaxis 后台,`1¥=1$`):pro@4K ¥0.044 / pro@2K ¥0.027(4K≈1.65× 2K,按输出 token 线性),flash@2K ¥0.204。→ **关键洞察**:零售对 pro 2K/4K 同价不省客户钱,但**上游成本随分辨率走**,故 2K 折扣 SKU 定 ¥0.30 时我们毛利仍 ~91%(同 4K),且客户每选 2K 我们少花 ~40% 上游成本 —— **降本/提毛利**才是本功能真价值。**调用方式**:`model` 填 `gemini-3-pro-image-preview-2k` 即得 ¥0.30 的 pro 2K 图(`/chat/completions` 与 `/images/generations` 通用,`aspect_ratio` 照常)。tsc/lint/prettier clean,`vitest src/app/v1` 71/71 + 全套绿。new-api 配置已 apply+verify(prod);proxy 待 merge #127 + 手动部署。

- [x] D6 — **4K SKU ×2 上线(ch67 amutes 上游)** ✅(2026-07-27,PR #277 merge `8ab8d4e`)— 新别名 `gemini-3.1-flash-image-preview-4k`(¥0.35)+ `gemini-3-pro-image-preview-4k`(¥0.55),都锁 4K(size 无效)。proxy:两别名进 `GEMINI_IMAGE_MODELS`('4K')+ `GEMINI_ASPECT_RATIOS`(复用对应档);new-api(`scripts/configure-gemini-4k-skus.mjs`):`ModelPrice`=¥/1.2(0.291667/0.458333)+ MR/CR=0,ch#67 models+model_mapping(别名→真名)。计费实测(throwaway,prod):两 SKU 真出 **5632×3072** 4K 图,扣费分毫不差 ¥0.350/¥0.550。⚠️ 首轮 probe 撞出 default 组误翻倍事故(见下方计费语义节)。

### 计费语义(2026-07-20 GR 原生语义重锚 — 改价必读)

- **GroupRatio = 该组 ¥/$ 汇率直读**(new-api 分组倍率面板里的数就是那档卖多少 ¥ 换 $1)。现值:default/vip/svip 1.2、az-gpt 1.5、official-gpt 2.6、official 3.4、claude-aws-platform-t2 2.4、claude-aws-bedrock 2.7、cc-kiro 0.4、图片/视频组全部 1.2、**pool-gpt 0.2**(新组,承接原 default 里的 GPT 聊天池子,ch33/ch70;default key 调 gpt-5.x 已 503,受影响 28 客户已发 pool-gpt 档 key)、**pool-claude 2.4**(2026-07-27 新组,承接原 default 里的 Claude ccmax 号池 ch119/124/68/126;受影响 15 客户已发 pool-claude 档 key;portal `channel_groups` 已加行,`scripts/configure-pool-claude-group.mjs`。⚠️ 迁移当晚 operator 在 admin UI 并发调整号池渠道:新建 ch126「0.8ccmax asher」且把 ch119 加回 default — **ch119/126 若挂 default 组,default key 调 claude 就按 1.2 计,涨价意图落空**;新号池渠道 group 一律该写 `claude-aws-platform-t2,pool-claude`,不挂 default)。
- ⚠️ **2026-07-26~27 default 组误翻倍事故**:operator 想给 Claude 号池涨 2.4,在 UI 把 `GroupRatio.default` 整组拨到 2.4(07-26 16:29 UTC 起 default 全系 2× 多收,实测计费读的是 UI 键 `GroupRatio`,与平铺键 `group_ratio_setting.group_ratio`=1.2 脱钩)。07-27 以 pool-claude 拆组落地本意后,default 已拨回 1.2(两键同写 + 重启)。改整组 ¥ 率必须两键同写 + 重启,单改一键必翻车(同 az-gpt ¥5,593 事故)。
- per-model 基准(组无关):chat `ModelRatio = 官方$in ÷ 2`、`CompletionRatio = $out/$in`、`CacheRatio = $cache/$in`;图片/视频 `ModelPrice = ¥零售 ÷ 1.2`。实扣 ¥/1M = 2 × MR × GR(quota 标尺 500k=¥1)。
- **改价一律走 /admin/pricing**(PR #255 起 pricing-sync 组感知:换算自动 ÷ 该档组倍率,档次经 `channel_groups.newapi_group` → live GroupRatio 解析,解析失败拒同步)。改某档整体 ¥ 率 → 直接改 GroupRatio + `group_ratio_setting.group_ratio` 两处。**任何 2026-07-20 之前文档/脚本里的「GR=¥×5 / ÷1.2」换算全部作废。**
- 切换备份:`/root/newapi-pre-gr-rebase-20260720.dump`;迁移明细见 memory `project_gr_native_rebase_2026_07_20`。

### 2026-10 维护线(客户报障修复)

- [x] 参考音频门控对齐火山官方 ✅(2026-10-21,PR #554 merge `0ff135a`,server1 seedance-portal ×3 + portal 已滚动)— 客户 zhixiang 10-20 调企业门户 `/api/v3` 提交 Seedance 2.0「2 参考视频 + 1 参考音频、无图」被我们 400 `audio requires at least one reference image`。火山官方(docs.volcengine.com/docs/82379/1520757):2.0 系「不可单独输入音频,应至少包含 1 个参考视频**或**图片」,「文本 + 视频 + 音频」是受支持组合;2.5 可纯音频。`cn-adapter.ts` 与主站海外线 `adapter.ts` 的门控都只数图不数视频 → 改成「无图 && 无视频」才拒,2.5 / promax-2.5 允许纯音频(`AUDIO_ONLY_VARIANTS`);/docs 7 处文案同步。+4 测试,全套 282 files / 4019 pass。**真金 smoke(throwaway 账号,已软删)**:客户原请求原样提交 → `cgt-20261021055008-an05a` 9.5 分钟 completed,成片 834×1120 5.09s 含 AAC 音轨;上游 usage 361,632 token(带参考视频的任务比纯 5s 720p 的 ~109k 高 ~3.3×,按 ¥28/M 实扣 ¥10.13)。volc 线无此门控不涉及。

### 客户专属倍率 — 读路径(2026-10-23)

- [x] PR-1 读路径 ✅(分支 `feat/effective-group-ratios`)— **机制(rc.44 源码核实)**:new-api 计费先查 `GroupGroupRatio[用户分组][令牌分组]` 覆盖矩阵,命中用它,否则用全局 `GroupRatio[令牌分组]`(文本 / 生图 / 视频任务三条计费路径同一逻辑);`GroupSpecialUsableGroup[用户分组]` 可按用户分组 `+:`/`-:` 增减可用令牌分组;后台入口 admin.silkroadai.io「分组倍率 → 可视化编辑 → 覆盖」+ 用户编辑页改用户分组。线上现状:矩阵空、1959 用户全在 `default`。**运营流程(零代码,现在就能用)**:给客户建专属用户分组 `vip-<username>` → 矩阵写 `{"vip-<username>": {"<令牌分组>": <倍率>}}` → 改该用户的 group;扣费与 `logs.other.group_ratio` 立即按专属值走。**portal 本次改动**:`getPricingGroupRatiosForCustomer`(client.ts,act-as `GET /api/pricing` 取信封顶层 `group_ratio`,服务端已套矩阵;**2026-10-25 换源**:原 `/api/user/self/groups` 在 rc.41+ 要 PAT `profile:read` scope,客户令牌没有 → 线上 403 一直回落全局,c-db420d6d 首个专属客户暴露;`/api/pricing` 是 `accessTokenAnyRule`)+ `src/lib/newapi/effective-group-ratios.ts`(60s 按 newapi_user_id 缓存,失败回落全局并保留 stale;返回 `ratios / listRatios / special`)。三处显示改为有效倍率:`/keys` 档次徽章(专属档显示「Nx 专属倍率」)、`/pricing`(登录客户按 专属/挂牌 比例缩放对应档价格 + 绿色横幅 + 行内「专属价」徽章;页面由 ISR 改 `force-dynamic`,价格表本体 60s 进程内缓存)、`/models` 广场代理(`pricing` 有登录态时带 Authorization + New-Api-User 转发,缓存按用户隔离;perf-metrics 不带身份)。消费 / 余额 / 明细本就来自 new-api 日志与额度,无需改。**待办 PR-2(写路径)**:后台客户详情「专属倍率」面板 = 建用户分组 + 合并写矩阵(`GroupGroupRatio` 与 `group_ratio_setting.group_group_ratio` 两键同写,防 07-24 双入口互相覆盖事故)+ `PUT /api/user/` 改 group(**先在一次性账号实测 PUT 是否全量覆盖 quota 等字段**)+ portal 留痕表 + 对账任务。一对一定制为主,用户分组按客户命名。

### 客户专属倍率 — 写路径(2026-10-25,PR-2)

- [x] PR-2 写路径 ✅(分支 `feat/customer-special-ratio-write`)— 后台客户详情页(superadmin)「专属倍率」面板:选档次填倍率整体保存。`src/lib/newapi/customer-ratio.ts` `setCustomerRatios`:① 校验令牌分组存在于全局 GroupRatio、倍率 (0,100];② 读矩阵 → `matrix["vip-<newapi_username>"] = {组: 倍率}`(一对一定制,用户分组按客户命名;清空时删该行、分组回 `default`;只收拾 `vip-` 前缀的旧行,其它用户分组一律不碰)→ **两键同写同值**(`GroupGroupRatio` + `group_ratio_setting.group_group_ratio`,它们灌同一内存 map,SyncOptions 按库顺序重灌,值不同则谁后读谁赢 = 07-24 事故机理);③ `PUT /api/user/` 改分组:new-api `EditWithTx` 只更新 username/display_name/group/remark 四列,quota 不动,但 display_name/remark 不传会被清空 → 先 GET 带原值;分组变更 bump auth_version 只吊销 new-api 网页会话,PAT 不受影响(源码 + 线上实测);④ 事务写留痕表 `customer_ratio_overrides`(user_id, newapi_group, ratio Decimal(8,4), note, updated_by)+ `User.newapi_user_group` 镜像 + analyticsEvent `admin_special_ratio_changed`;⑤ 失效该客户的有效倍率缓存;⑥ 以客户 PAT 回读 `/api/pricing` 验证,`verifiedOk` 随响应返回,面板据此显示绿/红。`GET/PUT /api/admin/customers/[id]/special-ratios`。**对账** `src/lib/scheduler/ratio-reconcile.ts` 每小时比对留痕 vs 矩阵 / 用户分组,漂移 console.error + Sentry。migration `20261025120000_customer_ratio_overrides`(非破坏)。线上现存手工设置(c-db420d6d 在样例分组 `vip`)面板会报"漂移",点保存即迁到 `vip-c-db420d6d` 并接管。测试:lib 8 + route 7 + scheduler 2 + panel SSR 1。**2026-10-26 补两件**:(a) **规则 4 — 空分组 key 先钉住**:new-api 令牌 `group=''` 是"跟随用户分组"(`middleware/auth.go` usingGroup=userGroup),用户进 `vip-<username>`(无渠道)后这些 key 每次请求 503「无可用渠道」;线上 557 把启用 key 分组为空(521 用户)。`setCustomerRatios` 在改用户分组**之前**以客户身份翻页列 token,把 `''` 的钉成之前实际生效的分组(default;之前已在 vip\* 则钉 default),任何一把失败即 `token_pin_failed` 拒绝保存,不动矩阵 / 分组;`auto` 与显式分组不碰;结果 `tokensPinned` 面板显示。(b) **可见性**:`vip-<username>` 从不写进 `UserUsableGroups` / `GroupRatio`,其它用户看不到;但 new-api `GetUserUsableGroups` 会把用户**自己**的分组补进自己的 `/api/pricing.usable_group`(描述 "User group"),广场代理 `hideOwnUserGroup` 把 `usable_group` 里不在 `group_ratio` 的项滤掉(`auto` 保留),匿名不动。⚠️ 线上手工样例分组 `vip` 同时在 UUG + GroupRatio 里 → 所有客户 `/keys` 档次选择器和广场都看到一个 0 渠道的「vip」档;c-db420d6d 迁到 `vip-c-db420d6d` 后应把 `vip` 从 UUG(portal 60s 内自动下架该档)和 GroupRatio 删掉。+6 lib 测试 + 3 代理测试。

### 分组倍率三键同步 — 以后台 UI 为准(2026-11-25)

- [x] 分支 `feat/group-ratio-ui-truth-sync`(取代 11-06 未上线的「并集对账」#586)— new-api 三个 option `GroupRatio` / `group_ratio_setting`(嵌套)/ `group_ratio_setting.group_ratio` 灌同一内存 map 且整体替换,后台 UI 只读写 `GroupRatio`,三份不一致时生效哪份不确定 → UI 改倍率不生效 / 删掉的组还在 / 只在某键里的组间歇 403「已被弃用」(不进 logs),07-24 起六次。`src/lib/newapi/group-ratio-reconcile.ts` + `src/lib/scheduler/group-ratio-reconcile.ts` **每分钟把 `GroupRatio` 整份复制到另外两键**(嵌套键其它字段保留),从不写 `GroupRatio`。保险:① 真值缺失 / JSON 坏 / 空 map / 非法倍率 → 不写只告警;② 单轮要删的组 > 3 个 → 删除挂起(新增与改值照常),error 告警等人确认,防 UI 旧页面保存冲掉一批组;③ 主站单实例门 + 进程内重入守卫 + `pg_try_advisory_xact_lock`,写前再读、写后回读。⚠️ **脚本 / API 建组、改倍率必须写 `GroupRatio`(或三键同写),只写另外两键的改动会在一分钟内被抹掉。** 客户专属倍率矩阵(`GroupGroupRatio` 两键)不在本同步范围。

### /keys 额度上限 + 到期时间(2026-10-22)

- [x] PR-1 — 每把 key 可设额度上限(¥)与到期时间 ✅(分支 `feat/keys-quota-expiry`)— 把 new-api token 原生的 `unlimited_quota / remain_quota / expired_time` 暴露到 portal。**语义**:额度上限 = 这把 key 一共还能花多少,是账户余额之下的第二道闸,充值不自动补,null = 无限;到期 = 绝对时间,null = 永不。**单一事实源 = new-api,portal 不落库**(无 migration):`src/lib/newapi/token-meta.ts` 一次 act-as 列表读 10 把 key 的元数据,失败降级 `meta_available=false`(UI 显示"暂不可用",不影响列表)。**写路径**:`updateTokenForCustomer`(client.ts)= GET 全量 → 合并 → PUT(new-api PUT 是全量覆盖,与 renameToken 同款);设额度写绝对值 `remain_quota=cnyToQuota(x)`,取消额度只翻 `unlimited_quota=true` 不动 remain_quota。`POST /api/portal/keys` 加 `quotaCny? | null` `expiresAt? | null`(默认仍 unlimited + -1,不带 remain_quota,gotcha #12 不变);`PATCH /api/portal/keys/[id]` 改为 alias / quotaCny / expiresAt 任意组合至少一项,alias-only 行为与原 rename 完全一致(同名 no-op、走 renameToken),带额度/到期时走一次 updateTokenForCustomer(可顺带改名)。校验:`QuotaCnySchema`(>0、≤ 1,000,000、两位小数)+ `ExpiresAtSchema`(ISO 且在未来),两 schema 从 keys/route.ts 导出给 [id] 复用。**UI**:`src/lib/keys/quota-expiry.ts` 纯函数(预设 永不/1h/1d/1m/自定义 → ISO、额度解析、已过期判定、北京时间显示 gotcha #20、datetime-local 互转);`keys-list.tsx` 创建表单与行内「调整」共用 `QuotaExpiryFields`,新列「额度 / 到期」显示 `无限额度` 或 `剩余 ¥x` + 到期时间,`已用尽` / `已过期` 红徽章。内部 `portal-internal-*` token 不进这套设置。测试:quota-expiry 单测 + update-token client 单测 + rename.test 加 9 条 PATCH 额度/到期 + list-create 加 3 条 + keys-list-ui 加 4 条 SSR。

### 模型广场(vendored new-api pricing feature — 2026-10-22)

- [x] PR-1 — `/models` 整页替换为 new-api 模型广场 ✅(2026-10-22,分支 `feat/models-plaza-vendored`)— **许可证**:operator 决定 portal 整体改 AGPL-3.0(`LICENSE` 换 AGPL,原 MIT 存 `LICENSE.sub2apipay-MIT`,`package.json`/README 同步),据此**直接 vendored new-api `v1.0.0-rc.44` 的 `web/src/features/pricing` + 依赖闭包**(138 文件)到 `src/vendor/newapi-web/`,`@/` 别名改写为 `@newapi/`(tsconfig + vitest alias),上游版权头保留,改动清单见该目录 `NOTICE.md`。**shim 层**(文件头标 `silkroadai portal shim`):`lib/api.ts` 改走 portal 同源代理、`lib/router-shim.ts` 替 `@tanstack/react-router`(只读初始 URL 参数)、`hooks/use-status.ts` + `stores/system-config-store.ts` 从 `lib/plaza-runtime.ts`(zustand)取货币配置、`components/layout` / `page-transition` 透传、`code-block` 去 shiki、`lobe-icon.tsx` 改静态图标注册表(Turbopack 不吃模板动态 import)、i18n 只带 zh+en 且按「源码出现该字面量」裁到 398 key。**删掉的 mock**:API 页签「支持参数 / 速率限制」两段 + `model-details-apps`(上游用种子伪造数据,不能当真数据给客户);卡片与性能页签的可用率/延迟/吞吐是**真数据**(公开 `/api/perf-metrics/summary` + `/api/perf-metrics`)。**portal 侧**:`src/app/api/portal/models/[...path]/route.ts` 白名单代理(pricing / perf-metrics / perf-metrics/summary,60s 缓存 + 10min stale 回退,new-api 主机不进浏览器);`src/app/models/page.tsx` SSR 壳 + `plaza-island.tsx` `ssr:false` 客户端岛(QueryClient + i18n + `.newapi-plaza` 主题作用域 + PortalContainer);`runtime.ts` 服务端读 new-api `/api/status` 货币配置(60s memo,失败回默认);`globals.css` 引入 `vendor/newapi-web/styles/plaza.css`(shadcn 变量只挂在 `.newapi-plaza` 下,不污染 portal)。旧 `models-browser.tsx` 删除,`categorize.ts` 保留(/chat 选模型仍用)。新依赖:`@base-ui/react` `@tanstack/react-query` `@tanstack/react-table@8` `lucide-react` `@hugeicons/*` `@lobehub/icons@5.22` `i18next` `react-i18next` `zustand` `cva` `clsx` `tailwind-merge` `cmdk` `sonner` `tw-animate-css` `shadcn`(只用其 tailwind.css)`@visactor/vchart+react-vchart`(性能图表)。tsconfig target ES2017→ES2022。本地 dev(`plaza-dev` :3013,隧道打 vps2 new-api)真机验证:95 模型 / 筛选侧栏 / 表格视图 / 详情抽屉三页签(定价、真实性能曲线、调用示例指向 ai.silkroadai.io)/ 手机布局 全过,console 0 error。**已知待办(PR-2+)**:(a) 卡片「分组」会把内部分组名(`awsb蒸馏带f5` / `az官k` 等)暴露给客户,需白名单+别名;(b) 真实成功率直接公开(gpt-image-2 近 24h 58%)是产品决策;(c) VChart 随首屏加载,可改懒加载;(d) 24/95 模型缺描述和标签,在 new-api 后台「模型管理」补。

### ChatUI(无状态客户对话 — 2026-06-08 上线)

- [x] v1 — `/chat` 无状态流式对话 ✅(2026-06-08,PR #97 merge `fbd761a`,brief `chatui-v1-deploy-brief.md`)— 客户选**我们自接的模型**(复用 `/models` catalog 管线,过滤 `chat`+`vision` 两 bucket,按 vendor 分组)→ 发消息 → SSE **逐 token 流式** → **不存历史 / 零 schema / 零新依赖**。唯一服务端件 `POST /api/portal/chat/stream`:cookie auth(`getCurrentUser`)→ 限流(scope `chat_stream` 20/min)→ zod 校验 `{model,messages,temperature?}` → `getOrCreateSystemToken(user.id)` → 转发 `ai.silkroadai.io/v1/chat/completions` `stream:true` 原样 pipe SSE 回(**sk-… 不进浏览器**,镜像生图 `POST /api/portal/image/generate` pattern;quota 由 user 单点扣,gotcha #12)。client island(`chat-console.tsx`):vendor 分组下拉 + in-memory transcript(每轮整发,`MAX_MESSAGES=100`/`MAX_CONTENT_CHARS=32000`)+ 停止 AbortController + 新对话清 state + Enter 发送/Shift+Enter 换行;**零依赖** markdown 渲染(`markdown.tsx`,代码块+语言标签+复制,未闭合围栏流式安全)。sidebar 加「AI 对话」(概览之后)。tsc/lint/prettier clean,全套 **1546 pass / 1 skip / 0 fail**(16 新测:`chat-models` 4 + `stream-route` 12 覆盖 401/429/400×3/503/500/SSE 透传/Bearer 头/502/402)。部署后线上验证:`/chat` unauth→`/login` 307(路由+守门上线)、`/api/portal/chat/stream` unauth→401。**真实浏览器 happy-path 逐 token 流式 smoke 待有余额账号验证**(本地 DB provisioned 用户在线上 new-api 已 record-not-found,operator 选 ship-on-tests);无 migration,Caddy 不动(`/chat`+`/api/portal/chat/stream` 皆 portal :3002,代理 server 端 fetch 出去)。**对话历史持久化留后续单独协调 migration。**

- [x] v2 — assistant-ui + 图片上传 + 联网搜索 ✅(2026-06-08,PR #99 merge `c89e9a1`,brief `chatui-v2-assistant-ui-brief.md`)— `/chat` 升级到 **assistant-ui**(`useLocalRuntime` + `ChatModelAdapter` 包住同一个 `/api/portal/chat/stream`,复用 v1 `drainSse`;后端契约 / 计费 / 无状态 / 零 schema 全不变)。**真 markdown + Prism 代码高亮**(`@assistant-ui/react-markdown` + `react-syntax-highlighter`,`assistant-markdown.tsx`)替代 v1 手写 `markdown.tsx`(已删)。保留 vendor 分组模型选择器(加 `视觉` 标记);**新对话 = remount 全新 runtime**。**图片上传**:`SimpleImageAttachmentAdapter` → data URL → OpenAI 多模态 content,上传按钮按新增 `ChatModel.vision` 仅对视觉模型开放。**联网搜索**:`src/lib/chat/web-search.ts`(inject-results MVP,Tavily,model-agnostic,never throws)+ 工具条「联网」toggle → `web_search` flag;route 把检索结果拼成 system message 前插(`extractLatestUserText` + `runWebSearch`)。**dark 上线**:未配 `TAVILY_API_KEY` 时 `getWebSearchProvider()` 返 null、联网开关 no-op(纯对话照常),operator 在 VPS `.env` 配 key 再开。route §3:`MessageSchema` 收 `string | 多模态 parts`;adapter 把上游错误渲染成可见 `⚠️` 气泡(不白屏),abort 仍透传给停止键。tsc/lint/prettier clean,全套 **1577 pass / 1 skip / 0 fail**(新增 `chat-websearch` 7 + 多模态透传 / `web_search` 注入 / vision-flag 测试)。**真机浏览器 smoke(本地 dev)**:assistant-ui 在 Next 16 编译挂载无 console 错、picker + 视觉徽章、视觉门控上传(`gpt-5.4` 隐藏 / `claude-opus-4-8` 显示)、联网 toggle、send→友好错误气泡 全过;**happy-path 逐 token 流式 / 视觉识别 / 联网结果待有余额账号验证**(本地 DB 用户线上 new-api record-not-found,同 v1)。部署后线上:`/chat` unauth→307、`stream` unauth→401。新依赖 `@assistant-ui/*` + `react-syntax-highlighter` + `remark-gfm`(operator 同意解除 v1 零依赖约束);无 migration,Caddy 不动。**已知**:`categorize.ts` 把个别 image/video 模型(`gpt-image-2` / `seedance-2.0`)漏进 chat picker(v1 同款,本 PR 不动)。

### 数据存储(客户 /v1/\* 请求+响应捕获 — 与 admin 后台/P4c 线并行)

> 设计文档在仓库外 `~/Documents/silk road ai/data-storage-design-2026-06-12.md`。目标:把每次 `/v1/*` 调用的输入+输出捕获落库(PG 元数据 + 私有 R2 大体)。operator 拍板(2026-06-13):输入图字节全存、留存永久、全量 100%、superadmin 门 + 访问审计是后续步硬要求。

- [x] 第①步 — `RequestLog` schema + 私有 log bucket R2 helper ✅(2026-06-13,PR #120 merge `6c2fa71`,brief `cc-brief-data-storage-step1-schema-2026-06-13.md`)— 纯**地基**,零捕获、零客户影响。`prisma RequestLog` model(镜像 `UsageRecord` 惯例:裸 uuid 列、**不建 FK relation**、身份列 `tenant_id?`/`user_id?`/`token_id?` 全 nullable —— 第②步 auth 头解析失败也**不丢日志** + `newapi_token_hash?` = sha256(去 `sk-` token 值)兜底反查;计量只存 token 数不算费用,费用走 `UsageRecord` 不重复;`retention_expires_at?` null=永久 + `capture_version`)+ additive migration `20260612185558_add_request_log`(1 CREATE TABLE + 4 INDEX,零 ALTER/DROP)。新 `src/lib/r2/log-store.ts`:**私有** bucket(独立 env `R2_LOG_BUCKET_NAME`,凭证沿用现有 `R2_*`)的 put/get/delete + 键约定常量(单一事实源)`reqlog/{yyyy}/{mm}/{dd}/{request_id}.{in|out}.json` + `.in.{i}.{ext}`(UTC 日期);env 未配置 **fail-closed** 抛 `LogStoreNotConfiguredError` 且零 SDK 调用,**绝不回落公开读 image bucket**(测试显式守护);`isLogStoreConfigured()` 给第②步当总开关。**18 新单测**,全套 1724 pass / 1 skip / 0 fail。**§7 覆盖核查**(168h GIN 日志):`/v1/*` 全经 portal proxy = 捕获面天然覆盖;**盲区 = `/v1beta` 直达 new-api,但大头是 proxy 翻译 Gemini 生图的上游腿,明确客户直连仅 `nano-banana-pro-preview` 6 次/7d**(要补则 Caddy 分流 `/v1beta/*` 给 portal,operator 决策)。merge+部署 2026-06-13(VPS HEAD `6c2fa71`,prod migrate deploy applied + `request_logs` 表结构核对一致 + portal 无回归 307/401/200)。**部署侧待办(不阻塞,第②步才用):operator 在 Cloudflare 建 private log bucket + VPS `.env` 配 `R2_LOG_BUCKET_NAME`;若现有 R2 token 是 scoped 只授 image bucket 会 403 → 届时加 `R2_LOG_*` override env。**
- [x] 第②步 — proxy 捕获(非流式直捕 + 流式 SSE tee + 异步写)✅(2026-06-13,PR #123 merge `b946f31`,brief `cc-brief-data-storage-step2-proxy-capture-2026-06-13.md`)— 在 `src/app/v1/[...path]/route.ts` 单点捕获请求体+响应体+元数据 → PG `RequestLog` + 私有 R2 log bucket。**开关 `REQUEST_LOGGING` 默认 off → 上线零客户影响**(off = 字节级原路径,现有 47 proxy 测试零改动全绿即证)。新 `src/lib/reqlog/{identity,capture}.ts`:`shouldCapture`(`REQUEST_LOGGING==='on'` && `isLogStoreConfigured()` && `random<sampleRate`)/ 非流式直捕 / **流式 pull-based ReadableStream tee**(故意**不用** `ReadableStream.tee()` —— 它客户断开会带断上游丢尾部 usage;本实现 close/cancel/error 各 resolve 一次 done,客户断开 → `incomplete=true`+存已收部分)/ usage 解析(OpenAI·responses·Anthropic SSE)/ `after()` fire-and-forget 写存(prisma+identity **懒加载**,off-path 模块图不含 prisma)。`resolveLogIdentity` 一次 select 拿 user_id/token_id/tenant_id(经 user 关联)+ sha256 token hash 兜底,best-effort 永不抛(DB 故障留 hash 不丢日志)。Claude clamp 存**原始未钳** body;费用不算(走 UsageRecord);`capture_version=1`;`input_image_r2_keys` 本步留 `[]`(内联图已随 in.json 落盘,外部 URL 图字节拆存留后续)。**best-effort**:身份解析/tee/R2/PG 任何抛错 → catch+warn,客户照常拿完整响应(测试锁 putLogObject reject + create reject)。测试 identity 9 + capture 单元 16 + proxy-capture 集成 11,全套 188 files 1762 pass。**merge+部署 2026-06-13(VPS HEAD `b946f31`,无 migration,smoke 307/401/200 + `/v1` 透传 401 无回归)但捕获仍 off** —— prod `.env` 三个捕获 env 均未配。**要真开:operator 配 `R2_LOG_BUCKET_NAME`(私有 bucket)+ `REQUEST_LOGGING=on`,建议小流量 smoke 验真机逐字流式 + 客户断开。**
- [x] 第③步 — admin 查看页 + superadmin 门 + 访问审计 ✅(2026-06-13,PR #125 merge `b3843516`,brief `cc-brief-data-storage-step3-admin-audit-2026-06-13.md`)— 开启捕获前的合规前置:给已落库的 `RequestLog` + R2 大体做受控查看入口。**本步不开捕获**(`REQUEST_LOGGING` 仍 off)。新 `RequestLogAccess` 独立审计表(现有 `AuditLog` 绑死 Order 不可复用)+ migration `20260613043229_add_request_log_access`(1 CREATE TABLE + 3 INDEX,additive)。`src/lib/reqlog/access-audit.ts`:`writeAccessAudit`(失败抛)+ `BODY_MAX_BYTES`(256KB,env `REQUEST_LOG_BODY_MAX_BYTES` 可调)。3 个 **superadmin-gated** API:`GET /api/admin/request-logs`(筛选 user_id/model/status/success/streamed/日期 + 分页 + `list` 审计)、`/[id]`(meta + `view_meta`)、`/[id]/body?which=in|out[&full=1]`(`getLogObject` 读回 + 截断 + `view_input`/`view_output`)。**门**:`(console)/layout.tsx` 是 admin+ 粗门,request-logs page(server 守门→跳 login)+ 每个 API 各自再 `resolveAdmin(req,'superadmin')` 细门;break-glass `ADMIN_TOKEN` 等价 superadmin 且审计 `via_break_glass=true`。**审计粒度**:`list`/`view_meta` best-effort(元数据不含客户原文),**`view_input`/`view_output` fail-closed**(看原文前必须先写审计成功,失败 → 503 拒返 body,brief §6.1)。client island(zh-only 轻量,比 customers/ 简化)。复用 `requireRole`/`resolveAdmin`、`getLogObject`、`extractClientIP`。偏离:页走 client island + API(仓库真实惯例 customers/,非 brief 假设的 server component)+ page 加 server superadmin 守门;ip 记的是查看者(operator)IP。**P4c 冲突面=零**(P4c-4 动 customers/[id] 不碰 admin-shell/request-logs;唯一共享 admin-shell 仅 +1 superadminOnly nav 行)。20 新测;全套 189 files 1782 pass。merge+部署 2026-06-13(VPS HEAD `b3843516`,prod migrate deploy applied + `request_log_access` 表已建 + smoke apex 200/`/api/admin/request-logs` unauth 401/body 401/`/admin/request-logs` 307→login 无回归)。**捕获仍 off**(viewer 上线但列表空,需 operator 配 env 开)。
- [ ] 后续步 — retention 清理 job + 输入图字节拆存(`input_image_r2_keys`)+ `/v1beta` 盲区补捕(若 operator 要)+ 导出/脱敏 + 给租户管理员开(tenant scope)(各自独立 PR)。
- [ ] **开启捕获(operator 操作,非代码)**:prod `.env` 配 `R2_LOG_BUCKET_NAME`(私有 bucket)+ `REQUEST_LOGGING=on`(可选 `REQUEST_LOGGING_SAMPLE_RATE`)→ 重启 portal。建议小流量先验真机逐字流式 + 客户断开。

### W10(代理层 API 体验四连 — 借鉴 OpenRouter,2026-07-06 晚维护窗口部署)

> 源于 OpenRouter 核心技术调研。四个 stacked PR 各过 3 视角对抗评审;合并踩到 stacked-squash 坑(合 #209 删基分支 → GitHub 把 #210 **CLOSED** 而非重定向;修法 = 恢复基分支 reopen + 全部重定向 main + 逐段 `rebase --onto` 新 main 再合)。**部署 2026-07-06(VPS HEAD `b738c99`)+ Caddy `@portalv1` 扩成 `path /v1/* /v1beta/*`(回滚备份 `Caddyfile.bak-w10-v1beta`);smoke 5/5**。

- [x] #209 — **SSE 流式两件套**(`src/lib/sse/stream-guard.ts`):上游静默 >15s 注 `: keep-alive` 注释(防 CF ~100s 掐线;只在行边界注)+ 流中断注格式内合法错误尾帧后干净收流(openai 形 `finish_reason:"error"`+`[DONE]` / anthropic 形 `event: error`;未知格式只保活)。接入 /v1/\* 透传、Claude 缓存翻译流、portal /chat。**顺带修存量 bug**:claude-chat-cache 翻译器把读错/无 message_stop 收流包装成 `finish_reason:"stop"` → 按 stop 信号判定,三种中断形态都发 error 尾帧。评审教训:读错误 body 必须带钟(`controller.error()` 会丢弃未读队列)。
- [x] #210 — **finish_reason 归一 + /v1beta native 透传**:`lib/proxy/finish-reason.ts` 只挂 /v1/chat/completions(end_turn/STOP/MAX_TOKENS/SAFETY → OpenAI 标准集,未知值保留,native 面一字不动;评审 major:SSE 变换 enqueue-less pull 连续两次空手 = 永久挂死 → pull 内循环 + `\r\n\r\n|\n\n` 双边界)。新 `src/app/v1beta/[...path]/route.ts` 纯透传(补 reqlog 盲区;**OPTIONS/CORS 必须转发**否则浏览器 Gemini SDK 全灭;x-goog-api-key/?key= 合成 Bearer 归因;media skip 生效;middleware matcher 单列 `v1beta/` 防 10MB 截断)。共享转发助手抽 `lib/proxy/forward.ts`。
- [x] #211 — **机器可读模型目录**:GET /v1/models 逐条附加 `silkroadai` 命名空间(display_name/vendor/type/vision/context_window/按 key 档次 ¥ 价,`lib/models/machine-catalog.ts`,60s 缓存)。铁律:只加不减、精确档次命中才给价、失败原字节回退 + 2.5s 截止钟。评审 major:目录查询锁 `PLATFORM_TENANT_ID`(slug 仅 tenant 内唯一,白标自定价上线后不锁会串价)+ 只取已生效价(对齐计费侧 pickEffectivePrice)。
- [x] #212 — **GET /v1/key 自查端点**(new-api 无此路径,拦截纯增量):sk- 自查别名/状态/档次(显示名按 key 主人 tenant)/账户余额(round4 + `stale` 标志)/近期用量。评审 major:`last_used_at` 缓存命中时是缓存写入时间 → 只 `source==='live'` 才给;`recent_used_cny` 命名不冒充对账口径。余额挂 → 503;次要信息 best-effort null。
- [ ] `/docs` 章节(流式契约 / silkroadai 字段 / /v1/key)另起 PR;enriched 头 + 真实逐 token 流式待有余额 key 验证(unauth 通路已证)。

### OpenAI Batch API 兼容(/v1/files + /v1/batches — 2026-08-29)

- [x] 客户 SDK `client.files.create(purpose='batch')` + `client.batches.*` 直接可用(此前 /v1/batches 兜底透传 new-api 全 404)。MVP 只收 `endpoint` = `/v1/images/{generations,edits}`;JSONL 逐行由 worker(`src/lib/batch/worker.ts`,挂 instrumentation 第 6 调度器,5s cadence + 重入守卫)**self-fetch 重放本实例 /v1/images/\* 同步管线** —— 计费/渠道 failover/错误归一/图床 URL 全走客户直调同一条路,worker 零计费逻辑。文件内容存 **PG Bytes**(公开读 image bucket 放不得客户 prompt),上限 20MB / 1000 行(env `BATCH_MAX_*` 可调);`response_format=b64_json` 校验时就地删掉(输出 URL 形,防 output 文件 GB 级)。**不做官方 5 折**(上游成本没变,按同步价计费)。migration `20260829120000_add_batch_api`(3 表全 additive,SQL 与 `prisma migrate diff --from-empty` 权威输出逐字核对)。逐行结果落 `batch_request_results`(唯一键幂等)→ 重启续跑;24h 超窗 → expired(带部分结果);每用户在途 5 批上限。39 新测(validate 10 / worker 10 / HTTP 面 19)+ instrumentation 测试更新;全套与基线红绿完全对齐。

### image2 适配器上游超时按 provider 覆盖(2026-09-11)

- [x] we-token 三线上游超时 600s→300s ✅(2026-09-11,分支 `fix/wetoken-upstream-timeout-300s`)— 客户 602018325@qq.com(c-70fd7c5f)报大量「10 分钟超时」:new-api 日志 `status_code=504, openai_error`、use_time 恰 600,只落 we-token 三渠道 ch176(asian-acc)/ch177(us-la)/ch219(asian-acc 2.5)。定位链:**504 是 Caddy `172.20.0.1:3010` 的 `response_header_timeout 600s` 发的** ← 适配器副本没在 600s 内回头 ← 适配器 Node fetch 直连 we-token **600s 收不到响应头**(`[image-adapter] upstream fetch failed { ms: 600001, err: 'This operation was aborted' }`,当日 4,441 条);同一分钟同渠道 90%+ 请求 p50 55s 正常出图、副本 CPU 20-50% → **是 we-token 后端阵发性挂死不回头**(与它同时段返 `408 the provider throttled … system under load` 同源),不是我方卡住。portal 代理 undici 600s / Caddy 3010 600s / 适配器 600s 三层同时到点 → 客户等满 10 分钟拿 `200 + {"error":{"message":"Upstream request failed"}}`,new-api 来不及换渠道(504 请求 finally_ok = 0)。修法:`ImageProvider.upstreamTimeoutMs?`(2.0)/ `ImageProvider25.upstreamTimeoutMs?`(2.5)按 provider 覆盖,`wetoken` / `wetokenasia` / `wetokenasia25` 设 `WETOKEN_UPSTREAM_TIMEOUT_MS = 300_000`,adapter 缺省 `DEFAULT_UPSTREAM_TIMEOUT_MS` 仍 600s(其他上游零变化;`wetokengated` 已停用未动)→ 挂死请求 5 分钟后 503 让 new-api failover 到 ch186/208 出图。代价:we-token >300s 才成功的 0.2%(当日 p99 203s / p99.9 390s)被误杀重跑。+5 单测(fake timers:299s 未掐 / 301s 掐 / 缺省 provider 600s)。部署走 server2 `deploy-image-adapter.sh`(image-adapter 只跑在 api-1..6)。诊断细节见 memory `reference_image_504_600s_wetoken_hang`。

### gpt-image edits `size=auto` 代理层按输入图比例补明确尺寸(2026-09-16)

- [x] PR #466 merge `4e6a65c` + server2 六副本滚动部署 ✅ — 起因:客户 1913696371 报「指定了尺寸出方图」,三条 request_id 查证到 new-api 的 `size` 均为 `auto`、落 ch186 出 1024²;同客户同时段发 `16:9` 的请求被代理折成 1536x864 后正确 → 链路没改尺寸,是客户端没发。顺带用近 24h 适配器 `[image-adapter] ok` 日志实测:**low/medium 专线(ch207 frimodellow / ch204 frimodelmedium)对 `auto` 恒出 1024²/2048² 方图、无视输入图**,只有 high 线(ch186 ominiapi)跟随输入比例(见 gotcha #22)。修法:`resolveGptImageEditsAutoSize` —— **edits(有输入图)** 且 `size` 缺省/`auto` → 读第一张输入图尺寸(`imageDimensions`,含 EXIF Orientation)→ `gptImageSizeFromInput` 挑 `GPT_IMAGE_ASPECT_SIZE` 最近合法 WxH,首发即明确尺寸;multipart 与 JSON(data URL → multipart)两路 + chat 翻译同路;响应头 `X-Silkroadai-Size-Resolved: auto->WxH`。**边界**:generations 的 `auto` 绝不动(一周 73.8 万次、¥25 万,上游 auto→2048² 是既有产品行为);读不出尺寸保留 `auto`;显式 WxH 不动;多图取首图;只作用于经 portal 的请求(直连 :3000 的 c-70fd7c5f 不受影响)。影响:路由/计费机制不变;经 portal 的 `auto` edits 一周约 2.8 万次 / ¥2,049,非方形输入单价降 20–35%,每周少收 ≤ ¥700。+10 测试,全套 271 files / 3499 PASS。

- [x] PR #468 — `auto` 时 **prompt 写明画幅优先于输入图比例** ✅(2026-09-16,#466 后续)— 客户反馈「昨天同样请求体出的是 16:9」:同一测试图 09-14 `auto` 落 ch186 出 2560×1440 4 次 / 1024² 6 次(ch186 对 `auto` 让模型自己定画布,模型约 4 成听 prompt「改为16：9」),#466 钉成输入图比例后这 4 成归零。现 `resolveGptImageEditsAutoSize` 优先级:`promptAspectRatio(prompt)`(认 `16:9` / 全角 `16：9` / `16比9`,数字前后不挨数字或小数点,两数 1-32、长短比 ≤ 2.5 排掉 `10:30` 时间与 3:1 以上)→ `aspectToPixelSize` 补尺寸;没写才跟随输入图。响应头 `auto->WxH;from=prompt`。显式 size / generations 仍不动。客户请求体不改即 100% 出 16:9。+8 测试,全套 3507 PASS。

### 企业门户「火山」渠道换上游 → 筷子开放平台(2026-08-17 上线)

- [x] PR #386 merge `7cbb77f` + 部署 + 生产真机 smoke ✅ — volc region 上游从 new-api 形 provider(`ENTERPRISE_VOLC_VIDEO_*`)换成 **筷子 AI 开放平台** `https://aiopenapi.kuaizi.cn`。筷子对齐火山方舟官方 `contents/generations/tasks` 契约 → 对客方舟形接口近乎直通,**proxy 主干 / 计费 / 对客契约 / region 键全不变**,差异全吸收在适配器边界。
    - **新 `src/lib/seedance/kuaizi-adapter.ts` 取代 `volc-adapter.ts`(已删)**:`POST/GET /ai-open-platform-api/api/v3/contents/generations/tasks` + `Authorization: Bearer kz-…`;上游 task id 是 **`kz-cgt-` 前缀** → 边界双向伪装成火山官方 `cgt-`(同 #308 思路),轮询 404 回退原始 id 兜旧任务;成片**优先 `content.video_url`**(火山官方 VOD 域名),上游另给的 `kz_video_url` 路径含 `ai_openapi/`+上游 task id **会泄露上游身份,只作兜底**(gotcha #21 同族口径);**上游无取消端点**(文档仅建/查两条)→ `cancelVolcVideo` 返 null,proxy best-effort 不阻断删任务;上游报错走 `friendlyUpstreamError`(从 cn-adapter 导出复用)不回原始 body/request_id(#271)。
    - **单模型 → 四档**,对客用**点分形**(连字符形已被 `ark-format.normalizeArkModel` 归一到国内版短名走 cn 渠道,**两套命名不能相撞**):`doubao-seedance-2.0`(pro,480p/720p/1080p/4k)/ `-fast` / `-mini`(无 4k)/ `doubao-seedance-2.5`(**仅 480p/720p、4~30s、参考 30/10/10**;2.0 系 4~15s、9/3/3)。proxy 按档位**前置 400**,不白打上游;2.5 首帧/首尾帧任务的 `ratio=adaptive` 也前置拦(上游创建时同步拒),视频编辑/延长由模型按提示词意图判定判不了,仍由上游异步返 `InvalidParameter.TaskTypeConstraint`。
    - **计费**:官方挂牌 × 客户 discount(volc 行**新户默认 1 = 火山官方原价**)。费率表补 `'2.5'` 的 **480p 档**(¥70/¥42,与 720p 同费率)—— 不补会回落 pro 档 ¥46 **少收**。
    - **素材库**:新 `src/lib/enterprise/kuaizi-assets.ts`(10 个火山 Action → 筷子私域库,`ApiKey` 头 + Action 单入口 + 信封拆装)**缺省开**(operator 拍板:火山渠道是单客户专属;`ENTERPRISE_KUAIZI_ASSETS=0` 回落平台库)。**分流非一刀切**(`shouldUseKuaiziAssets`,沿用 #328 的 id 命名空间判据):真人素材(显式 `GroupType=LivenessFace`)、平台形 id(`asset-…`/`group-…`)、CreateAsset 带平台形 GroupId → **仍走平台库**;其余 AIGC → 筷子。筷子 id 是**纯十进制串**,与平台前缀形天然可辨。cn/global/promax 三渠道完全不受影响。
    - **客户文档已同步**:`/enterprise/docs` 火山渠道章节(四档模型 × 分辨率/时长/参考数矩阵 + 2.5 的 adaptive 约束)、`/enterprise/docs/assets` 新「4.5 火山渠道的素材库」(id 十进制串 / **CreateAssetGroup·CreateAsset 异步需轮询到 `Status=Active`** / **URL 约 12h 过期别缓存**)+ 第 5 节真人素材措辞修正。
    - **生产真机 smoke 全过**(throwaway 账号,测后已软删):`/api/v3` 提交 `doubao-seedance-2.0` 480p/4s → `{"id":"cgt-1919500961…"}` → ~3 分钟 succeeded → 成片落 `ark-acg-cn-beijing.tos-cn-beijing.volces.com/doubao-seedance-2-0/…`、`usage.completion_tokens=40594` → **实扣 ¥1.867324 = 40594/1e6 × 46 精确**(discount 1.0),重复轮询不二次扣费;素材库 `CreateAssetGroup` → `191950112983875603`(十进制=筷子)、`GroupType=LivenessFace` → `group-2026…`(回落平台库,真人线未断)。存量 liyan/xzp volc key 仍 active;主站无回归(`/chat` 307、`ai /v1` 401)。
    - **部署方式**:只重建重启 3 个 `seedance-portal` 副本(改动全在 volc 分支,主站 portal + 6 个 API 副本未动);`.env` 备份 `.env.bak-kuaizi-upstream`,新增 `ENTERPRISE_KUAIZI_BASE_URL` + `ENTERPRISE_KUAIZI_KEY`;`ENTERPRISE_VOLC_VIDEO_*` 留着未删(代码已不读)。无 migration、无新依赖。
- [ ] **待 operator 处理(部署时发现,均未擅自改)**:①**volc 实际有两个账号开通**(`liyan` 25 条任务 / `xzp` 1 条,都有 active volc key),与「单客户」前提不符 —— 素材库默认开后两家在筷子共享 ApiKey 账号里**互相可见**(实测已能看到筷子侧预存的 `user_621` 组)。要么收掉 xzp 的 volc key,要么置 `ENTERPRISE_KUAIZI_ASSETS=0`。②这两家 volc 行 `discount` 都是 **0.85**(#334 迁移写入),不是官方原价;改成 1 **是涨价需先通知客户**。

### 企业门户海外版 proMax 换回 artsmcp intl(2026-10-23)

- [x] **PR #563 squash merge `6741473` + server1 三副本部署 + key 写入 37 活跃 promax 行(快照 `enterprise_upstream_keys_bak_promax_20261023`,discount 全保留)+ 真金 smoke 过(2026-10-23)**:promax 720p 4s → `cgt-20261023015324-rs8pd` 392s completed,成片 byteplusvod.com(artsmcp 线),93,366 token 扣 ¥5.07911 = 68×0.8 精确(已冲正);480p / fast 1080p → 400 门、tools 透传 ✓;artsmcp 新 key 探针 200(bogus 401)。分支 `feat/promax-back-to-artsmcp` — operator 指定 proMax 换回原上游 `https://ai.artsmcp.com`,新 key `sk-90e8…`(探针:GET 老任务 200、bogus key 401,key 有效)。代码:MODEL*MAP promax 条目去 `provider:'svcinf'` 回 artsdance intl 名(pro 720p/1080p/4k、fast/mini 仅 720p、2.5 720p/1080p —— intl 无 480p、fast/mini 无 1080p,**proMax 480p 再次关闭**);proxy 重加 promax 480p 400 门(带指引)、promax fast/mini 门回「仅 720p」、**tools 快失败只留 global**(artsmcp 线原样透传);docs proMax 框与 480p 说明回退。`SEEDANCE_SVCINF_PROMAX_KEY` 保留在 env **只用于轮询 10-15~10-23 建在 svcinf 上的存量 proMax 任务**(当前在途 0,48h 后可删);`UPSTREAM_SVCINF_PROMAX*\*` 常量保留给 global 缺省。无 migration。
    - **部署**:server1 seedance-portal×3 滚动;**新 key 经后台 `POST /api/admin/enterprise/upstream-key` 写进全部 38 个活跃 promax 行**(端点保留 discount;写前 DB 快照 `enterprise_upstream_keys_bak_promax_20261023`);global 区不动(仍 dreamina);smoke 真金 promax 720p 一条。

### 企业门户对账 sweep + 回调投递(2026-10-19)

- [x] **PR #546 squash merge `239ec1a` + server1 部署(seedance-portal×3 滚动 + 主站 portal 重建,`.env.bak-portal-546-20261019`)+ 真金 smoke 过(2026-10-19)**:首趟 sweep 即清空积压(26 条补扣 / 10 标失败 / 39 条 >48h 标过期不计费;滞留 34 → 0);smoke = 提交带 `callback_url=httpbin` 且不轮询 → 521s 后 sweep 补扣 ¥0.74693(已冲正)+ 回调 `sent` HTTP 200 attempt 1,reqlog 两行(reconcile back_charged / callback sent);私网 callback_url → 400。分支 `feat/enterprise-reconcile-sweep-callback` — (1) **对账触发面补强**:新 `src/lib/scheduler/enterprise-reconcile-sweep.ts`(主站实例 10 分钟一趟,找有滞留任务的客户逐个 `reconcileStaleTasks`,重入守卫,挂在 instrumentation)+ 后台 `GET /api/admin/enterprise/customers/[id]` 打开详情即对账。**主站 `portal` 容器要重建**才能装上新代码 + `.env` 里的 GLOBAL/PROMAX key(此前主站镜像是 10-17 01:14 的,缺 GLOBAL key)。(2) **回调投递**:migration `20261019120000_seedance_task_callback`(`seedance_video_tasks` 加 `callback_url/format/status/sent_at/error` 五可空列);提交时 `validateCallbackUrl`(公网 http(s),拒 localhost/私网/IPv6 字面量,非法 400 不建任务)落库 pending + 入口形(v1|ark);**终态**(客户轮询 handlePoll 两形 + failedResponse;对账器 terminalized/back_charged/marked_failed/expired)调 `fireTaskCallback`:CAS pending→sending 只投一次,POST body = 客户按同一入口查询会拿到的响应体(`buildTerminalCallbackBody` 在 ark-format.ts;`upstreamArkMeta/submittedArkParams/upstreamStr/upstreamNum` 从 proxy 搬到 ark-format 共用),头 `X-Task-Id`,10s 超时,不跟随重定向,[0,5s,30s] 三次,结果落 reqlog `kind='callback'`(后台日志页加「回调」筛选)。`callback_url` 仍绝不转发上游(#271)。企业 docs 回调段落重写。
    - 测试:callback 14(守门 11 组 / CAS / 重试 / 3xx 不算送达 / 落库 + reqlog)+ sweep 4 + proxy submit 落库与 400;targeted 42 files / 723 PASS。

### 智象 global 四线 conformance 复盘 → 下架 global fast/mini 1080p + tools 快失败(2026-10-19)

- [x] 分支 `feat/global-fastmini-drop-1080p-tools-fastfail` — 客户 10-18 报告复盘(详见 memory `project_zhixiang_global_conformance_2026_10_18`):28 条「超时」= 客户 harness 拿到 id 后没轮询(Caddy 零 GET,上游全终态);6 条 401 = global fast/mini **1080p**(#536 留在 artsmcp 的两档,artsmcp 共享 key 已失效,最后成功 10-09);callback 本就不支持;tools 在 dreamina 2.0 pro/fast t2v 被上游拒。本 PR:(1) **下架 global fast/mini 1080p**(MODEL_MAP 删 4 长名;proxy 门 `isOverseasFastMini` 覆盖 global+promax 的 fast/mini → 非 480p/720p 返 400「仅支持 480p / 720p 档」;global 全档现已无 artsmcp 依赖);(2) **tools 快失败**:global/proMax 的 2.0 pro / fast 带非空 `tools` → 提交即 400「不支持 tools(web_search)…改用 mini / 2-5」,mini / 2.5 / cn / volc 不拦,空数组放行;企业 docs global 框同步档位与 tools 说明。无 migration、无 env。
    - 遗留:31 global + 3 promax 任务(10-18)在库里 queued 未计费(≈¥50),对账器按需(客户开概览/日志页才跑,admin 详情页不触发)→ 客户下次开页自动补扣;对账触发面补强另起。

### 企业门户海外版 global 换上游 → service-inference.ai dreamina-sd-max(2026-10-17)

- [x] **PR #536 squash merge `729aed5` + server1 部署 + 真金 smoke 过(2026-10-17)**:`.env.bak-global-svcinf-20261017` + `SEEDANCE_SVCINF_GLOBAL_KEY`,三副本逐个滚动(`/v1/models` 200 探针);smoke(zhixiang 临时 key,已冲正 + 删)`seedance-2-0-global` 480p 4s → `cgt-20261017153540-g1b0b` 165s completed,dreamina SG 桶,40,594 token 扣 ¥1.49386 = 46×0.8 精确,无 mvt 泄露;global fast 4k → 400 门仍在。分支 `feat/enterprise-global-svcinf`(worktree `silkroadai-global-svcinf`)— global region(`seedance-2-0-global[-fast|-mini]` + `seedance-2-5-global`)上游从 artsmcp intl 换成与 proMax 同一条 service-inference.ai dreamina 线,**独立 key `SEEDANCE_SVCINF_GLOBAL_KEY`**(+ `_API_VERSION` / `_BASE_URL` / `_MODEL_{PRO,FAST,MINI,25}`,缺省同 proMax 四个套餐名)。对客模型名 / 费率不变;**global 480p 随之开放**(pro 480p–4k、fast/mini 480p/720p/1080p、2.5 480p–1080p)。cn-adapter 把 proMax 专用配置泛化为 `getSvcinfRegionConfig(region, auth)`(env 前缀表 promax/global;`getSvcinfPromaxConfig` 留作别名);proxy 删 global 480p 400 门(四 region 现均有 480p);企业 docs「唯一例外无 480p」等文案同步。
    - ⚠️ **global fast/mini 的 1080p 档仍留 artsmcp intl**(新上游 fast/mini 只有 480p/720p;模型不变前提下无法迁)—— operator 退役 artsmcp key 时这两档要一并下架或改路由。未配 GLOBAL key → 全档回落 artsmcp(缺 env 不断档),不借 PROMAX key。
    - 测试:proxy global 480p 三变体放行 + 2.5-global 480p 放行;cn-adapter global 六档映射 / fast·mini 1080p 留 artsmcp / 未配回落 / 轮询用 GLOBAL key;targeted 35 files / 663 PASS。无 migration(复用 #528 的 `volc_id_map.api_version`)。

### 企业门户海外版 proMax 换上游 → service-inference.ai dreamina-sd-max(2026-10-15)

- [x] **PR #528 squash merge `12ac618` + server1 部署 + 真金 smoke 过(2026-10-15)**。分支 `feat/enterprise-promax-svcinf`(worktree `silkroadai-promax-svcinf`)— promax region 全档(`seedance-2-0-promax[-fast|-mini]` + `seedance-2-5-promax`,对客长名 `seedance2.0-promax-*` / `seedance2.5-promax-*`)上游从 artsmcp intl(artsdance2-\*-intl)换成 **service-inference.ai `dreamina-seedance-{2-0-260128,2-0-fast-260128,2-0-mini-260615,2-5-260628}-max`**(文档 console.service-inference.ai/docs/seedance-max)。**对客模型名 / 档位表 / 费率全不变**(operator 前提);global 区不动。实现 = cn-adapter `MODEL_MAP` promax 条目打 `provider:'svcinf'` + `svcinfModel`,复用 cn 2.5 480p 那条 svcinf 翻译分支(prompt/images/videos/audios → 方舟 `content` 数组;http 参考媒体仍先转存 R2);新 `getSvcinfPromaxConfig()`:**独立 key `SEEDANCE_SVCINF_PROMAX_KEY`**(客户 promax 行存 `sk-inf-` 真 key 时优先用客户的,否则平台 key;未配 → 回落 artsmcp,缺 env 不断档)+ **独立版本 env `SEEDANCE_SVCINF_PROMAX_API_VERSION`**(缺省 v2)+ 按档模型名 env 覆盖。
    - **v1 / v2 区分落地(三条 svcinf 线通用)**:上游 `/v1` 与 `/v2` 的任务**互不可见**(2026-09-27 切版本曾孤儿化在途任务)→ migration `20261015120000_volc_id_map_api_version` 给 `volc_id_map` 加可空 `api_version`;`submitSvcinfTask` 结果带回所用 `api`,三处提交(cn-adapter svcinf 分支 / volc-adapter / draft)`rememberVolcId(…, 'task', undefined, api)` 记下;新 `toUpstreamTask(id)` 返 `{upstreamId, apiVersion}`,`pollSvcinfTask` / `fetchSvcinfArkTaskId` 加 `opts.apiVersion`:**已知版本只打那一版**;存量 NULL 行按配置版打、**404 且非任务体 → 回退另一版再查一次**(命中 warn 落日志);volc 线恒 v2 钉死不回退。`pollVideoWithKey` 按 region 取各线配置(promax → promax key;cn → cn key),互不借用。
    - 测试:cn-adapter +13(七档映射 / -ref R2 转存 / 客户 sk-inf- 优先 / v1 env 切换且与 cn 线 env 独立 / 未配回落 artsmcp / global 不受影响 / 轮询按行上版本 / NULL 行 404 回退 / 两版都 404 如实 / 版本已知不回退 / 未配 503 / 取消 501);volc-adapter 映射断言补第 5 参 `'v2'`。seedance + enterprise 套件 26 files / 597 PASS。
    - **proMax 480p 重开**(operator 同日拍板):MODEL_MAP promax pro 加 480p(→ 480p/720p/1080p/4k)、fast/mini 加 480p(→ 480p/720p)、2.5 加 480p(→ 480p/720p/1080p);费率表 `promax-2.5` 补 480p 行(= 720p 同价 72.76/43.52,其余三档 2026-08-06 本就有 480p 行);proxy 删 promax 480p 的 400 门、fast/mini 门放 480p;企业 docs 费率表 / 480p 说明同步。⚠️ 480p 只有新上游支持 —— 未配 key 回落 artsmcp 时 480p 会被 intl 上游 400(应急路径可接受)。
    - **部署实录(server1 seedance-portal×3,operator 指定不动 server2)**:temp-DB `mig_check_promax` 从零回放 74 条 migration ✓ → prod `migrate deploy`(ADD COLUMN 可空;存量 41,237 条 task 映射行 api_version=NULL 走 404 回退)→ `.env.bak-promax-svcinf-20261015` + 追加 `SEEDANCE_SVCINF_PROMAX_KEY` → `git pull` 到 `12ac618` + build 三镜像 → 逐个 `up -d --no-deps` 滚动(健康探针用 `/v1/models` 200,**不是 401** —— 该端点公开)。新 key `GET /v1/models` 实测返回恰好四个 `-max` 名,与代码缺省一致,无需模型名 env。
    - **真金 smoke(throwaway `smoke-promax-svcinf-20261015@…`,测后已软删)**:promax fast 传 1080p → 400 门仍在;`seedance-2-0-promax` 720p 5s t2v → `cgt-20261015134837-2kygt`(映射 `mvt-5e85…` / `api_version=v2`),180s completed,成片 `ark-acg-ap-southeast-1.tos-ap-southeast-1.volces.com`(BytePlus 真方舟),usage 108,900 → **扣 ¥7.4052 = 108900/1e6×68 精确**(discount 1),余额 12 → 4.5948,重复轮询不二次扣费;响应无 `mvt-` 泄露。**客户 promax 行仍需存在**(proxy 以它判 region 开通;行里的 artsmcp key 不再发给上游)。待 operator:`SEEDANCE_INTL_BASE_URL`/artsmcp key 退役时机(global 区仍用);新上游成本(USD/token,pro 480p/720p 5.81e-6 ≈ ¥41.8/M @7.2)vs 挂牌 ¥68 的毛利自行复核。

### 企业门户「火山」渠道换回筷子(2026-11-04,provider 开关)

- [x] 分支 `feat/volc-back-to-kuaizi` — operator 2026-11-04 决定 volc 线换回筷子(key 复核两面都有效,老素材组还在)。**不删 svcinf 代码,做成 provider 开关**:`ENTERPRISE_VOLC_PROVIDER`(缺省 `kuaizi`,置 `svcinf` 切回 service-inference.ai)只管【提交】;【轮询 / 取消 / 样片真号】按 `volc_id_map` 上游号前缀分流(`kz-cgt-` → 筷子,`mvt-` → svcinf,查不到映射的远古 `cgt-X` 按 `kz-cgt-X` 兜底)→ 两家历史任务都能查,切换不会孤儿化在途任务(09-27 切 svcinf v1→v2 的教训)。
    - 新 `src/lib/seedance/kuaizi-adapter.ts`(从 `02426af` 取回并对齐新结构):`submitKuaiziTask` / `pollKuaiziTask` / `fetchKuaiziVendorTaskId`,归一形与 svcinf-client 一致(含 2026-09 官方新字段透出位);`volc-adapter.ts` 仍是 proxy 门面,筷子收方舟官方 Model ID(不带 `-max`),svcinf 收 `-max`。客户自带 key 两家形态都认(`kz-` / `sk-inf-`),只在与 provider 匹配时用。样片出正片在筷子线取 `vendor_task_id` 当方舟真号(`resolveDraftTaskArkIdKuaizi`);svcinf 时代的样片在筷子线出正片 → 400 指引重出。
    - **素材库维持平台库(方案 A,operator 拍板)**:切换以来 volc 客户已在平台库建 407 素材 / 30 天 3869 次调用;生成时 `asset://` → R2 直链发筷子,筷子透传方舟。筷子私域素材库(`kuaizi-assets.ts`)**不**取回。
    - **真人活体恢复**:代码一直在,生产置 `ENTERPRISE_REALPERSON_ENABLED=1`(走 `ENTERPRISE_KUAIZI_KEY`);docs 页「暂停」横幅撤掉。09-22 后仍有 7 次客户调用。
    - ⚠️ 筷子时代 fast/mini 曾漂到非方舟渠道(`vendor_task_id` 返 `tsk-`),轮询日志仍打 `ark:` 标志;复发时用 `ENTERPRISE_VOLC_WITHDRAWN_MODELS` 下架,不必发版。
    - 部署面:server1 seedance-portal×3 + `deploy-enterprise-replicas.sh`(server2×2 / server3×2),三台 env 都要有 `ENTERPRISE_KUAIZI_KEY`。

### 企业门户「火山」渠道换上游 → service-inference.ai(2026-09-22,筷子合作终止)

- [x] 分支 `feat/enterprise-volc-svcinf`(worktree `silkroadai-volc-svcinf`)— volc region 上游从筷子换成 **service-inference.ai `/v2` doubao-sd-max 线**(`POST /v2/video/generate` / `GET /v2/video/tasks/{id}`,Bearer `sk-inf-v1-…`)。真金实测四档(pro/fast/mini/2.5)**全落真火山方舟**(`task.metadata` 即方舟原生任务体,`id: cgt-…`、成片 ark-acg-cn-beijing TOS 直链、token 数与筷子逐字一致 fast 480p 4s=40594)→ **fast/mini 恢复在售**(下架改 env `ENTERPRISE_VOLC_WITHDRAWN_MODELS`);fast/mini 仅 480p/720p(1080p 实测 400)。**proxy 主干 / 计费 / 对客契约 / region 键全不变**,差异全吸收在适配器边界。
    - **新 `src/lib/seedance/volc-adapter.ts` 取代 `kuaizi-adapter.ts`(已删)**:对客沿用「提交即自造 cgt- 形号 + volc_id_map 映射」(上游号 mvt-);轮询从 `task` + `task.metadata` 拼对客体(duration/ratio/resolution/seed/framespersecond/generate_audio/execution_expires_after/created_at/updated_at/last_frame_url);`preparing`(素材上传中)→ queued;失败 `task.error` 是字符串,`cleanTaskError` 剥 TOS 内部残渣(`tos: request error… RequestID=… EC=`);上游错误信封把方舟原错以**转义且截断**的 JSON 嵌在 message 里 → `unwrapUpstreamError` 取最内层 message/code 再交 `passthroughUpstreamError`。**resolution 上游必填**(文档说缺省 720p 是错的);**未知字段上游原样转方舟**(camera_fixed/service_tier 由方舟按任务类型判);无取消端点。契约守护 fixture 换成 2026-09-22 真实响应(含 metadata 内层键)。
    - **素材库回归平台库**(operator 拍板「我们自己做」):新上游只有传 URL 拿句柄 / 按 id 查,无 list/delete/组 → `kuaizi-assets.ts` + `volc-group-meta.ts` 删,route.ts 不再分流;volc 客户素材 = R2 + 行级归属,生成时 `asset://` 由 proxy 解析成 R2 直链发上游(上游 `preparing` ~4s)。**存量 11 万条筷子素材映射失效,客户需重传**(shujubao 基本每任务新建素材,影响小)。
    - **真人活体认证下架不删**(operator 拍板):`real-person.ts` 整体保留,route.ts 两个 VisualValidate Action 缺省返 `503 ServiceUnavailable`(暂停文案),`ENTERPRISE_REALPERSON_ENABLED=1` 恢复。新上游对含真人人脸素材直接拒(`PrivacyInformation`),无活体通道。
    - **价格**:上游按 USD/token 计价(`GET /v1/models` pricing 按 `<res>_<no_ref|with_ref>` 分桶,with_ref 仅 reference_video),pro/2.5 480p·720p 恰 = 我们挂牌 ¥ ÷ 6.70;7.2 汇率下 pro/2.5 主档成本高于挂牌,operator 自行谈价(费率表未动)。
    - env:`ENTERPRISE_VOLC_UPSTREAM_BASE_URL` / `ENTERPRISE_VOLC_UPSTREAM_KEY`(替代 `ENTERPRISE_KUAIZI_*`)+ 可选 `ENTERPRISE_VOLC_MODEL_{PRO,FAST,MINI,25}`(缺省方舟 id + `-max`)。无 migration、无新依赖。部署 = 只重建 3 个 `seedance-portal` 副本。

### 国内版 seedance-2-5 开 4k 档(2026-11-19)

- [ ] 分支 `feat/enterprise-seedance25-4k`(代码完成,**待部署**)— 上游 xinhankr 的 2.5 放开 4k,企业门户国内版 `seedance-2-5`(方舟形 `doubao-seedance-2-5-260628` 的 cn 客户同)同步接受 `resolution: "4k"`。
    - **上游模型名**:4k 与 720p/1080p 同走 `artsdance-2-5-pro-260801`。上游定价页把 4k 挂在 `doubao-seedance-2-5-260628` 名下,但该名 @4k 实测 3/3 被拒「当前分辨率 4k 不支持」;国内版上游是 artsdance 系(operator 确认)。
    - **费率**:`cn-billing` `'2.5'` 补 4k 档 **无视 ¥31 / 含视 ¥19**(每 1M,官方挂牌;上游定价页当时对 2.5 标 7.8 折,operator 同日告知国内版上游现给我们 **6 折**)。不补会回落 pro 4k 的 26/16 **少收**。
    - **门控**:`proxy.resolveEnterpriseModel` 的 4k 门放行 variant `'2.5'`(只有 cn;global / proMax 的 2.5 是 `'promax-2.5'`,仍无 4k);火山渠道 `doubao-seedance-2.5` 仍无 4k(`VOLC_RESOLUTIONS` 未动)。**样片出正片 + 4k 先拦 400**:那条路强制走 service-inference.ai,其 4k 能否出片 / 成本价未核实。
    - **真金实测**(平台 `SEEDANCE_XHK_KEY` 直打上游,文生 4s 带音频):成片 **3840×2160**、4.065s、22MB,耗时约 9 分钟,`completion_tokens=785700`(`TOK_PER_SEC['4k']` 预估 783,880,差 0.2%)→ 挂牌 ¥24.36。**未实测**:带参考图 / 参考视频(含视档)/ 首尾帧 / 长时长的 4k;客户自带 cn key 是否同样开通 4k。
    - 客户文档 `/enterprise/docs` 价目表 + `resolution` 参数说明已补 4k。无 migration、无新依赖、无新 env。部署面 = server1 seedance-portal×3 + `deploy-enterprise-replicas.sh`(server2 / server3 企业副本)。

### 国内版新模型 seedance-2-5-flash(2026-11-19)

- [ ] 分支 `feat/enterprise-seedance25-flash`(叠在 `feat/enterprise-seedance25-4k` 上,代码完成,**待部署**)— 上游 xinhankr 新模型 `artsdance-2-5-flash-261101`(底模 `doubao-seedance-2-5-flash`),接成国内版渠道新档 **`seedance-2-5-flash`**(方舟形 `doubao-seedance-2-5-flash-261115` / 无后缀 / `seedance-2.5-flash` 都归一到它);内部长名 `seedance2.5-flash-{480p,720p}[-ref]`,新 variant `'2.5-flash'`。上游名可用 `SEEDANCE_XHK_MODEL_25_FLASH` 覆盖(上游同时挂着 `-261115`,operator 指定 261101)。
    - **与 2.5 的接口差异(2026-11-19 上游实测,请求体字段名无变化)**:①分辨率仅 480p / 720p(1080p / 4k 同步 400「当前分辨率 … 不支持」);②参考素材上限 **10 图 / 5 视频**(超限方舟异步拒 `expected at most 10 images` / `at most 5 video contents`),音频上限 5 取自公开文档未实测;③**无样片模式**(`draft:true` 同步 400「封装模型不支持样片」)。时长 4~30 / -1、ratio 校验与 2.5 一致(3s / 31s / `99:99` 两个模型报同一句方舟错)。
    - ⚠️ **上游 xinhankr 的校验是异步的**:时长 / 比例 / 素材数量不合法的请求先回 200 受理,几秒后任务才 `failed`(不计费)。别拿「提交返回 200」当参数合法的证据;探测要轮询到终态。
    - **费率**:`cn-billing` 新档 `'2.5-flash'` 480p / 720p 均 **无视 ¥46 / 含视 ¥28**(与 2.0 pro 同价)。`variantForModel` 的 flash 判定必须先于纯 2.5,否则按 70/42 多收。
    - ⚠️ **flash 的 token 量不服从像素公式**(2.0 / 2.5 都服从):480p 文生 4s = 52,421(公式 ≈40.5k,×1.29)、`duration:-1` 出 5s = 72,656(×1.43)、参考图 + 4s 参考视频 + 4s 出 = 115,890(×1.43)、720p 首帧方图(720×720)4s = 83,420。按 token 透传计费毛利不受影响,但**同秒数下 flash 480p 的对客金额比 2.0 pro 高三四成**,客户按公式估价会对不上。因此:余额门 `estimateTokens` 对 flash 乘 1.5;探测失败时「按 token 反推秒数」的兜底对 flash 关掉。
    - **门控**(`proxy.resolveEnterpriseModel`):非 480p/720p、`draft:true` → 400 不打上游;样片出正片由适配器按变体拦;素材超 10/5/5 → 400。后台折扣(global-discount / rate-override + 面板下拉)加 `2.5-flash` 档;`/models`(v1 13 个短名、ark 5 个 id)与 `/enterprise/docs` 同步。
    - **实测成片**:480p = **854×480**(2.0 / 2.5 是 864×496)、24fps、带音轨;首帧 + `ratio:adaptive` 跟随输入图比例;出片约 2.5 分钟。**未实测**:参考音频 / 纯音频、尾帧、视频编辑 / 延长、`tools`(web_search)、长时长。探测共 4 条成片,按 6 折算上游成本约 ¥7.7。
    - 无 migration、无新依赖;新 env 仅可选的 `SEEDANCE_XHK_MODEL_25_FLASH`。部署面同上一条(server1 seedance-portal×3 + 企业副本)。

### 国内版 seedance-2-5 480p 单档换上游 → service-inference.ai /v1(2026-09-22)

- [x] 分支 `feat/cn-25-480p-svcinf` — 此前 480p 单档走 xinhankr `doubao-seedance-2-5-260628`(#446/#450),现改走 **service-inference.ai `/v1/video/generate` + `/v1/video/tasks/{id}`**(operator 指定 /v1;实测与 /v2 信封一致、直传 URL 参考图可用),上游模型 `doubao-seedance-2-5-260628-max`,**独立 key `SEEDANCE_SVCINF_KEY`**(与火山渠道的 `ENTERPRISE_VOLC_UPSTREAM_KEY` 不同一把)。720p/1080p 仍走 xinhankr pro 版 260801。
    - 抽出 **`src/lib/seedance/svcinf-client.ts`**(提交/轮询信封、`unwrapUpstreamError` 错误拆包、`task.error` 脱敏、`makeArkTaskId`),volc-adapter 与 cn-adapter 共用;volc-adapter 只剩 body 翻译 + 档位表。
    - cn-adapter:`SeedanceModelSpec` 加 `provider:'svcinf'` + `svcinfModel`,MODEL_MAP 的 `seedance2.5-480p[-ref]` 打标;`submitVideoWithKey` 在 xinhankr body 组好后翻成方舟 `content` 数组(prompt→text,images{url,role}→image_url,videos→video_url reference_video,audios→audio_url reference_audio),对客 id 自造 `cgt-` + `volc_id_map(kind='task')` 记 `mvt-`;`pollVideoWithKey` / `cancelVideoWithKey` 先查映射,mvt- → service-inference.ai(平台 key),否则存量 xinhankr 照旧(每次 cn 轮询 +1 次主键查表)。**未配 key 回落 xinhankr 260628**(部署缺 env 不断档)。
    - 零售(new-api ch95 → cn-proxy)与企业(proxy/reconcile)两条线都经 cn-adapter,自动生效;计费仍按 `usage.completion_tokens`。**部署面 = server1 seedance-portal×3 + portal + server2 portal-api-1..6 都要配 `SEEDANCE_SVCINF_KEY`。**

### 火山方舟形查询响应对齐官方 2026-09 新字段(2026-09-23)

- [x] 分支 `feat/ark-query-new-fields` — 官方「查询视频生成任务」新增 `execution_expires_after / frames / framespersecond / generate_audio / output_format / safety_identifier / seed / service_tier / tools`。此前**国内版只出旧文档 11 个字段**(测试钉死),火山渠道缺 `output_format / safety_identifier / frames`,`/api/v3` 提交白名单还把 `tools` 400 挡在门外。
    - 上游能力实测:service-inference.ai(火山四档 + 国内 2.5 480p)`metadata` 回显 `safety_identifier / output_format / service_tier / seed / fps / expires / generate_audio`(无 `frames`);**xinhankr(国内 720p/1080p + 2.0 系)完成态只有 `created/data/id/object/status/usage`,什么都不回显** → 只能提交时落库再回显。
    - migration `20260923010000_seedance_task_ark_echo_params`:`seedance_video_tasks` 加 `safety_identifier / output_format / tools(jsonb)` 三列(可空,非破坏)。`buildArkTaskResponse` 加 `upstreamMeta`(非 volc 渠道的上游真值)+ `submitted`(落库参数),值优先级 **上游真值 > 落库提交参数 > 官方默认**(fps 24 / expires 172800 / service_tier default / output_format mp4 / frames = 24×秒+1);`safety_identifier` / `tools` 客户没传就省略(官方语义);cn 官方形仍不带 `draft` / `upstream_id`。三条渠道(cn / volc / global-promax)三个响应路径(正常 / failed 短路 / 降级)都带。
    - 部署顺序:先 build 新镜像 → temp-DB 验 migration → prod `migrate deploy` → 再滚动副本(server1 seedance-portal×3;server2 api 副本经 cn-adapter/svcinf-client 但 ark 面只在企业实例,server2 可顺带升)。
- [x] 追加(2026-09-27):国内版 2.5 480p 的 service-inference.ai 线 **/v1 → /v2**(operator 指定)。两台机 `.env` 置 `SEEDANCE_SVCINF_API_VERSION=v2` 已滚动生效(smoke:新任务 `/v2/video/tasks/{mvt}` 200、`/v1` 404);代码缺省同步改 v2,置 `v1` 可切回。
- [x] 追加(同日,客户实测 `execution_expires_after` 被 400):`/api/v3` 提交白名单再补 `execution_expires_after` / `bitrate_mode` / `moderation_options`(官方创建参数);migration `20260923020000` 加 `execution_expires_after` 列,客户传了就回显客户值,没传给官方默认 172800。**教训:ark 面白名单是正向清单,官方每加一个创建参数就得跟一次** —— 新参数先查白名单。

### 企业门户 seedance 查询回显成片真值 + prompt 内联 `--duration`(2026-09-30)

- [x] PR #501 merge `ea29785` + 两台机部署 + 真金 smoke ✅ — 客户 zhixiangweilai 测试报告(galaxytoken.ai 国内版 seedance 2.5)称「duration 错误致计费混乱」。**扣费本身没错**(按上游 `usage` token 结算,金额与成片一致),错的是回显与时长解析:
    - **xinhankr(cn)上游查询响应只有 `status` / `data[].url` / `usage`,不带 duration / ratio / resolution**(生产 key 直查实锤)。`upstreamNum(j?.duration) ?? task.duration` 只对 service-inference 线(volc、cn 2.5 480p)有效,cn 720p/1080p 永远回显库里的提交参数 → `duration=-1` 回显 -1。
    - 提交时 ratio 没传却落库 `'16:9'` → 模型自选 9:16 的成片回显 16:9。现落 NULL,成片出来后按实测回填。
    - body 没传 duration 时硬填 5 并总注入上游 body,压掉了提示词内联 `--duration 25`(火山官方弱校验通道,官方生效)。
    - **新 `resolveRequestedDuration`(cn-adapter)**:body > 内联 `--duration N` / `--dur N` > 缺省 5;内联值不合法当没写。enterprise proxy / cn-proxy / 适配器核心三处共用 —— **估价、落库、转发必须同值**,改时长解析只改这一个函数。
    - **新 `src/lib/enterprise/video-probe.ts`**:Range 读成片头 256KB 取 mvhd 时长 + tkhd 宽高(火山 VOD moov 在文件头,实测 0.3–1.8s)。只在完成态且库里为「未定」(duration=-1 / ratio 空)时探测,测到即回填任务行,之后不再重复探测;失败时无输入视频的任务按 token 反推(仅回显不落库)。
    - 真金 smoke(throwaway 账号,测后已软删):`duration=-1` 未传 ratio → 回显 `duration:10` / `ratio:"9:16"` / `frames:241`,扣 ¥14.5195;未传 duration + `--duration 8` → 落库 8、回显 8,扣 ¥11.6276;body `duration:31` 仍 400。
    - **未改**:缺省时长仍 5(客户称官方 2.5 缺省 -1,改了=所有不传 duration 的客户账单变,待 operator 拍板);其余内联指令(`--resolution` / `--ratio` 等)未处理;v1 形查询响应不回显 duration;存量任务行的 `'16:9'` 分不清来源,不回补。**北京独立系统(vps3)未部署本修复。**

### /v1 请求体守门补「必填字段」(2026-09-30)

- [x] 分支 `fix/proxy-required-fields-400` — 客户对标 Azure 官方的 77 格契约测试(az-gpt 组 gpt-6-sol / gpt-6-luna)报「缺 `messages` 的非法请求回 HTTP 500」。生产日志定位:500 是 **new-api 本地 <1ms 吐的**(`relay error: field messages is required`),没打上游(见 gotcha #23)。`src/lib/proxy/body-guard.ts` 新增 `validateRequired(obj, surface)`,三条面在类型校验通过后各调一次,只拒 new-api 必然 500 的输入:chat / messages 的 `messages` 缺失 / null / 空数组(chat 带 `prefix`/`suffix` 的 FIM 豁免)、responses 的 `input` 键缺失(`input:null` 不拦)、max_tokens 类字段 > 1073741823。OpenAI 面用官方文案 + code(`missing_required_parameter` / `empty_array` / `integer_above_max_value`),`/messages` 用 Anthropic 形。fail-open。`/v1beta` 的 `contents is required` 同类 500 本次未拦。

### Seedream 5.0 Pro 生图线(2026-09-06)

- [x] `seedream-5-0-pro` 适配器 ✅(2026-09-06,PR #442 merge `89281f8` + #443 `fe52023`;**2026-09-07 已部署**:server2 `deploy-image-adapter.sh` api-1..6 + server1 官网 `/docs`;new-api **ch214** `seedream 5 pro (service-inference · seedream-adapter)` + ModelRatio/CompletionRatio=1;公网真 key 冒烟 1K 扣 84,151 / 拆层 4 图扣 168,301 / 坏尺寸 400 全过)— 上游 service-inference.ai `dola-seedream-5-0-pro-260628-ep`,走 image-adapter / minimax 同款「portal 适配器 + new-api 渠道」:`src/lib/seedream/adapter.ts` + `/seedream-adapter/v1/images/generations`。**渠道必须开 `pass_through_body_enabled`**(否则 new-api 按自家 ImageRequest 重组 body,`layer_decomposition` / `image` 等字段到不了适配器;echo 探测证实开了原始 JSON 逐字节到达、响应扩展字段 z_index / bounding_box 原样穿回)。适配器:模型名映射、输入图四字段归一(URL / base64 都直传上游)、恒要 b64_json(上游 url 是火山 TOS 24h 链接)、n 本层扇出(上游忽略 n)、**合成 usage = 售价 quota**(ModelRatio=CompletionRatio=1 ⇒ quota = input_tokens + output_tokens 逐 quota 精确)。售价 = 官方 USD × 0.55 × 6.8:普通 ≤2.36MP ¥0.1683 / >2.36MP ¥0.3366 每张,图层拆分 ¥0.0842 / ¥0.1683 每张输出,参考图第 2 张起 ¥0.0112(阈值取上游计费元数据 le_236w,不用官方页的 2.61M)。代理层(`/v1` route)钩子:缺省 `response_format=url` → b64 存图床(客户 OSS / R2)换永久 url;图层拆分空 prompt 占位空格(new-api 要求非空);multipart `images.edit` → 转 JSON 打 generations;上游无渠道按容量 503。上游实测:size 面积 ≤4,624,220 px(3K/4K 拒)、透明背景需恰好 1 张 PNG 输入、prompt 可空拆层。配置脚本 `scripts/setup-seedream-5-pro.mjs`(ModelRatio/CompletionRatio=1 + 建渠道 pass_through/auto_ban=0;**缺省不碰 `group_ratio_setting`** —— 部署前核查 prod 三键已分叉:GroupRatio 15 键 / flat 18 / nested 17,9 个在用组三键全无、靠内存态放行,default/pool-gpt/pool-claude 两键值不同;PUT flat 会让未镜像组 403「已被弃用」,合并值是定价决策,留 operator 拍板后用 `--sync-group-setting`);组 `seedream 5 pro` / 档位行已存在。**部署走 server2 `deploy-image-adapter.sh`(api-1..6),不是 CLAUDE.md 那条 portal 命令。** 旧 ch166(artsapi 直连、未定价)建议禁用。`/docs#seedream-image` 章节 + 23 适配器单测 + 6 代理单测。

### 2026-10-20 — 滚动部署排空 + monkeycoding 审核拒终态化

- [x] 部署 502 风暴修复 ✅(PR #552 merge `c7112a6` + 当日两台机 Caddy/脚本补齐,server2 + server3 各 10 副本已滚完)— 近 10 分钟 image2 分析:3,649 最终失败里 3,008 条是 #550 滚动部署切断在途生图(`502 bad response status code`,部署窗口外为 0)。根因:Next standalone 收 SIGTERM 本会 `server.close()` 等在途做完,但 compose 默认 10s 后 SIGKILL;且 Node 只关【空闲】长连接,Caddy 池里活跃 keep-alive 连接响应完仍会被复用送新请求进来,排空收不住。修法三件:① compose `x-portal-api-common` 加 `stop_grace_period: 630s`;② `src/lib/server/drain.ts`(instrumentation Part 3)SIGTERM 后每个响应头带 `Connection: close`;③ server2 `deploy-image-adapter.sh` + server3 `deploy-api-node.sh`(**不在 repo,scp 安装**)在 `--force-recreate` 前先 `docker stop -t $DRAIN_TIMEOUT`(旧容器 StopTimeout 建时写死 10s,必须显式覆盖),日志打「排空 Ns」;④ 三台 Caddy 副本池加主动探测 `health_uri /favicon.ico` 1s。**实测**:新代码副本排空 117–435s 后自己退出,部署全程 80 分钟 new-api 502 仅 126 条(全部是尚跑旧代码、撞 630s 上限被 kill 的 4 台),此前每次 3,000–6,000 条;成功数 850→1,500/min 不掉。**代价**:当天调 Caddy 健康检查踩了两个坑造成 02:38–02:40 两分钟全池标坏(5,887 条 `no upstreams available`),见 gotcha #22。
- [x] monkeycoding 审核拒归类修复 ✅ — ChatGPT 网页池审核拒是 **HTTP 400** `Content policy violation: … rejected by the moderation system`,两个适配器的 `UPSTREAM_SAFETY_RE` 全漏 → 当瞬时错 failover → 客户拿 503「temporarily unable」并重试放大(部署后 10 分钟内占 503 真因 83%;近 1h 6,476 次 failover 仅 9.8% 挽回,其中 7.7% 还是同渠道重试)。正则补 `content policy violation|moderation system`,2.0 / 2.5 各加 1 测试。代价:那 ~10% 靠重试挽回的请求现在直接 400。**上线后**:503 尝试从 ~170–300/min 降到 ~40–90/min,400 从 ~5/min 升到 ~80/min(审核拒现在如实回 400)。

### i18n(站点中英切换 — 2026-10-27)

- [x] 中英切换上线(分支 `feat/i18n-zh-en`)— **一套 URL、cookie `portal_locale`(zh 默认 / en)**,`<LocaleSwitcher />`(中文 / EN)挂在页脚 + 控制台 header + 登录/注册/落地/定价页头;首访无 cookie 时按 `Accept-Language` 首选 tag(`zh*`→zh,其它→en;爬虫不带该头 → 仍是中文,SEO 不变)。机制与约定见 `src/lib/i18n/README.md`:文案按页面区域放 `src/lib/i18n/messages/<area>.ts`(`defineMessages(zh, en)`,en 结构由 tsc 对齐),server 页面顶层 `getLocale()`/`pickMessages` 往下传 props、client 岛 `useMessages()`;`<html lang>` 跟随;vendored `/models` 广场 i18next 跟随站点语言。**覆盖**:公共 chrome / 落地 / 定价 / 登录注册找回验证 / 充值 / 控制台(概览·日志·Keys·存储)/ 工具箱·生图·对话 / 分销 / 404·500。**未翻**:`/docs` 正文(5100 行,英文态顶部提示条,另起 PR)、法律页 markdown(中文为准,英文态提示条)、admin / enterprise 后台。新增任何用户可见文案都必须走 messages 模块,review 时把「有没有硬编码中文」当 checklist。

---

### Midjourney(frimodel MJ 原生接口 — 2026-11-04)

- [x] v1 — `ai.silkroadai.io/mj/*` 原生异步接口 ✅(2026-11-04)— 链路 = portal 对客层 `src/app/mj/[...path]` → new-api 内置 MJ 中继(计费 / 任务归属 / 按钮 / 失败退款)→ type=5 渠道 → portal 适配器 `src/app/mj-adapter/mj/[...path]` → `api.frimodel.com`。rc.44 `MidjourneyDto` 没有 `imageUrls` 且查询读自家库,所以适配器在 new-api 轮询入口 `/mj/task/list-by-condition` 把成品转存 R2(`mj/{id}/{grid,0..3}.{ext}`)、单图塞 `videoUrls` 入库,对客层再还原成 `imageUrls`;转存完成前压 IN_PROGRESS 99%,持续失败 3 分钟回落上游直链。Caddy `@portalv1` 加 `/mj/*`(server2 + server3,不在 repo),middleware matcher 排除 `mj/` `mj-adapter/`。计费 = ModelPrice × GR,组 `midjourney` GR=1:¥0.45 / Upscale ¥0.225 / Modal ¥0.03;new-api 对 Inpaint、CustomZoom 动作不扣费,Inpaint 实收只有 Modal ¥0.03。`MjForwardUrlEnabled=false`(否则 imageUrl 被改写成 `/mj/image/{id}`)。

## 关键架构决策(决策已定,不要重新讨论)

1. **不 fork LiteLLM** — 套层架构(已分析 fork 维护成本太高)
2. **每客户一 user + 一 key**(模式 X)— 后续可加多 key
3. **portal 维护 User 表 + LiteLLM 维护 user(双向 ID 映射)** — portal 是单一事实源(SSO 这边),LiteLLM 只是计费引擎
4. **充值流 = `max_budget = SUM(recharges)`** — 每次充值后 PUT 累计总值(不是 increment)
5. **使用 PostgreSQL UUID 作为主键** — 不用自增 int
6. **Decimal(12,4) 存余额** — 4 位小数精度,不要用 float

---

## 核心 API 调用(new-api Admin API)

| 操作                         | 函数                       | new-api 端点                                                                        |
| ---------------------------- | -------------------------- | ----------------------------------------------------------------------------------- |
| 注册时建 new-api user(admin) | `createUser`               | `POST /api/user/`                                                                   |
| 反查 user / 拿登录 cookie    | `loginAsUser`(内部)        | `POST /api/user/login`                                                              |
| 拿客户 act-as 凭据(≤rc.40)   | `issueCustomerAccessToken` | `GET /api/user/token` ⚠️ **是 rotate 不是 read**(rc.41 已删)                        |
| 拿客户 act-as 凭据(rc.41+)   | `issueCustomerAccessToken` | `POST /api/verify` → `POST /api/user/access_tokens`(具名 PAT `nap_…`,见 gotcha #24) |
| 给 user 创建 token           | `createTokenForCustomer`   | `POST /api/token/` (act-as customer)                                                |
| 拿 token 真实 key            | `getTokenKey`              | `POST /api/token/{id}/key` (返回 `{key:"sk-..."}`)                                  |
| 列出客户的 tokens            | `listTokensForCustomer`    | `GET /api/token/?p=&page_size=` (act-as)                                            |
| 充值入账                     | `addQuota` / `applyTopup`  | `POST /api/user/manage` `action=add_quota`                                          |
| 查用户余额(quota)            | `getUser`                  | `GET /api/user/{id}`                                                                |
| 查用量日志                   | `queryLogs`                | `GET /api/log/` (filter by **username** 不是 user_id)                               |
| 列出可用模型                 | `listAvailableModels`      | `GET /api/channel/models_enabled`                                                   |
| 高层封装:开通新客户          | `provisionNewCustomer`     | 6 步内部串联(W2 D6 验证)                                                            |

封装在 `src/lib/newapi/client.ts`。看那里就是 source of truth。

**双 header 认证**(每个请求都要):

- `Authorization: <access_token>`(不带 `Bearer` 前缀,**新代码不要再用 admin token 调 per-user endpoint**)
- `New-Api-User: <int_user_id>`(必填,缺了一律 401)

`provisionNewCustomer` 的 6 步流程见 `src/lib/newapi/client.ts` 头部注释 + gotcha #10。

---

## 必知技术 gotcha(开发时遇到 90% 是这几个)

### 1. `/key/update` 是替换不是增加

**错**:充值时把 `+=amount` 当成增量发给 LiteLLM。
**对**:Portal 维护 `recharge_logs`,先算 `newMax = SUM(amount)`,然后 PUT 这个总值。

### 2. LiteLLM 缓存 60 秒

充值后 max_budget 不会立刻生效。`updateKeyBudget` 内部已经调了 `getKeyInfo` 强制刷新。如果你写新代码绕过这个封装,记得自己也加。

### 3. 流式请求会小额超支

spend 是 post-flight 记录的,流式请求结束时一次性写入。可能出现 `spend > max_budget` 几个 cents。**UI 显示余额必须 `Math.max(0, max_budget - spend)`**,不要显示负数。

### 4. 退款让 max_budget < spend

退款 → max_budget 减少 → 可能瞬间 max < spend → key 被锁。
**政策**:退款时同时调 `resetKeySpend`,然后把 max_budget 重算。

### 5. 时区全部 UTC

LiteLLM 所有时间字段都是 UTC。客户端展示时再转用户时区,不要把本地时间直接传给 `getSpendLogs`。

### 6. 别用 `user.max_budget`

LiteLLM 同时支持 user-level 和 key-level 预算。我们只用 key-level(更灵活,客户后续可能多 key)。**`user.max_budget` 永远 null**。

> ⚠️ 上面 #1-#6 是 W1 LiteLLM 时代的遗留(已停用,W2 D3 切到 new-api)。
> 现在 portal 调 new-api,看下面 #9-#13(B3 W2 D6 实测踩到的坑)。

### 9. new-api `display_name` 20 字符上限(不是 50)

**症状**:`POST /api/user/` 返回 `422 Field validation for 'DisplayName' failed on the 'max' tag`。
**真实行为**:`display_name` max **20**(bootstrap 文档说 max 50,错的);`email` 字段才是 max 50。
**解决**:`display_name` 用 username(`c-{8字符}` 必然 ≤20),邮箱仍走 `email` 字段。
**修复 commit**:`ad401af` (W2 D6) — `_bootstrap/src/lib/newapi/client.ts` 文档不准。

### 10. `PUT /api/user/` 不能给客户改 `access_token`

**症状**:PUT 返回 `{success:true}` 看似成功,但立刻 `GET /api/user/{id}` 拿回 `access_token: null`。任何用这个 access_token 的后续操作 → 401 Unauthorized。
**真实行为**:`PUT /api/user/` **静默丢弃** `access_token` 字段,doc 没说。其他字段(group/role/quota)是真改的,所以错觉很强。
**解决**:不能 admin 改,要让客户自己 rotate:

1. `POST /api/user/login` 用 portal 持有的 username+password → 拿 session cookie + user.id
2. `GET /api/user/token` 带 cookie + `New-Api-User: <user.id>` → 返回新生成的 access_token
3. portal 把这个 access_token 存 DB,以后 act-as 该客户用
   **修复 commit**:`ad401af` (W2 D6) — 见 `provisionNewCustomer` 重写后的 6 步流程。

### 11. `POST /api/token/{id}/key` 返回 `{key: "sk-..."}` 不是裸字符串

**症状**:把返回值当 string 存进 `newapi_token_value String @unique` → Prisma 写入抛 type error,或者存进去后所有后续 `.slice` 调用炸。
**真实行为**:envelope 里 `data: { key: "sk-..." }`,需要 `.key` 解包。
**解决**:`getTokenKey` 在 client 层 unwrap,返回内层字符串。
**修复 commit**:`ad401af` (W2 D6) — `client.ts:getTokenKey` 改 `Promise<{key:string}>` 后 `return result.key`。

### 12. `unlimited_quota=false + remain_quota=0` 的 token 直接拒绝调用

**症状**:刚创建的 token 调 `/v1/chat/completions` → `Invalid token`(误导,看起来像 auth 错)。
**真实行为**:new-api 把 `remain_quota=0` 视为"已耗尽",**在 token 验证阶段就拒**,根本没到上游模型。
**解决**:portal 创建的 token 永远设 `unlimited_quota: true`。预算关由 `user.quota` 单点控制(W4 充值流入账走 `add_quota` 加给 user)。Token 不再做第二道独立预算门。
**架构影响**:**充值 = `add_quota` 给 user,token 不动**。这条要在 W4 充值改造时记牢。
**修复 commit**:`ad401af` (W2 D6) — `provisionNewCustomer` 默认 `unlimited_quota: true`。

### 13. ⚠️⚠️⚠️ `GET /api/user/token` 是 **rotate** 不是 read

**最危险的一条**。这个端点不是"拿当前 token",是"重新生成并使旧的失效"。
**症状**:你以为是无副作用的 GET,顺手调一下 → portal 用的 admin token 立即失效 → 整套 portal 调不通 new-api → 全线 502。
**真实行为**:每次 GET 都 rotate,旧值作废。doc 没明说。
**解决**:

- 永远不调 `GET /api/user/token`,除非你**主动**想 rotate。
- portal `.env` 里的 `NEWAPI_ADMIN_TOKEN` **完全人工管理**:在 1Password,不要从 API 拿。
- 客户的 access_token 我们也只在 `provisionNewCustomer` 里 rotate **一次**(注册时),之后存 DB,后续 act-as 都用 DB 里的值,不再调这个端点。
  **W3 runbook 必读**:任何运维操作前先确认是否会触发 rotate。如果 admin token 真的丢了,流程是"在 admin.silkroadai.io UI 重新生成 → 写回 .env → 重启 dev/prod"(不要从 API 试图重新拿)。
  **修复 commit**:`ad401af` (W2 D6) — 在 `_bootstrap/src/lib/newapi/client.ts` 的注释里也标了。

### 14. 一个上游多种 API 格式 → 必须配多个渠道

**症状**:同一上游(比如 sub2api)既能调 Claude 又能调 GPT,只配一个 Anthropic Claude 渠道时,GPT 调用 → `404 server_error`(模型不存在/上游路径不对)。
**真实行为**:new-api 的"渠道类型"决定它对该上游用哪种请求格式:

- `Anthropic Claude` type → `POST /v1/messages`(Claude 原生格式)
- `OpenAI` type → `POST /v1/chat/completions`(OpenAI 兼容格式)
  一个渠道只能一种类型,所以同上游有多种格式的 endpoint 时必须建多个渠道。
  **解决**:同 base URL + 同 key 配两个渠道,types 不同,每个渠道的 model list 各列对应模型。
  **实例**(W3 D1 落地):
- `sub2api`(Anthropic Claude type)— `claude-opus-4-7` / `claude-sonnet-4-6` / etc
- `sub2api-openai`(OpenAI type)— `gpt-5.4` / `gpt-5.4-pro` / `codex` / `gpt-image-2`
- `SiliconFlow`(OpenAI type)— 余下的开源模型(deepseek/qwen/glm/kimi/...)
  **修复 commit**:运维操作,无 portal commit;在 admin.silkroadai.io UI 配置。

### 15. 渠道 model_mapping 短名在渠道编辑/扩容后可能失效

**症状**:从 ai.silkroadai.io 调用 `deepseek-v4-flash`(W1 时代用过的短名)→ `503 no available channel for model X under group default`。canonical 名 `deepseek-ai/DeepSeek-V4-Flash` 同样的 sk-xxx 通。
**真实行为**:new-api 渠道的 `model_mapping` 字段是个 JSON,把客户传来的 model name 在路由前 transform 成 canonical。这个字段在 channel 编辑、PUT 不带它时,**可能被静默清掉**;也可能在 SiliconFlow 上游模型清单大幅扩容(W3 D1 后 117 → 291)时被覆盖。
**影响**:任何 W1 时代公开过的短名,客户/前端/SDK/文档示例还在用 → 静默 503,看不到投诉但流量在掉。
**解决**:

- 任何渠道改动后,跑全 W1 短名清单(`deepseek-v4-flash` 等)的回归 e2e
- `model_mapping` 字段在 admin UI 编辑 channel 时必须确认还在
- 长期:portal 后台测试覆盖加入「短名清单回归」step
  **首次发现**:W3 D2 Batch B(2026-05-03),`docs/W3-D2-VERIFICATION.md` F1。
  **修复**:W3 D2.5 Batch D(2026-05-03)用 `scripts/rebuild-channel-model-mapping.ts` 重建 SiliconFlow 渠道 model_mapping。该脚本可复用 — 任何渠道编辑或上游扩容后跑一次 `pnpm tsx scripts/rebuild-channel-model-mapping.ts <channel_id> --apply` 即可。
  **额外发现(W3 D2.5 实测,gotcha #15 的延伸)**:`model_mapping` 仅做"上游 forward 时的名字翻译",**不影响路由匹配**。要让 portal 客户能用短名调用,**短名必须同时出现在 `channel.models` 字段里**(路由器按字面查找),否则 503 `no available channel`。脚本已经把短名 append 到 `models`。
  **Tier 优先级**(SiliconFlow 多变体的同短名冲突):`Pro/X` > `vendor/X` > `LoRA/X`。Pro 默认胜出(客户充的是真金白银,free tier 限速会变成 cryptic 错误)。

### 16. 改密 / token version 机制 — verifySession 每次多 1 DB read

**现状**:为支持"改密即时踢登所有设备",jwt payload 带 `tv` 字段(= `User.session_token_version` 当时快照),`getCurrentUser` 内每次多查一次 User 表读 `session_token_version` 比对,不等返回 `null`。`signSession(userId)` 也内部读一次 User 表把当前 tv 写进 payload。
**触发 tv++ 的事件**:reset-password endpoint(W3 D4)、未来主动 logout-all-devices endpoint。
**影响**:Auth 热路径每请求 +1 DB read(getCurrentUser 本来就要查 user,等于 select 多一字段,几乎零额外成本;signSession 是写路径不在热路径)。目前无 cache。
**缓解(W4-W5)**:redis 缓存 `User.session_token_version`,失效策略 = bcrypt rehash(reset password)/ 主动 logout 时主动 bust。
**首次发现**:W3 D4 引入(本特性),`docs/W3-D4-FORGOT-PASSWORD-VERIFICATION.md` F4。

### 17. OAuth `state` / `pkce` cookie 必须在 callback 出口清掉(成功 + 失败两条路都清)

**现状**:`/api/auth/oauth/google/start` 写两个短命 httpOnly cookie:`oauth_google_state`(CSRF 校验)+ `oauth_google_pkce`(PKCE code_verifier),maxAge=600s。`/api/auth/oauth/google/callback` 在 **每条**返回路径(success / state mismatch / google_denied / id_token 错误 / provision 失败)都通过 `buildResponse() → clearOAuthCookies()` 把两个 cookie 设回 maxAge=0。
**为什么重要**:这两个值是单次使用的安全凭据。如果失败路径忘清,攻击者诱导受害者再次访问 callback URL 时还能拿到旧 verifier,放大 CSRF / replay 窗口。
**正确写法**:任何新 OAuth provider 的 callback 都走"集中出口函数"模式 — 成功失败都 return 同一个 helper 构造的 response,helper 内 unconditionally 清 cookie。**不要**只在 happy path 末尾清。
**首次发现**:W3 D6 引入(本特性),`docs/W3-D6-GOOGLE-OAUTH-VERIFICATION.md` F3。

### 20. server-side `toLocaleString` 必须显式 `timeZone: 'Asia/Shanghai'`

**问题**:`new Date(ts).toLocaleString('zh-CN')` 没指定 timeZone 时,**locale 决定格式语言('zh-CN' 即 yyyy/M/d HH:mm:ss),timeZone 完全独立 — 默认跟随 server 的 `process.env.TZ`**。Docker 容器(includes our portal in `/opt/silkroadai-portal/docker-compose.prod.yml`)默认 `TZ=UTC`,所以 server component(SSR)渲染出的 `2026/5/23 15:52` 其实是 UTC 时间,在北京客户那里实际是 23:52。客户看到 15:52 以为是下午,但 ta 北京时间 15:52 没用过 API,引起投诉。

**正确写法**:`new Date(ts).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })`。把 timeZone 显式写出来,不依赖 server `TZ` 环境变量。`toLocaleDateString` 同理。

**为什么不能改 server TZ env**:

1. 不能保证所有部署环境一致(dev / CI / prod)
2. 副作用太大 — server TZ 会影响 cron 调度、JWT timestamps、DB query 时间窗等所有依赖 `new Date()` 的逻辑;改它要全链路重测
3. **代码层 explicit timeZone 才是 deterministic 写法**

**Client component 是否需要?** 严格不需要(`toLocaleString` 在浏览器端跑,自动用 browser TZ,客户在北京 = Asia/Shanghai = 正确)。但**加上 `{ timeZone: 'Asia/Shanghai' }` 仍然推荐**,因为:(a) 全站统一 = 客户在海外访问也看北京时间 = 跟 operator/支持文档一致;(b) 任何被改写成 SSR 的 client component 自动免疫这个 bug。

**首次发现**:2026-05-23 客户报告 /usage 时间对不上(task #22)。一次性扫全仓修了 9 处:`usage/page.tsx` `balance/page.tsx` `keys/keys-list.tsx` `ImageModal.tsx` (×2) + reseller 3 处 + `UserSubscriptions.tsx` + `admin/subscriptions/page.tsx`。**新增任何时间显示都必须带 `{ timeZone: 'Asia/Shanghai' }`,review 时把这条当硬性 checklist**。

### 21. proxy 翻译/改写 body 时必须同步改 Content-Type(别让 `forwardHeaders` 把原 multipart CT 带给 JSON body)

**症状**:`/v1/images/edits` 用 **multipart/form-data** + 正确 Gemini 模型 → new-api 返 `500 {"message":"multipart: NextPart: bufio: buffer full"}`(数据形态不同也可能是 `NextPart: EOF`,同一 bug 两副面孔)。`x-new-api-version` / `x-oneapi-request-id` 响应头证明错误来自 new-api 不是 portal。

**根因**:`src/app/v1/[...path]/route.ts` 的翻译分支(`handleImagesDalle` / `handleGeminiImage`)命中 Gemini 模型时把 body 换成 `JSON.stringify(generateContent payload)`,但 fetch 用 `headers: forwardHeaders(req)`。`forwardHeaders` **只剥** host/content-length/connection/keep-alive/transfer-encoding,**不剥 `Content-Type`** → 原 multipart 请求的 `Content-Type: multipart/form-data; boundary=----xxx` 被原样带给 JSON body。new-api 信这个头,把 JSON 当 multipart 解析、找不到 boundary 一路读爆缓冲。

**解决**:翻译/改写 body 后 **Content-Type 必须跟 body 的真实形态一致**。本仓用 `jsonForwardHeaders(req)`(= `forwardHeaders` + `h.set('content-type','application/json')`)给两处 generateContent fetch。`Headers.set` 是覆盖(不是追加),原 multipart CT 连 boundary 一起被替掉。

**对比正确的几条**:`forwardToNewApi`(JSON 透传,原请求本就是 JSON,CT 匹配)、`forwardMultipart`(非 Gemini multipart 透传,**显式 `headers.delete('content-type')`** 让 fetch 按重建的 FormData 重生 boundary)—— 这两条本来就对,所以 bug 只在「body 被换成 JSON 但 CT 没改」的翻译分支。

**通用规则**:任何 proxy 层「读入一种 body 形态、转发另一种 body 形态」的地方(JSON↔multipart↔stream),都要把 `Content-Type`(+ 必要时 `Content-Length`)按出口 body 重设,不能无脑透传入口的头。

**首次发现**:2026-06-08 客户 multipart 改图 500(W9 D4 images hotfix-2,`hotfix-multipart-content-type-brief.md`)。修复 commit:见 `fix/proxy-multipart-translate-content-type`。

### 22. 滚动重启副本 = 掐断在途生图;排空要四件齐备(grace / Connection: close / iptables 拒新连接 / Caddy 被动健康)

**症状**:每次 `deploy-image-adapter.sh` 十副本逐台 `--force-recreate`,new-api 3 分钟内记 3,000+ 条 `502 bad response status code`(全渠道同时出现、部署窗口外为 0),客户最终失败率瞬间 37%。

**根因四层(2026-10-20 两次部署实测,每层都单独足以造成 502 风暴)**:

1. compose 默认 `stop_grace_period` 10s → SIGKILL,生图 20–600s 的在途请求全死。Next standalone 其实已注册 SIGTERM → `server.close()` 等在途做完再 exit,只是等不到。
2. 就算 grace 够长,Node `server.close()` 只关【空闲】keep-alive 连接;Caddy 池里正在服务的连接响应完会被 Go transport 立刻复用送下一条请求进来(Node 22/25 实测响应头仍 `keep-alive`)→ 排空永远收不住。
3. **容器里监听关了,宿主 docker-proxy 仍在 127.0.0.1:301x 收连接**,请求发出后才被 RST → Caddy 记 `read: connection reset by peer` / `broken pipe`,**不是拨号错 → 不重试** → 第一次部署排空 10 分钟每分钟 1,000–2,700 条 502(比不排空还多)。容器启动到 Next 监听之间同样如此。
4. 容器彻底没了之后 Caddy 拨号 `connection refused` 虽会重试,但 **least_conn + 无被动健康检查 → 重试又选回活跃数 0 的死副本**,5s `lb_try_duration` 耗尽 → 502(实测每分钟 4,300 条)。`lb_try_duration` 在这套配置下形同虚设。

**修法(缺一件就还是风暴)**:

- compose `x-portal-api-common` `stop_grace_period: 630s`(对新建容器生效)+ 部署脚本 `docker stop -t $DRAIN_TIMEOUT`(旧容器 StopTimeout 建时写死,必须显式覆盖);
- `src/lib/server/drain.ts`(instrumentation Part 3)SIGTERM 后每个响应头加 `Connection: close`,Caddy 响应完即弃连;
- 部署脚本在 stop 前 `iptables -I INPUT 1 -p tcp --dport $port -m conntrack --ctstate NEW -j REJECT --reject-with tcp-reset`(SYN 直接 RST = 真拨号失败 → Caddy 换副本;已建立连接不受影响),**规则保留到新容器经容器 IP:3002 验活为止**(盖住启动窗口),trap EXIT 兜底删规则;
- 三台机 Caddy 所有含 301x 副本的池加**主动探测** `health_uri /favicon.ico` + `health_interval 1s` + `health_timeout 5s`(备份 `Caddyfile.bak-active-health-20261020-*`),拨号失败/连接重置 1s 内摘出。**不要用被动 `fail_duration`/`max_fails`**:Caddy 把客户端断连也计成上游失败,36 个并发断连曾把十副本一起标坏 → `503 no upstreams available`;**探测路径必须是真 200**:Caddy 主动探测默认只认 2xx,`/` 的 307 会被判坏 → 全池标坏两分钟(02:38–02:40 事故,成功数 1000→250/min)。
  部署脚本(server2 `deploy-image-adapter.sh` / server3 `deploy-api-node.sh`)**不在 repo**,scp 安装,本地留档在 session scratchpad;脚本每台打「排空 Ns」。**新增任何「副本型」服务都要同时带这四件。**

**首次发现**:2026-10-20 近 10 分钟 image2 报错分析 → PR #552 修了前两件,首次部署反而更糟(第 3/4 层),当日补齐后两件。此前 2026-09-27 #496 部署记录的「3,300 条 502 / 2.5 分钟是固定成本」是误判。

---

### 23. new-api 请求校验失败一律回 500(不是上游问题)

**症状**:缺 `messages` / 缺 `input` / max_tokens 超大的请求拿到 `500`,客户侧 5xx 重试逻辑被误触发。
**真实行为**:new-api(rc.22)`controller/relay.go` 对 `GetAndValidateRequest` 的任何报错都走 `types.NewError(err, ErrorCodeInvalidRequest)`,`NewError` 缺省状态码 500。请求在 new-api 本地 <1ms 返回,**不进 `logs` 表**(type=5 查不到),只能翻 docker log:`[ERR] … relay error: <msg>` + 同 request id 的 `[GIN] … | 500 | 几百µs`(GIN 时间是北京时间)。
**解决**:网关 `body-guard.ts` 的 `validateRequired` 提前回 400。new-api 每加一条校验(`relay/helper/valid_request.go`)都可能多一个 500 —— 客户报「非法请求回 500」先按上面的方法看是不是 new-api 本地吐的,是就补进守门。缺 `model` 不在此列(Distribute 中间件已回 400)。

### 24. new-api rc.41+ 把单个 `access_token` 换成了具名 PAT —— `GET /api/user/token` 没了,legacy token 升级后 30 天作废

**变化**(2026-10-14 对 rc.44 源码核实):`users.access_token`(32 字符,portal 存在 `User.newapi_access_token` 作 act-as 凭据)被最多 20 个具名、带 scope 的 personal access token(前缀 `nap_`)取代。`GET /api/user/token` 路由删除(打它只会被 NoRoute 301 到前端页);旧 token 在 new-api **第一次以 rc.41+ 启动时**写 `options.LegacyAccessTokenRetireAt = now + 30d`,到期后一律拒绝且**不能再生成**。`.env` 里的 `NEWAPI_ADMIN_TOKEN` 和全部客户的 `newapi_access_token` 都在倒计时内。

**发新 PAT 的唯一途径**:该用户自己的 dashboard 登录会话(`POST /api/user/login` 的 Bearer JWT;PAT 不能再生 PAT)+ 一次性安全校验:`POST /api/verify {method:'password', scope:'access_token.generate', password, context:{scopes, expires_at}}` → `proof_token` → 以头 `X-Security-Proof` 调 `POST /api/user/access_tokens {name, scopes, expires_at:0}`(0 = 永不过期)。context 必须恰好 `{scopes, expires_at}` 且与 create body 一致。客户 PAT 只给 `api_key:read/write/reveal`。

**portal 侧**:`issueCustomerAccessToken`(`src/lib/newapi/client.ts` section F)按 `NEWAPI_ACCESS_TOKEN_MODE`(auto = 读 `/api/status` version,rc ≥ 41 走 PAT)分流,同一份代码升级前后都能开户。`call()` 已改 `redirect:'manual'`,否则 NoRoute 301 会被 fetch 跟到前端页变成 200 HTML、静默返回 null。存量客户 portal 没存其 new-api 密码 → `scripts/migrate-newapi-legacy-access-tokens.ts`:root 登录 + admin 证明重置客户密码 → 以客户身份发 PAT → 写回。admin 侧用 `admin.user.update` 校验的只有改密码/改权限;`add_quota`、改分组、改备注不需要。

**admin token 本身**:升级后 30 天内在后台「安全与访问」给 root 建具名 PAT(scope 至少 user:read/write、log:read、option:read/write、api_key:\*、channel 相关)替换三处 `.env` 并滚动重启;legacy token 到期前不替换 = 充值入账、余额查询、/keys 全部 401。完整升级方案见 `docs/NEWAPI-RC44-UPGRADE-PLAN.md`。

---

## 不要做的事(避免误改)

- ❌ 不要改 `src/lib/easy-pay/`、`src/lib/wxpay/`、`src/lib/alipay/`、`src/lib/stripe/` — 支付层是从 Sub2ApiPay 继承的,稳定可靠,改了就要重测全部支付链路
- ❌ 不要改 `src/lib/order/{fee,status,timeout,code-gen,limits}.ts` — 订单工具函数,继承,不动
- ❌ 不要改 `src/app/api/easy-pay/notify/route.ts` 的 webhook 框架 — 只改它内部 `handlePaymentNotify` 调用的下游函数
- ❌ 不要把 `NEWAPI_ADMIN_TOKEN` 或 `PORTAL_JWT_SECRET` hardcode 进任何代码,只能在 .env 里
- ❌ 不要在测试里调真实的 new-api(除了 `src/lib/newapi/__tests__/client.smoke.test.ts`),用 mock
- ❌ 不要直接写 SQL,所有数据库操作走 Prisma
- ❌ 不要建议改 new-api 源码(AGPL)
- ❌ 不要从 API rotate `NEWAPI_ADMIN_TOKEN`(`GET /api/user/token` 是 rotate,会让 .env 当前值失效)— 见 gotcha #13
- ❌ 不要尝试 admin 直接给客户改 access_token(PUT 静默丢)— 见 gotcha #10

---

## 编码规范

- **TypeScript strict** — 不允许 `any`,用 `unknown` + zod 校验
- **错误处理** — 自定义 Error 类带 status code,别 throw 字符串
- **API route** — 入口先 zod parse,出口 NextResponse.json
- **数据库** — 所有 mutation 走 Prisma transaction(`$transaction`)
- **用户可见文案** — 不硬编码中文/英文,放 `src/lib/i18n/messages/<area>.ts`,server 顶层 `getLocale()` 传 props、client 岛 `useMessages()`;时间显示 `intlLocale(locale)` + `timeZone: 'Asia/Shanghai'`(见 `src/lib/i18n/README.md`)
- **commit message** — 用 conventional commits:
    - `feat(auth): add login endpoint`
    - `fix(litellm): handle key not found`
    - `chore: update deps`
- **分支** — 主分支 `main`,功能分支 `feat/xxx`

---

## 常用命令

```bash
# 开发
pnpm install
pnpm dev                  # localhost:3002

# 数据库
docker compose -f docker-compose.dev.yml up -d  # 启动本地 postgres
pnpm prisma migrate dev --name <change_desc>    # 新 migration
pnpm prisma studio                              # 开 GUI 查数据
pnpm prisma migrate reset                       # ⚠️ 危险:清库重建

# 测试
pnpm vitest                                     # watch 模式
pnpm vitest run                                 # 单次
pnpm vitest run src/lib/newapi                  # 跑某目录(B3 之后)
# 真实 new-api 烟雾测试需要 SSH 隧道:
ssh -fN -L 3000:localhost:3000 -o ServerAliveInterval=60 vps

# 渠道 model_mapping 重建(防 gotcha #15 回归)
pnpm tsx scripts/rebuild-channel-model-mapping.ts <channel_id>           # dry-run 看 diff
pnpm tsx scripts/rebuild-channel-model-mapping.ts <channel_id> --apply   # 实际 PUT
# 任何渠道编辑(admin UI 改 models / key / config)或上游扩容后必须跑一次,
# 否则 W1 时代客户用过的短名(deepseek-v4-flash 等)会静默 503

# 邮件 e2e debug 模式(W3 D4 forgot-password / W3 D5 邮箱验证用)
EMAIL_DEBUG_LOG=/tmp/mail-debug.log pnpm dev
# 然后 forgot-password 调用后,resetUrl(含裸 token)会 append 到 /tmp/mail-debug.log
# 让 e2e 脚本能拿到 token(DB 只存 sha256 hash,不可恢复)。prod 永远不要 set 这个 env

# Lint + 类型检查
pnpm tsc --noEmit
pnpm lint

# 部署到 VPS(上线后)
# ⚠️ CI 实际**不**自动部署 — `.github/workflows/ci.yml` 只跑 typecheck/lint/test;
#    `release.yml` 仅在 `v*` tag 触发 Docker 镜像 push 到 dockerhub。
#    main push 后必须手动 deploy(W7 D4 PR-R 实测确认 — 2026-05-09):
ssh vps "cd /opt/silkroadai-portal && git pull && docker compose -f docker-compose.prod.yml up -d --build portal"
# 注:实际 VPS 路径是 /opt/silkroadai-portal(不是 silkroad-portal),
#     实际 compose 文件是 docker-compose.prod.yml,服务名 portal。
```

---

## 环境变量速查(`.env`)

最少需要这些才能跑起来:

```bash
DATABASE_URL="postgresql://portal:devpass123@localhost:5433/silkroadai_portal_dev"

# new-api 后端(B3 主链路)— 本地通过 SSH 隧道:
#   ssh -fN -L 3000:localhost:3000 -o ServerAliveInterval=60 vps
NEWAPI_BASE_URL="http://localhost:3000"
NEWAPI_ADMIN_TOKEN="<在 admin.silkroadai.io 个人设置生成,1Password 存档>"
NEWAPI_ADMIN_USER_ID=1                            # root 通常是 1
NEWAPI_QUOTA_PER_USD=500000                       # 1 USD = 500k quota(new-api 默认)
USD_TO_CNY_RATE=7.2

PORTAL_JWT_SECRET="本地随便生成 64 字节 hex"
ADMIN_TOKEN="本地随便生成 32 字节 hex"

# W9 D3:客户自定义 OSS 凭证的 AES-256-GCM 加密 key(64 hex = 32 bytes)。
# ⚠️ 一旦投产且有客户保存过 OSS 配置就【不可更换】(换了已存 secret 全解不开)。
# 生成:openssl rand -hex 32 ;prod 已生成并存 1Password。
PORTAL_OSS_ENC_KEY="本地随便生成 64 hex(openssl rand -hex 32)"

NEXT_PUBLIC_APP_URL="http://localhost:3002"
APP_PORT=3002
```

完整列表见 `.env.example`。LiteLLM 时代的 `LITELLM_*` 变量保留作 fallback,W3 D1 关停后可删。

---

## 项目外部依赖说明

- **new-api**: 部署在 VPS 23.27.113.88:3000(admin.silkroadai.io),本地通过 SSH 隧道访问
- ~~**LiteLLM**~~ — Stopped at W3 D1 (2026-05-02), container deprecated, config archived
- **Sub2API**: 部署在 VPS,作为 new-api 的一个 Custom 渠道上游(portal 不直接调)
- **易支付**: 公开网关,需要 PID/KEY,callback 必须公网可达
- **QQ SMTP**: 邮件验证用(W3 启用)
- **service-inference.ai**(`model.service-inference.ai`,企业门户「火山」渠道视频上游,2026-09-22 起替代筷子): `/v2/video/generate` + `/v2/video/tasks/{id}`,四档 doubao-seedance 全落真火山方舟;平台级共享 key(`ENTERPRISE_VOLC_UPSTREAM_KEY`,仅企业实例需配)。素材库不接上游(无 list/delete 接口),volc 走平台库。零售海外满血线(ch41)也用它的 `/v1`。
- ~~**筷子 AI 开放平台**~~(2026-08-17 ~ 2026-09-22): 合作终止,视频/素材库适配器已删;真人活体认证代码保留但入口下架(`ENTERPRISE_REALPERSON_ENABLED` 缺省关)。

---

## 推荐的工作循环

```
1. 看 _bootstrap/docs/WEEK1-CHECKLIST.md 知道今天做什么
2. 起一个 feat/xxx 分支
3. Claude Code 写代码 → 写测试 → 跑测试
4. commit + push
5. 更新本文件「当前进度」区域
6. 下一个任务
```

---

## 遇到事情该问谁

- **战略决策、架构变更、跨服务排查、外部调研** → 用 Cowork(silkroadai-project-memory.md 那个对话)
- **项目内部具体编码、debug、重构、git 操作、跑命令** → 用 Claude Code(就是你)
- **客户跑过来问业务问题** → 用户自己处理(Globe_Ads 微信)

---

**版本**: 2.4
**最后更新**: 2026-10-21(seedance 参考音频门控对齐火山官方 #554)
