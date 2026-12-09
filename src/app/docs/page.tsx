/**
 * /docs — public quickstart for connecting various AI coding agents +
 * official OpenAI SDKs to ai.silkroadai.io (W7 D4 PR-G).
 *
 * Server-rendered, no client JS — copy buttons live in the /keys
 * inline panel where customers actually have a key in hand. Here on
 * /docs the goal is reference + linkability (anchor TOC, deep-link
 * to a specific agent section).
 *
 * Endpoint truth verified via curl probe before writing this page:
 *   - OpenAI compat:    https://ai.silkroadai.io/v1     (POST /v1/chat/completions → 401 unauth, confirmed live)
 *   - Anthropic compat: https://ai.silkroadai.io        (POST /v1/messages → 401 unauth, confirmed live)
 *
 * Per W7 D4 PR-G brief: where the official docs site for an agent did
 * not surface concrete UI navigation paths during pre-build research,
 * we link the docs and describe the universal fields rather than
 * invent menu names. Source URLs:
 *   Cursor          https://cursor.com/docs
 *   Cline           https://docs.cline.bot
 *   Continue        https://docs.continue.dev
 *   Claude Code     https://code.claude.com/docs/en/env-vars        (ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN ground-truthed)
 *   Python SDK      https://github.com/openai/openai-python         (base_url + api_key ground-truthed)
 *   Node SDK        https://github.com/openai/openai-node           (baseURL + apiKey ground-truthed)
 */
import Link from 'next/link';
import { BackButton } from '@/components/BackButton';
import { Logo } from '@/components/brand/Logo';
import { Card } from '@/components/ui/Card';
import { pickMessages } from '@/lib/i18n';
import { getLocale } from '@/lib/i18n/server';
import { commonMessages } from '@/lib/i18n/messages/common';

export async function generateMetadata() {
    const m = pickMessages(commonMessages, await getLocale());
    return { title: m.docs.pageTitle, description: m.docs.pageDescription };
}

interface AgentSection {
    id: string;
    label: string;
    /** Brief one-liner shown in the section heading area. */
    blurb: string;
}

const AGENTS: AgentSection[] = [
    {
        id: 'cursor',
        label: 'Cursor',
        blurb: 'Cursor 编辑器,自定义 OpenAI 兼容模型。',
    },
    { id: 'cline', label: 'Cline (VS Code)', blurb: 'Cline VS Code 扩展,OpenAI 兼容 provider。' },
    {
        id: 'continue',
        label: 'Continue (VS Code / JetBrains)',
        blurb: 'Continue 扩展,YAML / JSON 配置 OpenAI provider。',
    },
    {
        id: 'claude-code',
        label: 'Claude Code Desktop / CLI',
        blurb: 'Claude Code 第三方 API:ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN 环境变量。',
    },
    {
        id: 'codex-cli',
        label: 'OpenAI Codex(CLI / IDE / Desktop)',
        blurb: 'Codex 三客户端形态共享 ~/.codex/config.toml — wire_api = "chat" 走标准 OpenAI 兼容路径,可指定 gpt-5.4 等模型。',
    },
    { id: 'python-sdk', label: 'Python (openai SDK)', blurb: '官方 openai Python 包,实测可调通。' },
    { id: 'node-sdk', label: 'Node / TypeScript (openai SDK)', blurb: '官方 openai Node 包,实测可调通。' },
    {
        id: 'gemini',
        label: 'Google Gemini · 同一 base URL',
        blurb: 'Gemini 3.1 / Nano Banana / imagen-4 / veo-3.1 全部 OpenAI 兼容路径调用。',
    },
    {
        id: 'errors',
        label: '常见错误码',
        blurb: '通用错误码 + 图片 API 官方对齐契约(moderation_blocked / rate_limit_exceeded / Retry-After)。',
    },
    {
        id: 'api-endpoints',
        label: 'API 接入速查',
        blurb: 'Base URL + 认证 + 四种接口路径(OpenAI / Anthropic / OpenAI 图像 / Gemini 原生)一览。',
    },
    {
        id: 'api-text',
        label: '文本调用示例',
        blurb: 'Python / Node / curl 三语言示例 + Claude 系 max_tokens ≤ 4096 注意。',
    },
    {
        id: 'api-image',
        label: 'Gemini 生图 · 2K / 4K 高清',
        blurb: 'Gemini Nano Banana / 3.1 Flash / 3 Pro;3 种接口(OpenAI 兼容 / DALL·E images / 原生)+ 比例控制 + 自定义图床。',
    },
    {
        id: 'api-gpt-image',
        label: 'GPT image-2 / 2.5 生图',
        blurb: 'gpt-image-2 + 新增 gpt-image-2.5(flare / sunburst,5 档 quality)· OpenAI Images API · 文生图 + 图生图 · 官方稳定高并发 · 按官方 token 计费。',
    },
    {
        id: 'api-async-image',
        label: '异步生图 · 大图免超时',
        blurb: '大图/批量生成:图片接口加 ?async=true 秒回 task_id,轮询或 webhook 拿结果 —— 免长连接超时。文生图 / 图生图 / gpt-image / Gemini 通用。',
    },
    {
        id: 'api-billing',
        label: '计费 · 账户 · 网络',
        blurb: '余额 / 充值 / 用量明细入口 + 网络与流式调用建议。',
    },
    {
        id: 'seedance',
        label: 'Seedance 2.0 · 视频生成',
        blurb: 'Seedance 2.0 全能视频 — 文生 / 图生 / 多图@引用 / 首尾帧 / 参考视频 / 参考音频;720P·1080P,需「seedance逆向低价」档 key。',
    },
    {
        id: 'seedance-overseas',
        label: 'Seedance 海外满血 · 高质量视频',
        blurb: '即梦 Seedance 2.0 官方满血源 — 文生 / 图生 / 首尾帧 / 参考视频 / 参考音频;需「seedance海外满血」档 key。',
    },
    {
        id: 'seedance-cn',
        label: 'Seedance 国内企业级 · 火山方舟',
        blurb: '火山方舟 doubao-seedance 国内企业级端口 — 文生 / 图生 / 首尾帧 / 多图参考 / 参考视频 / 参考音频;720P·1080P·4K,按 token 计费,成片返火山官方直链,需「seedance 国内企业级端口」档 key。',
    },
    {
        id: 'api-models-catalog',
        label: '模型目录 · 程序化价格发现',
        blurb: 'GET /v1/models 返回你 key 可用的模型 + silkroadai 元数据(显示名 / 厂商 / 类型 / 按档次 ¥ 价格)— 比价、选型、工具链集成。',
    },
    {
        id: 'api-key-inspect',
        label: 'Key 自查 · 余额监控',
        blurb: 'GET /v1/key 拿 sk- 直接自查:别名 / 档次 / 账户余额(含 stale 标志)/ 近期用量 — 余额告警脚本必备,不用登后台。',
    },
    {
        id: 'api-usage',
        label: '用量与扣费查询 · 逐请求对账',
        blurb: '响应里拿 token usage + request_id,GET /v1/usage 查每次调用实际扣了多少 ¥ — 单条对账 / 按时间段批量拉,程序化账单核对。',
    },
    {
        id: 'api-batch',
        label: 'Batch API · 批量生图',
        blurb: 'OpenAI Batch API 兼容(/v1/files + /v1/batches):上传 JSONL → 创建批任务 → 轮询 → 下载结果文件;官方 SDK client.batches.* 直接可用,当前支持批量文生图 / 图生图。',
    },
    {
        id: 'seedream-image',
        label: 'Seedream 5.5 / 5.0 Pro / Flash 生图 · 图层拆分',
        blurb: '字节 Seedream 5.5 / 5.0 Pro / Flash — 文生 / 图生(≤10 参考图)/ 图层拆分(底图 + 透明 PNG 图层带坐标)/ 透明背景;OpenAI Images 兼容 + 火山方舟原生 /api/v3 路径,按张计费,Flash ¥0.0612/张、5.5 ¥0.102 起、Pro ¥0.15 起,需「seedream 5 pro」档 key。',
    },
    {
        id: 'midjourney',
        label: 'Midjourney 生图',
        blurb: 'Midjourney 原生异步接口 — Imagine / Blend / Describe + 放大 / 变体 / Remix / Zoom / Pan / Inpaint 按钮动作;四张单图直链,按次计费,¥0.45 起,需「Midjourney」档 key。',
    },
];

const OPENAI_BASE = 'https://ai.silkroadai.io/v1';
const ANTHROPIC_BASE = 'https://ai.silkroadai.io';
const SAMPLE_OPENAI_MODEL = 'gpt-5.4';
const SAMPLE_ANTHROPIC_MODEL = 'claude-sonnet-4-6';

export default async function DocsPage() {
    // Docs prose is Chinese-only for now (English edition = separate PR); the
    // chrome follows the site locale and English visitors get a notice bar.
    const locale = await getLocale();
    const m = pickMessages(commonMessages, locale);
    return (
        <main className="min-h-screen bg-paper">
            <header className="border-b border-brand-border bg-paper sticky top-0 z-30">
                <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4">
                    <Logo variant="primary-flat" size={28} />
                    <nav className="flex items-center gap-3 text-sm">
                        <Link href="/models" className="text-muted-ink hover:text-navy no-underline">
                            {m.nav.models}
                        </Link>
                        <Link href="/login" className="text-muted-ink hover:text-navy no-underline">
                            {m.nav.login}
                        </Link>
                        <Link
                            href="/dashboard"
                            className="px-3 py-1.5 border border-navy rounded-lg text-navy no-underline hover:bg-paper-muted"
                        >
                            {m.nav.console} →
                        </Link>
                    </nav>
                </div>
            </header>

            <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10">
                {locale === 'en' ? (
                    <p
                        role="note"
                        lang="en"
                        className="m-0 mb-6 rounded-lg border border-status-warning-border bg-status-warning-bg px-4 py-3 text-sm text-status-warning-text"
                    >
                        {m.docs.languageNotice}
                    </p>
                ) : null}
                <section className="mb-10">
                    {/* W7 D4 PR-R Item D — back-to-landing link, sits
                     *  above the h1 so customers who deep-linked into
                     *  /docs from a chat or a docs search have an
                     *  explicit way back. Small + muted per spec. */}
                    <BackButton className="inline-flex items-center gap-1 mb-3 text-xs text-muted-ink hover:text-brand-accent transition-colors duration-150 ease-brand no-underline w-fit cursor-pointer border-0 bg-transparent p-0">
                        <span aria-hidden="true">←</span>
                        <span>返回</span>
                    </BackButton>
                    <h1 className="m-0 mb-3 text-3xl font-semibold text-navy">集成文档</h1>
                    <p className="m-0 mb-2 text-base text-muted-ink leading-relaxed max-w-3xl">
                        Silk Road AI 完全 OpenAI 兼容(同时提供 Anthropic 兼容协议), 所有支持自定义 base URL 的客户端 /
                        SDK 一行替换即可接入。
                    </p>
                    <p className="m-0 text-sm text-muted-ink">
                        没有 key?先{' '}
                        <Link href="/portal/register" className="text-navy font-medium hover:text-brand-accent">
                            注册一个账户
                        </Link>{' '}
                        — 30 秒拿到能用的{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            sk-…
                        </code>
                        。
                    </p>
                </section>

                <Card className="p-5 mb-10">
                    <h2 className="m-0 mb-3 text-base font-semibold text-navy">通用配置</h2>
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 m-0 text-sm">
                        <div>
                            <dt className="text-xs text-muted-ink mb-1">OpenAI 兼容 Base URL</dt>
                            <dd className="m-0 font-mono text-sm text-navy break-all">{OPENAI_BASE}</dd>
                        </div>
                        <div>
                            <dt className="text-xs text-muted-ink mb-1">Anthropic 兼容 Base URL</dt>
                            <dd className="m-0 font-mono text-sm text-navy break-all">{ANTHROPIC_BASE}</dd>
                        </div>
                        <div>
                            <dt className="text-xs text-muted-ink mb-1">API Key</dt>
                            <dd className="m-0 text-sm text-ink">
                                portal{' '}
                                <Link href="/keys" className="text-navy font-medium hover:text-brand-accent">
                                    /keys
                                </Link>{' '}
                                创建,形如{' '}
                                <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                    sk-…
                                </code>
                                。每把 key 可单独设<strong className="text-navy">额度上限</strong>(这把 key
                                一共还能花多少,独立于账户余额,用完即拒绝,充值不会自动补)和
                                <strong className="text-navy">到期时间</strong>(到期即拒绝,可续期)。
                            </dd>
                        </div>
                        <div>
                            <dt className="text-xs text-muted-ink mb-1">模型清单</dt>
                            <dd className="m-0 text-sm text-ink">
                                完整清单 →{' '}
                                <Link href="/models" className="text-navy font-medium hover:text-brand-accent">
                                    /models
                                </Link>
                            </dd>
                        </div>
                    </dl>
                </Card>

                <nav aria-label="目录" className="mb-10">
                    <h2 className="m-0 mb-3 text-sm font-semibold uppercase tracking-wide text-muted-ink">目录</h2>
                    <ol className="grid grid-cols-1 sm:grid-cols-2 gap-2 list-none p-0 m-0">
                        {AGENTS.map((a, i) => (
                            <li key={a.id}>
                                <a
                                    href={`#${a.id}`}
                                    className="block px-3 py-2 bg-surface border border-brand-border rounded-lg no-underline text-sm text-ink hover:border-brand-accent hover:bg-paper-muted transition-colors duration-150 ease-brand"
                                >
                                    <span className="text-brand-accent font-semibold mr-2 tabular-nums">
                                        {String(i + 1).padStart(2, '0')}
                                    </span>
                                    <span className="font-medium text-navy">{a.label}</span>
                                    <span className="block mt-0.5 text-xs text-muted-ink">{a.blurb}</span>
                                </a>
                            </li>
                        ))}
                    </ol>
                </nav>

                {/* ─── Cursor ─── */}
                <AgentBlock
                    id="cursor"
                    number="01"
                    title="Cursor"
                    docsUrl="https://cursor.com/docs"
                    docsLabel="cursor.com/docs"
                >
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        Cursor 设置里有 OpenAI 自定义模型入口,填入 base URL + API Key + 模型名即可。 各版本 Cursor
                        设置面板路径偶有调整,以官方最新文档为准。
                    </p>
                    <ConfigList
                        items={[
                            ['Override OpenAI Base URL', OPENAI_BASE],
                            ['OpenAI API Key', 'sk-… (portal /keys)'],
                            ['Model name', SAMPLE_OPENAI_MODEL + ' / claude-sonnet-4-6 / 等'],
                        ]}
                    />
                    <p className="m-0 mt-3 text-xs text-minor-ink">
                        注:Cursor 的「自定义 OpenAI 模型」开关位置随版本变动,建议直接搜索 Cursor docs
                        中的「OpenAI」关键字定位最新指引。
                    </p>
                </AgentBlock>

                {/* ─── Cline ─── */}
                <AgentBlock
                    id="cline"
                    number="02"
                    title="Cline (VS Code)"
                    docsUrl="https://docs.cline.bot"
                    docsLabel="docs.cline.bot"
                >
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        Cline 在 VS Code 设置里支持 OpenAI Compatible provider,base URL + API Key + 手填模型 ID
                        即可。具体下拉选项名称以官方最新文档为准。
                    </p>
                    <ConfigList
                        items={[
                            ['API Provider', 'OpenAI Compatible(下拉选项)'],
                            ['Base URL', OPENAI_BASE],
                            ['API Key', 'sk-… (portal /keys)'],
                            ['Model ID', SAMPLE_OPENAI_MODEL],
                        ]}
                    />
                </AgentBlock>

                {/* ─── Continue ─── */}
                <AgentBlock
                    id="continue"
                    number="03"
                    title="Continue (VS Code / JetBrains)"
                    docsUrl="https://docs.continue.dev"
                    docsLabel="docs.continue.dev"
                >
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        Continue 通过{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            config.yaml
                        </code>{' '}
                        /{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            config.json
                        </code>{' '}
                        管理模型。OpenAI provider 加一条即可:
                    </p>
                    <CodeBlock language="yaml">
                        {`models:
  - name: Silk Road AI · gpt-5.4
    provider: openai
    apiBase: ${OPENAI_BASE}
    apiKey: sk-…   # portal /keys
    model: ${SAMPLE_OPENAI_MODEL}
    roles:
      - chat
      - edit`}
                    </CodeBlock>
                    <p className="m-0 mt-3 text-xs text-minor-ink">
                        字段名(provider / apiBase / apiKey / model)以 Continue 官方 schema 为准,
                        不同版本可能略有差异。模型名替换为 <code className="font-mono text-xs">claude-sonnet-4-6</code>{' '}
                        等亦可。
                    </p>
                </AgentBlock>

                {/* ─── Claude Code Desktop / CLI ─── */}
                <AgentBlock
                    id="claude-code"
                    number="04"
                    title="Claude Code Desktop / CLI"
                    docsUrl="https://code.claude.com/docs/en/env-vars"
                    docsLabel="code.claude.com/docs/en/env-vars"
                >
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        Claude Code 通过两个环境变量切到 Anthropic 兼容的第三方网关,启动前导出即可。
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            ANTHROPIC_AUTH_TOKEN
                        </code>{' '}
                        会以 Bearer 形式注入 Authorization 头。
                    </p>
                    <CodeBlock language="bash">
                        {`# macOS / Linux
export ANTHROPIC_BASE_URL="${ANTHROPIC_BASE}"
export ANTHROPIC_AUTH_TOKEN="sk-…"   # portal /keys
claude

# Windows PowerShell
$env:ANTHROPIC_BASE_URL = "${ANTHROPIC_BASE}"
$env:ANTHROPIC_AUTH_TOKEN = "sk-…"
claude`}
                    </CodeBlock>
                    <p className="m-0 mt-3 text-xs text-minor-ink">
                        Claude Code 检测到 ANTHROPIC_BASE_URL 指向非官方主机时,默认会停用 MCP tool
                        search;若需要可同时设置 <code className="font-mono text-xs">ENABLE_TOOL_SEARCH=true</code>。
                    </p>
                </AgentBlock>

                {/* ─── OpenAI Codex(CLI / IDE / Desktop)───
                 *  Codex 三客户端形态(CLI / IDE 插件 / 桌面 app)共享同一个
                 *  ~/.codex/config.toml 配置文件和同一个底层 agent
                 *  (https://developers.openai.com/codex/ide 明示)。客户配置
                 *  一次,所有客户端通用。关键约束:必须自定义一个
                 *  wire_api = "chat" 的 provider,旁路 Codex 内置 `openai`
                 *  provider 的默认 wire_api = "responses" 路径(与上游 sub2api
                 *  passthrough 的 instructions 字段约束冲突,gotcha #18)。
                 */}
                <AgentBlock
                    id="codex-cli"
                    number="05"
                    title="OpenAI Codex(CLI / IDE 插件 / 桌面 app)"
                    docsUrl="https://developers.openai.com/codex/config-advanced"
                    docsLabel="developers.openai.com/codex/config-advanced"
                >
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        Codex 有三个客户端形态 — 终端 CLI、IDE 插件(VS Code / Cursor / Windsurf / JetBrains)、桌面 app
                        ——{' '}
                        <strong className="text-navy">
                            共享同一个{' '}
                            <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                ~/.codex/config.toml
                            </code>{' '}
                            配置文件和同一个底层 agent
                        </strong>
                        。下面的步骤 1 配置文件只需写一次,3 个客户端共用。
                    </p>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        Codex 内置的{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            openai
                        </code>{' '}
                        provider 默认走 OpenAI Responses API(<code className="font-mono text-xs">/v1/responses</code>
                        ),多数兼容网关不支持。要让 Codex 调 Silk Road AI 的{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            {SAMPLE_OPENAI_MODEL}
                        </code>{' '}
                        等模型,自定义一个 <code className="font-mono text-xs">wire_api = &quot;chat&quot;</code> 的
                        provider,使 Codex 走标准 OpenAI 兼容的{' '}
                        <code className="font-mono text-xs">/v1/chat/completions</code> 路径即可。
                    </p>

                    <p className="m-0 mt-4 mb-2 text-sm text-ink font-medium">
                        步骤 1:编辑共享配置{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            ~/.codex/config.toml
                        </code>
                        (三客户端通用)
                    </p>
                    <CodeBlock language="yaml">
                        {`# Silk Road AI provider — wire_api = "chat" 走 /v1/chat/completions
model = "${SAMPLE_OPENAI_MODEL}"
model_provider = "silkroadai"

[model_providers.silkroadai]
name = "Silk Road AI"
base_url = "${OPENAI_BASE}"
env_key = "OPENAI_API_KEY"
wire_api = "chat"`}
                    </CodeBlock>
                    <p className="m-0 mt-2 text-xs text-minor-ink">
                        如果 <code className="font-mono text-xs">~/.codex/</code> 目录不存在,先{' '}
                        <code className="font-mono text-xs">mkdir -p ~/.codex</code> 再创建文件。Windows 用户路径为{' '}
                        <code className="font-mono text-xs">%USERPROFILE%\.codex\config.toml</code>。
                    </p>

                    <p className="m-0 mt-5 mb-2 text-sm text-ink font-medium">步骤 2:挑你用的客户端安装 + 登录</p>

                    <p className="m-0 mb-2 mt-3 text-sm text-ink font-medium">2.1 终端 CLI</p>
                    <CodeBlock language="bash">
                        {`# 安装(macOS / Linux / Windows,需 Node 20+)
npm install -g @openai/codex
# 或 Homebrew(macOS): brew install --cask codex

# 启动(macOS / Linux)
export OPENAI_API_KEY="sk-…"   # portal /keys
codex

# 启动(Windows PowerShell)
$env:OPENAI_API_KEY = "sk-…"
codex`}
                    </CodeBlock>

                    <p className="m-0 mb-2 mt-4 text-sm text-ink font-medium">
                        2.2 IDE 插件(VS Code / Cursor / Windsurf / JetBrains 全系)
                    </p>
                    <ol className="m-0 mb-2 text-sm text-ink leading-relaxed list-decimal pl-5 space-y-1">
                        <li>
                            <span className="text-ink">VS Code / Cursor / Windsurf:</span> marketplace 搜{' '}
                            <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                Codex – OpenAI&apos;s coding agent
                            </code>{' '}
                            (发布者 <code className="font-mono text-xs">openai.chatgpt</code>)。JetBrains 系(IntelliJ /
                            PyCharm / WebStorm / Rider):marketplace 搜 <code className="font-mono text-xs">Codex</code>
                            。
                        </li>
                        <li>
                            打开 Codex 侧边栏 →{' '}
                            <strong className="text-navy">不要点 &quot;Sign in with ChatGPT&quot;</strong>,改点{' '}
                            <strong className="text-navy">&quot;Use API Key&quot;</strong>。
                        </li>
                        <li>
                            粘贴 portal{' '}
                            <Link href="/keys" className="text-navy font-medium hover:text-brand-accent">
                                /keys
                            </Link>{' '}
                            的 <code className="font-mono text-xs">sk-…</code> → 确定。
                        </li>
                        <li>
                            重启 IDE / reload extension,Codex 侧边栏自动读{' '}
                            <code className="font-mono text-xs">~/.codex/config.toml</code> 里的{' '}
                            <code className="font-mono text-xs">silkroadai</code> provider 路由请求。
                        </li>
                    </ol>
                    <p className="m-0 mt-1 text-xs text-minor-ink">
                        VS Code 内也可走 Settings → Extensions → Codex → API Key 字段粘贴 sk-…,效果等同 2 + 3 步。
                    </p>

                    <p className="m-0 mb-2 mt-4 text-sm text-ink font-medium">2.3 桌面 app</p>
                    <CodeBlock language="bash">
                        {`# CLI 安装好后,内置桌面 app 子命令
codex app

# 首次打开会弹 sign-in 对话框,同 2.2 一样:
#   选 "Use API Key" → 粘贴 sk-… → 确定`}
                    </CodeBlock>

                    <p className="m-0 mt-5 text-xs text-minor-ink">
                        切换模型:把步骤 1 配置文件里的{' '}
                        <code className="font-mono text-xs">model = &quot;{SAMPLE_OPENAI_MODEL}&quot;</code> 改成任意
                        OpenAI 兼容模型(如 <code className="font-mono text-xs">gpt-5.5</code>、
                        <code className="font-mono text-xs">gpt-5.4-mini</code>
                        ),保存后无需重装客户端,下次启动生效。完整清单见{' '}
                        <Link href="/models" className="text-navy font-medium hover:text-brand-accent">
                            /models
                        </Link>
                        。
                    </p>
                    <p className="m-0 mt-2 text-xs text-minor-ink">
                        ⚠️ 三个客户端都不要使用 Codex 内置的 <code className="font-mono text-xs">openai</code>{' '}
                        provider(默认 <code className="font-mono text-xs">wire_api = &quot;responses&quot;</code>
                        ),会收到{' '}
                        <code className="font-mono text-xs">
                            403 forbidden_error · OpenAI codex passthrough requires a non-empty instructions field
                        </code>
                        。 必须按步骤 1 新建自定义 provider。
                    </p>
                    <p className="m-0 mt-2 text-xs text-minor-ink">
                        IDE 插件 + 桌面 app 的认证凭据缓存在{' '}
                        <code className="font-mono text-xs">~/.codex/auth.json</code>(明文),换 key 时记得{' '}
                        <code className="font-mono text-xs">rm ~/.codex/auth.json</code> 后重新登录。
                    </p>
                </AgentBlock>

                {/* ─── Python SDK ─── */}
                <AgentBlock
                    id="python-sdk"
                    number="06"
                    title="Python(openai SDK)"
                    docsUrl="https://github.com/openai/openai-python"
                    docsLabel="github.com/openai/openai-python"
                >
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        官方{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            openai
                        </code>{' '}
                        Python 包构造函数接受 <code className="font-mono text-xs">base_url</code> +{' '}
                        <code className="font-mono text-xs">api_key</code>(snake_case),改一行即可。
                    </p>
                    <CodeBlock language="python">
                        {`from openai import OpenAI

client = OpenAI(
    base_url="${OPENAI_BASE}",
    api_key="sk-…",   # portal /keys
)

resp = client.chat.completions.create(
    model="${SAMPLE_OPENAI_MODEL}",
    messages=[
        {"role": "user", "content": "你好,简短自我介绍一下。"},
    ],
)
print(resp.choices[0].message.content)`}
                    </CodeBlock>
                </AgentBlock>

                {/* ─── Node SDK ─── */}
                <AgentBlock
                    id="node-sdk"
                    number="07"
                    title="Node / TypeScript(openai SDK)"
                    docsUrl="https://github.com/openai/openai-node"
                    docsLabel="github.com/openai/openai-node"
                >
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        官方{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            openai
                        </code>{' '}
                        Node 包构造函数接受 <code className="font-mono text-xs">baseURL</code> +{' '}
                        <code className="font-mono text-xs">apiKey</code>(camelCase),改一行即可。
                    </p>
                    <CodeBlock language="typescript">
                        {`import OpenAI from 'openai';

const client = new OpenAI({
  baseURL: '${OPENAI_BASE}',
  apiKey: 'sk-…',   // portal /keys
});

const resp = await client.chat.completions.create({
  model: '${SAMPLE_OPENAI_MODEL}',
  messages: [
    { role: 'user', content: '你好,简短自我介绍一下。' },
  ],
});
console.log(resp.choices[0].message.content);`}
                    </CodeBlock>
                </AgentBlock>

                {/* PR-S — Gemini family note. Surfaces the new Gemini
                 *  3.1 / Nano Banana / imagen-4 / veo-3.1 SKUs as
                 *  callable via the same OpenAI-compat base URL — no
                 *  separate SDK / endpoint switch needed. The model
                 *  names listed here are routable as of PR-S apply
                 *  (verified via Stage 4 real-call). */}
                <section id="gemini" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">08</span>
                            Google Gemini · 通过同一个 base URL 调用
                        </h2>
                    </div>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        Gemini 全家(包括最新 Nano Banana 图像生成)与 OpenAI 兼容协议接入,base URL + SDK 都不变,只需把{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            model
                        </code>{' '}
                        换成 Gemini 模型名即可。
                    </p>
                    <ConfigList
                        items={[
                            ['Base URL', OPENAI_BASE],
                            ['Text · Pro 旗舰', 'gemini-3.1-pro-preview'],
                            ['Text · 高速 / 低成本', 'gemini-3.1-flash-lite'],
                            ['Image · Nano Banana 3 Pro', 'gemini-3-pro-image-preview / nano-banana-pro-preview'],
                            ['Image · Nano Banana 3.1 Flash', 'gemini-3.1-flash-image-preview'],
                            ['Image · Imagen 4 Ultra', 'imagen-4.0-ultra-generate-001'],
                            ['Video', 'veo-3.1-generate-preview / -fast / -lite'],
                            ['Embedding', 'gemini-embedding-2'],
                        ]}
                    />
                    <p className="m-0 mt-3 text-xs text-minor-ink">
                        完整可调用清单 →{' '}
                        <Link href="/models" className="text-navy font-medium hover:text-brand-accent">
                            /models
                        </Link>{' '}
                        · 图像 / 视频按官方价透传(无加价),文本同样透传,公式见 portal{' '}
                        <Link href="/pricing" className="text-navy font-medium hover:text-brand-accent">
                            /pricing
                        </Link>
                        (暂未上线 — 表见 landing 页)。
                    </p>
                </section>

                {/* W7 D4 PR-H Tier B: surface the most common upstream
                 *  error codes a customer will see + plain-language
                 *  explanation. The 402-vs-403 status rewriting for
                 *  `insufficient_user_quota` is queued under issue
                 *  #27 (launch follow-up); for now the customer
                 *  identifies the problem by the body code, which is
                 *  stable regardless of HTTP status. */}
                <section id="errors" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">09</span>
                            常见错误码
                        </h2>
                    </div>
                    <p className="m-0 mb-4 text-sm text-ink leading-relaxed">
                        如果您调用返回非 2xx,请先看响应 body 中的{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            error.code
                        </code>{' '}
                        字段(比 HTTP status 更精准)。下表列出最常见的几种:
                    </p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        HTTP
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        body error.code
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        含义 / 处理
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">401</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">invalid_authentication</td>
                                    <td className="px-4 py-3 text-ink">
                                        API key 无效或缺 <code className="font-mono text-xs">sk-</code> 前缀。 portal{' '}
                                        <a href="/keys" className="text-navy font-medium hover:text-brand-accent">
                                            /keys
                                        </a>{' '}
                                        重新复制完整 51 字符串。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">403</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">insufficient_user_quota</td>
                                    <td className="px-4 py-3 text-ink">
                                        <strong className="text-navy">账户余额不足</strong>(注:HTTP 语义上更接近 402
                                        Payment Required;新版会改 status 码,当前以 body 的 error.code 为准)。 前往{' '}
                                        <Link href="/balance" className="text-navy font-medium hover:text-brand-accent">
                                            /balance
                                        </Link>{' '}
                                        查看余额,
                                        <Link href="/pay" className="text-navy font-medium hover:text-brand-accent">
                                            /pay
                                        </Link>{' '}
                                        充值。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">404</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">model_not_found</td>
                                    <td className="px-4 py-3 text-ink">
                                        模型 id 不存在,或您的 key 所在档次不含该模型(与官方语义一致;
                                        <code className="font-mono text-xs">/v1/messages</code> 返 Anthropic 形{' '}
                                        <code className="font-mono text-xs">not_found_error</code>)。请用{' '}
                                        <a href="/models" className="text-navy font-medium hover:text-brand-accent">
                                            /models
                                        </a>{' '}
                                        页或 <code className="font-mono text-xs">GET /v1/models</code>(按您的 key
                                        返回可调清单)确认模型 id。此错误不会因重试而消失,请勿自动重试。
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-navy align-top">503</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">model_not_found</td>
                                    <td className="px-4 py-3 text-ink">
                                        模型 id 正确但该模型暂时没有可用线路(上游全部不可用)。属临时容量问题,
                                        请稍后重试。
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    {/* 图片 API 错误契约 — 2026-08-18 起对齐 OpenAI 官方(错误体 + 状态码统一,见 error-normalize.ts) */}
                    <h3 className="m-0 mt-8 mb-2 text-base font-semibold text-navy">
                        图片 API(gpt-image-2)错误码 · 对齐 OpenAI 官方(2026-08-18 起)
                    </h3>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        图片接口(
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/images/generations
                        </code>
                        {' / '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/images/edits
                        </code>
                        )的错误已统一为 OpenAI 官方契约:错误体恒为{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            {'{"error":{"message","type","param","code"}}'}
                        </code>
                        四字段形,程序请按 <strong className="text-navy">HTTP status + error.code</strong> 分支(message
                        只用于人读,措辞可能调整)。官方 openai SDK 的异常分类(
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            RateLimitError
                        </code>{' '}
                        /{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            BadRequestError
                        </code>{' '}
                        等)开箱即用。<strong className="text-navy">所有报错请求一律不计费。</strong>
                    </p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        HTTP
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        error.type / error.code
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        含义 / 处理
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">400</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">
                                        user_error / moderation_blocked
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        <strong className="text-navy">内容安全审核拒绝</strong>
                                        (提示词或参考图触发安全策略)。原样重发无效,请改写提示词或更换素材。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">400</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">
                                        invalid_request_error / invalid_image · invalid_value · invalid_request
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        请求本身的问题:参考图损坏或格式不支持(
                                        <code className="font-mono text-xs">invalid_image</code>
                                        ,多图时 message 会标注第几张)、尺寸/参数非法(
                                        <code className="font-mono text-xs">invalid_value</code>,
                                        <code className="font-mono text-xs">param</code> 指向出错字段)。修正请求后重发。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">401</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">
                                        invalid_request_error / invalid_api_key
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        API key 无效或已禁用。到{' '}
                                        <a href="/keys" className="text-navy font-medium hover:text-brand-accent">
                                            /keys
                                        </a>{' '}
                                        重新复制完整 key。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">429</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">
                                        insufficient_quota / insufficient_quota
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        账户余额不足。前往{' '}
                                        <Link href="/pay" className="text-navy font-medium hover:text-brand-accent">
                                            /pay
                                        </Link>{' '}
                                        充值后重试。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">429</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">
                                        rate_limit_error / rate_limit_exceeded
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        限流/并发排队。按响应头{' '}
                                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                            Retry-After
                                        </code>{' '}
                                        的秒数退避后重发(密集立即重发会加剧排队)。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">400</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">
                                        invalid_request_error / no_image_generated
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        <strong className="text-navy">模型没有出图</strong>
                                        :提示词被理解成了文字类请求(要方案、要提示词列表、要格式转换),或提示词提到了参考图但请求里没带。
                                        <strong className="text-navy">原样重发无效</strong>
                                        ,请直接描述想要的画面;需要参考图时用{' '}
                                        <code className="font-mono text-xs">/v1/images/edits</code> 附上。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">500</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">
                                        server_error / upstream_error
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        平台或上游临时错误(网络抖动、空返回、上游内部故障)。直接重试即可。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">500</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">
                                        server_error / upstream_timeout
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        出图超时(本次没有在时限内生成完)。直接重试即可;高分辨率 / 高档位更容易遇到。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">503</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">
                                        server_error / engine_overloaded
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        <strong className="text-navy">线路过载 / 上游限流</strong>(真正的
                                        overloaded)。按响应头{' '}
                                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                            Retry-After
                                        </code>{' '}
                                        的秒数退避后重试,密集立即重发会加剧过载。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-navy align-top">503</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">
                                        server_error / upstream_unavailable
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        <strong className="text-navy">该模型的线路暂时不可用</strong>
                                        (供给侧故障,
                                        <strong className="text-navy">不是资源饱和,也不是你的请求有问题</strong>
                                        )。可稍后重试;若持续出现请联系我们,无需调整并发或参数。
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-navy align-top">503</td>
                                    <td className="px-4 py-3 font-mono text-navy align-top">
                                        server_error / parameter_combination_unavailable
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        当前没有线路承接这组参数(尺寸 / 档位 / 透明背景 /
                                        蒙版的组合)。换一组参数通常立即可用;原参数也可稍后重试。
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mt-3 mb-3 text-sm text-ink leading-relaxed">
                        <strong className="text-navy">2026-11-26 起 5xx 细分</strong>:此前所有非终态失败都以{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            503 The engine is currently overloaded
                        </code>{' '}
                        返回(<code className="font-mono text-xs">code</code> 为空),看不出真实原因。现在按原因拆成上表的
                        5 个 <code className="font-mono text-xs">code</code>:只有{' '}
                        <code className="font-mono text-xs">engine_overloaded</code> 才表示过载;
                        <code className="font-mono text-xs">upstream_error</code> /{' '}
                        <code className="font-mono text-xs">upstream_timeout</code> 的 HTTP 状态由 503 改为
                        500;模型没出图由 503 改为 400 <code className="font-mono text-xs">no_image_generated</code>
                        ;输入图损坏 / 格式不支持(如 avif)由 503 改为 400{' '}
                        <code className="font-mono text-xs">invalid_image</code>,message 会写明是第几张图、什么问题。500
                        / 503 仍然都可以直接重试,官方 SDK 的自动重试行为不受影响。
                    </p>
                    <p className="m-0 mt-3 mb-3 text-sm text-ink leading-relaxed">错误体示例(审核拒绝):</p>
                    <CodeBlock language="json">
                        {`{
  "error": {
    "message": "Your request was rejected as a result of our safety system. Your request may contain content that is not allowed by our safety system.",
    "type": "user_error",
    "param": null,
    "code": "moderation_blocked"
  }
}`}
                    </CodeBlock>
                    <p className="m-0 mt-3 mb-3 text-sm text-ink leading-relaxed">
                        <strong className="text-navy">2026-08-18 前接入的存量代码请注意</strong>
                        :旧行为中限流曾以 408 返回、临时错误散落在 400/404/502/504、审核拒绝的 code 为{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            content_policy_violation
                        </code>
                        ,均已按上表统一;若你的代码曾按这些旧值分支,请对照迁移。
                    </p>

                    {/* 流式(SSE)契约 — W10 #209/#210:keep-alive 注释 + 流中断错误帧 + finish_reason 标准集 */}
                    <h3 className="m-0 mt-8 mb-2 text-base font-semibold text-navy">
                        流式(SSE)调用契约:keep-alive 注释与流中断错误帧
                    </h3>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        流式调用(
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            stream: true
                        </code>
                        )时,我们的网关提供两项可靠性保障,自研 SSE 解析器需要了解:
                    </p>
                    <ul className="m-0 mb-4 pl-5 text-sm text-ink leading-relaxed space-y-2">
                        <li>
                            <strong className="text-navy">keep-alive 注释行</strong>:上游静默超过约 15 秒(如 reasoning
                            模型思考中),流里会出现{' '}
                            <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                : keep-alive
                            </code>{' '}
                            注释行,防止中间网络设备掐断长连接。这是 SSE 规范的标准注释(以冒号开头),OpenAI / Anthropic
                            官方 SDK 会自动忽略;<strong className="text-navy">自研解析器请跳过所有以 : 开头的行</strong>
                            。
                        </li>
                        <li>
                            <strong className="text-navy">流中断错误帧</strong>:上游连接在输出中途断开时,你不会再遇到
                            莫名其妙的 TCP 断连 —— 流会以一个格式内合法的错误事件干净收尾。OpenAI 兼容路径收到:
                        </li>
                    </ul>
                    <CodeBlock language="json">
                        {`data: {"id":"chatcmpl-…","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"error"}],"error":{"message":"Upstream connection lost mid-stream; partial output may be incomplete. Please retry.","type":"silkroadai_proxy_error","code":"upstream_stream_interrupted"}}

data: [DONE]`}
                    </CodeBlock>
                    <p className="m-0 mt-3 mb-3 text-sm text-ink leading-relaxed">
                        Anthropic 原生路径(/v1/messages)则收到标准的{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            event: error
                        </code>{' '}
                        事件。收到任一错误帧,表示
                        <strong className="text-navy">已输出内容可能不完整,建议整轮重试</strong>
                        (已产生的 token 正常计费,中断本身不额外收费)。
                    </p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        另外,
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            finish_reason
                        </code>{' '}
                        在 OpenAI 兼容路径(/v1/chat/completions)上已做跨厂商归一,你只会见到标准集;Anthropic 原生
                        /v1/messages 与 Gemini 原生 /v1beta 不做任何改写,收到的是上游原始值(个别上游的非标值如{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            end_turn
                        </code>
                        、
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            MAX_TOKENS
                        </code>{' '}
                        已自动映射):
                    </p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        finish_reason
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        含义
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">stop</td>
                                    <td className="px-4 py-2.5 text-ink">正常结束</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">length</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        到达 max_tokens 上限(reasoning 模型注意:思考也消耗预算,建议 ≥2000)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">
                                        tool_calls / function_call
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">模型发起工具调用</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">
                                        content_filter
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">上游内容过滤截断,换措辞或换模型重试</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">error</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        流中断错误帧(见上),内容可能不完整,建议整轮重试
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </section>

                {/* ─── 10 · API 接入速查 (W8 D8 customer API guide) ───
                 *  Consolidated reference for customers integrating their
                 *  own code (vs the per-agent setup in 01–07). Source:
                 *  operator-reviewed customer-api-guide 2026-06-04. */}
                <section id="api-endpoints" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">10</span>
                            API 接入速查
                        </h2>
                    </div>
                    <p className="m-0 mb-4 text-sm text-ink leading-relaxed">
                        想直接写代码接入?一个 API Key 同时支持四种协议路径 —— 用哪条取决于你的客户端 / SDK 习惯。
                        文本对话推荐{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/chat/completions
                        </code>
                        ,Gemini 2K / 4K 高清图必须走{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1beta
                        </code>{' '}
                        原生路径(见第 12 章)。
                    </p>
                    <ConfigList
                        items={[
                            ['Base URL', ANTHROPIC_BASE],
                            ['认证 Header', 'Authorization: Bearer sk-…'],
                            ['API Key 获取', 'portal /keys(注册登录后创建)'],
                        ]}
                    />
                    <div className="mt-4 rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        路径
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        格式
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        用途
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        /v1/chat/completions
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">OpenAI 兼容</td>
                                    <td className="px-4 py-3 text-ink">所有文本 / 多模态模型(推荐主用)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">/v1/messages</td>
                                    <td className="px-4 py-3 text-ink align-top">Anthropic 原生</td>
                                    <td className="px-4 py-3 text-ink">Claude 系列</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        /v1/images/generations
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">OpenAI 图像兼容</td>
                                    <td className="px-4 py-3 text-ink">gpt-image-2 / DALL·E 系</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        /v1beta/models/&lt;model&gt;:generateContent
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">Gemini 原生</td>
                                    <td className="px-4 py-3 text-ink">
                                        Gemini 高清图像 <strong className="text-navy">2K / 4K</strong>
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">GET /v1/models</td>
                                    <td className="px-4 py-3 text-ink align-top">OpenAI 兼容 + 扩展</td>
                                    <td className="px-4 py-3 text-ink">
                                        你的 key 可用的模型 + 价格/模态元数据(见第 18 章)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">GET /v1/key</td>
                                    <td className="px-4 py-3 text-ink align-top">Silk Road 扩展</td>
                                    <td className="px-4 py-3 text-ink">key 自查:档次 / 账户余额 / 用量(见第 19 章)</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        /v1/files + /v1/batches
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">OpenAI Batch 兼容</td>
                                    <td className="px-4 py-3 text-ink">批量生图:JSONL 批任务(见第 22 章)</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </section>

                {/* ─── 11 · 文本调用示例 ─── */}
                <section id="api-text" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">11</span>
                            文本调用示例
                        </h2>
                    </div>
                    <div className="mb-4 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        ⚠️ <strong className="text-navy">Claude 系列 + Cline / Cursor / Roo Code</strong> 请把{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            max_tokens
                        </code>{' '}
                        设为 <strong className="text-navy">≤ 4096</strong> —— 上游有此限制,超过会返
                        502(已知问题,持续跟进)。在 Cline 里请选 <strong className="text-navy">OpenAI Compatible</strong>{' '}
                        provider, 不要选 Anthropic provider(否则会被 SDK 锁住 max_tokens)。
                    </div>
                    <p className="m-0 mb-2 text-sm font-medium text-navy">Python(openai SDK)</p>
                    <CodeBlock language="python">
                        {`from openai import OpenAI

client = OpenAI(
    api_key="sk-…",                       # portal /keys
    base_url="${OPENAI_BASE}",
)

resp = client.chat.completions.create(
    model="${SAMPLE_OPENAI_MODEL}",
    max_tokens=4096,                      # Claude 系建议 ≤4096 避免上游 502
    messages=[{"role": "user", "content": "你好,介绍一下丝绸之路"}],
)
print(resp.choices[0].message.content)`}
                    </CodeBlock>
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">Node / TypeScript(openai SDK)</p>
                    <CodeBlock language="typescript">
                        {`import OpenAI from "openai";

const client = new OpenAI({
  apiKey: "sk-…",                         // portal /keys
  baseURL: "${OPENAI_BASE}",
});

const completion = await client.chat.completions.create({
  model: "${SAMPLE_ANTHROPIC_MODEL}",
  max_tokens: 4096,
  messages: [{ role: "user", content: "Hello" }],
});
console.log(completion.choices[0].message.content);`}
                    </CodeBlock>
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">curl</p>
                    <CodeBlock language="bash">
                        {`curl -X POST ${OPENAI_BASE}/chat/completions \\
  -H "Authorization: Bearer sk-…" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${SAMPLE_OPENAI_MODEL}",
    "max_tokens": 4096,
    "messages": [{"role":"user","content":"Hello"}]
  }'`}
                    </CodeBlock>
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">Claude · Anthropic 原生格式(可选)</p>
                    <CodeBlock language="bash">
                        {`curl -X POST ${ANTHROPIC_BASE}/v1/messages \\
  -H "x-api-key: sk-…" \\
  -H "anthropic-version: 2023-06-01" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "claude-opus-4-7",
    "max_tokens": 4096,
    "messages": [{"role":"user","content":"Hello"}]
  }'`}
                    </CodeBlock>
                </section>

                {/* ─── 12 · Gemini 生图 2K/4K — the W8 D8 headline.
                 *  Gemini high-res image MUST go through the native
                 *  /v1beta generateContent path with imageConfig.imageSize;
                 *  the OpenAI-compat chat path silently caps at ~1K.
                 *  gpt-image-2 lives in its own chapter (13) — 2026-06-16. */}
                <section id="api-image" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">12</span>
                            Gemini 生图 · 2K / 4K 高清
                        </h2>
                    </div>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        模型
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        分辨率
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        价格
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        用途
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        gemini-2.5-flash-image
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">~1024×1024(1K)</td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">¥0.10 / 张</td>
                                    <td className="px-4 py-3 text-ink">入门,经济</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        gemini-3.1-flash-image-preview
                                    </td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">2048×2048(2K)</td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">¥0.20 / 张</td>
                                    <td className="px-4 py-3 text-ink">高速 + 高清</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        gemini-3-pro-image-preview
                                    </td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">4096×4096(4K)</td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">¥0.50 / 张</td>
                                    <td className="px-4 py-3 text-ink">旗舰,最高画质</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        gemini-3-pro-image-preview-2k
                                    </td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">2048×2048(2K)</td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">¥0.30 / 张</td>
                                    <td className="px-4 py-3 text-ink">旗舰画质 · 省钱 2K(比 4K 省 40%)</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <div className="mt-1 mb-5 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        📐 <strong className="text-navy">「档」是像素预算,不是固定方边长。</strong> 上表尺寸为{' '}
                        <strong className="text-navy">1:1</strong> 比例下的值;同一档总像素量不变,实际宽高随比例重新分布
                        —— 指定 16:9 等宽幅时长边更大(2K 长边 ≈ 2816、4K ≈ 5504)。
                        <span className="block mt-1.5 text-xs text-minor-ink">
                            不指定比例时:
                            <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                gemini-2.5-flash-image
                            </code>{' '}
                            默认出方图,
                            <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                gemini-3.1-flash-image-preview
                            </code>{' '}
                            与 pro 系默认出 16:9 宽幅。要正方形或其他比例 → 见下方「出图比例」。
                        </span>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">
                        Gemini 生图 · OpenAI 兼容(推荐 — 自动 2K / 4K,返回公网 URL)
                    </p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        任何 OpenAI SDK / 工具改一行 base_url 即可。返回标准 chat.completion,图片是
                        <strong className="text-navy">公网 URL</strong>(不是 base64),形如{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            https://images.silkroadai.io/gen/&lt;uuid&gt;.png
                        </code>
                        。
                    </p>
                    <CodeBlock language="bash">
                        {`# 文生图 — 用哪个模型就拿哪档分辨率(2.5=1K / 3.1=2K / 3-pro=4K)
curl ${OPENAI_BASE}/chat/completions \\
  -H "Authorization: Bearer sk-你的KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gemini-3.1-flash-image-preview",
    "messages": [{ "role": "user", "content": "一只戴帽子的橘猫,水彩风格" }]
  }'
# 响应 choices[0].message.content = "![image](https://images.silkroadai.io/gen/….png)"`}
                    </CodeBlock>
                    <p className="m-0 mt-3 mb-2 text-sm text-ink leading-relaxed">
                        <strong className="text-navy">传图改图</strong>:content 用 OpenAI 多模态数组,加一个{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            image_url
                        </code>
                        (data URL 最稳;外部 http(s) URL 平台代拉,单图 ≤ 20MB,内网地址拒绝)。
                    </p>
                    <CodeBlock language="json">
                        {`{ "role": "user", "content": [
  { "type": "text", "text": "给这只猫戴一顶圣诞帽" },
  { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,<BASE64>" } }
] }`}
                    </CodeBlock>
                    <p className="m-0 mt-3 mb-5 text-xs text-minor-ink">
                        图片默认存平台图床(不保证长期保留,重要图请及时转存)。想让图片直接进
                        <strong className="text-navy">自己的 bucket、用自己的域名</strong> →{' '}
                        <Link href="/settings/storage" className="text-navy font-medium hover:text-brand-accent">
                            存储设置
                        </Link>{' '}
                        配置自定义 OSS(R2 / 阿里 OSS / 腾讯 COS / AWS S3 / 自建;故障自动回退平台图床,不影响出图)。
                    </p>

                    <div className="mt-5 mb-3 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        ✅{' '}
                        <strong className="text-navy">OpenAI 兼容接口现在直接返回该模型的最大分辨率(2K / 4K)。</strong>{' '}
                        平台代理会把{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/chat/completions
                        </code>{' '}
                        自动翻译到 Gemini 原生接口并注入{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            imageConfig.imageSize
                        </code>
                        —— 用哪个模型就拿哪档分辨率,无需任何额外参数(2026-06-05 起,旧式只出 1K 的问题已解决)。
                    </div>

                    <div className="mt-3 mb-3 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        💰 <strong className="text-navy">要旗舰画质又想省钱?用 2K 折扣型号</strong>{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            gemini-3-pro-image-preview-2k
                        </code>
                        —— 锁定 2K 分辨率、<strong className="text-navy">¥0.30 / 张</strong>(比 4K 原型号省 40%),画质与
                        pro 旗舰同源。用法不变,把请求里的{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            model
                        </code>{' '}
                        换成它即可(
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/chat/completions
                        </code>{' '}
                        与{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/images/generations
                        </code>{' '}
                        都支持,出图比例照常用{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            aspect_ratio
                        </code>
                        )。
                    </div>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">出图比例</p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        OpenAI{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            chat/completions
                        </code>{' '}
                        接口本身没有比例参数,这条路上:<strong className="text-navy">文生图</strong> 走 Gemini
                        默认取景(2.5-flash 出方图;3.1-flash 与 pro 出 16:9 宽幅),
                        <strong className="text-navy">传图改图</strong> 自动跟随输入图比例。要{' '}
                        <strong className="text-navy">精确指定比例</strong> → 用下方 DALL·E 接口的{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            aspect_ratio
                        </code>{' '}
                        参数,或原生接口的{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            aspectRatio
                        </code>
                        (完整取值见下方「出图比例白名单」)。
                    </p>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">Gemini 原生 API · curl(2K / 4K)</p>
                    <CodeBlock language="bash">
                        {`# 2K — gemini-3.1-flash-image-preview
curl -X POST "${ANTHROPIC_BASE}/v1beta/models/gemini-3.1-flash-image-preview:generateContent" \\
  -H "Authorization: Bearer sk-…" \\
  -H "Content-Type: application/json" \\
  -d '{
    "contents": [{ "parts": [{ "text": "A calico cat on a window sill" }] }],
    "generationConfig": { "imageConfig": { "imageSize": "2K", "aspectRatio": "1:1" } }
  }'

# 4K — gemini-3-pro-image-preview(把 imageSize 改成 "4K")
curl -X POST "${ANTHROPIC_BASE}/v1beta/models/gemini-3-pro-image-preview:generateContent" \\
  -H "Authorization: Bearer sk-…" \\
  -H "Content-Type: application/json" \\
  -d '{
    "contents": [{ "parts": [{ "text": "A calico cat on a window sill" }] }],
    "generationConfig": { "imageConfig": { "imageSize": "4K", "aspectRatio": "1:1" } }
  }'`}
                    </CodeBlock>
                    <p className="m-0 mt-3 mb-2 text-xs text-minor-ink">
                        响应为 Gemini 原生形:图片在{' '}
                        <code className="font-mono text-xs">candidates[0].content.parts[].inlineData.data</code>{' '}
                        (base64)。
                    </p>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">Python · Google Gen AI SDK</p>
                    <CodeBlock language="python">
                        {`from google import genai
from google.genai import types

client = genai.Client(
    api_key="sk-…",
    http_options=types.HttpOptions(base_url="${ANTHROPIC_BASE}"),
)

resp = client.models.generate_content(
    model="gemini-3.1-flash-image-preview",
    contents="A calico cat sitting on a window sill",
    config=types.GenerateContentConfig(
        image_config=types.ImageConfig(image_size="2K", aspect_ratio="1:1"),
    ),
)
for part in resp.candidates[0].content.parts:
    if part.inline_data:
        open("output.jpg", "wb").write(part.inline_data.data)`}
                    </CodeBlock>

                    <p className="m-0 mt-4 text-xs text-minor-ink">
                        关于 4K 库存:
                        <code className="font-mono text-xs">gemini-3-pro-image-preview</code> 4K 使用 Google
                        限额,每日有上限,超额会返 <code className="font-mono text-xs">429 quota exceeded</code> ——
                        不扣费、不自动降级到 2K,稍后再试或改用 2K 模型即可。
                    </p>

                    <div className="mt-3 mb-3 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        💡 <strong className="text-navy">计费按 model 名算:</strong>{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            gemini-3-pro-image-preview-2k
                        </code>{' '}
                        = 2K ¥0.30,
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            gemini-3-pro-image-preview
                        </code>{' '}
                        = 4K ¥0.50。给 4K 的原型号传{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            {`imageSize:"2K"`}
                        </code>{' '}
                        出的是 2K 图,但仍<strong className="text-navy">按 4K 价 ¥0.50 计费</strong> —— 要省钱拿
                        2K,直接用带{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            -2k
                        </code>{' '}
                        的 model。
                    </div>

                    {/* ─── DALL·E 兼容接口 /v1/images/* (W9 D4) ─── */}
                    <p className="m-0 mt-6 mb-2 text-sm font-medium text-navy">
                        Gemini 生图 · DALL·E 兼容接口(/v1/images/*)
                    </p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        要用 OpenAI 图像专用接口(
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            images.generate
                        </code>{' '}
                        /{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            images.edit
                        </code>
                        )或需要<strong className="text-navy">显式比例</strong>时用这条。返回标准 DALL·E 形{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            {`{ "created":…, "data":[{ "url" | "b64_json" }] }`}
                        </code>
                        。
                    </p>
                    <CodeBlock language="bash">
                        {`# 文生图 — /v1/images/generations(显式比例)
curl ${OPENAI_BASE}/images/generations \\
  -H "Authorization: Bearer sk-你的KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gemini-3-pro-image-preview",
    "prompt": "赛博朋克城市夜景,雨后霓虹",
    "aspect_ratio": "16:9",
    "response_format": "url"
  }'

# 改图 — /v1/images/edits(multipart;image 可重复传多张参考图,也支持 JSON + data URL)
curl ${OPENAI_BASE}/images/edits \\
  -H "Authorization: Bearer sk-你的KEY" \\
  -F model="gemini-3-pro-image-preview" \\
  -F prompt="把这两张人物合到同一个海边场景" \\
  -F aspect_ratio="3:2" \\
  -F image=@person1.png \\
  -F image=@person2.png`}
                    </CodeBlock>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface my-3">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        参数
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        取值
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">model</td>
                                    <td className="px-4 py-3 text-ink align-top">见上表 Gemini 生图模型</td>
                                    <td className="px-4 py-3 text-ink">非 Gemini 模型(gpt-image-2 等)原样透传上游</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">prompt</td>
                                    <td className="px-4 py-3 text-ink align-top">文本</td>
                                    <td className="px-4 py-3 text-ink">必填</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">aspect_ratio</td>
                                    <td className="px-4 py-3 text-ink align-top">见白名单;auto / 空 = 不指定</td>
                                    <td className="px-4 py-3 text-ink">
                                        不在白名单 → 400;auto / 空时文生图走默认、图生图跟随输入图
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">image</td>
                                    <td className="px-4 py-3 text-ink align-top">文件(可多张)/ data URL / 外部 URL</td>
                                    <td className="px-4 py-3 text-ink">仅 /v1/images/edits;参考图</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">response_format</td>
                                    <td className="px-4 py-3 text-ink align-top">url(默认,进图床)/ b64_json</td>
                                    <td className="px-4 py-3 text-ink">b64_json 直返 base64 内联</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mt-1 mb-2 text-xs text-minor-ink">
                        取舍:<code className="font-mono text-xs">n</code>(多图)忽略,单次出 1 张;分辨率由 model
                        档决定,形状由 <code className="font-mono text-xs">aspect_ratio</code> 决定。
                    </p>

                    {/* ─── aspect_ratio 白名单 ─── */}
                    <p className="m-0 mt-6 mb-2 text-sm font-medium text-navy">出图比例白名单</p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            aspect_ratio
                        </code>{' '}
                        /{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            aspectRatio
                        </code>{' '}
                        取值按模型分档(传白名单外的值 → 400):
                    </p>
                    <ul className="list-none p-0 m-0 grid grid-cols-1 gap-2 mb-2">
                        <li className="text-sm text-ink">
                            <strong className="text-navy">flash 系</strong>(2.5-flash / 3.1-flash),10 个:
                            <code className="block mt-1 font-mono text-xs bg-paper-muted px-2 py-1.5 rounded border border-brand-border text-navy">
                                21:9 · 16:9 · 4:3 · 3:2 · 5:4 · 1:1 · 4:5 · 3:4 · 2:3 · 9:16
                            </code>
                        </li>
                        <li className="text-sm text-ink">
                            <strong className="text-navy">pro 系</strong>(pro / pro-2k),13 个:上面 10 个 + 三个极端比例
                            <code className="block mt-1 font-mono text-xs bg-paper-muted px-2 py-1.5 rounded border border-brand-border text-navy">
                                1:4 · 1:8 · 8:1（超长条 / 全景）
                            </code>
                        </li>
                    </ul>

                    {/* ─── 自定义图床 OSS ─── */}
                    <p className="m-0 mt-6 mb-2 text-sm font-medium text-navy">自定义图床(OSS)</p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        默认生成图存平台图床(URL 形如{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            images.silkroadai.io/gen/&lt;uuid&gt;.png
                        </code>
                        ,不保证长期保留)。想让图片
                        <strong className="text-navy">直接进自己的 bucket、用自己的域名、数据归属自己</strong> → 在{' '}
                        <Link href="/settings/storage" className="text-navy font-medium hover:text-brand-accent">
                            存储设置
                        </Link>{' '}
                        配置自定义 OSS:选服务商 → 填 Bucket / AK / SK / 公网前缀 →
                        点「测试连接」(平台写入并删除一个临时文件验证读写)→ 保存即时生效,之后所有生图自动进你的 bucket。
                    </p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface my-3">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        服务商
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        Endpoint 示例
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        Region
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">Cloudflare R2</td>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top break-all">
                                        https://&lt;account_id&gt;.r2.cloudflarestorage.com
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">留空</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">阿里云 OSS</td>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top break-all">
                                        https://oss-cn-hangzhou.aliyuncs.com
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">留空</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">腾讯云 COS</td>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top break-all">
                                        https://cos.ap-guangzhou.myqcloud.com
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">留空</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">AWS S3</td>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">留空</td>
                                    <td className="px-4 py-3 text-ink align-top">
                                        <strong className="text-navy">必填</strong>(如 us-east-1)
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 text-ink align-top">自建 / 其他 S3 兼容</td>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top break-all">
                                        https://minio.example.com
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">留空(自动 path-style)</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mt-1 mb-2 text-xs text-minor-ink">
                        安全:用<strong className="text-navy">子账号最小权限</strong>(只授该 bucket 的 PutObject +
                        DeleteObject),凭证在平台侧 AES-256-GCM 加密存储、保存后永不回显。OSS 出任何故障(凭证过期 /
                        bucket 删 / 网络)
                        <strong className="text-navy">不会导致生图失败</strong> —— 自动回退平台图床并在响应头加{' '}
                        <code className="font-mono text-xs">X-Silkroadai-Oss-Fallback: yes</code>。
                    </p>

                    {/* ─── FAQ ─── */}
                    <p className="m-0 mt-6 mb-2 text-sm font-medium text-navy">常见问题</p>
                    <div className="grid grid-cols-1 gap-3">
                        <div className="rounded-lg border border-brand-border bg-surface px-4 py-3 text-sm">
                            <p className="m-0 font-medium text-navy">Q:没指定比例,出来的为什么不是正方形?</p>
                            <p className="m-0 mt-1 text-ink leading-relaxed">
                                3.1-flash 和 pro 系默认出 16:9 宽幅,只有 2.5-flash 默认方图。要正方形请显式传{' '}
                                <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                    {`aspect_ratio: "1:1"`}
                                </code>
                                。
                            </p>
                        </div>
                        <div className="rounded-lg border border-brand-border bg-surface px-4 py-3 text-sm">
                            <p className="m-0 font-medium text-navy">Q:pro 的 2K 和 4K 怎么选?</p>
                            <p className="m-0 mt-1 text-ink leading-relaxed">
                                要快、要省 →{' '}
                                <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                    gemini-3-pro-image-preview-2k
                                </code>
                                (¥0.30);要最高清(印刷)→{' '}
                                <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                    gemini-3-pro-image-preview
                                </code>
                                (¥0.50,生成慢一倍)。
                            </p>
                        </div>
                        <div className="rounded-lg border border-brand-border bg-surface px-4 py-3 text-sm">
                            <p className="m-0 font-medium text-navy">Q:image_url 返回 400 image_url fetch failed?</p>
                            <p className="m-0 mt-1 text-ink leading-relaxed">
                                源站拒绝平台拉取(反盗链 / 限流)或图超 20MB。改用 data URL(把图转 base64 直接发)。
                            </p>
                        </div>
                        <div className="rounded-lg border border-brand-border bg-surface px-4 py-3 text-sm">
                            <p className="m-0 font-medium text-navy">Q:图片 URL 会一直有效吗?</p>
                            <p className="m-0 mt-1 text-ink leading-relaxed">
                                平台图床不保证永久保留,重要图请及时转存,或配置自定义 OSS 让图直接进自己的 bucket。
                            </p>
                        </div>
                    </div>
                </section>

                {/* ─── 13 · GPT image-2 生图 (2026-06-16: split out of the Gemini chapter; ch36/czeq, image2 group) ─── */}
                <section id="api-gpt-image" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">13</span>
                            GPT image-2 生图
                        </h2>
                    </div>
                    <p className="m-0 mb-4 text-sm text-ink leading-relaxed">
                        OpenAI Images API 兼容 ——{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            POST /v1/images/generations
                        </code>{' '}
                        文生图、
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            POST /v1/images/edits
                        </code>{' '}
                        图生图。现有 OpenAI SDK 改一行 base_url 即可。返回{' '}
                        <strong className="text-navy">b64_json</strong>(Base64 PNG)。后端为
                        <strong className="text-navy"> Azure 官方 gpt-image,稳定 + 抗高并发</strong>(实测 100 并发 100%
                        成功)。
                        <strong className="text-navy"> 请用「image2官方稳定高并发」档的 API Key</strong> 调用。
                    </p>

                    <div className="mt-1 mb-3 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        💰 <strong className="text-navy">计价:按 token 计费,¥1.3 = 官方 $1</strong> —— 按官方 gpt-image
                        的真实 token 用量结算(官方价:输入 $5 / 图像输入 $8 / 输出 $30,每百万
                        token;图生图的参考图算图像输入)。
                        <strong className="text-navy">
                            成本主要由{' '}
                            <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                quality
                            </code>{' '}
                            决定
                        </strong>
                        (下表),尺寸(size)影响很小。
                    </div>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-2">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        情形
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        大致输出 token
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        约 ¥ / 张
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">简单 prompt · quality 默认(auto)</td>
                                    <td className="px-4 py-3 text-ink align-top">~200–400</td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">¥0.008–0.026</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">复杂 prompt · auto(自动提质)</td>
                                    <td className="px-4 py-3 text-ink align-top">~2000–4000</td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">¥0.065–0.16</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 text-ink align-top">quality=high(1024²)</td>
                                    <td className="px-4 py-3 text-ink align-top">~7000</td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">~¥0.27</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mb-4 text-xs text-minor-ink">
                        单一模型{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            gpt-image-2
                        </code>
                        ,分辨率由{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            size
                        </code>{' '}
                        控制(最高 3840×2160);上表为估算,实际以响应 usage / 账单为准。
                    </p>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">文生图 · /v1/images/generations(JSON)</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-3">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        参数
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        必填
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">model</td>
                                    <td className="px-4 py-3 text-ink align-top">✓</td>
                                    <td className="px-4 py-3 text-ink">gpt-image-2</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">prompt</td>
                                    <td className="px-4 py-3 text-ink align-top">✓</td>
                                    <td className="px-4 py-3 text-ink">图像文字描述</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">quality</td>
                                    <td className="px-4 py-3 text-ink align-top">—</td>
                                    <td className="px-4 py-3 text-ink">
                                        low / medium / high / auto(默认)——{' '}
                                        <strong className="text-navy">直接决定成本</strong>,见上表
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">size</td>
                                    <td className="px-4 py-3 text-ink align-top">—</td>
                                    <td className="px-4 py-3 text-ink">
                                        1024x1024 / 1536x1024 / 1024x1536 / auto;最高 3840x2160
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">output_format</td>
                                    <td className="px-4 py-3 text-ink align-top">—</td>
                                    <td className="px-4 py-3 text-ink">
                                        png(默认)/ jpeg(webp 暂不支持)。gif / svg 仅 gpt-image-2.6 支持,gpt-image-2 与
                                        2.5 传这两个值返回 400
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">n</td>
                                    <td className="px-4 py-3 text-ink align-top">—</td>
                                    <td className="px-4 py-3 text-ink">张数,默认 1(建议 1,多张分多次更稳)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">response_format</td>
                                    <td className="px-4 py-3 text-ink align-top">—</td>
                                    <td className="px-4 py-3 text-ink">
                                        默认 <code className="font-mono text-xs">b64_json</code>;传{' '}
                                        <code className="font-mono text-xs">url</code> 则存图床(默认
                                        images.silkroadai.io 或你配置的 OSS)返回 URL
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">fromurl</td>
                                    <td className="px-4 py-3 text-ink align-top">—</td>
                                    <td className="px-4 py-3 text-ink">
                                        bool,默认 false。传 <code className="font-mono text-xs">true</code> 则不返回
                                        base64,改为返回图片外链 <code className="font-mono text-xs">data[].url</code>(
                                        <code className="font-mono text-xs">data[].response_url</code>{' '}
                                        为同一个链接),省流量、响应更小;文生图 / 图生图通用。显式传{' '}
                                        <code className="font-mono text-xs">response_format: b64_json</code> 时不生效。
                                        外链有效期不保证,请尽快下载转存
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">stream</td>
                                    <td className="px-4 py-3 text-ink align-top">—</td>
                                    <td className="px-4 py-3 text-ink">
                                        <code className="font-mono text-xs">true</code> 时按官方 Images streaming 契约返
                                        SSE 事件流(见下文「流式返回」);默认 false 一次性返 JSON
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">partial_images</td>
                                    <td className="px-4 py-3 text-ink align-top">—</td>
                                    <td className="px-4 py-3 text-ink">
                                        0–3,仅 <code className="font-mono text-xs">stream: true</code> 时生效:开流即收到
                                        N 帧 「生成中」占位动图,最终图在 completed 事件;每帧按官方口径加收 100 output
                                        token
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/images/generations \\
  -H "Authorization: Bearer sk-你的KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gpt-image-2",
    "prompt": "一只戴圣诞帽的橘猫,工作室灯光,高细节",
    "size": "1536x1024",
    "quality": "high"
  }'`}
                    </CodeBlock>
                    <CodeBlock language="python">
                        {`from openai import OpenAI
import base64

client = OpenAI(api_key="sk-你的KEY", base_url="${OPENAI_BASE}")

resp = client.images.generate(
    model="gpt-image-2",
    prompt="一只戴圣诞帽的橘猫,工作室灯光,高细节",
    size="1536x1024",
)
with open("out.png", "wb") as f:
    f.write(base64.b64decode(resp.data[0].b64_json))`}
                    </CodeBlock>
                    <CodeBlock language="typescript">
                        {`import OpenAI from "openai";
import fs from "node:fs";

const client = new OpenAI({ apiKey: "sk-你的KEY", baseURL: "${OPENAI_BASE}" });

const resp = await client.images.generate({
  model: "gpt-image-2",
  prompt: "一只戴圣诞帽的橘猫,工作室灯光,高细节",
  size: "1536x1024",
});
fs.writeFileSync("out.png", Buffer.from(resp.data[0].b64_json, "base64"));`}
                    </CodeBlock>

                    <p className="m-0 mt-5 mb-2 text-sm font-medium text-navy">图生图 · /v1/images/edits(multipart)</p>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        上传一张(或多张)参考图 + 修改要求,返回改后的图。
                    </p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-3">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        字段
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        必填
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">model</td>
                                    <td className="px-4 py-3 text-ink align-top">✓</td>
                                    <td className="px-4 py-3 text-ink">gpt-image-2(或专用档)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">prompt</td>
                                    <td className="px-4 py-3 text-ink align-top">✓</td>
                                    <td className="px-4 py-3 text-ink">修改要求</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">image</td>
                                    <td className="px-4 py-3 text-ink align-top">✓</td>
                                    <td className="px-4 py-3 text-ink">原图文件;可重复传多张参考图</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">quality / size</td>
                                    <td className="px-4 py-3 text-ink align-top">—</td>
                                    <td className="px-4 py-3 text-ink">
                                        同文生图;默认回 b64_json,传{' '}
                                        <code className="font-mono text-xs">response_format: url</code> 存图床返 URL
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/images/edits \\
  -H "Authorization: Bearer sk-你的KEY" \\
  -F model=gpt-image-2 \\
  -F prompt="把背景换成雪景" \\
  -F image=@cat.png`}
                    </CodeBlock>
                    <CodeBlock language="python">
                        {`from openai import OpenAI
import base64

client = OpenAI(api_key="sk-你的KEY", base_url="${OPENAI_BASE}")

resp = client.images.edit(
    model="gpt-image-2",
    prompt="把背景换成雪景",
    image=open("cat.png", "rb"),
)
with open("edited.png", "wb") as f:
    f.write(base64.b64decode(resp.data[0].b64_json))`}
                    </CodeBlock>

                    <p className="m-0 mt-5 mb-2 text-sm font-medium text-navy">响应格式</p>
                    <CodeBlock language="json">
                        {`{
  "created": 1781523778,
  "data": [{ "b64_json": "iVBORw0KGgoAAAANSUhEUgAA..." }]
}`}
                    </CodeBlock>
                    <div className="mt-3 mb-3 rounded-lg border-l-4 border-brand-border bg-paper-muted px-4 py-3 text-sm text-ink">
                        🖼️ <strong className="text-navy">返回与计费</strong>:图片在{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            data[0].b64_json
                        </code>
                        (Base64 的 PNG,自行解码保存)。默认回 b64_json;若想拿
                        <strong className="text-navy">公网 URL</strong>(存平台图床 images.silkroadai.io,或你在
                        <Link href="/settings/storage" className="text-navy underline hover:text-brand-accent">
                            存储设置
                        </Link>
                        配了自定义 OSS 则进你的 bucket),请求加{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            {`"response_format": "url"`}
                        </code>
                        。<strong className="text-navy">按 token 计费(¥1.3 = 官方 $1)</strong>,成本由 quality
                        主导(见上表), 响应 usage 即真实 token 用量。上游报错
                        <strong className="text-navy">原样透传</strong>(状态码 + OpenAI 错误体)。
                    </div>

                    <div className="mt-3 mb-3 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        🔀 <strong className="text-navy">文生图 / 图生图 可合并为一个接口</strong> ——
                        不想分两条路径的话,发到{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/images/generations
                        </code>{' '}
                        或{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/images/edits
                        </code>{' '}
                        任意一个都行,平台按<strong className="text-navy">有没有带参考图</strong>自动分流:带图(multipart
                        的{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            image
                        </code>{' '}
                        字段,或 JSON 里{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            image
                        </code>{' '}
                        /{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            image_url
                        </code>{' '}
                        传 data URL)→ 走图生图;只有 prompt → 走文生图。原来的两个独立接口照常可用、行为不变。
                    </div>

                    <div className="mt-3 mb-3 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        ⏱️ <strong className="text-navy">4K(size=3840x2160)又慢又大</strong>:单张约 7–8MB、生成最长约
                        120s。接入务必把<strong className="text-navy">超时设到 ≥ 180s</strong>{' '}
                        并对偶发断连重试一次;不强求 4K 时用默认 size 更快更省;4K 配 quality=high 的 token 成本最高。
                        <span className="block mt-1.5 text-xs text-minor-ink">
                            Python:
                            <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                OpenAI(..., timeout=180.0, max_retries=2)
                            </code>
                        </span>
                    </div>

                    <div className="mt-3 mb-3 rounded-lg border-l-4 border-brand-border bg-paper-muted px-4 py-3 text-sm text-ink">
                        🛡️ <strong className="text-navy">内容准则</strong>:禁止暴力 / 血腥 / 未成年 / NSFW、侵权 / 违法
                        / 恐怖活动相关(即便无关键词、被识别出意图也不出图)。ComfyUI 用户
                        <strong className="text-navy">不要带 SD 式负面提示词</strong>
                        (易被风控误伤);图生图时参考图含上述内容同样不出图。
                    </div>

                    <p className="m-0 mt-5 mb-2 text-sm font-medium text-navy">错误处理</p>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        上游报错原样透传,HTTP 状态码即上游状态码,响应体为 OpenAI 错误格式;按非 2xx 状态码 +{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            error.message
                        </code>{' '}
                        处理。
                    </p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        状态码
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        含义
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        处理
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">401</td>
                                    <td className="px-4 py-3 text-ink align-top">Key 无效</td>
                                    <td className="px-4 py-3 text-ink">检查 Authorization 头</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">402</td>
                                    <td className="px-4 py-3 text-ink align-top">余额不足</td>
                                    <td className="px-4 py-3 text-ink">前往 /pay 充值</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">400</td>
                                    <td className="px-4 py-3 text-ink align-top">内容违规 / 参数错误</td>
                                    <td className="px-4 py-3 text-ink">看 error.message,调整 prompt / 参数</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">429</td>
                                    <td className="px-4 py-3 text-ink align-top">频率过高</td>
                                    <td className="px-4 py-3 text-ink">退避后重试</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">5xx</td>
                                    <td className="px-4 py-3 text-ink align-top">上游临时故障</td>
                                    <td className="px-4 py-3 text-ink">稍后重试</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <div className="rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        📌 <strong className="text-navy">速查</strong>:文生图{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            POST /v1/images/generations
                        </code>{' '}
                        · 图生图{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            POST /v1/images/edits
                        </code>{' '}
                        · 模型 gpt-image-2(自适应,推荐)/ -1k / -2k / -4k · 返回 data[0].b64_json(PNG)· 按
                        token(¥1.3=$1)· 4K 超时 ≥180s + 重试 · Key 用 image2 分组。
                    </div>

                    <h3 className="m-0 mt-8 mb-2 text-base font-semibold text-navy">
                        流式返回 · stream + partial_images(可选)
                    </h3>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        加{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1 py-0.5 rounded border border-brand-border text-navy">
                            &quot;stream&quot;: true
                        </code>{' '}
                        后,接口按 OpenAI Images streaming 契约返回 SSE 事件流(
                        <code className="font-mono text-xs">Content-Type: text/event-stream</code>
                        ),官方 SDK 的流式写法可以直接用。与官方的区别只有一点:上游模型不产渐进预览,
                        <strong className="text-navy">
                            partial_image 事件里是一张固定的「生成中」占位动图(转圈),不是半成品渲染
                        </strong>
                        ;最终图只在 completed 事件里。好处是连接一开就有帧回来,慢图(max / xhigh /
                        4K,60–150s)期间不会被客户端或中间代理当成超时掐断。
                    </p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-3">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        事件(event)
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        何时 / 几次
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        data 字段
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        image_generation.partial_image
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">
                                        约 5 秒后(见下方说明),共{' '}
                                        <code className="font-mono text-xs">partial_images</code> 次(0 则没有)
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        <code className="font-mono text-xs">b64_json</code>(占位动图:png 为 APNG、webp
                                        为动态 WebP、jpeg 静态;尺寸 / 格式 / 透明与请求一致,size=auto 时按 1024×1024)、
                                        <code className="font-mono text-xs">partial_image_index</code> 0..N-1、
                                        <code className="font-mono text-xs">sequence_number</code>、size / quality /
                                        background / output_format / created_at
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        image_generation.completed
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">生成完成,1 次</td>
                                    <td className="px-4 py-3 text-ink">
                                        <code className="font-mono text-xs">b64_json</code> 最终图(或{' '}
                                        <code className="font-mono text-xs">url</code>,当 response_format=url)、
                                        <code className="font-mono text-xs">usage</code>(计费依据,与非流式相同)、size /
                                        quality / background / output_format / created_at / sequence_number
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">error</td>
                                    <td className="px-4 py-3 text-ink align-top">
                                        开流之后才发生的失败,替代 completed
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        <code className="font-mono text-xs">error.message / type / code</code>(SSE
                                        已开,HTTP 状态码已是 200,错误只在事件里)
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">: keep-alive</td>
                                    <td className="px-4 py-3 text-ink align-top">每 15 秒</td>
                                    <td className="px-4 py-3 text-ink">SSE 注释行,无 data,客户端按协议忽略即可</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mb-3 text-xs text-minor-ink leading-relaxed">
                        请求发出后的前 5 秒是报错缓冲期:这段时间内不返回响应头,也不发占位帧。如果请求在缓冲期内就失败
                        (参数错误、余额不足、上游即时不可用等),会直接返回对应的 HTTP 状态码和 JSON
                        错误体,与非流式完全一致,不产生任何 partial 帧和费用,客户端按普通失败重试即可。缓冲期过后才开始
                        SSE 并发出占位帧;此后发生的失败(如内容审核拒绝、超时)以{' '}
                        <code className="font-mono text-xs">error</code> 事件给出。
                    </p>
                    <p className="m-0 mb-3 text-xs text-minor-ink leading-relaxed">
                        「oai高价官k渠道」档的 key 例外:该档的流式由上游原生提供,不发占位动图。
                        <code className="font-mono text-xs">partial_image</code>{' '}
                        事件只在上游实际产出渐进图时出现(内容是真实的半成品画面,数量可能少于{' '}
                        <code className="font-mono text-xs">partial_images</code>,也可能没有),partial 的费用以上游返回的{' '}
                        <code className="font-mono text-xs">usage</code>{' '}
                        为准,不按帧固定加收;最终图与非流式调用完全一致。5 秒报错缓冲期同样适用。
                    </p>
                    <p className="m-0 mb-3 text-xs text-minor-ink leading-relaxed">
                        /images/edits 的事件名前缀为 <code className="font-mono text-xs">image_edit.</code>。流式只支持{' '}
                        <code className="font-mono text-xs">n = 1</code>(n &gt; 1 返 400)。计费同官方:每个 partial
                        帧加收 100 个 image output token(<code className="font-mono text-xs">partial_images: 2</code> 即{' '}
                        <code className="font-mono text-xs">usage.output_tokens</code> 比非流式多 200);不传{' '}
                        <code className="font-mono text-xs">partial_images</code>{' '}
                        则与非流式完全一致。不支持动图的查看器会显示占位图的第一帧。
                    </p>
                    <CodeBlock language="bash">
                        {`curl -N ${OPENAI_BASE}/images/generations \\
  -H "Authorization: Bearer sk-你的KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gpt-image-2",
    "prompt": "a red apple on a wooden table",
    "size": "1536x1024",
    "quality": "high",
    "stream": true,
    "partial_images": 2
  }'
# 依次收到:
# event: image_generation.partial_image   ← 约 5s 后,占位动图,index 0
# event: image_generation.partial_image   ← 占位动图,index 1
# : keep-alive                            ← 每 15s
# event: image_generation.completed       ← 最终图 b64_json + usage`}
                    </CodeBlock>
                    <CodeBlock language="python">
                        {`from openai import OpenAI
client = OpenAI(base_url="${OPENAI_BASE}", api_key="sk-你的KEY")

stream = client.images.generate(
    model="gpt-image-2",
    prompt="a red apple on a wooden table",
    size="1536x1024",
    quality="high",
    stream=True,
    partial_images=2,
)
for event in stream:
    if event.type == "image_generation.partial_image":
        show_placeholder(event.b64_json)      # 「生成中」动图,先占住画面
    elif event.type == "image_generation.completed":
        save_png(event.b64_json)              # 最终图;event.usage 为计费依据
    elif event.type == "error":
        raise RuntimeError(event.error.message)`}
                    </CodeBlock>

                    <h3 className="m-0 mt-8 mb-2 text-base font-semibold text-navy">严格模式 · Azure 标准校验(可选)</h3>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        默认对不支持的参数「尽量出图」(静默忽略 / 自动调整尺寸)。若你需要
                        <strong className="text-navy">严格对标 Azure gpt-image 行为</strong>
                        (不支持的参数明确报 400、而非静默改),给请求加一个开关即可:请求头{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            X-Silkroadai-Strict: true
                        </code>{' '}
                        或 URL 加{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            ?strict=true
                        </code>
                        。
                        <strong className="text-navy">不加这个开关 = 保持现在的宽容行为,现有代码完全不受影响。</strong>
                    </p>
                    <p className="m-0 mb-2 text-sm font-medium text-navy">开启后</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-3">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        参数
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        严格模式行为
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        output_format(webp 等)
                                    </td>
                                    <td className="px-4 py-3 text-ink">非 png / jpeg → 400(默认:静默返回 PNG)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        background=transparent
                                    </td>
                                    <td className="px-4 py-3 text-ink">→ 400(默认:静默返回不透明 PNG)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">size</td>
                                    <td className="px-4 py-3 text-ink">非法尺寸 → 400(默认:静默四舍五入),规则见下</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        output_format=jpeg
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        <strong className="text-navy">真正返回 JPEG</strong>(默认:恒返 PNG)
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <div className="mt-1 mb-3 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        📐 <strong className="text-navy">合规尺寸规则</strong>:宽、高都是{' '}
                        <strong className="text-navy">16 的倍数</strong> · 长边{' '}
                        <strong className="text-navy">1024~3840</strong> · 短边{' '}
                        <strong className="text-navy">≤ 2160</strong> · 长宽比{' '}
                        <strong className="text-navy">≤ 3:1</strong>。
                        <br />
                        合规例:1024x1024 / 1536x1024 / 3072x1024 / 3840x2160;非法例:3200x1024(比例 &gt;
                        3:1)、3840x2176(短边 &gt; 2160)、1024x641(非 16 倍数)。
                    </div>
                    <CodeBlock language="bash">
                        {`# 严格模式:非法参数直接 400,不再静默出图
curl ${OPENAI_BASE}/images/generations \\
  -H "Authorization: Bearer sk-你的KEY" \\
  -H "X-Silkroadai-Strict: true" \\
  -H "Content-Type: application/json" \\
  -d '{ "model": "gpt-image-2", "prompt": "...", "size": "3200x1024" }'
# → 400  invalid size '3200x1024': aspect ratio must be within 3:1

# output_format=jpeg 在严格模式下真正返回 JPEG(也可用 ?strict=true 开关)
curl "${OPENAI_BASE}/images/generations?strict=true" \\
  -H "Authorization: Bearer sk-你的KEY" -H "Content-Type: application/json" \\
  -d '{ "model": "gpt-image-2", "prompt": "...", "output_format": "jpeg" }'`}
                    </CodeBlock>

                    {/* gpt-image-2.5 flare / sunburst — 官方直通,5 档 quality(2026-09-09 上线) */}
                    <h3 className="m-0 mt-8 mb-2 text-base font-semibold text-navy">
                        新增 · gpt-image-2.5(flare / sunburst)· 官方 5 档 quality
                    </h3>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        OpenAI 官方 gpt-image-2.5 两款模型已接入,调用方式与 gpt-image-2{' '}
                        <strong className="text-navy">完全一致</strong>(同样的{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/images/generations
                        </code>{' '}
                        与{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/images/edits
                        </code>{' '}
                        · 文生图 / 图生图自动分流 · b64_json 或{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            {`"response_format":"url"`}
                        </code>{' '}
                        · size / background=transparent / output_format 同样支持),只把{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            model
                        </code>{' '}
                        换成{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            gpt-image-2.5-flare
                        </code>{' '}
                        或{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            gpt-image-2.5-sunburst
                        </code>{' '}
                        即可。
                    </p>
                    <div className="mt-1 mb-3 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        ✨ <strong className="text-navy">相比 gpt-image-2 的两点区别</strong>:①{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            quality
                        </code>{' '}
                        从 3 档扩为 <strong className="text-navy">5 档:low / medium / high / xhigh / max</strong>
                        (+auto);画质与 token 成本逐档递增。② flare 与 sunburst{' '}
                        <strong className="text-navy">同 token 数、同价</strong>,区别是 sunburst 出图更精细但更慢 ——
                        追求质量选 sunburst,追求速度选 flare。计价口径不变:
                        <strong className="text-navy">按官方真实 token 用量结算</strong>,响应{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            usage
                        </code>{' '}
                        即真实用量,可对官方计算器核对。
                    </div>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-3">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        quality
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        1024×1024 输出 token
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        画质
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {(
                                    [
                                        ['low', '196', '草稿 / 缩略'],
                                        ['medium', '439', '常规'],
                                        ['high', '1,756', '精细(默认推荐)'],
                                        ['xhigh', '3,122', '高精细'],
                                        ['max', '7,024', '最高(最慢)'],
                                        ['auto', '= low(196)', '未指定时'],
                                    ] as const
                                ).map(([q, tok, note]) => (
                                    <tr key={q} className="border-b border-brand-border last:border-0">
                                        <td className="px-4 py-3 font-mono text-xs text-navy align-top">{q}</td>
                                        <td className="px-4 py-3 text-ink align-top">{tok}</td>
                                        <td className="px-4 py-3 text-ink">{note}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mb-3 text-xs text-minor-ink leading-relaxed">
                        表为 1024×1024 各档输出 token(官方计算器值);其它尺寸按官方公式随像素与档位变化,响应{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1 py-0.5 rounded border border-brand-border text-navy">
                            usage.output_tokens
                        </code>{' '}
                        为准。max / xhigh 大图耗时较长(可达 60–150s),超时请设 ≥180s;需高分辨率同样支持到官方上限 (总像素
                        ≤ 8.29MP,如 2880×2880 / 3840×2160)。
                    </p>
                    <CodeBlock language="bash">
                        {`# gpt-image-2.5:文生图,quality 支持 low/medium/high/xhigh/max
curl ${OPENAI_BASE}/images/generations \\
  -H "Authorization: Bearer sk-你的KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gpt-image-2.5-sunburst",
    "prompt": "a golden retriever puppy on pavement, detailed fur",
    "size": "1024x1024",
    "quality": "xhigh"
  }'
# 图生图同 gpt-image-2:发到 /images/edits 带参考图,或 /images/generations 带 image_url`}
                    </CodeBlock>
                    <div className="mt-3 rounded-lg border-l-4 border-brand-border bg-paper-muted px-4 py-3 text-sm text-ink">
                        🔑 <strong className="text-navy">Key 分组</strong>:gpt-image-2.5 需用
                        <strong className="text-navy">「az image 2 大客户」档</strong>的 API Key;若你的 Key 调用报
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            model_not_found
                        </code>{' '}
                        请联系客服开通该档。
                    </div>

                    {/* gpt-image-2.6 flare / sunburst — 2026-11-06 上线,三档 quality */}
                    <h3 className="m-0 mt-8 mb-2 text-base font-semibold text-navy">
                        新增 · gpt-image-2.6(flare / sunburst)· 三档 quality
                    </h3>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        调用方式与 gpt-image-2.5 相同,把{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            model
                        </code>{' '}
                        换成{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            gpt-image-2.6-flare
                        </code>{' '}
                        或{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            gpt-image-2.6-sunburst
                        </code>{' '}
                        即可。token 按官方 2.6 口径计:网格与 2.5 相同,low 再乘 4.2、medium 再乘 3.3,high 及以上不变,例如
                        1024×1024 的 low 为 824、medium 为 1449、high 为 1756。
                    </p>
                    <div className="mt-1 mb-3 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        ⚠️ <strong className="text-navy">与 2.5 的区别</strong>:① 2.6 只有{' '}
                        <strong className="text-navy">low / medium / high</strong> 三档。传{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            xhigh
                        </code>{' '}
                        或{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            max
                        </code>{' '}
                        不报错,响应里的{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            quality
                        </code>{' '}
                        和计费按你请求的档位。② flare 在 high、xhigh、max 档耗时约 60 秒。
                    </div>
                    <p className="text-sm text-ink mb-2">
                        <strong className="text-navy">生成 GIF 动图</strong>:传{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            {'"output_format": "gif"'}
                        </code>
                        ,响应在{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            data[].b64_json
                        </code>{' '}
                        里返回 GIF 字节,回显{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            {'output_format: "gif"'}
                        </code>
                        。不传 size 时输出 512×512。
                    </p>
                    <ul className="text-sm text-ink mb-3 list-disc pl-5 space-y-1">
                        <li>
                            <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                frame_count
                            </code>
                            :2–16,默认 9。
                        </li>
                        <li>
                            <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                frame_duration_ms
                            </code>
                            :每帧毫秒数,最小 20,默认 200。
                        </li>
                        <li>
                            尺寸:512×512 到 816×816 可用;1024×1024 放不下拼图,返回 400。13 帧及以上也可能因此返回 400。
                        </li>
                        <li>
                            计费:帧排成一张拼图生成,按拼图尺寸计 output token,不按单帧。2–8 帧排 4×2、9 帧排 3×3、10–12
                            帧排 4×3、13–16 帧排 4×4。512×512 的 low 档:2–8 帧 555、9 帧 1172、10–12 帧 1038、13–16 帧
                            1668。请求 GIF 时 input token 固定多 22。
                        </li>
                        <li>GIF 不支持流式、蒙版和 output_compression,也不保证携带 C2PA 内容凭证。</li>
                        <li>
                            透明背景仅 <strong className="text-navy">oai高价官k渠道</strong> 分组可用,其它分组返回 400。
                        </li>
                        <li>
                            改图接口也能输出 GIF,默认 9 帧、200 毫秒,frame_count 和 frame_duration_ms 都可传。
                            <strong className="text-navy">oai高价官k渠道</strong> 分组与官方一致,frame_count
                            2–16;其它分组 frame_count 为 2–9(从 9 帧动画里均匀取帧,动作相同,节奏更粗),传 10–16 返回 400;
                            frame_duration_ms 各分组都与官方一致。计费按你请求的帧数。
                        </li>
                        <li>
                            <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                complexity
                            </code>
                            :low / medium / high,PNG、WebP、JPEG、GIF 都可传。
                        </li>
                    </ul>
                    <p className="text-sm text-ink mb-2">
                        <strong className="text-navy">生成 SVG</strong>:文生图和改图都支持。模型先画一张参考图,再由
                        svg.model 指定的文本模型照着它写出 SVG 代码。
                    </p>
                    <ul className="text-sm text-ink mb-3 list-disc pl-5 space-y-1">
                        <li>
                            JSON 请求传{' '}
                            <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                {'"output_format": "svg"'}
                            </code>{' '}
                            和{' '}
                            <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                {'"svg": {"model": "gpt-5.5"}'}
                            </code>
                            ,缺少 svg.model 返回 400。multipart 改图把字段写成{' '}
                            <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                svg[model]
                            </code>
                            。
                        </li>
                        <li>SVG 文本经 base64 编码后放在 data[0].b64_json。</li>
                        <li>
                            响应另带{' '}
                            <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                svg_usage
                            </code>
                            ,列出生成 SVG 所用模型和 token 数,这部分按该模型的价格计费;usage 是参考图的 token。
                        </li>
                        <li>
                            svg.model 必须是你的分组里能调用的模型,否则返回 400。可选{' '}
                            <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                                {'"svg": {"reasoning": {"effort": "low"}}'}
                            </code>
                            ,取值 none / minimal / low / medium / high / xhigh / max,不传用该模型默认值。
                        </li>
                        <li>复杂画面的 SVG 代码较长,整次请求可能需要 1–2 分钟,请把客户端超时设长一些。</li>
                        <li>只支持 n=1,不支持流式和 output_compression。</li>
                        <li>size 的像素下限与普通出图相同,512×512 返回 400。不传 size 时尺寸由模型决定。</li>
                    </ul>
                </section>

                {/* ─── 14 · 异步生图 · 大图/批量免超时 ─── */}
                <section id="api-async-image" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">14</span>
                            异步生图 · 大图/批量免超时
                        </h2>
                    </div>
                    <p className="m-0 mb-4 text-sm text-ink leading-relaxed">
                        4K / 高质量图生成可能耗时 1–4 分钟,同步长连接容易在你或中间层(反向代理 / 云网关)撞
                        <strong className="text-navy">超时</strong>。异步模式:提交
                        <strong className="text-navy">秒回一个 task_id</strong>(不占长连接),之后用 task_id
                        <strong className="text-navy">轮询</strong>结果,或配一个{' '}
                        <strong className="text-navy">webhook</strong> 让我们在完成时主动回调你。对所有走{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/images/*
                        </code>{' '}
                        的模型都生效(gpt-image-2、Gemini 生图等),文生图 / 图生图都支持。
                    </p>

                    <div className="mt-1 mb-4 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        🔀 <strong className="text-navy">用法</strong>:在原来的图片接口后加一个 query 参数{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            ?async=true
                        </code>{' '}
                        即可 —— 请求 body 和同步调用<strong className="text-navy">完全一样</strong>
                        ,只是返回从「图片」变成「task_id」。
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">三个接口</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        接口
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        作用
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        POST /v1/images/generations?async=true
                                    </td>
                                    <td className="px-4 py-3 text-ink">文生图,提交 → 秒回 task_id</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        POST /v1/images/edits?async=true
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        图生图(multipart:image + prompt + model),提交 → 秒回 task_id
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        GET /v1/images/tasks/{'{task_id}'}
                                    </td>
                                    <td className="px-4 py-3 text-ink">查询结果:IN_PROGRESS / SUCCESS / FAILURE</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">Query 参数</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        参数
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        必填
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">async</td>
                                    <td className="px-4 py-3 text-ink align-top">✓</td>
                                    <td className="px-4 py-3 text-ink">
                                        填{' '}
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            true
                                        </code>{' '}
                                        启用异步(不填 = 原同步行为不变)
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">webhook</td>
                                    <td className="px-4 py-3 text-ink align-top">—</td>
                                    <td className="px-4 py-3 text-ink">
                                        公网 http(s) 回调地址;任务完成时我们 POST 结果过去(见下方 webhook 段)
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mb-4 text-xs text-minor-ink">
                        body 参数(model / prompt / size / quality / image …)与同步接口完全一致,见上一章。
                    </p>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">调用示例(curl)</p>
                    <CodeBlock language="bash">
                        {`# ① 提交(文生图;图生图用 /v1/images/edits + multipart,加同一个 ?async=true)
curl "${OPENAI_BASE}/images/generations?async=true" \\
  -H "Authorization: Bearer sk-你的KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "model": "gpt-image-2", "prompt": "一只在炒菜的小猫", "size": "1024x1024" }'
# → { "code":"success", "data":{ "task_id":"3dad96708a77…", "status":"IN_PROGRESS" } }

# ② 轮询(每几秒一次,直到 status = SUCCESS / FAILURE)
curl "${OPENAI_BASE}/images/tasks/3dad96708a77…" \\
  -H "Authorization: Bearer sk-你的KEY"`}
                    </CodeBlock>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">查询响应结构</p>
                    <CodeBlock language="json">
                        {`{
  "code": "success",
  "data": {
    "task_id": "3dad96708a77485e97ac7ef652796d7b",
    "status": "SUCCESS",              // IN_PROGRESS / SUCCESS / FAILURE
    "fail_reason": "",                // FAILURE 时填失败原因
    "submit_time": 1758993864,
    "finish_time": 1758993885,
    "progress": "100%",
    "data": {                         // ← 内层 = 标准图片结果
      "data": [ { "url": "https://images.silkroadai.io/gen/xxxx.png" } ],
      "model": "gpt-image-2",
      "created": 1758993885
    }
  }
}
// 成功后图片 URL 在 data.data.data[0].url`}
                    </CodeBlock>

                    <p className="m-0 mb-2 mt-4 text-sm font-medium text-navy">Python(提交 + 轮询封装)</p>
                    <CodeBlock language="python">
                        {`import time, requests
BASE = "https://ai.silkroadai.io/v1"
H = {"Authorization": "Bearer sk-你的KEY"}

# 提交
task_id = requests.post(
    f"{BASE}/images/generations?async=true", headers=H,
    json={"model": "gpt-image-2", "prompt": "一只在炒菜的小猫", "size": "1024x1024"},
).json()["data"]["task_id"]

# 轮询
while True:
    d = requests.get(f"{BASE}/images/tasks/{task_id}", headers=H).json()["data"]
    if d["status"] == "SUCCESS":
        print("图片:", d["data"]["data"][0]["url"]); break
    if d["status"] == "FAILURE":
        print("失败:", d["fail_reason"]); break
    time.sleep(3)`}
                    </CodeBlock>

                    <h3 className="m-0 mt-6 mb-2 text-base font-semibold text-navy">webhook 回调(可选,免轮询)</h3>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        提交时带上{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            &amp;webhook=你的公网地址
                        </code>
                        ,任务完成时(成功或失败)我们会向该地址 POST 一份结果,你就不用轮询了:
                    </p>
                    <CodeBlock language="bash">
                        {`curl "${OPENAI_BASE}/images/generations?async=true&webhook=https://你的域名/callback" \\
  -H "Authorization: Bearer sk-你的KEY" -H "Content-Type: application/json" \\
  -d '{ "model": "gpt-image-2", "prompt": "一只在炒菜的小猫" }'`}
                    </CodeBlock>
                    <p className="m-0 mb-2 mt-3 text-sm text-ink leading-relaxed">我们 POST 到你 webhook 的内容:</p>
                    <CodeBlock language="json">
                        {`{
  "topic": "image_task_completed",
  "data": { /* 与查询响应的 data 完全一致:含 status、fail_reason、data.data[0].url 等 */ }
}`}
                    </CodeBlock>
                    <p className="m-0 mt-3 mb-4 text-xs text-minor-ink">
                        webhook 必须是<strong className="text-navy">公网 http(s) 地址</strong>(不接受 localhost / 内网
                        IP,提交时会 400 拒绝)。投递失败自动重试 3 次;webhook
                        只是通知,任务结果始终可用上面的查询接口拿到。
                    </p>

                    <div className="rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        📌 <strong className="text-navy">速查</strong>:图片接口后加{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            ?async=true
                        </code>{' '}
                        → 秒回{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            task_id
                        </code>{' '}
                        →{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            GET /v1/images/tasks/{'{task_id}'}
                        </code>{' '}
                        轮询(或加{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            &amp;webhook=
                        </code>{' '}
                        收回调)· 图在{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            data.data.data[0].url
                        </code>{' '}
                        · Key 用你在 /keys 拿的即可 · Gemini 生图填对应 model 名,不要用原生 /v1beta。
                    </div>
                </section>

                {/* ─── 15 · 计费 · 账户 · 网络 ─── */}
                <section id="api-billing" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">15</span>
                            计费 · 账户 · 网络
                        </h2>
                    </div>
                    <ul className="list-none p-0 m-0 grid grid-cols-1 gap-2 text-sm mb-4">
                        <li className="flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3">
                            <span className="text-muted-ink min-w-[120px] text-xs uppercase tracking-wide">
                                实时余额
                            </span>
                            <span className="text-ink">
                                <Link href="/balance" className="text-navy font-medium hover:text-brand-accent">
                                    /balance
                                </Link>{' '}
                                —— 余额 + 累计消费
                            </span>
                        </li>
                        <li className="flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3">
                            <span className="text-muted-ink min-w-[120px] text-xs uppercase tracking-wide">充值</span>
                            <span className="text-ink">
                                <Link href="/pay" className="text-navy font-medium hover:text-brand-accent">
                                    /pay
                                </Link>{' '}
                                —— 支付宝 / 微信 / Stripe
                            </span>
                        </li>
                        <li className="flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3">
                            <span className="text-muted-ink min-w-[120px] text-xs uppercase tracking-wide">
                                用量明细
                            </span>
                            <span className="text-ink">
                                <Link href="/usage" className="text-navy font-medium hover:text-brand-accent">
                                    /usage
                                </Link>{' '}
                                —— 按模型 / token / 日期
                            </span>
                        </li>
                    </ul>

                    {/* 用 API 查余额(2026-06 客户支援)。注意:/balance 是【网页】控制台页面;
                        脚本 / 监控要用 /v1/balance(本节),鉴权用调模型的同一个 sk- key。 */}
                    <h3 className="m-0 mt-6 mb-2 text-base font-semibold text-navy">用 API 查询余额</h3>
                    <div className="mb-4 rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        💡 想用脚本 / 监控查余额,请用下面的{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /v1/balance
                        </code>{' '}
                        ——<strong className="text-navy">不是</strong>上面的{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            /balance
                        </code>{' '}
                        网页。鉴权用你的 API Key(<code className="font-mono text-xs">sk-…</code>),和调用模型同一个。
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">① 查余额(推荐,直接返回人民币)</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/balance \\
  -H "Authorization: Bearer sk-…"`}
                    </CodeBlock>
                    <CodeBlock language="json">
                        {`{
  "object": "balance",
  "currency": "CNY",
  "balance_cny": 268.46,
  "used_cny": 951.54,
  "balance_usd": 38.35
}`}
                    </CodeBlock>
                    <p className="m-0 mt-3 mb-2 text-xs text-minor-ink leading-relaxed">
                        <code className="font-mono text-xs">balance_cny</code> = 可用余额(¥)·{' '}
                        <code className="font-mono text-xs">used_cny</code> =
                        累计消费(¥,已扣视频等失败任务的退款,与控制台「概览」一致)·{' '}
                        <code className="font-mono text-xs">balance_usd</code> = 余额折算美元。
                    </p>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">Python</p>
                    <CodeBlock language="python">
                        {`import requests

r = requests.get(
    "${OPENAI_BASE}/balance",
    headers={"Authorization": "Bearer sk-…"},
)
data = r.json()
print(f"余额 ¥{data['balance_cny']} · 已用 ¥{data['used_cny']}")`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">
                        ② OpenAI 兼容接口(给现成余额工具用,零改动)
                    </p>
                    <p className="m-0 mb-2 text-xs text-minor-ink leading-relaxed">
                        很多客户端 / 余额监控工具按 OpenAI 老接口查额度,我们也兼容。余额 ={' '}
                        <code className="font-mono text-xs">hard_limit_usd − total_usage / 100</code>(单位美元)。
                    </p>
                    <CodeBlock language="bash">
                        {`# 总额度(美元)
curl ${OPENAI_BASE}/dashboard/billing/subscription \\
  -H "Authorization: Bearer sk-…"
# → {"hard_limit_usd": 174.29, ...}

# 已用(美分)
curl ${OPENAI_BASE}/dashboard/billing/usage \\
  -H "Authorization: Bearer sk-…"
# → {"total_usage": 13593}   # = $135.93`}
                    </CodeBlock>
                    <p className="m-0 mt-3 mb-4 text-xs text-minor-ink leading-relaxed">
                        Key 无效 / 停用返 <code className="font-mono text-xs">401</code>。余额实时(约 60 秒缓存)。⚠️
                        这些是查询接口,<strong className="text-navy">不要</strong>用 GET{' '}
                        <code className="font-mono text-xs">/balance</code>(无 v1 前缀)——那是网页,会返回 HTML。
                    </p>

                    <p className="m-0 text-xs text-minor-ink leading-relaxed">
                        网络:接入点 <code className="font-mono text-xs">ai.silkroadai.io</code> 多区域
                        CDN,国内通常可直连。流式调用对网络稳定性敏感,丢包可能导致 502 —— 频繁出错时可尝试关闭{' '}
                        <code className="font-mono text-xs">stream</code>,或换用更稳定的线路。排查时把响应里的{' '}
                        <code className="font-mono text-xs">request_id</code> 发给客服可快速定位。
                    </p>
                </section>

                <section id="seedance" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">16</span>
                            Seedance 2.0 · 视频生成
                        </h2>
                    </div>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        Seedance 2.0 <strong className="text-navy">全能视频生成</strong>(即梦 / Sora 体系)—— 文生 / 图生
                        / 多图组合 / 首帧·首尾帧 / 参考视频 / 参考音频,一个接口全包。
                        <strong className="text-navy">异步</strong>:提交拿{' '}
                        <code className="font-mono text-xs">task_id</code>,轮询到{' '}
                        <code className="font-mono text-xs">SUCCESS</code> 取视频。走{' '}
                        <code className="font-mono text-xs">/v1/video/generations</code>(不是{' '}
                        <code className="font-mono text-xs">/v1/chat/completions</code>,后者 404)。
                    </p>
                    <div className="rounded-lg border border-brand-border bg-paper-muted px-4 py-3 mb-4 text-sm text-ink leading-relaxed">
                        ⚠️ 需先在「API 密钥」页创建一把 <strong className="text-navy">「seedance逆向低价」档</strong> 的
                        key(创建密钥时在档次里选它)。该 key 专用于下列{' '}
                        <code className="font-mono text-xs">seedance-2.0-720</code> /{' '}
                        <code className="font-mono text-xs">seedance-2.0-1080</code> 模型;调别的模型请用默认档 key。
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">模型与价格(按视频秒数)</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-2">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        模型
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        分辨率
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        价格
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        10 秒 / 15 秒
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        seedance-2.0-720
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">720P</td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">¥0.60 / 秒</td>
                                    <td className="px-4 py-3 text-ink align-top">¥6.00 / ¥9.00</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        seedance-2.0-1080
                                    </td>
                                    <td className="px-4 py-3 text-ink align-top">1080P</td>
                                    <td className="px-4 py-3 text-navy align-top font-medium">¥0.72 / 秒</td>
                                    <td className="px-4 py-3 text-ink align-top">¥7.20 / ¥10.80</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mb-5 text-xs text-minor-ink">
                        按视频秒数计费;<code className="font-mono text-xs">seconds</code> 控制时长,当前支持{' '}
                        <code className="font-mono text-xs">10</code> / <code className="font-mono text-xs">15</code>
                        (字符串)。分辨率由模型名决定。
                    </p>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">1) 提交任务(文生视频)</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations \\
  -H "Authorization: Bearer 你的key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "seedance-2.0-720",
    "prompt": "霓虹雨夜街头的电影感跟拍镜头,缓慢推进,35mm 颗粒",
    "aspect_ratio": "16:9",
    "seconds": "10"
  }'
# → { "task_id": "task_xxx", "object": "video", "status": "queued" }`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">2) 轮询直到完成</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations/task_xxx -H "Authorization: Bearer 你的key"
# status: in_progress … 几分钟后 "status": "completed"
# 视频直链在响应的 video_url 字段(公网 .mp4)`}
                    </CodeBlock>
                    <div className="rounded-lg border border-brand-border bg-paper-muted px-4 py-3 mt-3 text-sm text-ink leading-relaxed">
                        ⚠️ <strong className="text-navy">务必轮询到 status 变 completed / SUCCESS 再取视频</strong>。
                        生成中(<code className="font-mono text-xs">in_progress</code>)时{' '}
                        <code className="font-mono text-xs">video_url</code> 为空(或临时链),
                        <strong className="text-navy">取了也打不开</strong> —— 这是「扣钱没出片」最常见的原因。完成后{' '}
                        <code className="font-mono text-xs">video_url</code> 是我们的公网永久直链,可直接播放 / 下载。
                    </div>

                    <p className="m-0 mt-5 mb-2 text-sm font-medium text-navy">参数总表</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-2">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        参数
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        必填
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">model</td>
                                    <td className="px-4 py-2.5 text-ink">必填</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        seedance-2.0-720(720P)/ seedance-2.0-1080(1080P)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">prompt</td>
                                    <td className="px-4 py-2.5 text-ink">必填</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        画面提示词;多素材时用 <code className="font-mono text-xs">@Image1</code> /{' '}
                                        <code className="font-mono text-xs">@Video1</code> /{' '}
                                        <code className="font-mono text-xs">@Audio1</code> 显式指代(见下)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">aspect_ratio</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">16:9(默认)/ 9:16 / 1:1 / 4:3 / 3:4 / 21:9</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">seconds</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        时长(字符串),<code className="font-mono text-xs">{'"10"'}</code> /{' '}
                                        <code className="font-mono text-xs">{'"15"'}</code>,默认 10
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">image_url</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">单张参考图(URL 或 base64 dataURL)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">reference_image_urls</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        多张参考图数组(≤9),<code className="font-mono text-xs">@ImageN</code> 对应第 N
                                        张
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">reference_videos</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">参考视频数组(≤3,总时长 ≤15s)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">
                                        audio_url / reference_audios
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        参考音频(≤3,mp3/wav/m4a 等),
                                        <strong className="text-navy">需同时带 ≥1 个参考视频或参考图</strong>
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">
                                        video_config.reference_mode
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        auto(默认,多图参考)/ start_frame(正好 1 图=首帧)/ start_end(正好 2 图=首尾帧)
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <p className="m-0 mt-5 mb-2 text-sm font-medium text-navy">@ 引用语法(多素材必读)</p>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        多素材组合时,模型靠 prompt 里的 @ 标记识别每个素材的角色:{' '}
                        <code className="font-mono text-xs">@Image1</code> = reference_image_urls 第 1 张、
                        <code className="font-mono text-xs">@Video1</code> = reference_videos 第 1 个、
                        <code className="font-mono text-xs">@Audio1</code> = reference_audios 第 1 个,依此类推。
                        <strong className="text-navy">不显式 @ 指代,模型会瞎猜哪张图是什么。</strong>
                    </p>

                    <p className="m-0 mt-5 mb-2 text-sm font-medium text-navy">玩法示例</p>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">1) 图生视频(单图)</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations \\
  -H "Authorization: Bearer 你的key" -H "Content-Type: application/json" \\
  -d '{ "model": "seedance-2.0-720", "prompt": "@Image1 的人物开始走路,镜头跟随推进", "seconds": "10",
        "image_url": "https://你的图床/start.jpg" }'`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">2) 多图组合(角色 + 场景,@ 引用)</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations \\
  -H "Authorization: Bearer 你的key" -H "Content-Type: application/json" \\
  -d '{ "model": "seedance-2.0-1080",
        "prompt": "@Image1 的角色,在 @Image2 的场景里跳舞,宽银幕镜头",
        "aspect_ratio": "21:9", "seconds": "15",
        "reference_image_urls": ["https://你的图床/role.jpg", "https://你的图床/scene.jpg"] }'`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">3) 首帧(start_frame,正好 1 张图)</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations \\
  -H "Authorization: Bearer 你的key" -H "Content-Type: application/json" \\
  -d '{ "model": "seedance-2.0-720", "prompt": "从这个画面开始,镜头缓慢推进,人物转身", "seconds": "10",
        "image_url": "https://你的图床/start.jpg", "video_config": { "reference_mode": "start_frame" } }'`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">4) 首尾帧(start_end,正好 2 张图)</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations \\
  -H "Authorization: Bearer 你的key" -H "Content-Type: application/json" \\
  -d '{ "model": "seedance-2.0-720", "prompt": "从第一张画面平滑过渡到第二张,自然运镜", "seconds": "10",
        "reference_image_urls": ["https://你的图床/first.jpg", "https://你的图床/last.jpg"],
        "video_config": { "reference_mode": "start_end" } }'`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">
                        5) 全能参考(图 + 视频 + 音频,卡点 / 配乐)
                    </p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations \\
  -H "Authorization: Bearer 你的key" -H "Content-Type: application/json" \\
  -d '{ "model": "seedance-2.0-720",
        "prompt": "@Image1 角色随 @Audio1 的节奏起舞,运镜参考 @Video1", "seconds": "15",
        "reference_image_urls": ["https://你的图床/role.jpg"],
        "reference_videos": ["https://你的视频/camera.mp4"],
        "audio_url": "https://你的音频/track.mp3" }'`}
                    </CodeBlock>
                    <p className="m-0 mt-2 text-xs text-minor-ink">
                        用音频(<code className="font-mono text-xs">audio_url</code> /{' '}
                        <code className="font-mono text-xs">reference_audios</code>)时
                        <strong className="text-navy">必须同时带 ≥1 个参考视频或参考图</strong>(不可纯音频),否则报错。
                    </p>

                    <p className="m-0 mt-5 mb-2 text-sm font-medium text-navy">Python 完整示例(提交 + 轮询)</p>
                    <CodeBlock language="python">
                        {`import time, requests

BASE = "${OPENAI_BASE}/video/generations"
H = {"Authorization": "Bearer 你的key", "Content-Type": "application/json"}

task = requests.post(BASE, headers=H, json={
    "model": "seedance-2.0-720",
    "prompt": "一只橘猫在窗台上伸懒腰,慢镜头,暖色调",
    "aspect_ratio": "16:9", "seconds": "10",
}).json()
tid = task.get("task_id") or task.get("id")

def pick(d):  # 递归找视频直链
    out = None
    def w(n):
        nonlocal out
        if isinstance(n, dict):
            v = n.get("video_url")
            if isinstance(v, str) and v.startswith("http") and not out: out = v
            for x in n.values(): w(x)
        elif isinstance(n, list):
            for x in n: w(x)
    w(d); return out

for _ in range(120):  # 最多约 16 分钟
    r = requests.get(f"{BASE}/{tid}", headers=H).json()
    st = str(r.get("data", {}).get("status") or r.get("status") or "").lower()
    if st in ("completed", "success", "failed", "failure"):
        print(st, "→", pick(r)); break
    time.sleep(8)`}
                    </CodeBlock>

                    <p className="m-0 mt-5 mb-2 text-sm font-medium text-navy">常见问题</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        现象
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        原因 / 解决
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">无可用渠道 / 模型不存在</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        key 不是「seedance逆向低价」档,或模型名拼错(只有 seedance-2.0-720 / -1080)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">seconds 报错 / 不生效</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        必须是字符串,且只能 <code className="font-mono text-xs">{'"10"'}</code> /{' '}
                                        <code className="font-mono text-xs">{'"15"'}</code>
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">多图但角色错乱</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        prompt 里用 @Image1 / @Image2 显式指代每张图
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">音频报错</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        2.0 系用音频时须同时带至少 1 个参考视频或参考图(2.5 可纯音频)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">视频链接过段时间失效</td>
                                    <td className="px-4 py-2.5 text-ink">临时直链,拿到尽快转存到自己存储</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">任务很久仍生成中</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        高峰排队正常,1080P 更慢;耐心轮询,别频繁重建
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 text-navy">偶发 5xx</td>
                                    <td className="px-4 py-2.5 text-ink">上游波动,稍后重试</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </section>

                <section id="seedance-overseas" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">17</span>
                            Seedance 海外满血 · 高质量视频
                        </h2>
                    </div>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        即梦 Seedance 2.0 <strong className="text-navy">官方满血源</strong>(质量优先,与上方普通 Seedance
                        是两套独立的源与价格)。支持
                        <strong className="text-navy">文生 / 图生 / 首尾帧 / 参考音频</strong>,异步接口(提交 →
                        轮询),按视频秒数计费。
                    </p>
                    <div className="rounded-lg border border-brand-border bg-paper-muted px-4 py-3 mb-4 text-sm text-ink leading-relaxed">
                        ⚠️ 需先在「API 密钥」页创建一把 <strong className="text-navy">「seedance海外满血」档</strong> 的
                        key(创建密钥时在档次里选它)。该 key 专用于下列{' '}
                        <code className="font-mono text-xs">dreamina-seedance-2-0-*</code> 模型;调别的模型请用默认档
                        key。
                    </div>

                    <div className="rounded-lg border border-brand-border bg-paper-muted px-4 py-3 mb-4 text-sm text-ink leading-relaxed">
                        🔊 <strong className="text-navy">视频默认带声音</strong>:Seedance 2.0 会为画面自动生成 AI 环境音
                        / 音效,<strong className="text-navy">默认开启且不额外收费</strong>。 不想要声音时传{' '}
                        <code className="font-mono text-xs">{'"generate_audio": false'}</code>
                        ;想让画面跟随你指定的音频(唱歌 / 卡点)见下方「参考音频」玩法。注意:上方
                        <strong className="text-navy">普通 Seedance</strong>
                        是另一套独立的源,是否有声以那套源为准 —— 要稳定有声请用本节的{' '}
                        <code className="font-mono text-xs">dreamina-seedance-2-0-*</code>。
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">模型与价格(按视频秒数)</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-2">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        模型(文生 / 图生·首尾帧·音频用 -ref)
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        分辨率
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        文生 ¥/秒
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        带图(-ref)¥/秒
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">
                                        dreamina-seedance-2-0-480p[-ref]
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">480P</td>
                                    <td className="px-4 py-2.5 text-navy">¥0.43</td>
                                    <td className="px-4 py-2.5 text-navy">¥0.27</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">
                                        dreamina-seedance-2-0-720p[-ref]
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">720P</td>
                                    <td className="px-4 py-2.5 text-navy">¥0.93</td>
                                    <td className="px-4 py-2.5 text-navy">¥0.57</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">
                                        dreamina-seedance-2-0-1080p[-ref]
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">1080P</td>
                                    <td className="px-4 py-2.5 text-navy">¥2.31</td>
                                    <td className="px-4 py-2.5 text-navy">¥1.41</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">
                                        dreamina-seedance-2-0-4k[-ref]
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">4K</td>
                                    <td className="px-4 py-2.5 text-navy">¥4.45</td>
                                    <td className="px-4 py-2.5 text-navy">¥2.67</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">
                                        dreamina-seedance-2-0-fast-480p[-ref]
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">480P 快</td>
                                    <td className="px-4 py-2.5 text-navy">¥0.35</td>
                                    <td className="px-4 py-2.5 text-navy">¥0.20</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">
                                        dreamina-seedance-2-0-fast-720p[-ref]
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">720P 快</td>
                                    <td className="px-4 py-2.5 text-navy">¥0.75</td>
                                    <td className="px-4 py-2.5 text-navy">¥0.44</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mb-5 text-xs text-minor-ink">
                        纯文字用不带 <code className="font-mono text-xs">-ref</code> 的;带图 / 首尾帧 / 音频用带{' '}
                        <code className="font-mono text-xs">-ref</code> 的(更便宜)。
                        <code className="font-mono text-xs">duration</code> 控制秒数(默认 4)。
                    </p>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">1) 文生视频</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations \\
  -H "Authorization: Bearer sk-你的海外满血KEY" -H "Content-Type: application/json" \\
  -d '{ "model": "dreamina-seedance-2-0-720p", "prompt": "一只橘猫在窗台伸懒腰,暖色调", "duration": 5 }'`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">2) 图生 / 参考生(-ref + image)</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations -H "Authorization: Bearer sk-你的海外满血KEY" \\
  -H "Content-Type: application/json" -d '{ "model": "dreamina-seedance-2-0-720p-ref",
  "prompt": "镜头缓缓推进,画面动起来", "duration": 5, "image": "https://你的图床/photo.jpg" }'
# image 支持 http 链接或 base64 data URL;多图用 images:[...](≤9);也兼容 image_url / reference_image_urls`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">
                        3) 首尾帧过渡(-ref + first_frame/last_frame)
                    </p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations -H "Authorization: Bearer sk-你的海外满血KEY" \\
  -H "Content-Type: application/json" -d '{ "model": "dreamina-seedance-2-0-720p-ref",
  "prompt": "从第一张平滑过渡到第二张", "duration": 5,
  "first_frame": "https://你的图床/first.jpg", "last_frame": "https://你的图床/last.jpg" }'`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">4) 参考音频(-ref + image + audio_url)</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations -H "Authorization: Bearer sk-你的海外满血KEY" \\
  -H "Content-Type: application/json" -d '{ "model": "dreamina-seedance-2-0-720p-ref",
  "prompt": "这个人随节奏唱歌", "duration": 5, "image": "https://你的图床/singer.jpg",
  "audio_url": "https://你的音频/song.mp3" }'
# 2.0 系用音频时须同时带 ≥1 个参考视频或图(2.5 可纯音频)`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">5) 参考视频(-ref + reference_videos)</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations -H "Authorization: Bearer sk-你的海外满血KEY" \\
  -H "Content-Type: application/json" -d '{ "model": "dreamina-seedance-2-0-720p-ref",
  "prompt": "运镜参考 @Video1,把场景换成雪天", "duration": 5,
  "reference_videos": ["https://你的视频/camera.mp4"] }'
# reference_videos 数组(≤3);可与参考图同用,prompt 里 @Video1 / @Image1 指代`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">轮询取片</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations/task_xxx -H "Authorization: Bearer sk-你的海外满血KEY"
# data.status=SUCCESS 后,视频在 data.data.video_url(或 result_url,等价)`}
                    </CodeBlock>
                    <p className="m-0 mt-3 text-xs text-minor-ink">
                        参考图别太小(约 256px 以下会被上游拒,用 ≥512px 稳);视频直链是临时的,拿到尽快转存。首尾帧也可用{' '}
                        <code className="font-mono text-xs">video_config.reference_mode</code> = start_frame/start_end
                        指定。参考视频用 <code className="font-mono text-xs">reference_videos</code>(数组 ≤3,单段建议
                        ≤15s),与图片同走转存,可与参考图 / 音频同用;
                        <strong className="text-navy">参考视频分辨率需 ≥480p</strong>
                        (像素 ≥409600,360p 等过小会被上游拒)。
                    </p>

                    <p className="m-0 mt-6 mb-2 text-sm font-medium text-navy">参数总表</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-5">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        参数
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        适用
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">model</td>
                                    <td className="px-4 py-2.5 text-ink">必填</td>
                                    <td className="px-4 py-2.5 text-ink">上表模型名(决定分辨率 / 计费档)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">prompt</td>
                                    <td className="px-4 py-2.5 text-ink">必填</td>
                                    <td className="px-4 py-2.5 text-ink">画面描述</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">duration</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        秒数,默认 4(价格 = 每秒价 × 秒数);同义字段 seconds
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">aspect_ratio</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">16:9(默认)/ 9:16 / 1:1 / 4:3 / 3:4 / 21:9</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">image / images</td>
                                    <td className="px-4 py-2.5 text-ink">-ref</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        参考图(单 / 多 ≤9);http 链接或 base64;同义字段 image_url / reference_image_urls
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">
                                        first_frame / last_frame
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">-ref</td>
                                    <td className="px-4 py-2.5 text-ink">首帧 / 尾帧图(首尾帧过渡)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">reference_videos</td>
                                    <td className="px-4 py-2.5 text-ink">-ref</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        参考视频数组(≤3,单段建议 ≤15s);http 链接或 base64
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">audio_url</td>
                                    <td className="px-4 py-2.5 text-ink">-ref</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        参考音频(直链或 base64);2.0 系需配 ≥1 个参考视频或图,2.5 可纯音频
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">generate_audio</td>
                                    <td className="px-4 py-2.5 text-ink">全部</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        是否生成 AI 声音,<strong className="text-navy">默认 true(出声)</strong>;传{' '}
                                        <code className="font-mono text-xs">false</code> 得静音视频。不额外收费
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">Python 完整示例(提交 + 轮询)</p>
                    <CodeBlock language="python">
                        {`import time, requests

BASE = "${OPENAI_BASE}"
KEY  = "你的 seedance海外满血 key"
H = {"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"}

# 图生(参考图);文生去掉 image、换不带 -ref 的模型即可
task = requests.post(f"{BASE}/video/generations", headers=H, json={
    "model": "dreamina-seedance-2-0-720p-ref",
    "prompt": "镜头缓缓推进,画面动起来",
    "duration": 5,
    "image": "https://你的图床/photo.jpg",
}).json()
tid = task.get("task_id") or task.get("id")

def pick(d):  # 递归找视频直链
    out = None
    def w(n):
        nonlocal out
        if isinstance(n, dict):
            v = n.get("video_url")
            if isinstance(v, str) and v.startswith("http") and not out: out = v
            for x in n.values(): w(x)
        elif isinstance(n, list):
            for x in n: w(x)
    w(d); return out

for _ in range(120):  # 最多约 10 分钟
    r = requests.get(f"{BASE}/video/generations/{tid}", headers=H).json()
    st = str(r.get("data", {}).get("status") or r.get("status") or "").upper()
    if st in ("SUCCESS", "FAILURE", "FAILED"):
        print(st, "→", pick(r) or r.get("data", {}).get("result_url")); break
    time.sleep(8)`}
                    </CodeBlock>

                    <p className="m-0 mt-5 mb-2 text-sm font-medium text-navy">常见问题</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        现象
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        原因 / 解决
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">无可用渠道 / 模型不存在</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        key 不是「seedance海外满血」档,或模型名拼错
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">视频没有声音</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        本节模型默认带声音;若用的是普通{' '}
                                        <code className="font-mono text-xs">seedance-2.0</code>(另一套源)或传了{' '}
                                        <code className="font-mono text-xs">generate_audio:false</code> 会静音 —— 改用{' '}
                                        <code className="font-mono text-xs">dreamina-seedance-2-0-*</code> 且别关音频
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">401 鉴权失败</td>
                                    <td className="px-4 py-2.5 text-ink">检查 Authorization: Bearer 头与 key</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">参考图报 Asset provider error</td>
                                    <td className="px-4 py-2.5 text-ink">图太小(&lt;~256px),换 ≥512px</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">-ref 模型报 requires an image</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        -ref 必须带 image / first_frame / last_frame
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">音频报 requires reference video or image</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        2.0 系用音频时须同时带至少 1 个参考视频或图(2.5 可纯音频)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">视频链接过段时间失效</td>
                                    <td className="px-4 py-2.5 text-ink">临时直链,拿到尽快转存到自己存储</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy">任务很久仍生成中</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        高峰排队正常,1080P 更慢;耐心轮询,别频繁重建
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 text-navy">偶发 5xx</td>
                                    <td className="px-4 py-2.5 text-ink">上游波动,稍后重试</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </section>

                {/* ─── 18 · 机器可读模型目录(W10 #211)─── */}
                <section id="seedance-cn" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">18</span>
                            Seedance 国内企业级 · 火山方舟
                        </h2>
                    </div>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        火山方舟(Volcengine Ark)<strong className="text-navy">doubao-seedance</strong> 国内企业级端口 ——
                        文生 / 图生 / 首帧·首尾帧 / 多图参考 / 参考视频 / 参考音频,
                        <strong className="text-navy">720P · 1080P · 4K</strong> 全档。
                        <strong className="text-navy">异步</strong>:提交拿{' '}
                        <code className="font-mono text-xs">task_id</code>,轮询到{' '}
                        <code className="font-mono text-xs">completed</code> 取视频。走{' '}
                        <code className="font-mono text-xs">/v1/video/generations</code>(不是{' '}
                        <code className="font-mono text-xs">/v1/chat/completions</code>,后者 404),与「Seedance
                        2.0」章节同一套调用方式。
                    </p>
                    <div className="rounded-lg border border-brand-border bg-paper-muted px-4 py-3 mb-4 text-sm text-ink leading-relaxed">
                        ⚠️ 需先在「API 密钥」页创建一把{' '}
                        <strong className="text-navy">「seedance 国内企业级端口」档</strong> 的
                        key(创建密钥时在档次里选它)。 该 key 专用于下列{' '}
                        <code className="font-mono text-xs">seedance2.0-pro-*</code> 模型;调别的模型请用对应档 key。
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">模型与价格(按 token 计费)</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-2">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        分辨率
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        无视频输入(文生 / 图生 / 首尾帧 / 多图)· 元/1M token
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        含视频输入(参考视频)· 元/1M token
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">720P</td>
                                    <td className="px-4 py-3 text-navy font-medium align-top">¥39.1</td>
                                    <td className="px-4 py-3 text-navy font-medium align-top">¥23.8</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">1080P</td>
                                    <td className="px-4 py-3 text-navy font-medium align-top">¥43.35</td>
                                    <td className="px-4 py-3 text-navy font-medium align-top">¥26.35</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 text-ink align-top">4K</td>
                                    <td className="px-4 py-3 text-navy font-medium align-top">¥22.1</td>
                                    <td className="px-4 py-3 text-navy font-medium align-top">¥13.6</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mb-5 text-xs text-minor-ink">
                        <strong className="text-navy">按实际 token 计费</strong>(以响应{' '}
                        <code className="font-mono text-xs">usage.completion_tokens</code> 为准,仅对成功出片扣费)。视频
                        token ≈ 分辨率 × 时长 —— 分辨率越高 / 视频越长,token 越多。示例:720P 5 秒 ≈ 10.9 万 token ≈{' '}
                        <strong className="text-navy">¥4.26</strong>。模型 6 档:{' '}
                        <code className="font-mono text-xs">
                            seedance2.0-pro-{'{'}720p|1080p|4k{'}'}
                        </code>
                        (文生)+ 加 <code className="font-mono text-xs">-ref</code>(图生 / 首尾帧 / 多图 / 参考视频)。
                        <strong className="text-navy">
                            含视频输入(参考视频)每 1M token 更便宜,但输入视频时长也计入 token
                        </strong>
                        ,故整体成本更高。
                        <code className="font-mono text-xs">duration</code> 支持{' '}
                        <code className="font-mono text-xs">5</code> / <code className="font-mono text-xs">10</code>{' '}
                        秒。
                    </p>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">1) 提交任务(文生视频)</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations \\
  -H "Authorization: Bearer 你的key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "seedance2.0-pro-1080p",
    "prompt": "一只穿红大衣的小猫在漫天大雪中好奇地伸爪抓雪花,写实电影质感",
    "aspect_ratio": "16:9",
    "duration": 5
  }'
# → { "task_id": "cgt_xxx", "object": "video", "status": "queued" }`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">2) 轮询直到完成</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations/cgt_xxx -H "Authorization: Bearer 你的key"
# status: in_progress … 几分钟后 "status": "completed"
# 视频直链在响应的 video_url 字段`}
                    </CodeBlock>
                    <div className="rounded-lg border border-brand-border bg-paper-muted px-4 py-3 mt-3 text-sm text-ink leading-relaxed">
                        ⚠️ <strong className="text-navy">视频直链是火山官方 VOD 的签名链接,约 24 小时后过期</strong>。
                        完成后请<strong className="text-navy">尽快下载或转存到你自己的存储</strong>;过期后需重新生成。
                        （与其它 Seedance 档不同:本档返回火山官方直链以保证资源真实性,不做永久托管。）另注: 生成中(
                        <code className="font-mono text-xs">in_progress</code>)时{' '}
                        <code className="font-mono text-xs">video_url</code> 为空,务必轮询到{' '}
                        <code className="font-mono text-xs">completed</code> 再取。
                    </div>

                    <p className="m-0 mt-5 mb-2 text-sm font-medium text-navy">参数总表</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-2">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        参数
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        必填
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">model</td>
                                    <td className="px-4 py-2.5 text-ink">必填</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        seedance2.0-pro-{'{'}720p|1080p|4k{'}'}(文生)或加{' '}
                                        <code className="font-mono text-xs">-ref</code> 后缀(图生 / 首尾帧 / 多图 /
                                        参考视频)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">prompt</td>
                                    <td className="px-4 py-2.5 text-ink">必填</td>
                                    <td className="px-4 py-2.5 text-ink">画面提示词</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">duration</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        时长秒数,<code className="font-mono text-xs">5</code> /{' '}
                                        <code className="font-mono text-xs">10</code>,默认 5(也接受{' '}
                                        <code className="font-mono text-xs">seconds</code>)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">aspect_ratio</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">16:9(默认)/ 9:16 / 1:1 / 4:3 / 3:4 / 21:9</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">image / image_url</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        单张参考图(URL 或 base64 dataURL);需用{' '}
                                        <code className="font-mono text-xs">-ref</code> 模型
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">
                                        images / reference_image_urls
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">多张参考图数组(≤9)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">
                                        first_frame / last_frame
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">首帧 / 尾帧图(首尾帧玩法)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">reference_videos</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">参考视频数组(≤3)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">audio_url / audios</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        参考音频,<strong className="text-navy">2.0 系需同时带 ≥1 个参考视频或图</strong>
                                        (2.5 可纯音频)
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy">generate_audio</td>
                                    <td className="px-4 py-2.5 text-ink">否</td>
                                    <td className="px-4 py-2.5 text-ink">是否生成背景音效,默认 true(传 false 关)</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <p className="m-0 mt-5 mb-2 text-sm font-medium text-navy">玩法示例</p>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">1) 图生视频(单图 → 用 -ref 模型)</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations \\
  -H "Authorization: Bearer 你的key" -H "Content-Type: application/json" \\
  -d '{ "model": "seedance2.0-pro-720p-ref", "prompt": "图中人物开始走路,镜头跟随推进",
        "duration": 5, "image_url": "https://你的图床/start.jpg" }'`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">2) 首尾帧</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations \\
  -H "Authorization: Bearer 你的key" -H "Content-Type: application/json" \\
  -d '{ "model": "seedance2.0-pro-1080p-ref", "prompt": "从第一张画面平滑过渡到第二张",
        "duration": 5, "first_frame": "https://.../a.jpg", "last_frame": "https://.../b.jpg" }'`}
                    </CodeBlock>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">3) 多图参考 + 参考音频</p>
                    <CodeBlock language="bash">
                        {`curl ${OPENAI_BASE}/video/generations \\
  -H "Authorization: Bearer 你的key" -H "Content-Type: application/json" \\
  -d '{ "model": "seedance2.0-pro-720p-ref", "prompt": "参考人物外观,跟随音乐节奏起舞",
        "duration": 5,
        "images": ["https://.../face.jpg", "https://.../outfit.jpg"],
        "audio_url": "https://.../beat.mp3" }'`}
                    </CodeBlock>
                    <p className="m-0 mt-3 mb-5 text-xs text-minor-ink">
                        参考图 / 视频 / 音频可传公网 URL 或 base64 dataURL;dataURL 会由我们自动转存后再交给上游。
                        无参考模型(不带 <code className="font-mono text-xs">-ref</code>)带图会 400,请选对应{' '}
                        <code className="font-mono text-xs">-ref</code> 模型。也可在{' '}
                        <a href="/tools/seedance" className="text-brand-accent hover:underline">
                            Seedance 视频测试工具
                        </a>{' '}
                        里在线试。
                    </p>
                </section>

                <section id="api-models-catalog" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">19</span>
                            模型目录 · 程序化价格发现
                        </h2>
                    </div>
                    <p className="m-0 mb-4 text-sm text-ink leading-relaxed">
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            GET /v1/models
                        </code>{' '}
                        返回<strong className="text-navy">你的 key 可调用</strong>的模型列表(标准 OpenAI
                        形),每个条目额外带一个{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            silkroadai
                        </code>{' '}
                        字段:显示名、厂商、类型、上下文窗口、
                        <strong className="text-navy">按你 key 档次解析的 ¥ 价格</strong>。 比价、选型、给 litellm /
                        网关生成配置,都不用再人肉翻网页。OpenAI 官方 SDK 对多出来的字段自动忽略 —— 存量代码零改动。
                    </p>
                    <ConfigList
                        items={[
                            ['端点', `GET ${OPENAI_BASE}/models`],
                            ['认证', 'Authorization: Bearer sk-…'],
                            ['响应标记头', 'X-Silkroadai-Enriched: models'],
                            ['目录数据刷新', '约 60 秒'],
                        ]}
                    />
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">响应示例(单个条目)</p>
                    <CodeBlock language="json">
                        {`{
  "id": "claude-opus-4-8",
  "object": "model",
  "created": 1700000000,
  "owned_by": "anthropic",
  "silkroadai": {
    "display_name": "Claude Opus 4.8",
    "vendor": "Anthropic",
    "type": "vision",
    "vision": true,
    "context_window": 200000,
    "tier": "official",
    "pricing": {
      "input_cny_per_1m": 34,
      "output_cny_per_1m": 170,
      "per_image_cny": null
    }
  }
}`}
                    </CodeBlock>
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">silkroadai 字段说明</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        字段
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">display_name</td>
                                    <td className="px-4 py-2.5 text-ink">人类可读名(目录未收录的模型无此字段)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">vendor</td>
                                    <td className="px-4 py-2.5 text-ink">厂商(OpenAI / Anthropic / Google / …)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">type</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        展示分类:chat / vision / image-gen / video / audio / embedding。
                                        <strong className="text-navy">注意</strong>:具备视觉能力的对话旗舰归{' '}
                                        <code className="font-mono text-xs">vision</code> 而非{' '}
                                        <code className="font-mono text-xs">chat</code> —— 判断「能否对话」用 type ∈{' '}
                                        {'{'}chat, vision{'}'},判断「收不收图」用下面的 vision 布尔。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">vision</td>
                                    <td className="px-4 py-2.5 text-ink">能力位:是否接受图片输入</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">
                                        context_window
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">上下文窗口(token;已知才给)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">tier</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        本响应价格对应的档次 = 你请求所用 key 的档次
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">pricing</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        ¥ / 100 万 token(对话类 input / output)或 ¥ / 张(生图类 per_image_cny)。
                                        <strong className="text-navy">该档未定价 = null</strong>
                                        (不会拿别档价格充数);实际扣费以账单为准。
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">curl + jq:列出你可用的视觉模型和价格</p>
                    <CodeBlock language="bash">
                        {`curl -s ${OPENAI_BASE}/models -H "Authorization: Bearer sk-…" \\
  | jq -r '.data[] | select(.silkroadai.vision == true)
      | "\\(.id)\\t¥\\(.silkroadai.pricing.input_cny_per_1m // "未定价")/1M in\\t¥\\(.silkroadai.pricing.output_cny_per_1m // "-")/1M out"'`}
                    </CodeBlock>
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">Python:选出最便宜的可对话模型</p>
                    <CodeBlock language="python">
                        {`import requests

resp = requests.get(
    "${OPENAI_BASE}/models",
    headers={"Authorization": "Bearer sk-…"},
).json()

chatable = [
    m for m in resp["data"]
    if m.get("silkroadai", {}).get("type") in ("chat", "vision")
    and m["silkroadai"].get("pricing")           # 该档有定价的才参与比价
]
cheapest = min(chatable, key=lambda m: m["silkroadai"]["pricing"]["input_cny_per_1m"])
p = cheapest["silkroadai"]["pricing"]
print(f'最便宜可对话模型: {cheapest["id"]}  ¥{p["input_cny_per_1m"]}/1M in, ¥{p["output_cny_per_1m"]}/1M out')`}
                    </CodeBlock>
                    <p className="m-0 mt-6 mb-2 text-sm font-medium text-navy">常见问题</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy align-top">为什么有的模型 pricing 是 null?</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        该模型在你 key 的档次下没有登记目录价(不代表不能调用)。实际按量计费照常, 费用以
                                        portal /usage 与账单为准。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy align-top">价格和账单对不上?</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        目录价是标价快照(约 60
                                        秒刷新);实际扣费由计费引擎按调用时点结算。两者不一致时以账单为准。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy align-top">
                                        不同 key 看到的列表 / 价格不一样?
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">
                                        是。列表按 key 可调模型过滤,价格按 key 档次解析 —— 用哪个 key 查,就是哪个 key
                                        的视角。
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 text-navy align-top">增强会影响我现有代码吗?</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        不会。条目集合、顺序、原有字段完全不变,只是每条多了 silkroadai
                                        字段;元数据服务异常时 自动回退为原始列表(无 X-Silkroadai-Enriched 头)。
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </section>

                {/* ─── 19 · Key 自查(W10 #212)─── */}
                <section id="api-key-inspect" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">20</span>
                            Key 自查 · 余额监控
                        </h2>
                    </div>
                    <p className="m-0 mb-4 text-sm text-ink leading-relaxed">
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            GET /v1/key
                        </code>{' '}
                        用 sk- 本身即可自查这把 key 的档次、状态和<strong className="text-navy">账户余额</strong> ——
                        写个 cron 定时轮询就是现成的余额告警,不用登后台、不用截图问客服。
                    </p>
                    <ConfigList
                        items={[
                            ['端点', `GET ${OPENAI_BASE}/key`],
                            ['认证', 'Authorization: Bearer sk-…'],
                            ['错误', '401 = key 无效/已撤销 · 503 = 余额服务暂不可用(稍后重试)'],
                        ]}
                    />
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">响应示例</p>
                    <CodeBlock language="json">
                        {`{
  "data": {
    "key_alias": "prod-openai",
    "status": "active",
    "tier": "official",
    "tier_display_name": "官方稳定",
    "created_at": "2026-05-04T00:00:00.000Z",
    "model_limits_enabled": false,
    "model_limits": [],
    "account_balance": {
      "balance_cny": 123.45,
      "spent_cny": 67.89,
      "currency": "CNY",
      "stale": false
    },
    "key_usage": {
      "recent_used_cny": 12.34,
      "last_used_at": "2026-07-01T12:00:00.000Z",
      "source": "live"
    }
  }
}`}
                    </CodeBlock>
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">字段说明</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        字段
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">
                                        key_alias / status / tier
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">
                                        key 别名、状态(能查到的必为 active)、档次;tier_display_name 是档次的中文名
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">model_limits</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        建 key 时配置的模型白名单(未启用则为空数组)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">
                                        account_balance
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">
                                        <strong className="text-navy">账户级</strong>余额与累计消费(¥)—— 预算在账户不在
                                        key,同账户所有 key 查到的数值相同。
                                        <code className="font-mono text-xs">stale: true</code>{' '}
                                        表示计费源短暂不可达、数值可能滞后(监控脚本此时不要当实时值触发动作)。
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">key_usage</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        本 key 的近期消费概览(best-effort,暂不可得时为 null):
                                        <code className="font-mono text-xs">recent_used_cny</code> 是近期消费记录(最多约
                                        1000 条)的合计,<strong className="text-navy">是概览不是对账口径</strong>
                                        (对账以 portal /usage 与账单为准);
                                        <code className="font-mono text-xs">last_used_at</code>{' '}
                                        仅实时数据(source=live)时出现 —— 字段缺失=本次未知,null=从未使用过。
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">curl</p>
                    <CodeBlock language="bash">
                        {`curl -s ${OPENAI_BASE}/key -H "Authorization: Bearer sk-…" | jq .data.account_balance`}
                    </CodeBlock>
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">Python:余额低于阈值告警(可放 cron)</p>
                    <CodeBlock language="python">
                        {`import requests

THRESHOLD_CNY = 50

resp = requests.get("${OPENAI_BASE}/key", headers={"Authorization": "Bearer sk-…"})
if resp.status_code == 503:
    print("余额服务暂不可用,下轮再查")     # 稍后重试,勿告警
    raise SystemExit(0)
resp.raise_for_status()

bal = resp.json()["data"]["account_balance"]
if bal["stale"]:
    print("余额为滞后快照(stale),跳过本轮判断")
elif bal["balance_cny"] < THRESHOLD_CNY:
    print(f'⚠️ 余额仅 ¥{bal["balance_cny"]},请及时充值!')  # 接你的告警渠道
else:
    print(f'余额充足: ¥{bal["balance_cny"]}')`}
                    </CodeBlock>
                    <p className="m-0 mt-6 mb-2 text-sm font-medium text-navy">常见问题</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy align-top">几把 key 查到的余额都一样?</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        正常。预算在账户级,key 只是访问凭证 —— 所有 key 共享同一个账户余额。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy align-top">recent_used_cny 和后台对不上?</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        它是近期消费概览(约 60 秒缓存 + 记录条数有上限),长期高频使用的 key
                                        只反映最近一段;完整对账请看 portal /usage。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy align-top">已撤销的 key 能查吗?</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        不能,返回 401(撤销的 key 在任何端点都不可用)。
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 text-navy align-top">会被限流吗?</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        不限流,但余额数据有约 60 秒缓存 —— 高于每分钟一次的轮询不会拿到更新的数字。
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </section>

                <section id="api-usage" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">21</span>
                            用量与扣费查询 · 逐请求对账
                        </h2>
                    </div>
                    <p className="m-0 mb-4 text-sm text-ink leading-relaxed">
                        每次调用花了多少 token、实际扣了多少钱,都可以程序化拿到:
                        <strong className="text-navy">token 用量在响应体里</strong>(OpenAI 标准{' '}
                        <code className="font-mono text-xs">usage</code> 字段);
                        <strong className="text-navy">实际扣费用 </strong>
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            GET /v1/usage
                        </code>{' '}
                        查询(按 <code className="font-mono text-xs">request_id</code> 单条对账,或按时间段批量拉账单)。
                    </p>

                    <h3 className="m-0 mt-6 mb-2 text-base font-semibold text-navy">① Token 用量:响应里就有</h3>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        非流式调用的响应体自带 <code className="font-mono text-xs">usage</code>;流式(
                        <code className="font-mono text-xs">stream: true</code>)默认不带,加一个参数即可让最后一个 chunk
                        返回用量:
                    </p>
                    <CodeBlock language="json">
                        {`{
  "model": "${SAMPLE_OPENAI_MODEL}",
  "stream": true,
  "stream_options": { "include_usage": true },
  "messages": [{ "role": "user", "content": "你好" }]
}
// 最后一个 SSE chunk:
// { "choices": [], "usage": { "prompt_tokens": 12, "completion_tokens": 340, "total_tokens": 352 } }`}
                    </CodeBlock>
                    <p className="m-0 mt-3 mb-2 text-xs text-minor-ink leading-relaxed">
                        Anthropic 兼容协议(<code className="font-mono text-xs">/v1/messages</code>)同理:响应 / SSE
                        事件里自带 <code className="font-mono text-xs">usage.input_tokens</code> /{' '}
                        <code className="font-mono text-xs">output_tokens</code>,无需额外参数。
                    </p>

                    <h3 className="m-0 mt-6 mb-2 text-base font-semibold text-navy">
                        ② 实际扣费:先拿 request_id,再查 /v1/usage
                    </h3>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        扣费是请求结束后记账的,所以不在响应体里 —— 拿每次调用的{' '}
                        <code className="font-mono text-xs">request_id</code> 查{' '}
                        <code className="font-mono text-xs">/v1/usage</code> 就是这一单实际扣的钱。记账通常在响应结束后
                        1-2 秒内完成。request_id 从哪拿(两种协议不同):
                    </p>
                    <div className="mb-3 rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy align-top whitespace-nowrap">
                                        OpenAI 兼容
                                        <br />
                                        <code className="font-mono text-xs">/v1/chat/completions</code>
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">
                                        用<strong className="text-navy">响应体的 </strong>
                                        <code className="font-mono text-xs">id</code> 字段(形如{' '}
                                        <code className="font-mono text-xs">chatcmpl-2026…</code>,带不带{' '}
                                        <code className="font-mono text-xs">chatcmpl-</code> 前缀都能查;流式的每个 chunk
                                        也带同一个 id)。⚠️ 响应头{' '}
                                        <code className="font-mono text-xs">x-oneapi-request-id</code> 是网关侧的另一个
                                        ID,调用成功时查不到账 —— 别用它
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 text-navy align-top whitespace-nowrap">
                                        Anthropic 兼容
                                        <br />
                                        <code className="font-mono text-xs">/v1/messages</code>
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">
                                        用<strong className="text-navy">响应头 </strong>
                                        <code className="font-mono text-xs">x-oneapi-request-id</code>(响应体的{' '}
                                        <code className="font-mono text-xs">msg_…</code> 是 Anthropic 自己的 ID,查不到)
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <ConfigList
                        items={[
                            ['端点', `GET ${OPENAI_BASE}/usage`],
                            ['认证', 'Authorization: Bearer sk-…(与调模型同一个 key)'],
                            ['错误', '401 = key 无效/已撤销 · 404 = request_id 还没入账(稍后重试) · 503 = 暂不可用'],
                        ]}
                    />
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">查询参数(全部可选)</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        参数
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">request_id</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        单条对账:OpenAI 兼容协议用响应体 <code className="font-mono text-xs">id</code>(
                                        <code className="font-mono text-xs">chatcmpl-</code> 前缀可带可不带);Anthropic
                                        兼容协议用响应头 <code className="font-mono text-xs">x-oneapi-request-id</code>
                                        。命中返回该条;还没入账返 404(带明确提示,稍等 1-2 秒重试即可)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">
                                        start_time / end_time
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">时间窗(unix 秒,UTC),批量拉账单用</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">model</td>
                                    <td className="px-4 py-2.5 text-ink">只看某个模型(精确匹配)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">
                                        page / page_size
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">
                                        分页;page_size 默认 50、上限 100。响应{' '}
                                        <code className="font-mono text-xs">has_more: true</code> 表示还有下一页
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">type</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        <code className="font-mono text-xs">consume</code>(默认,成功扣费)·{' '}
                                        <code className="font-mono text-xs">error</code>(失败调用)·{' '}
                                        <code className="font-mono text-xs">refund</code>(退款,如视频任务失败退回)·{' '}
                                        <code className="font-mono text-xs">all</code>
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">key_only</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        <code className="font-mono text-xs">true</code> = 只看当前这把 key
                                        的调用(默认返回整个账户所有 key)
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">单条对账(curl)</p>
                    <CodeBlock language="bash">
                        {`# 1. 调用,拿响应体的 id(OpenAI 兼容协议)
curl -s ${OPENAI_BASE}/chat/completions \\
  -H "Authorization: Bearer sk-…" -H "Content-Type: application/json" \\
  -d '{"model":"${SAMPLE_OPENAI_MODEL}","messages":[{"role":"user","content":"你好"}]}' \\
  | jq -r .id
# chatcmpl-20260729103000123456789

# 2. 查这一单实际扣费(id 直接整段贴上,chatcmpl- 前缀可带可不带)
curl -s "${OPENAI_BASE}/usage?request_id=chatcmpl-20260729103000123456789" \\
  -H "Authorization: Bearer sk-…"`}
                    </CodeBlock>
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">响应示例</p>
                    <CodeBlock language="json">
                        {`{
  "object": "list",
  "data": [
    {
      "request_id": "20260729103000123456789",
      "created_at": 1753797003,
      "type": "consume",
      "model": "${SAMPLE_OPENAI_MODEL}",
      "token_name": "prod-openai",
      "is_stream": true,
      "duration_ms": 3000,
      "usage": { "prompt_tokens": 12, "completion_tokens": 340, "total_tokens": 352 },
      "billing": "per_token",
      "cost_cny": 0.023800,
      "cost_usd": 0.003400,
      "quota": 11900,
      "content": "模型倍率 0.36,分组倍率 1.20,补全倍率 5.00"
    }
  ],
  "page": 1,
  "page_size": 50,
  "has_more": false
}`}
                    </CodeBlock>
                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">字段说明</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">cost_cny</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        <strong className="text-navy">这一单实际扣的人民币</strong>(权威值,来自计费系统;
                                        <code className="font-mono text-xs">cost_usd</code>{' '}
                                        为按真实汇率折算的美元参考值)。
                                        <code className="font-mono text-xs">type=refund</code> 的行为负数 = 退回
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">usage</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        计费用的 token 数(prompt / completion / total),与响应体{' '}
                                        <code className="font-mono text-xs">usage</code> 同源
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">billing</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        <code className="font-mono text-xs">per_token</code> = 按 token 计费(LLM /
                                        gpt-image 系),usage 就是计费依据;
                                        <code className="font-mono text-xs">per_call</code> = 按次/按张计费(Gemini
                                        生图等固定单价),此时 token 数是上游噪声、仅供参考,以{' '}
                                        <code className="font-mono text-xs">cost_cny</code> 为准
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">
                                        created_at / duration_ms
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">入账时间(unix 秒,UTC)/ 调用耗时(毫秒)</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 font-mono text-xs text-navy align-top">content</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        计费说明(倍率明细)或失败原因(
                                        <code className="font-mono text-xs">type=error</code> 时)
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <p className="m-0 mt-4 mb-2 text-sm font-medium text-navy">Python:拉当天账单,按模型汇总</p>
                    <CodeBlock language="python">
                        {`import requests, time

BASE = "${OPENAI_BASE}"
KEY = {"Authorization": "Bearer sk-…"}

start = int(time.time()) - 86400   # 近 24 小时
rows, page = [], 1
while True:
    r = requests.get(f"{BASE}/usage", headers=KEY, params={
        "start_time": start, "page": page, "page_size": 100,
    })
    r.raise_for_status()
    body = r.json()
    rows += body["data"]
    if not body["has_more"]:
        break
    page += 1

by_model = {}
for row in rows:
    m = by_model.setdefault(row["model"], {"calls": 0, "cny": 0.0, "tokens": 0})
    m["calls"] += 1
    m["cny"] += row["cost_cny"]
    m["tokens"] += row["usage"]["total_tokens"]

for model, s in sorted(by_model.items(), key=lambda kv: -kv[1]["cny"]):
    print(f'{model}: {s["calls"]} 次 · {s["tokens"]} tokens · ¥{s["cny"]:.4f}')
print(f'合计 ¥{sum(s["cny"] for s in by_model.values()):.4f}')`}
                    </CodeBlock>

                    <p className="m-0 mt-6 mb-2 text-sm font-medium text-navy">常见问题</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface">
                        <table className="w-full border-collapse text-sm">
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy align-top">为什么扣费不直接放在模型响应里?</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        计费在请求结束后才结算(流式尤其如此,响应发完账才落)。响应里的{' '}
                                        <code className="font-mono text-xs">usage</code> 是实时的;金额请以{' '}
                                        <code className="font-mono text-xs">/v1/usage</code> 查询为准 —— 两者用同一个
                                        request_id 关联。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy align-top">request_id 查询返 404?</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        最常见原因:OpenAI 兼容协议误用了响应头{' '}
                                        <code className="font-mono text-xs">x-oneapi-request-id</code>(要用响应体{' '}
                                        <code className="font-mono text-xs">id</code>,见上表)。其次是账还没落(通常 1-2
                                        秒),稍等重试即可。若几分钟后仍 404,确认 request_id
                                        是否完整、调用是否真的成功(失败调用在{' '}
                                        <code className="font-mono text-xs">type=error</code> 里)。
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-2.5 text-navy align-top">
                                        cost_cny 加总和余额变化对得上吗?
                                    </td>
                                    <td className="px-4 py-2.5 text-ink">
                                        对得上:<code className="font-mono text-xs">consume</code> 行合计 −{' '}
                                        <code className="font-mono text-xs">refund</code> 行合计 =
                                        账户净消费,与控制台「概览」和 <code className="font-mono text-xs">/v1/key</code>{' '}
                                        的 spent_cny 同口径。
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-2.5 text-navy align-top">会被限流吗?</td>
                                    <td className="px-4 py-2.5 text-ink">
                                        不限流。批量对账建议按时间窗分页拉取(每页最多 100 条),而不是逐条查 request_id。
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </section>

                {/* ─── 22 · Batch API · 批量生图(#422 OpenAI Batch 兼容:/v1/files + /v1/batches)─── */}
                <section id="api-batch" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">22</span>
                            Batch API · 批量生图
                        </h2>
                    </div>
                    <p className="m-0 mb-4 text-sm text-ink leading-relaxed">
                        完整兼容 OpenAI Batch API:把成百上千个生图请求写进一个{' '}
                        <strong className="text-navy">JSONL 文件</strong>一次提交,我们在后台逐行执行,你只需
                        <strong className="text-navy">轮询状态、最后下载结果文件</strong> ——
                        不用自己维护并发队列和重试逻辑。官方 openai SDK 的{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            client.files.*
                        </code>{' '}
                        /{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            client.batches.*
                        </code>{' '}
                        直接可用,认证用同一个 sk- key。当前支持的批任务端点:
                        <strong className="text-navy">文生图 /v1/images/generations 与图生图 /v1/images/edits</strong>
                        (其它端点暂不支持,提交会 400)。
                    </p>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">四步流程</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        步骤
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        接口
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top whitespace-nowrap">① 上传</td>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">POST /v1/files</td>
                                    <td className="px-4 py-3 text-ink">
                                        multipart 上传 JSONL 文件,
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            purpose=batch
                                        </code>
                                        ,返回 file-… id
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top whitespace-nowrap">② 创建</td>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        POST /v1/batches
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        带{' '}
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            input_file_id
                                        </code>{' '}
                                        +{' '}
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            endpoint
                                        </code>
                                        ,返回 batch_… 对象(status=validating)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top whitespace-nowrap">③ 轮询</td>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        GET /v1/batches/{'{batch_id}'}
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        看 status +{' '}
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            request_counts
                                        </code>{' '}
                                        进度,直到终态(completed / failed / expired / cancelled)
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 text-ink align-top whitespace-nowrap">④ 下载</td>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        GET /v1/files/{'{file_id}'}/content
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        用 batch 对象里的{' '}
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            output_file_id
                                        </code>
                                        (成功行)/{' '}
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            error_file_id
                                        </code>
                                        (失败行)取回 JSONL 结果
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mb-4 text-xs text-minor-ink">
                        其余管理接口:GET /v1/files、GET /v1/files/{'{id}'}、DELETE /v1/files/{'{id}'}、GET
                        /v1/batches(列表)、POST /v1/batches/{'{id}'}/cancel(取消)。文件与批任务只有你自己的账号可见。
                    </p>

                    <h3 className="m-0 mt-6 mb-2 text-base font-semibold text-navy">JSONL 行格式</h3>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        每行一个独立请求,格式与 OpenAI 官方一致(四个字段都必填):
                    </p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        字段
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">custom_id</td>
                                    <td className="px-4 py-3 text-ink">
                                        你自己的请求编号(非空字符串,<strong className="text-navy">全文件唯一</strong>
                                        );结果乱序返回时靠它对回原请求
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">method</td>
                                    <td className="px-4 py-3 text-ink">
                                        固定{' '}
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            &quot;POST&quot;
                                        </code>
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">url</td>
                                    <td className="px-4 py-3 text-ink">
                                        必须与创建 batch 时的{' '}
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            endpoint
                                        </code>{' '}
                                        完全一致 —— 一个 batch 里不能混用 generations 和 edits
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">body</td>
                                    <td className="px-4 py-3 text-ink">
                                        与同步调用同一接口时的请求 body 完全一样(model 必填;prompt / aspect_ratio / size
                                        / n 等照常,见第 12、13 章)
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mb-2 text-sm font-medium text-navy">示例 batch.jsonl(文生图)</p>
                    <CodeBlock language="json">
                        {`{"custom_id": "img-1", "method": "POST", "url": "/v1/images/generations", "body": {"model": "gemini-3.1-flash-image-preview", "prompt": "一只在丝绸之路上骑骆驼的小猫", "aspect_ratio": "16:9"}}
{"custom_id": "img-2", "method": "POST", "url": "/v1/images/generations", "body": {"model": "gpt-image-2", "prompt": "水墨风格的敦煌壁画", "size": "1024x1024"}}`}
                    </CodeBlock>
                    <p className="m-0 mb-2 mt-4 text-sm font-medium text-navy">图生图(/v1/images/edits)的行</p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        batch 行是 JSON,没法放 multipart 文件 —— 输入图用{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            image
                        </code>{' '}
                        字段传<strong className="text-navy">公网 URL 或 data URL</strong>
                        (字符串;多参考图传数组),与第 12 章 JSON 形图生图完全一致:
                    </p>
                    <CodeBlock language="json">
                        {`{"custom_id": "edit-1", "method": "POST", "url": "/v1/images/edits", "body": {"model": "gemini-3.1-flash-image-preview", "prompt": "把背景换成星空", "image": "https://你的图床/input.png"}}`}
                    </CodeBlock>

                    <h3 className="m-0 mt-6 mb-2 text-base font-semibold text-navy">Python(openai SDK,完整四步)</h3>
                    <CodeBlock language="python">
                        {`import json, time
from openai import OpenAI

client = OpenAI(api_key="sk-你的KEY", base_url="${OPENAI_BASE}")

# ① 上传 JSONL
batch_file = client.files.create(file=open("batch.jsonl", "rb"), purpose="batch")

# ② 创建批任务
batch = client.batches.create(
    input_file_id=batch_file.id,
    endpoint="/v1/images/generations",
    completion_window="24h",          # 只支持 24h
)
print(batch.id, batch.status)         # batch_xxxx validating

# ③ 轮询(生图逐张真实执行,大批建议 30–60 秒一次)
while batch.status not in ("completed", "failed", "expired", "cancelled"):
    time.sleep(30)
    batch = client.batches.retrieve(batch.id)
    print(batch.status, batch.request_counts)  # completed/failed 计数即进度

# ④ 下载结果
if batch.output_file_id:
    for line in client.files.content(batch.output_file_id).text.splitlines():
        r = json.loads(line)
        print(r["custom_id"], r["response"]["body"]["data"][0]["url"])
if batch.error_file_id:               # 失败行(含逐行错误信息)
    print(client.files.content(batch.error_file_id).text)
if batch.status == "failed":          # JSONL 本身没过校验(一行都没执行)
    print(batch.errors)`}
                    </CodeBlock>

                    <p className="m-0 mb-2 mt-4 text-sm font-medium text-navy">curl 版</p>
                    <CodeBlock language="bash">
                        {`# ① 上传
curl "${OPENAI_BASE}/files" \\
  -H "Authorization: Bearer sk-你的KEY" \\
  -F purpose=batch -F file=@batch.jsonl
# → { "id": "file-xxxx", "object": "file", "purpose": "batch", ... }

# ② 创建
curl "${OPENAI_BASE}/batches" \\
  -H "Authorization: Bearer sk-你的KEY" -H "Content-Type: application/json" \\
  -d '{ "input_file_id": "file-xxxx", "endpoint": "/v1/images/generations", "completion_window": "24h" }'
# → { "id": "batch_xxxx", "status": "validating", ... }

# ③ 轮询
curl "${OPENAI_BASE}/batches/batch_xxxx" -H "Authorization: Bearer sk-你的KEY"
# → status: validating → in_progress → completed;request_counts = {total, completed, failed}

# ④ 下载(id 来自 ③ 响应的 output_file_id / error_file_id)
curl "${OPENAI_BASE}/files/file-yyyy/content" \\
  -H "Authorization: Bearer sk-你的KEY" -o output.jsonl`}
                    </CodeBlock>

                    <p className="m-0 mb-2 mt-4 text-sm font-medium text-navy">输出文件的一行长这样</p>
                    <CodeBlock language="json">
                        {`{
  "id": "batch_req_xxxx_0",
  "custom_id": "img-1",
  "response": {
    "status_code": 200,
    "request_id": null,
    "body": { "created": 1756450000, "data": [ { "url": "https://images.silkroadai.io/gen/xxxx.png" } ] }
  },
  "error": null
}
// 失败行进 error 文件,结构相同:response.body 是完整错误体,
// error = { "code": "request_failed", "message": "…失败原因…" }`}
                    </CodeBlock>

                    <h3 className="m-0 mt-6 mb-2 text-base font-semibold text-navy">状态机</h3>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        status
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        含义
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">validating</td>
                                    <td className="px-4 py-3 text-ink">已创建,等待校验 JSONL(通常几秒内进入下一态)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">failed</td>
                                    <td className="px-4 py-3 text-ink">
                                        JSONL 校验不过,<strong className="text-navy">一行都没执行、不扣费</strong>
                                        ;逐行错误(code + 行号,最多报 20 条)在 batch 对象的{' '}
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            errors
                                        </code>{' '}
                                        字段
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">in_progress</td>
                                    <td className="px-4 py-3 text-ink">
                                        逐行执行中,
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            request_counts
                                        </code>{' '}
                                        实时增长
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">completed</td>
                                    <td className="px-4 py-3 text-ink">
                                        全部行有结果;成功行在 output_file_id,失败行在 error_file_id(
                                        <strong className="text-navy">个别行失败不影响整批完成</strong>)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        cancelling / cancelled
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        调 POST /v1/batches/{'{id}'}/cancel 后:已执行的行照常出结果文件,未执行的行不再跑
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">expired</td>
                                    <td className="px-4 py-3 text-ink">
                                        创建 24 小时内没跑完 → 按已完成的部分出结果文件,剩余行不再执行
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <h3 className="m-0 mt-6 mb-2 text-base font-semibold text-navy">限制与注意</h3>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        项
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        限制
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">输入文件大小</td>
                                    <td className="px-4 py-3 text-ink">≤ 20MB(超出上传直接 413)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">每批行数</td>
                                    <td className="px-4 py-3 text-ink">≤ 1000 行(超出校验失败 → status=failed)</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">每账号在途批次</td>
                                    <td className="px-4 py-3 text-ink">
                                        ≤ 5 个(validating / in_progress / cancelling 计数;超出创建返 429,等一批完成再提)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">完成窗口</td>
                                    <td className="px-4 py-3 text-ink">
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            completion_window
                                        </code>{' '}
                                        只支持 &quot;24h&quot;;超窗 → expired(保留已完成部分)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">输出格式</td>
                                    <td className="px-4 py-3 text-ink">
                                        <code className="font-mono text-xs bg-paper-muted px-1 rounded text-navy">
                                            response_format: &quot;b64_json&quot;
                                        </code>{' '}
                                        会被忽略,出图一律<strong className="text-navy">图床 URL</strong>
                                        (1000 行 base64 会把结果文件撑到 GB 级);配了自定义 OSS 则照常传你的 bucket(见第
                                        12 章)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">计费</td>
                                    <td className="px-4 py-3 text-ink">
                                        与同步调用<strong className="text-navy">同价、同渠道、同计费语义</strong>
                                        ,逐行执行时实时扣;<strong className="text-navy">没有官方那种 5 折批量价</strong>
                                        (上游成本没变)—— Batch 的价值是省你自己的队列/重试工程
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 text-ink align-top">执行速度</td>
                                    <td className="px-4 py-3 text-ink">
                                        后台小并发逐张生成,数百行的批按小时级预期(24h
                                        窗口内完成);要更快的单张时效用同步或 ?async=true(第 14 章)
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <h3 className="m-0 mt-6 mb-2 text-base font-semibold text-navy">常见错误</h3>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        错误
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        原因 / 处理
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        400 unsupported_endpoint
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        endpoint 不是 /v1/images/generations 或 /v1/images/edits(chat
                                        等其它端点暂不支持批量)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        400 unsupported_purpose
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        上传文件时 purpose 不是 &quot;batch&quot;(只支持这一种)
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        413 file_too_large
                                    </td>
                                    <td className="px-4 py-3 text-ink">文件超 20MB,拆成多个文件分批提交</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        429 batch_limit_reached
                                    </td>
                                    <td className="px-4 py-3 text-ink">在途批次已达 5 个,等其中一个到终态再创建</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        status=failed + errors
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        JSONL 校验错:invalid_json_line(某行不是合法 JSON)/ missing_custom_id /
                                        duplicate_custom_id / invalid_method / invalid_url(行内 url ≠ batch endpoint)/
                                        missing_model / batch_too_large / empty_batch;每条带 1-based
                                        行号,修完重新上传再建 batch
                                    </td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">
                                        行级失败 → error 文件
                                    </td>
                                    <td className="px-4 py-3 text-ink">
                                        单行执行失败(如模型名写错 / key 档次不含该模型 → 503 no available
                                        channel,或图片内容被上游拒)只影响该行:进 error_file_id,batch 照常
                                        completed。修好 body 后把失败行重新组一个小 batch 提交即可
                                    </td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 font-mono text-xs text-navy align-top">404 not_found</td>
                                    <td className="px-4 py-3 text-ink">
                                        file / batch id 不存在,或不属于当前 key 所在账号(id 之间不互通)
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <div className="rounded-lg border-l-4 border-brand-accent bg-paper-muted px-4 py-3 text-sm text-ink">
                        📌 <strong className="text-navy">速查</strong>:JSONL(custom_id / method / url / body)→{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            POST /v1/files
                        </code>{' '}
                        (purpose=batch) →{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            POST /v1/batches
                        </code>{' '}
                        → 轮询{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            GET /v1/batches/{'{id}'}
                        </code>{' '}
                        → completed 后下载{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            output_file_id
                        </code>{' '}
                        /{' '}
                        <code className="font-mono text-xs bg-surface px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            error_file_id
                        </code>{' '}
                        · 限 20MB / 1000 行 / 在途 5 批 / 24h 窗口 · 出图一律 URL · 按同步价计费。
                    </div>
                </section>
                <section id="seedream-image" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">23</span>
                            Seedream 5.5 / 5.0 Pro / Flash 生图 · 图层拆分
                        </h2>
                    </div>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        字节 <strong className="text-navy">Seedream 5.0 Pro</strong>(即梦 / 豆包图像旗舰)—— 文生图 /
                        图生图(最多 10 张参考图)/ <strong className="text-navy">图层拆分</strong>
                        (一张图拆成底图 + 若干透明 PNG 图层,每层带坐标与名称)/ 透明背景 / 联网检索。 OpenAI Images API
                        兼容:{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            POST /v1/images/generations
                        </code>
                        ,model ={' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            seedream-5-0-pro
                        </code>{' '}
                        (旗舰,画质最佳)或{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            seedream-5-0-flash
                        </code>{' '}
                        (快速版,一口价更便宜)或{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            seedream-5-5
                        </code>{' '}
                        (新一代 5.5),三者参数完全一致。现有 OpenAI SDK 改一行 base_url 即可;图生图既可走 JSON 的{' '}
                        <code className="font-mono text-xs">image</code> 字段,也可用 SDK 的{' '}
                        <code className="font-mono text-xs">images.edit</code>(multipart)上传文件。
                    </p>
                    <div className="rounded-lg border border-brand-border bg-paper-muted px-4 py-3 mb-4 text-sm text-ink leading-relaxed">
                        ⚠️ 需先在「API 密钥」页创建一把 <strong className="text-navy">「seedream 5 pro」档</strong> 的
                        key(创建密钥时在档次里选它)。该 key 专用于{' '}
                        <code className="font-mono text-xs">seedream-5-0-pro</code>、{' '}
                        <code className="font-mono text-xs">seedream-5-0-flash</code> 与{' '}
                        <code className="font-mono text-xs">seedream-5-5</code>;调别的模型请用对应档 key。
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">
                        Pro 价格(seedream-5-0-pro,按张,按返回图实际像素分档)
                    </p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-2">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        项目
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        ≤ 261 万像素(1K / 1.5K)
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        &gt; 261 万像素(2K)
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">普通生图(文生 / 图生),每张</td>
                                    <td className="px-4 py-3 text-navy font-medium align-top">¥0.153</td>
                                    <td className="px-4 py-3 text-navy font-medium align-top">¥0.306</td>
                                </tr>
                                <tr className="border-b border-brand-border">
                                    <td className="px-4 py-3 text-ink align-top">
                                        图层拆分,每张输出(底图 + 每个图层各算 1 张)
                                    </td>
                                    <td className="px-4 py-3 text-navy font-medium align-top">¥0.0765</td>
                                    <td className="px-4 py-3 text-navy font-medium align-top">¥0.153</td>
                                </tr>
                                <tr>
                                    <td className="px-4 py-3 text-ink align-top">输入参考图</td>
                                    <td className="px-4 py-3 text-navy font-medium align-top" colSpan={2}>
                                        第 1 张免费,第 2 张起每张 ¥0.0102
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        <strong className="text-navy">Flash 价格</strong>(seedream-5-0-flash):每张{' '}
                        <strong className="text-navy">¥0.0612</strong> 一口价 —— 不分尺寸(1K–2K
                        同价),图层拆分的底图与每个图层各算 1 张,输入参考图不收费。
                    </p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        <strong className="text-navy">5.5 价格</strong>(seedream-5-5,按返回图实际像素分档):≤ 261
                        万像素每张 <strong className="text-navy">¥0.102</strong>,&gt; 261 万像素每张{' '}
                        <strong className="text-navy">¥0.1785</strong>;图层拆分的底图与每个图层各按同价算 1
                        张;输入参考图每张 <strong className="text-navy">¥0.0408</strong>(无免费张)。
                    </p>
                    <p className="m-0 mb-4 text-xs text-muted-ink leading-relaxed">
                        <code className="font-mono">n</code> 张 = n 次扣费;生成失败不扣费。 响应{' '}
                        <code className="font-mono">usage.total_tokens</code> 即本次扣费的计费单位(500,000 = ¥1),
                        <code className="font-mono">input_tokens</code> 为参考图费用、
                        <code className="font-mono">output_tokens</code> 为出图费用,可逐请求对账。
                    </p>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">参数</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        参数
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        说明
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {[
                                    [
                                        'model',
                                        'seedream-5-0-pro(旗舰)、seedream-5-0-flash(快速版)或 seedream-5-5(新一代 5.5)',
                                    ],
                                    ['prompt', '画面 / 编辑意图。图层拆分时可空(自动拆全部要素)'],
                                    [
                                        'image',
                                        '参考图:字符串或数组,http(s) URL 或 base64 data URL,最多 10 张;也接受 image_urls / images 字段名',
                                    ],
                                    [
                                        'size',
                                        '1K / 1.5K / 2K,或 宽x高 像素(面积 ≤ 4,624,220 px,不支持 3K/4K);缺省 2K(2048×2048)。resolution 同义',
                                    ],
                                    ['n', '生成张数 1–10(图层拆分固定 1)'],
                                    [
                                        'response_format',
                                        'url(默认)= 永久直链,存在我们图床或你在「存储设置」配置的 OSS;b64_json = 内联 Base64',
                                    ],
                                    [
                                        'layer_decomposition',
                                        'true = 图层拆分:必须且只能传 1 张参考图,返回底图(z_index 0)+ 最多 16 个透明 PNG 图层(z_index ≥ 1,带 bounding_box / name / description)。prompt 可用自然语言或 <bbox>x1 y1 x2 y2</bbox>(归一化 0–999)指定要拆的元素',
                                    ],
                                    [
                                        'background',
                                        'opaque(默认)/ transparent。透明背景须恰好 1 张 PNG 参考图 + output_format=png',
                                    ],
                                    ['output_format', 'jpeg(默认)/ png;拆出的图层固定为透明 PNG'],
                                    ['watermark', '默认 false;true 时右下角加「AI生成」字样'],
                                    [
                                        'seed / guidance_scale / web_search',
                                        '原样透传:随机种子 / 提示词遵循强度 / 联网检索',
                                    ],
                                ].map(([k, v]) => (
                                    <tr key={k} className="border-b border-brand-border last:border-b-0">
                                        <td className="px-4 py-2.5 align-top">
                                            <code className="font-mono text-xs text-navy">{k}</code>
                                        </td>
                                        <td className="px-4 py-2.5 text-ink align-top">{v}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">A. 文生图(一次 2 张,2K)</p>
                    <div className="mb-4">
                        <CodeBlock language="bash">{`curl https://ai.silkroadai.io/v1/images/generations \\
  -H "Authorization: Bearer $SILKROAD_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "seedream-5-0-pro",
    "prompt": "一只穿着红色唐装的小柴犬,坐在大门红灯笼下拜年,国潮插画风格,喜庆温馨",
    "size": "2K",
    "n": 2,
    "response_format": "url"
  }'`}</CodeBlock>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">B. 图生图 / 多图参考(URL 或 base64 都行)</p>
                    <div className="mb-4">
                        <CodeBlock language="bash">{`curl https://ai.silkroadai.io/v1/images/generations \\
  -H "Authorization: Bearer $SILKROAD_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "seedream-5-0-pro",
    "prompt": "参考图一中柴犬的神态和图二的古风房屋背景,绘制一幅精美的贺年国画插图",
    "image": [
      "https://example.com/assets/dog.png",
      "data:image/png;base64,iVBORw0KGgo..."
    ],
    "size": "1.5K"
  }'`}</CodeBlock>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">C. 图层拆分(layer_decomposition)</p>
                    <div className="mb-2">
                        <CodeBlock language="bash">{`curl https://ai.silkroadai.io/v1/images/generations \\
  -H "Authorization: Bearer $SILKROAD_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "seedream-5-0-pro",
    "prompt": "分离标题文字与主体鹦鹉为独立图层;鹦鹉坐标 <bbox>347 305 642 997</bbox>",
    "image": "https://example.com/poster.png",
    "layer_decomposition": true,
    "size": "2K",
    "output_format": "png"
  }'`}</CodeBlock>
                    </div>
                    <p className="m-0 mb-4 text-xs text-muted-ink leading-relaxed">
                        返回 <code className="font-mono">data[]</code> 按 <code className="font-mono">z_index</code>{' '}
                        自底向上:0 为底图(被挡住的背景会补全),其余为图层;按 z_index 升序叠回即还原整图。
                    </p>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">D. OpenAI SDK(Python)</p>
                    <div className="mb-4">
                        <CodeBlock language="python">{`from openai import OpenAI
client = OpenAI(api_key="sk-...", base_url="https://ai.silkroadai.io/v1")

# 文生图(extra_body 传 Seedream 特有参数)
r = client.images.generate(
    model="seedream-5-0-pro",
    prompt="一只柴犬商品主图,纯白背景",
    size="1K",
    response_format="url",
    extra_body={"watermark": False, "seed": 42},
)
print(r.data[0].url)

# 图生图 / 透明背景:用 images.edit 上传文件(multipart 自动转成 image 字段)
r = client.images.edit(
    model="seedream-5-0-pro",
    image=open("product.png", "rb"),
    prompt="抠出主体,纯透明背景",
    extra_body={"background": "transparent", "output_format": "png"},
)
print(r.data[0].url)`}</CodeBlock>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">E. 火山方舟官方原生路径(/api/v3)</p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        已按火山方舟 / BytePlus ModelArk 官方文档或官方 SDK 接入的,只需把 base_url 从{' '}
                        <code className="font-mono text-xs">https://ark.cn-beijing.volces.com/api/v3</code> 换成{' '}
                        <code className="font-mono text-xs">https://ai.silkroadai.io/api/v3</code>,api_key
                        换成本站「seedream 5 pro」档 key, 请求体保持官方格式即可:{' '}
                        <code className="font-mono text-xs">POST /api/v3/images/generations</code>。model
                        可直接填官方模型 ID(
                        <code className="font-mono text-xs">doubao-seedream-5-0-pro-260628</code> /{' '}
                        <code className="font-mono text-xs">doubao-seedream-5-0-flash-260915</code> /{' '}
                        <code className="font-mono text-xs">doubao-seedream-5-5-261028</code>,
                        <code className="font-mono text-xs">dola-</code> 前缀同样可用),也可填本站名{' '}
                        <code className="font-mono text-xs">seedream-5-0-pro</code> /{' '}
                        <code className="font-mono text-xs">seedream-5-0-flash</code> /{' '}
                        <code className="font-mono text-xs">seedream-5-5</code>,响应里的 model 原样回显你传的名字。
                        参数、价格、返回结构与上面完全一致;暂不支持 <code className="font-mono text-xs">stream</code>(传
                        true 返回 400)。
                    </p>
                    <div className="mb-4">
                        <CodeBlock language="bash">{`curl https://ai.silkroadai.io/api/v3/images/generations \\
  -H "Authorization: Bearer $SILKROAD_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "doubao-seedream-5-0-flash-260915",
    "prompt": "一只柴犬商品主图,纯白背景",
    "image": ["https://example.com/ref.png"],
    "size": "2K",
    "response_format": "url",
    "watermark": false
  }'`}</CodeBlock>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">返回结果(图层拆分示例)</p>
                    <div className="mb-4">
                        <CodeBlock language="json">{`{
  "created": 1788705888,
  "model": "seedream-5-0-pro",
  "data": [
    { "url": "https://images.silkroadai.io/gen/2026-09-06/….png", "size": "2048x2048", "output_format": "png", "z_index": 0 },
    {
      "url": "https://images.silkroadai.io/gen/2026-09-06/….png",
      "size": "1273x265", "output_format": "png", "z_index": 1,
      "bounding_box": { "absolute": [383, 120, 1655, 384], "normalized": [187, 59, 808, 188] },
      "name": "标题文字", "description": "黄色大号衬线标题"
    }
  ],
  "usage": { "input_tokens": 0, "output_tokens": 114750, "total_tokens": 114750, "input_images": 1, "generated_images": 2 }
}`}</CodeBlock>
                    </div>

                    <div className="rounded-lg border border-brand-border bg-paper-muted px-4 py-3 text-sm text-ink leading-relaxed space-y-1">
                        <p className="m-0">
                            <strong className="text-navy">耗时:</strong>单张 1K 约 20–40 s,2K / 图生图 40–100 s,图层拆分
                            45–60 s;客户端超时请设 ≥ 180 s。
                        </p>
                        <p className="m-0">
                            <strong className="text-navy">透明背景:</strong>参考图必须是 PNG(JPEG 会被拒),且只能传 1
                            张;拆出的图层天然带 alpha。
                        </p>
                        <p className="m-0">
                            <strong className="text-navy">常见错误:</strong>
                            <code className="font-mono text-xs">400 invalid_value</code>(size 超面积 / 图层拆分传了 0
                            或多张参考图 / 透明背景非 PNG)、
                            <code className="font-mono text-xs">400 moderation_blocked</code>
                            (提示词或图片触发内容安全)、
                            <code className="font-mono text-xs">502 upstream_error</code>
                            (上游临时不可用,重试即可,不扣费)。
                        </p>
                    </div>
                </section>

                <section id="midjourney" className="mt-12 mb-10 scroll-mt-20">
                    <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                        <h2 className="m-0 text-2xl font-semibold text-navy">
                            <span className="text-brand-accent font-bold mr-3 tabular-nums">24</span>
                            Midjourney 生图
                        </h2>
                    </div>
                    <p className="m-0 mb-3 text-sm text-ink leading-relaxed">
                        Midjourney
                        原生任务接口:文生图、多图融合、图生描述,以及放大、变体、重绘、扩图、局部重绘等按钮动作。 接口是
                        <strong className="text-navy">异步</strong>的 —— 提交后拿任务
                        ID,再轮询查询结果;一个任务通常需要几分钟,高峰期可能更久。 Base URL 是{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            https://ai.silkroadai.io
                        </code>
                        (路径以 <code className="font-mono text-xs">/mj/</code> 开头,不带{' '}
                        <code className="font-mono text-xs">/v1</code>),用{' '}
                        <code className="font-mono text-xs">Authorization: Bearer sk-xxx</code> 鉴权。
                    </p>
                    <div className="rounded-lg border border-brand-border bg-paper-muted px-4 py-3 mb-4 text-sm text-ink leading-relaxed">
                        ⚠️ 需先在「API 密钥」页创建一把 <strong className="text-navy">「Midjourney」档</strong> 的
                        key(创建密钥时在档次里选它)。该 key 只能调 Midjourney 接口;调别的模型请用对应档 key。
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">价格(按次,提交成功时扣费,任务失败自动退款)</p>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        操作
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        单价
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {[
                                    [
                                        'Imagine / Blend / Describe / Variation / Reroll / 强弱变化 / Zoom / Pan',
                                        '¥0.45 / 次',
                                    ],
                                    ['Upscale 放大', '¥0.225 / 次'],
                                    ['Inpaint 局部重绘(动作本身不扣费,只收一次 Modal)', '¥0.03 / 次'],
                                    ['Remix(Variation ¥0.45 + Modal ¥0.03)', '¥0.48 / 次'],
                                ].map(([action, price]) => (
                                    <tr key={action}>
                                        <td className="px-4 py-2.5 border-b border-brand-border text-ink">{action}</td>
                                        <td className="px-4 py-2.5 border-b border-brand-border font-mono text-navy">
                                            {price}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">1. 提交 Imagine 文生图</p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        MJ 参数写在提示词末尾。要用参考图时,把可公网访问的图片 URL 放在提示词最前面。
                    </p>
                    <div className="mb-4">
                        <CodeBlock language="bash">{`curl https://ai.silkroadai.io/mj/submit/imagine \\
  -H "Authorization: Bearer $SILKROAD_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "botType": "MID_JOURNEY",
    "prompt": "a small red paper boat on calm water --ar 16:9 --v 7"
  }'`}</CodeBlock>
                    </div>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        返回的 <code className="font-mono text-xs">result</code> 就是任务
                        ID。这一步成功只代表任务已受理,不代表出图完成:
                    </p>
                    <div className="mb-4">
                        <CodeBlock language="json">{`{ "code": 1, "description": "提交成功", "result": "1793758367387380", "properties": {} }`}</CodeBlock>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">2. 轮询任务结果</p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        建议每 5–10 秒查一次;批量查询用{' '}
                        <code className="font-mono text-xs">{'POST /mj/task/list-by-condition'}</code>,body 为{' '}
                        <code className="font-mono text-xs">{'{"ids":["..."]}'}</code>。
                    </p>
                    <div className="mb-3">
                        <CodeBlock language="bash">{`curl https://ai.silkroadai.io/mj/task/1793758367387380/fetch \\
  -H "Authorization: Bearer $SILKROAD_KEY"`}</CodeBlock>
                    </div>
                    <div className="mb-3">
                        <CodeBlock language="json">{`{
  "id": "1793758367387380",
  "action": "IMAGINE",
  "status": "SUCCESS",
  "progress": "100%",
  "imageUrl": "https://images.silkroadai.io/mj/1793758367387380/grid.webp",
  "imageUrls": [
    { "url": "https://images.silkroadai.io/mj/1793758367387380/0.png", "thumbnailUrl": "..." },
    { "url": "https://images.silkroadai.io/mj/1793758367387380/1.png", "thumbnailUrl": "..." },
    { "url": "https://images.silkroadai.io/mj/1793758367387380/2.png", "thumbnailUrl": "..." },
    { "url": "https://images.silkroadai.io/mj/1793758367387380/3.png", "thumbnailUrl": "..." }
  ],
  "buttons": [
    { "label": "U1", "customId": "MJ::JOB::upsample::1::6aea949f..." },
    { "label": "V1", "customId": "MJ::JOB::variation::1::6aea949f..." }
  ],
  "properties": { "finalPrompt": "..." },
  "failReason": ""
}`}</CodeBlock>
                    </div>
                    <ul className="m-0 mb-4 pl-5 text-sm text-ink leading-relaxed list-disc">
                        <li>
                            <code className="font-mono text-xs">imageUrls</code> 是四张
                            <strong className="text-navy">单图</strong>;
                            <code className="font-mono text-xs">imageUrl</code> 在四图任务里是四宫格
                            <strong className="text-navy">合并预览</strong>, 不要拿它当单图用。
                        </li>
                        <li>
                            Upscale 只返回一张图,<code className="font-mono text-xs">imageUrls</code> 为{' '}
                            <code className="font-mono text-xs">null</code>,取{' '}
                            <code className="font-mono text-xs">imageUrl</code>。
                        </li>
                        <li>图片链接公开可读,无需带 key。</li>
                    </ul>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        status
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        处理
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {[
                                    ['NOT_START / SUBMITTED / IN_PROGRESS', '继续查询'],
                                    ['MODAL', '等待补充参数:调用 Modal 后继续查询'],
                                    ['SUCCESS', '完成,读取图片或描述字段'],
                                    ['FAILURE / CANCEL', '终止,原因在 failReason;费用自动退回'],
                                ].map(([status, handling]) => (
                                    <tr key={status}>
                                        <td className="px-4 py-2.5 border-b border-brand-border font-mono text-xs text-navy">
                                            {status}
                                        </td>
                                        <td className="px-4 py-2.5 border-b border-brand-border text-ink">
                                            {handling}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">3. 按钮动作:放大 / 变体 / 重绘 / 扩图</p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        所有动作都提交到 <code className="font-mono text-xs">POST /mj/submit/action</code>。
                        <code className="font-mono text-xs">taskId</code> 是
                        <strong className="text-navy">直接父任务</strong>的 ID,
                        <code className="font-mono text-xs">customId</code> 从该父任务的{' '}
                        <code className="font-mono text-xs">buttons</code> 里
                        <strong className="text-navy">原样复制</strong>,不能自己拼,也不能跨任务复用。 父任务必须已经
                        SUCCESS。提交返回新任务 ID,继续按第 2 步轮询这个新 ID。
                    </p>
                    <div className="mb-3">
                        <CodeBlock language="bash">{`curl https://ai.silkroadai.io/mj/submit/action \\
  -H "Authorization: Bearer $SILKROAD_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "taskId": "1793758367387380",
    "customId": "MJ::JOB::upsample::1::6aea949fd104f061605c7ec1",
    "enableRemix": false
  }'`}</CodeBlock>
                    </div>
                    <div className="rounded-lg overflow-hidden border border-brand-border bg-surface mb-4">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr className="bg-paper-muted text-muted-ink">
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        操作
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        父任务
                                    </th>
                                    <th className="text-left px-4 py-2.5 text-xs font-semibold border-b border-brand-border">
                                        enableRemix
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {[
                                    ['Variation(V1–V4)/ Reroll / Upscale(U1–U4)', '四宫格任务', 'false'],
                                    ['Remix', '四宫格任务(用 V1–V4 按钮)', 'true,再调 Modal'],
                                    ['强变化 / 弱变化 / Zoom Out / Pan', 'Upscale 单图任务', 'false'],
                                    ['Inpaint 局部重绘', 'Upscale 单图任务', 'true,再调 Modal'],
                                ].map(([action, parent, remix]) => (
                                    <tr key={action}>
                                        <td className="px-4 py-2.5 border-b border-brand-border text-ink">{action}</td>
                                        <td className="px-4 py-2.5 border-b border-brand-border text-ink">{parent}</td>
                                        <td className="px-4 py-2.5 border-b border-brand-border text-ink">{remix}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">4. Modal 补充参数(Remix / Inpaint)</p>
                    <p className="m-0 mb-2 text-sm text-ink leading-relaxed">
                        动作响应的 <code className="font-mono text-xs">description</code> 为{' '}
                        <code className="font-mono text-xs">Waiting for window confirm</code>、或{' '}
                        <code className="font-mono text-xs">properties.remix</code> 为 true、或任务状态为{' '}
                        <code className="font-mono text-xs">MODAL</code> 时,用
                        <strong className="text-navy">动作响应的 result</strong>调 Modal。
                        <code className="font-mono text-xs">code</code> 可能是 1 或 21,不要只靠它判断。 Inpaint 额外传{' '}
                        <code className="font-mono text-xs">maskBase64</code>:与单图同尺寸的 PNG 蒙版原始 Base64 (不带{' '}
                        <code className="font-mono text-xs">data:</code> 前缀),白色区域重绘、黑色区域保留。
                        提交后状态可能短暂仍为 MODAL,继续轮询即可,不要重复提交。
                    </p>
                    <div className="mb-4">
                        <CodeBlock language="bash">{`curl https://ai.silkroadai.io/mj/submit/modal \\
  -H "Authorization: Bearer $SILKROAD_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "taskId": "ACTION_RESPONSE_RESULT",
    "prompt": "修改后的完整提示词",
    "maskBase64": "RAW_BASE64_PNG_MASK"
  }'`}</CodeBlock>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">5. Blend 多图融合 / Describe 图生描述</p>
                    <div className="mb-3">
                        <CodeBlock language="bash">{`# Blend:base64Array 可放图片 URL,或不带 data: 前缀的原始 Base64
curl https://ai.silkroadai.io/mj/submit/blend \\
  -H "Authorization: Bearer $SILKROAD_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "botType": "MID_JOURNEY",
    "base64Array": ["IMAGE_URL_1", "IMAGE_URL_2"],
    "dimensions": "LANDSCAPE"
  }'

# Describe:完成后从 promptEn 或 properties.finalPrompt 读描述(不一定是英文)
curl https://ai.silkroadai.io/mj/submit/describe \\
  -H "Authorization: Bearer $SILKROAD_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "botType": "MID_JOURNEY", "link": "IMAGE_URL" }'`}</CodeBlock>
                    </div>

                    <p className="m-0 mb-2 text-sm font-medium text-navy">注意事项</p>
                    <ul className="m-0 mb-2 pl-5 text-sm text-ink leading-relaxed list-disc">
                        <li>
                            提交请求超时或断连时结果未知,先查已有任务,不要自动重提:
                            <code className="font-mono text-xs">state</code> 只是业务备注,不是幂等键。
                        </li>
                        <li>
                            暂不支持 <code className="font-mono text-xs">notifyHook</code> 回调,请用轮询。
                        </li>
                        <li>Custom Zoom 自定义比例扩图目前不稳定,失败时费用自动退回;优先用 Zoom Out 按钮。</li>
                        <li>
                            任务只能由创建它的账号查询和操作;别的账号查询返回{' '}
                            <code className="font-mono text-xs">task_no_found</code>。
                        </li>
                    </ul>
                </section>

                <section className="mt-12 mb-6 text-center">
                    <h2 className="m-0 mb-2 text-base font-semibold text-navy">遇到问题?</h2>
                    <p className="m-0 text-sm text-muted-ink">
                        微信{' '}
                        <code className="font-mono text-xs bg-paper-muted px-1.5 py-0.5 rounded border border-brand-border text-navy">
                            Global_Ads
                        </code>{' '}
                        · 邮箱{' '}
                        <a
                            href="mailto:support@silkroadai.io"
                            className="text-navy no-underline border-b border-dotted border-navy hover:text-brand-accent hover:border-brand-accent"
                        >
                            support@silkroadai.io
                        </a>
                    </p>
                </section>
            </div>
        </main>
    );
}

/* ──────────────────────────────────────────────────────────────────── */

function AgentBlock({
    id,
    number,
    title,
    docsUrl,
    docsLabel,
    children,
}: {
    id: string;
    number: string;
    title: string;
    docsUrl: string;
    docsLabel: string;
    children: React.ReactNode;
}) {
    return (
        <section id={id} className="mb-10 scroll-mt-20">
            <div className="flex items-baseline justify-between flex-wrap gap-2 mb-4 pb-3 border-b-2 border-brand-accent">
                <h2 className="m-0 text-2xl font-semibold text-navy">
                    <span className="text-brand-accent font-bold mr-3 tabular-nums">{number}</span>
                    {title}
                </h2>
                <a
                    href={docsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm text-muted-ink no-underline hover:text-navy"
                >
                    官方文档 → <span className="font-mono text-xs">{docsLabel}</span>
                </a>
            </div>
            {children}
        </section>
    );
}

function ConfigList({ items }: { items: Array<[string, string]> }) {
    return (
        <ul className="list-none p-0 m-0 grid grid-cols-1 gap-2">
            {items.map(([k, v]) => (
                <li key={k} className="flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3 text-sm">
                    <span className="text-muted-ink min-w-[180px] text-xs uppercase tracking-wide">{k}</span>
                    <span className="font-mono text-sm text-navy break-all">{v}</span>
                </li>
            ))}
        </ul>
    );
}

function CodeBlock({
    language,
    children,
}: {
    language: 'bash' | 'python' | 'typescript' | 'yaml' | 'json';
    children: string;
}) {
    return (
        <div className="rounded-lg overflow-hidden border border-brand-border bg-navy-strong" data-language={language}>
            <div className="flex items-center justify-between px-4 py-2 border-b border-white/10">
                <span className="text-xs font-mono uppercase tracking-wider text-paper-muted opacity-70">
                    {language}
                </span>
            </div>
            <pre className="m-0 p-4 overflow-x-auto text-sm leading-relaxed">
                <code className="font-mono text-paper-muted block" style={{ whiteSpace: 'pre', wordBreak: 'normal' }}>
                    {children}
                </code>
            </pre>
        </div>
    );
}
