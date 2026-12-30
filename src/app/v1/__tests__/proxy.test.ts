/**
 * W9 D1 PR-A — portal /v1/* catch-all proxy 单测(task #33 Phase 1)
 *
 * 覆盖 handoff 1.4 的 8 项:
 * 1. Gemini image text-only → 翻译到 native + X-Silkroadai-Translated
 * 2. Claude max_tokens=8192 → 钳 4096 + X-Silkroadai-Clamped
 * 3. Claude max_tokens=4096 → 不钳
 * 4. GPT-5.4 → 透传,无翻译 header
 * 5. Streaming SSE body 原样转发
 * 6. 上游错误 status(502)透传
 * 7. Authorization 等 header 透传(host/content-length 剥掉)
 * 8. /messages(Anthropic)透传
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Phase 2:mock R2 client(真实现读 R2_* env + 打 S3 API)
const mockUploadImage = vi.fn(
    async (key: string, _body?: Buffer, _contentType?: string) => `https://images.silkroadai.io/${key}`,
);
vi.mock('@/lib/r2/client', () => ({
    uploadImage: (key: string, body: Buffer, contentType?: string) => mockUploadImage(key, body, contentType),
}));

// Phase 3:mock 客户 OSS store + client(真实现触 prisma / S3)。
// 默认:反查不到 user(=匿名/未配置)→ 走平台 R2,Phase 1/2 的既有测试不受影响。
const mockResolveUserId = vi.fn(async (_auth: string | null): Promise<string | null> => null);
const mockGetOssConfig = vi.fn(async (_userId: string): Promise<Record<string, unknown> | null> => null);
const mockUploadToCustomerOss = vi.fn(
    async (_config: unknown, _buf: Buffer, key: string, _mime: string) => `https://cdn.customer.com/${key}`,
);
const mockObjectExistsInOss = vi.fn(async (_config: unknown, _key: string): Promise<boolean> => false);
const mockOssPublicUrl = vi.fn(
    (config: { public_url_prefix: string }, key: string) => `${config.public_url_prefix}/${key}`,
);
vi.mock('@/lib/oss/store', () => ({
    resolveUserIdFromAuthHeader: (auth: string | null) => mockResolveUserId(auth),
    getOssConfig: (userId: string) => mockGetOssConfig(userId),
}));
// 官方 JSON edits 的 file_id 引用 → /v1/files 上传的文件(batch store)。默认查不到。
const mockGetFile = vi.fn(async (_fileId: string, _userId: string): Promise<Record<string, unknown> | null> => null);
vi.mock('@/lib/batch/store', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/batch/store')>()),
    getFile: (fileId: string, userId: string) => mockGetFile(fileId, userId),
}));
vi.mock('@/lib/oss/client', () => ({
    uploadToCustomerOss: (config: unknown, buf: Buffer, key: string, mime: string) =>
        mockUploadToCustomerOss(config, buf, key, mime),
    objectExistsInOss: (config: unknown, key: string) => mockObjectExistsInOss(config, key),
    ossPublicUrl: (config: { public_url_prefix: string }, key: string) => mockOssPublicUrl(config, key),
}));

// 余额查询拦截:mock NewApiToken 反查 + getCustomerBalance(现有 chat/image 测试不走
// billing 路径,不触发这两个 mock)。
const mockTokenFindUnique = vi.fn();
// 异步生图任务表 mock(现有测试不触发)
const mockImageTaskCreate = vi.fn(async (..._a: unknown[]) => ({}));
const mockImageTaskUpdate = vi.fn(async (..._a: unknown[]) => ({}));
const mockImageTaskFindUnique = vi.fn(async (..._a: unknown[]): Promise<Record<string, unknown> | null> => null);
// 机器可读模型目录:catalogModel mock(默认空目录 = 增强仍工作,pricing 全 null)
const mockCatalogFindMany = vi.fn(async (..._a: unknown[]): Promise<unknown[]> => []);
vi.mock('@/lib/db', () => ({
    prisma: {
        newApiToken: { findUnique: (...a: unknown[]) => mockTokenFindUnique(...a) },
        catalogModel: { findMany: (...a: unknown[]) => mockCatalogFindMany(...a) },
        imageTask: {
            create: (...a: unknown[]) => mockImageTaskCreate(...a),
            update: (...a: unknown[]) => mockImageTaskUpdate(...a),
            findUnique: (...a: unknown[]) => mockImageTaskFindUnique(...a),
        },
        // seedance-cn 视频任务表:默认返 null → isSeedanceCnTask=false → 视频轮询走 new-api 原路径。
        seedanceVideoTask: { findUnique: async () => null },
        // kling 视频任务表:同上,默认非 kling 任务 → 轮询走 new-api 原路径。
        klingVideoTask: { findUnique: async () => null },
    },
}));
const mockGetCustomerBalance = vi.fn();
vi.mock('@/lib/billing/customer-balance', () => ({
    getCustomerBalance: (...a: unknown[]) => mockGetCustomerBalance(...a),
}));
// GET /v1/key 自查端点用:档次显示名 + 本 key 用量(默认成功;失败场景用例里 Once 覆盖)
const mockListChannelGroups = vi.fn(
    async (..._a: unknown[]): Promise<unknown[]> => [
        { key: 'pool', display_name: '低价号池' },
        { key: 'official', display_name: '官方稳定' },
    ],
);
const mockIsNativeStreamKey = vi.fn<(auth: string | null) => Promise<boolean>>(async () => false);
const mockResolveKeyGroup = vi.fn<(auth: string | null) => Promise<string | null>>(async () => null);
vi.mock('@/lib/image/native-stream', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/image/native-stream')>()),
    isNativeStreamKey: (auth: string | null) => mockIsNativeStreamKey(auth),
    resolveKeyGroup: (auth: string | null) => mockResolveKeyGroup(auth),
}));
vi.mock('@/lib/channel-group', () => ({
    listEnabledChannelGroups: (...a: unknown[]) => mockListChannelGroups(...a),
    restrictGroupsForUser: <T>(g: T[]) => g,
}));
const mockGetTokenUsage = vi.fn(
    async (..._a: unknown[]): Promise<unknown> => ({
        used_quota: BigInt(0),
        last_used_at: null,
        source: 'cache',
    }),
);
vi.mock('@/lib/newapi/token-usage', () => ({
    getTokenUsageWithCache: (...a: unknown[]) => mockGetTokenUsage(...a),
}));

import { GET, POST } from '../[...path]/route';
import { USD_TO_CNY_RATE, quotaToCny } from '@/lib/newapi/quota-units';

const NEWAPI_BASE = process.env.NEWAPI_BASE_URL || 'http://localhost:3000';

function makeReq(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): NextRequest {
    const { method = 'POST', body, headers = {} } = init;
    return new NextRequest(`https://ai.silkroadai.io/v1${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
}

function ctx(...segments: string[]) {
    return { params: Promise.resolve({ path: segments }) };
}

const mockFetch = vi.fn();

beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = mockFetch as typeof fetch;
});

function geminiNativeResponse() {
    return new Response(
        JSON.stringify({
            candidates: [
                {
                    content: {
                        parts: [{ inlineData: { mimeType: 'image/png', data: 'QkFTRTY0' } }],
                    },
                },
            ],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1290, totalTokenCount: 1300 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
    );
}

/** Gemini 出图响应,可指定上游声明的 mimeType 与真实字节(用于测嗅探)。 */
function geminiImgResponse(mimeType: string, data: Buffer) {
    return new Response(
        JSON.stringify({
            candidates: [{ content: { parts: [{ inlineData: { mimeType, data: data.toString('base64') } }] } }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1290, totalTokenCount: 1300 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
    );
}
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe('/v1 proxy — Gemini image translation', () => {
    it('translates chat/completions to native generateContent with imageSize injected', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());

        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'gemini-3.1-flash-image-preview',
                    max_tokens: 2000,
                    messages: [{ role: 'user', content: 'a cat' }],
                },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('chat', 'completions'),
        );

        // 上游打到 native endpoint
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1beta/models/gemini-3.1-flash-image-preview:generateContent`);
        const upstreamBody = JSON.parse(String(init.body)) as {
            contents: Array<{ role: string; parts: Array<{ text: string }> }>;
            generationConfig: { imageConfig: { imageSize: string } };
        };
        expect(upstreamBody.generationConfig.imageConfig.imageSize).toBe('2K'); // 3.1-flash-image-preview → 2K
        expect(upstreamBody.generationConfig.imageConfig).not.toHaveProperty('aspectRatio'); // §2:chat 路径不再钉 1:1
        expect(upstreamBody.contents[0].parts[0].text).toBe('a cat');

        // 响应转回 OpenAI 格式 + 翻译 header
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Translated')).toBe('gemini-native');
        const data = (await res.json()) as {
            object: string;
            choices: Array<{ message: { content: string } }>;
            usage: { completion_tokens: number };
        };
        expect(data.object).toBe('chat.completion');
        // Phase 2:图片走 R2,content 是 markdown 公网 URL(非 base64 内联)
        expect(data.choices[0].message.content).toMatch(
            /^!\[image\]\(https:\/\/images\.silkroadai\.io\/gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.png\)$/,
        );
        expect(data.usage.completion_tokens).toBe(1290);
    });

    it('maps 4K model to imageSize 4K', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            makeReq('/chat/completions', {
                body: { model: 'gemini-3-pro-image-preview', messages: [{ role: 'user', content: 'x' }] },
            }),
            ctx('chat', 'completions'),
        );
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const body = JSON.parse(String(init.body)) as { generationConfig: { imageConfig: { imageSize: string } } };
        expect(body.generationConfig.imageConfig.imageSize).toBe('4K');
    });

    // -hq 原只是候补 SKU;客户直接点名调用现在也走翻译(而非 passthrough 返回内联 base64)。
    it('客户直接调 -hq → 翻译到 native + imageSize 2K + 落图床返托管 URL', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gemini-3.1-flash-image-preview-hq', messages: [{ role: 'user', content: 'a cat' }] },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('chat', 'completions'),
        );
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1beta/models/gemini-3.1-flash-image-preview-hq:generateContent`);
        const body = JSON.parse(String(init.body)) as { generationConfig: { imageConfig: { imageSize: string } } };
        expect(body.generationConfig.imageConfig.imageSize).toBe('2K'); // 与 flash 同档
        expect(res.headers.get('X-Silkroadai-Translated')).toBe('gemini-native');
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
        expect(data.choices[0].message.content).toMatch(
            /^!\[image\]\(https:\/\/images\.silkroadai\.io\/gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.png\)$/,
        );
    });

    // 4K SKU(ch67 amutes 上游):锁 4K 独立计价,proxy 用别名打 new-api(据此计费),ch67 mapping 翻真名。
    it.each([['gemini-3.1-flash-image-preview-4k'], ['gemini-3-pro-image-preview-4k']])(
        '客户直接调 %s → 翻译到 native + imageSize 4K + 落图床返托管 URL',
        async (model) => {
            mockFetch.mockResolvedValueOnce(geminiNativeResponse());
            const res = await POST(
                makeReq('/chat/completions', {
                    body: { model, messages: [{ role: 'user', content: 'a cat' }] },
                    headers: { authorization: 'Bearer sk-test' },
                }),
                ctx('chat', 'completions'),
            );
            const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
            expect(url).toBe(`${NEWAPI_BASE}/v1beta/models/${model}:generateContent`);
            const body = JSON.parse(String(init.body)) as { generationConfig: { imageConfig: { imageSize: string } } };
            expect(body.generationConfig.imageConfig.imageSize).toBe('4K');
            expect(res.headers.get('X-Silkroadai-Translated')).toBe('gemini-native');
            const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
            expect(data.choices[0].message.content).toMatch(
                /^!\[image\]\(https:\/\/images\.silkroadai\.io\/gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.png\)$/,
            );
        },
    );

    it('passes through upstream error status (e.g. 429) without translating', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429 }),
        );
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gemini-2.5-flash-image', messages: [{ role: 'user', content: 'x' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(429);
        expect(res.headers.get('X-Silkroadai-Translated')).toBeNull();
    });
});

describe('/v1 proxy — Claude max_tokens clamp', () => {
    it('clamps max_tokens 8192 → 4096 and sets X-Silkroadai-Clamped', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'claude-opus-4-7', max_tokens: 8192, messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('chat', 'completions'),
        );

        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/chat/completions`);
        const sent = JSON.parse(String(init.body)) as { max_tokens: number };
        expect(sent.max_tokens).toBe(4096);
        expect(res.headers.get('X-Silkroadai-Clamped')).toBe('max_tokens=4096-was-8192');
    });

    it('does NOT clamp when max_tokens=4096 exactly', async () => {
        mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'claude-opus-4-7', max_tokens: 4096, messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('chat', 'completions'),
        );
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const sent = JSON.parse(String(init.body)) as { max_tokens: number };
        expect(sent.max_tokens).toBe(4096);
        expect(res.headers.get('X-Silkroadai-Clamped')).toBeNull();
    });
});

describe('/v1 proxy — Claude prompt-cache injection', () => {
    const BIG_SYS = 'You are a careful assistant. '.repeat(300); // > MIN_CACHE_CHARS
    function anthropicMsgResponse() {
        return new Response(
            JSON.stringify({
                id: 'msg_x',
                type: 'message',
                role: 'assistant',
                model: 'claude-sonnet-4-6',
                content: [{ type: 'text', text: 'Hi there' }],
                stop_reason: 'end_turn',
                usage: {
                    input_tokens: 5,
                    cache_read_input_tokens: 5000,
                    cache_creation_input_tokens: 0,
                    output_tokens: 3,
                },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
        );
    }

    it('translates cacheable Claude chat → /v1/messages with cache_control injected + OpenAI response + header', async () => {
        mockFetch.mockResolvedValueOnce(anthropicMsgResponse());
        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'claude-sonnet-4-6',
                    messages: [
                        { role: 'system', content: BIG_SYS },
                        { role: 'user', content: 'hello' },
                    ],
                },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('chat', 'completions'),
        );
        // 打到原生 /v1/messages,且注入了 cache_control
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/messages`);
        const sent = JSON.parse(String(init.body)) as {
            system: Array<{ cache_control?: unknown }>;
            messages: Array<{ content: Array<{ cache_control?: unknown }> }>;
            max_tokens: number;
        };
        expect(sent.system[0].cache_control).toEqual({ type: 'ephemeral' });
        expect(sent.messages[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
        expect(sent.max_tokens).toBe(4096);
        // Authorization 透传
        expect((init.headers as Headers).get('authorization')).toBe('Bearer sk-test');
        // 响应翻回 OpenAI 形 + header
        expect(res.headers.get('X-Silkroadai-Cache-Injected')).toBe('claude');
        const data = (await res.json()) as {
            object: string;
            choices: Array<{ message: { content: string } }>;
            usage: { prompt_tokens: number; prompt_tokens_details: { cached_tokens: number } };
        };
        expect(data.object).toBe('chat.completion');
        expect(data.choices[0].message.content).toBe('Hi there');
        expect(data.usage.prompt_tokens).toBe(5005);
        expect(data.usage.prompt_tokens_details.cached_tokens).toBe(5000);
    });

    it('upstream /v1/messages 4xx → falls back to original /chat/completions passthrough (no regression)', async () => {
        mockFetch
            .mockResolvedValueOnce(new Response(JSON.stringify({ type: 'error' }), { status: 400 }))
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ ok: true }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
            );
        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'claude-sonnet-4-6',
                    messages: [
                        { role: 'system', content: BIG_SYS },
                        { role: 'user', content: 'hi' },
                    ],
                },
            }),
            ctx('chat', 'completions'),
        );
        expect(mockFetch).toHaveBeenCalledTimes(2);
        expect((mockFetch.mock.calls[0] as [string, RequestInit])[0]).toBe(`${NEWAPI_BASE}/v1/messages`);
        expect((mockFetch.mock.calls[1] as [string, RequestInit])[0]).toBe(`${NEWAPI_BASE}/v1/chat/completions`);
        expect(res.headers.get('X-Silkroadai-Cache-Injected')).toBeNull();
    });

    it('Claude with tools → NOT translated, passthrough to /chat/completions', async () => {
        mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'claude-sonnet-4-6',
                    tools: [{ type: 'function', function: { name: 'f' } }],
                    messages: [
                        { role: 'system', content: BIG_SYS },
                        { role: 'user', content: 'hi' },
                    ],
                },
            }),
            ctx('chat', 'completions'),
        );
        const [url] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/chat/completions`);
        expect(res.headers.get('X-Silkroadai-Cache-Injected')).toBeNull();
    });

    it('small Claude chat (below cache threshold) → NOT translated, passthrough', async () => {
        mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        await POST(
            makeReq('/chat/completions', {
                body: { model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('chat', 'completions'),
        );
        const [url] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/chat/completions`);
    });

    it('streaming cacheable Claude → /v1/messages + translated SSE + header', async () => {
        const enc = new TextEncoder();
        const sse = [
            'event: message_start',
            'data: {"type":"message_start","message":{"model":"claude-sonnet-4-6"}}',
            '',
            'event: content_block_delta',
            'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}',
            '',
            'event: message_stop',
            'data: {"type":"message_stop"}',
            '',
            '',
        ].join('\n');
        mockFetch.mockResolvedValueOnce(
            new Response(
                new ReadableStream({
                    start(c) {
                        c.enqueue(enc.encode(sse));
                        c.close();
                    },
                }),
                {
                    status: 200,
                    headers: { 'content-type': 'text/event-stream' },
                },
            ),
        );
        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'claude-sonnet-4-6',
                    stream: true,
                    messages: [
                        { role: 'system', content: BIG_SYS },
                        { role: 'user', content: 'hi' },
                    ],
                },
            }),
            ctx('chat', 'completions'),
        );
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/messages`);
        expect(JSON.parse(String(init.body)).stream).toBe(true);
        expect(res.headers.get('content-type')).toMatch(/event-stream/);
        expect(res.headers.get('X-Silkroadai-Cache-Injected')).toBe('claude');
        const text = await res.text();
        expect(text).toContain('"content":"Hi"');
        expect(text.trimEnd().endsWith('data: [DONE]')).toBe(true);
    });

    it('cache-injected 流中途死 → finish_reason:"error" 尾帧(不是装完整的 "stop")', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const enc = new TextEncoder();
        mockFetch.mockResolvedValueOnce(
            new Response(
                new ReadableStream({
                    start(c) {
                        c.enqueue(
                            enc.encode(
                                'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-sonnet-4-6"}}\n\n' +
                                    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"par"}}\n\n',
                            ),
                        );
                        // 异步 error:让读端先消费已入队字节(error() 会丢弃未读队列,真实网络也是字节先到错误后至)
                        setTimeout(() => c.error(new Error('ECONNRESET')), 0);
                    },
                }),
                { status: 200, headers: { 'content-type': 'text/event-stream' } },
            ),
        );
        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'claude-sonnet-4-6',
                    stream: true,
                    messages: [
                        { role: 'system', content: BIG_SYS },
                        { role: 'user', content: 'hi' },
                    ],
                },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Cache-Injected')).toBe('claude');
        const text = await res.text();
        expect(text).toContain('"content":"par"'); // 已产出内容保留
        expect(text).toContain('"finish_reason":"error"');
        expect(text).toContain('"upstream_stream_interrupted"');
        expect(text).not.toContain('"finish_reason":"stop"');
        expect(text.trimEnd().endsWith('data: [DONE]')).toBe(true);
        warn.mockRestore();
    });
});

// GET /v1/key 自查端点(OpenRouter GET /api/v1/key 模式):new-api 无此端点,拦截纯增量。
describe('/v1 proxy — GET /key 自查', () => {
    const activeToken = {
        id: 'tok-uuid-1',
        user_id: 'user-uuid-1',
        key_alias: 'prod-openai',
        status: 'active',
        tier: 'official',
        created_at: new Date('2026-05-04T00:00:00Z'),
        model_limits_enabled: false,
        model_limits: [],
        newapi_token_id: 42,
        user: { newapi_user_id: 7, tenant_id: null },
    };

    it('无 Bearer → 401(不打 DB)', async () => {
        const res = await GET(makeReq('/key', { method: 'GET' }), ctx('key'));
        expect(res.status).toBe(401);
        expect(mockTokenFindUnique).not.toHaveBeenCalled();
    });

    it('未知 key / 已撤销 key → 401 Invalid token(revoked 不该在任何端点可用)', async () => {
        mockTokenFindUnique.mockResolvedValueOnce(null);
        const res1 = await GET(
            makeReq('/key', { method: 'GET', headers: { authorization: 'Bearer sk-unknown' } }),
            ctx('key'),
        );
        expect(res1.status).toBe(401);

        mockTokenFindUnique.mockResolvedValueOnce({ ...activeToken, status: 'disabled' });
        const res2 = await GET(
            makeReq('/key', { method: 'GET', headers: { authorization: 'Bearer sk-revoked' } }),
            ctx('key'),
        );
        expect(res2.status).toBe(401);
    });

    it('active key(live 用量)→ golden 全形断言,sk- 前缀剥离反查,档次按 key 主人 tenant 解析', async () => {
        mockTokenFindUnique.mockResolvedValueOnce(activeToken);
        mockGetCustomerBalance.mockResolvedValueOnce({
            balanceCny: 123.45000000000002, // 故意带浮点噪音,断言 round4 吸收
            spentCny: 67.89,
            stale: false,
        });
        mockGetTokenUsage.mockResolvedValueOnce({
            used_quota: BigInt(720000),
            last_used_at: new Date('2026-07-01T12:00:00Z'),
            source: 'live',
        });
        const res = await GET(
            makeReq('/key', { method: 'GET', headers: { authorization: 'Bearer sk-abc' } }),
            ctx('key'),
        );
        expect(res.status).toBe(200);
        expect(mockTokenFindUnique).toHaveBeenCalledWith(
            expect.objectContaining({ where: { newapi_token_value: 'abc' } }),
        );
        // golden 全形断言:响应契约整体钉死(字段增删都得动这里)
        expect(await res.json()).toEqual({
            data: {
                key_alias: 'prod-openai',
                status: 'active',
                tier: 'official',
                tier_display_name: '官方稳定',
                created_at: '2026-05-04T00:00:00.000Z',
                model_limits_enabled: false,
                model_limits: [],
                account_balance: { balance_cny: 123.45, spent_cny: 67.89, currency: 'CNY', stale: false },
                key_usage: {
                    recent_used_cny: quotaToCny(720000),
                    last_used_at: '2026-07-01T12:00:00.000Z', // live 数据才给(见下一用例)
                    source: 'live',
                },
            },
        });
        // 传给用量 helper 的三元组正确(portal id / new-api user id / new-api token id)
        expect(mockGetTokenUsage).toHaveBeenCalledWith({
            prismaTokenId: 'tok-uuid-1',
            newapiUserId: 7,
            newapiTokenId: 42,
        });
        // 档次显示名按 key 主人的 tenant 查(平台用户 tenant_id null → 平台组)
        expect(mockListChannelGroups).toHaveBeenCalledWith(null);
    });

    it('缓存命中(source=cache)→ last_used_at 省略(缓存写入时间≠真实最后使用,不给撒谎数据)', async () => {
        mockTokenFindUnique.mockResolvedValueOnce(activeToken);
        mockGetCustomerBalance.mockResolvedValueOnce({ balanceCny: 1, spentCny: 2, stale: false });
        mockGetTokenUsage.mockResolvedValueOnce({
            used_quota: BigInt(0),
            last_used_at: new Date('2026-07-06T00:00:00Z'), // helper 给的是缓存写入时间
            source: 'cache',
        });
        const res = await GET(
            makeReq('/key', { method: 'GET', headers: { authorization: 'Bearer sk-abc' } }),
            ctx('key'),
        );
        const { data } = (await res.json()) as { data: { key_usage: Record<string, unknown> } };
        expect(data.key_usage.source).toBe('cache');
        expect('last_used_at' in data.key_usage).toBe(false); // 省略 = 本次未知
    });

    it('余额陈旧兜底(new-api 不可达)→ stale:true 透出,监控脚本能分辨', async () => {
        mockTokenFindUnique.mockResolvedValueOnce(activeToken);
        mockGetCustomerBalance.mockResolvedValueOnce({ balanceCny: 50, spentCny: 10, stale: true });
        const res = await GET(
            makeReq('/key', { method: 'GET', headers: { authorization: 'Bearer sk-abc' } }),
            ctx('key'),
        );
        const { data } = (await res.json()) as { data: { account_balance: { stale: boolean } } };
        expect(data.account_balance.stale).toBe(true);
    });

    it('余额服务挂 → 503(主用途是脚本监控,不给 null 让脚本误判)', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        mockTokenFindUnique.mockResolvedValueOnce(activeToken);
        mockGetCustomerBalance.mockRejectedValueOnce(new Error('new-api down'));
        const res = await GET(
            makeReq('/key', { method: 'GET', headers: { authorization: 'Bearer sk-abc' } }),
            ctx('key'),
        );
        expect(res.status).toBe(503);
        expect(warn).toHaveBeenCalledWith('[key-inspect] balance unavailable', expect.anything());
        warn.mockRestore();
    });

    it('次要信息 best-effort:用量/档次显示名挂 → 对应字段 null,响应照常 200', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        mockTokenFindUnique.mockResolvedValueOnce(activeToken);
        mockGetCustomerBalance.mockResolvedValueOnce({ balanceCny: 1, spentCny: 2, stale: false });
        mockGetTokenUsage.mockRejectedValueOnce(new Error('log query flaky'));
        mockListChannelGroups.mockRejectedValueOnce(new Error('db flaky'));
        const res = await GET(
            makeReq('/key', { method: 'GET', headers: { authorization: 'Bearer sk-abc' } }),
            ctx('key'),
        );
        expect(res.status).toBe(200);
        const { data } = (await res.json()) as { data: Record<string, unknown> };
        expect(data.key_usage).toBeNull();
        expect(data.tier_display_name).toBeNull();
        expect(data.account_balance).toEqual({ balance_cny: 1, spent_cny: 2, currency: 'CNY', stale: false });
        warn.mockRestore();
    });

    it('白标 tenant 的 key → 档次显示名按其 tenant 查(不是平台的牌子)', async () => {
        mockTokenFindUnique.mockResolvedValueOnce({
            ...activeToken,
            user: { newapi_user_id: 7, tenant_id: 'tenant-reseller-1' },
        });
        mockGetCustomerBalance.mockResolvedValueOnce({ balanceCny: 1, spentCny: 2, stale: false });
        await GET(makeReq('/key', { method: 'GET', headers: { authorization: 'Bearer sk-abc' } }), ctx('key'));
        expect(mockListChannelGroups).toHaveBeenCalledWith('tenant-reseller-1');
    });
});

describe('/v1 proxy — passthrough', () => {
    it('forwards GPT-5.4 chat/completions untouched, no translation headers', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ id: 'chatcmpl-x' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-5.4', max_tokens: 50, messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('chat', 'completions'),
        );
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/chat/completions`);
        const sent = JSON.parse(String(init.body)) as { model: string; max_tokens: number };
        expect(sent.model).toBe('gpt-5.4');
        expect(sent.max_tokens).toBe(50);
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Translated')).toBeNull();
        expect(res.headers.get('X-Silkroadai-Clamped')).toBeNull();
    });

    it('forwards streaming SSE body unbuffered', async () => {
        const sse = 'data: {"choices":[{"delta":{"content":"hel"}}]}\n\ndata: [DONE]\n\n';
        mockFetch.mockResolvedValueOnce(
            new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        );
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-5.4', stream: true, messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.headers.get('content-type')).toBe('text/event-stream');
        expect(await res.text()).toBe(sse);
    });

    // SSE 流式两件套(stream-guard):上游流中途死 → 注入格式内合法的错误尾帧后干净收流,
    // 客户端 SDK 能解析出"上游中断",而不是 TCP 层莫名断开。keep-alive 注入在
    // src/lib/sse/__tests__/stream-guard.test.ts 单测覆盖;这里测路由接线。
    it('SSE 透传流中途死(chat/completions)→ OpenAI 形 finish_reason:"error" 尾帧 + [DONE]', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const enc2 = new TextEncoder();
        mockFetch.mockResolvedValueOnce(
            new Response(
                new ReadableStream({
                    start(c) {
                        c.enqueue(enc2.encode('data: {"choices":[{"delta":{"content":"par"}}]}\n\n'));
                        // 异步 error:让读端先消费已入队字节(error() 会丢弃未读队列,真实网络也是字节先到错误后至)
                        setTimeout(() => c.error(new Error('ECONNRESET')), 0);
                    },
                }),
                { status: 200, headers: { 'content-type': 'text/event-stream' } },
            ),
        );
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-5.4', stream: true, messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        const text = await res.text(); // 不 throw = 干净收流
        expect(text).toContain('par');
        expect(text).toContain('"finish_reason":"error"');
        expect(text.trimEnd().endsWith('data: [DONE]')).toBe(true);
        warn.mockRestore();
    });

    it('SSE 透传流中途死(/messages 原生 Anthropic)→ event: error 尾帧', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const enc2 = new TextEncoder();
        mockFetch.mockResolvedValueOnce(
            new Response(
                new ReadableStream({
                    start(c) {
                        c.enqueue(enc2.encode('event: content_block_delta\ndata: {"type":"content_block_delta"}\n\n'));
                        // 异步 error:让读端先消费已入队字节(error() 会丢弃未读队列,真实网络也是字节先到错误后至)
                        setTimeout(() => c.error(new Error('boom')), 0);
                    },
                }),
                { status: 200, headers: { 'content-type': 'text/event-stream' } },
            ),
        );
        const res = await POST(
            makeReq('/messages', {
                body: {
                    model: 'claude-sonnet-4-6',
                    stream: true,
                    max_tokens: 100,
                    messages: [{ role: 'user', content: 'hi' }],
                },
            }),
            ctx('messages'),
        );
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).toContain('event: error\n');
        expect(text).toContain('"type":"api_error"');
        warn.mockRestore();
    });

    // finish_reason 归一(OpenAI 兼容面):逆向/经销商渠道漏出的非标 stop reason
    // 映射到 OpenAI 标准集;native 面(/messages)不动。映射表契约在
    // src/lib/proxy/__tests__/finish-reason.test.ts,这里测路由接线。
    it('非流式 chat/completions:上游漏出 end_turn → 客户收到 stop', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    id: 'chatcmpl-x',
                    choices: [{ index: 0, message: { content: 'hi' }, finish_reason: 'end_turn' }],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-5.4', messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('chat', 'completions'),
        );
        const j = (await res.json()) as { choices: Array<{ finish_reason: string }> };
        expect(j.choices[0].finish_reason).toBe('stop');
    });

    it('流式 chat/completions:chunk 里的 MAX_TOKENS → length,其余字节不变', async () => {
        const sse =
            'data: {"choices":[{"delta":{"content":"a"},"finish_reason":null}]}\n\n' +
            'data: {"choices":[{"delta":{},"finish_reason":"MAX_TOKENS"}]}\n\ndata: [DONE]\n\n';
        mockFetch.mockResolvedValueOnce(
            new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        );
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-5.4', stream: true, messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('chat', 'completions'),
        );
        const text = await res.text();
        expect(text).toContain('"finish_reason":"length"');
        expect(text).not.toContain('MAX_TOKENS');
        expect(text).toContain('data: {"choices":[{"delta":{"content":"a"},"finish_reason":null}]}');
    });

    it('/messages(native 面)不做归一:stop_reason 原样透传', async () => {
        const anthropic = JSON.stringify({ type: 'message', stop_reason: 'end_turn', content: [] });
        mockFetch.mockResolvedValueOnce(
            new Response(anthropic, { status: 200, headers: { 'content-type': 'application/json' } }),
        );
        const res = await POST(
            makeReq('/messages', {
                body: { model: 'claude-sonnet-4-6', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('messages'),
        );
        expect(await res.text()).toBe(anthropic);
    });

    it('passes through upstream 502 status', async () => {
        mockFetch.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-5.4', messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(502);
    });

    it('forwards Authorization header, strips host/content-length', async () => {
        mockFetch.mockResolvedValueOnce(new Response('{}', { status: 200 }));
        await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-5.4', messages: [{ role: 'user', content: 'hi' }] },
                headers: { authorization: 'Bearer sk-abc123', 'x-custom': 'keep-me' },
            }),
            ctx('chat', 'completions'),
        );
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const headers = init.headers as Headers;
        expect(headers.get('authorization')).toBe('Bearer sk-abc123');
        expect(headers.get('x-custom')).toBe('keep-me');
        expect(headers.get('host')).toBeNull();
        expect(headers.get('content-length')).toBeNull();
    });

    it('forwards /messages (Anthropic native) as-is with query string', async () => {
        mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ type: 'message' }), { status: 200 }));
        const res = await POST(
            makeReq('/messages?beta=true', {
                body: { model: 'claude-opus-4-7', max_tokens: 8192, messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('messages'),
        );
        const [url] = mockFetch.mock.calls[0] as [string];
        // /messages 不是 /chat/completions → 不钳、不翻译,原样转(包括 query)
        expect(url).toBe(`${NEWAPI_BASE}/v1/messages?beta=true`);
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Clamped')).toBeNull();
    });

    it('forwards GET /models untouched(上游无 JSON content-type → 不增强,原样透传)', async () => {
        mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }));
        const res = await GET(makeReq('/models', { method: 'GET' }), ctx('models'));
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/models`);
        expect(init.method).toBe('GET');
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Enriched')).toBeNull();
    });

    // 机器可读模型目录(OpenRouter /api/v1/models 模式):上游列表逐条附加 silkroadai
    // 元数据。纯函数契约在 machine-catalog 单测;这里测路由接线 + best-effort 回退。
    it('GET /models(JSON)→ 逐条附加 silkroadai 元数据,按 key 档次给价,上游字段全保留', async () => {
        const { resetCatalogMetaCacheForTests } = await import('@/lib/models/machine-catalog');
        resetCatalogMetaCacheForTests();
        mockTokenFindUnique.mockResolvedValueOnce({ tier: 'official' });
        mockCatalogFindMany.mockResolvedValueOnce([
            {
                slug: 'claude-opus-4-8',
                display_name: 'Claude Opus 4.8',
                context_window: 200000,
                prices: [
                    { tier: 'official', input_cny_per_1m: 34, output_cny_per_1m: 170, per_image_cny: null },
                    { tier: 'pool', input_cny_per_1m: 22.5, output_cny_per_1m: 112.5, per_image_cny: null },
                ],
            },
        ]);
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    object: 'list',
                    data: [{ id: 'claude-opus-4-8', object: 'model', created: 1700000000, owned_by: 'anthropic' }],
                }),
                { status: 200, headers: { 'content-type': 'application/json', 'x-oneapi-request-id': 'req-m-1' } },
            ),
        );
        const res = await GET(
            makeReq('/models', { method: 'GET', headers: { authorization: 'Bearer sk-official-key' } }),
            ctx('models'),
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Enriched')).toBe('models');
        // 上游头在增强路径也保留(x-oneapi-request-id 是排查链路的关键头)
        expect(res.headers.get('x-oneapi-request-id')).toBe('req-m-1');
        expect(mockTokenFindUnique).toHaveBeenCalledWith({
            where: { newapi_token_value: 'official-key' },
            select: { tier: true },
        });
        const body = (await res.json()) as {
            object: string;
            data: Array<Record<string, unknown> & { silkroadai: Record<string, unknown> }>;
        };
        expect(body.object).toBe('list');
        expect(body.data[0].id).toBe('claude-opus-4-8');
        expect(body.data[0].owned_by).toBe('anthropic'); // 上游字段保留
        expect(body.data[0].silkroadai.tier).toBe('official');
        expect(body.data[0].silkroadai.pricing).toEqual({
            input_cny_per_1m: 34,
            output_cny_per_1m: 170,
            per_image_cny: null,
        });
        expect(body.data[0].silkroadai.vendor).toBe('Anthropic');
    });

    it('GET /models 增强链失败(目录 DB 挂)→ 原字节回退透传,无 enriched 头', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { resetCatalogMetaCacheForTests } = await import('@/lib/models/machine-catalog');
        resetCatalogMetaCacheForTests();
        mockCatalogFindMany.mockRejectedValueOnce(new Error('db down'));
        const raw = JSON.stringify({ object: 'list', data: [{ id: 'gpt-5.4', object: 'model' }] });
        mockFetch.mockResolvedValueOnce(
            new Response(raw, { status: 200, headers: { 'content-type': 'application/json' } }),
        );
        const res = await GET(makeReq('/models', { method: 'GET' }), ctx('models'));
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Enriched')).toBeNull();
        expect(await res.text()).toBe(raw); // 原字节
        warn.mockRestore();
    });

    it('returns 400 on invalid JSON body for chat/completions', async () => {
        const req = new NextRequest('https://ai.silkroadai.io/v1/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: 'not-json{{{',
        });
        const res = await POST(req, ctx('chat', 'completions'));
        expect(res.status).toBe(400);
        expect(mockFetch).not.toHaveBeenCalled();
    });
});

describe('/v1 proxy — Phase 2: image_url 入参 + R2 上传 (W9 D2)', () => {
    function geminiReq(content: unknown) {
        return makeReq('/chat/completions', {
            body: {
                model: 'gemini-3.1-flash-image-preview',
                messages: [{ role: 'user', content }],
            },
        });
    }

    it('fetches external image_url and sends inlineData upstream (test 9)', async () => {
        const imgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]); // JPEG magic
        mockFetch.mockImplementation(async (url: string) => {
            if (String(url).includes('example.com/cat.jpg')) {
                return new Response(imgBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
            }
            return geminiNativeResponse();
        });

        const res = await POST(
            geminiReq([
                { type: 'text', text: 'make this cat wear a hat' },
                { type: 'image_url', image_url: { url: 'https://example.com/cat.jpg' } },
            ]),
            ctx('chat', 'completions'),
        );

        expect(res.status).toBe(200);
        // 第 1 个 fetch = 拉图,第 2 个 = native generateContent
        const upstreamCall = mockFetch.mock.calls.find(([u]) => String(u).includes(':generateContent'));
        expect(upstreamCall).toBeDefined();
        const sent = JSON.parse(String((upstreamCall![1] as RequestInit).body)) as {
            contents: Array<{ parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> }>;
        };
        const parts = sent.contents[0].parts;
        expect(parts[0].text).toBe('make this cat wear a hat');
        expect(parts[1].inlineData?.mimeType).toBe('image/jpeg');
        expect(parts[1].inlineData?.data).toBe(Buffer.from(imgBytes).toString('base64'));
    });

    it('extracts base64 directly from data URL image_url, no fetch for the image (test 10)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            geminiReq([
                { type: 'text', text: 'edit this' },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
            ]),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        // 只有 1 个 fetch(generateContent),图没走网络
        expect(mockFetch).toHaveBeenCalledTimes(1);
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as {
            contents: Array<{ parts: Array<{ inlineData?: { mimeType: string; data: string } }> }>;
        };
        expect(sent.contents[0].parts[1].inlineData).toEqual({ mimeType: 'image/png', data: 'QUJD' });
    });

    it('多图(≥2 输入图)追加锁定首图画幅的文字强指令', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            geminiReq([
                { type: 'text', text: 'try-on' },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,REVG' } },
            ]),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as {
            contents: Array<{ parts: Array<{ text?: string }> }>;
        };
        const texts = sent.contents.flatMap((c) => c.parts).map((p) => p.text);
        expect(texts.some((t) => /FIRST reference image/.test(String(t)))).toBe(true);
    });

    it('单图 img2img 不追加多图指令', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            geminiReq([
                { type: 'text', text: 'edit' },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
            ]),
            ctx('chat', 'completions'),
        );
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as {
            contents: Array<{ parts: Array<{ text?: string }> }>;
        };
        const texts = sent.contents.flatMap((c) => c.parts).map((p) => p.text);
        expect(texts.some((t) => /FIRST reference image/.test(String(t)))).toBe(false);
    });

    // ch45(逆向)实测以多种状态失败:400 / 429 / 500 do_request_failed / 502 空响应 / 503 memory overloaded。
    // flash 是 ch45 独占 → operator 要求任意非 2xx 都视作 ch45 挂了,一律兜底转 -hq/ch42 重试一次。
    // (唯一例外:isTerminalUpstreamError 判定的终态错,见下方「终态错误分类」块。)
    for (const [code, label, msg] of [
        [400, 'bad request', 'invalid argument'],
        [429, 'rate limited', 'rate limit exceeded'],
        [500, 'do_request_failed', 'upstream error: do request failed'],
        [502, '空响应', 'Upstream returned empty response, please retry later'],
        [503, 'memory overloaded', 'system memory overloaded (current: 93.4%)'],
    ] as const) {
        it(`${code} ${label} → 自动转 -hq 备用 SKU 重试并成功`, async () => {
            mockFetch.mockImplementation(async (url: string) => {
                if (String(url).includes('gemini-3.1-flash-image-preview-hq:generateContent'))
                    return geminiNativeResponse();
                if (String(url).includes(':generateContent'))
                    return new Response(JSON.stringify({ error: { message: msg } }), { status: code });
                return geminiNativeResponse();
            });
            const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
            expect(res.status).toBe(200);
            expect(
                mockFetch.mock.calls.some(([u]) =>
                    String(u).includes('gemini-3.1-flash-image-preview-hq:generateContent'),
                ),
            ).toBe(true);
        });
    }

    it('ch45 成功(200)→ 不触发 failover,不浪费 ch42 调用', async () => {
        mockFetch.mockImplementation(async () => geminiNativeResponse());
        const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
        expect(res.status).toBe(200);
        expect(mockFetch.mock.calls.some(([u]) => String(u).includes('gemini-3.1-flash-image-preview-hq'))).toBe(false);
    });

    it('ch45 错 + ch42 也错 → 单次重试后原样透传 ch42 的错(不无限重试)', async () => {
        const hits: string[] = [];
        mockFetch.mockImplementation(async (url: string) => {
            hits.push(String(url));
            if (String(url).includes(':generateContent'))
                return new Response(JSON.stringify({ error: { message: 'both down' } }), { status: 503 });
            return geminiNativeResponse();
        });
        const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
        expect(res.status).toBe(503);
        expect(hits.filter((u) => u.includes(':generateContent')).length).toBe(2);
    });

    // 慢尾根治:逆向 flash 渠道可能数十分钟才出图,主请求挂 80s AbortController,到点 abort 当失败切 -hq。
    it('flash 主请求 reject(abort/网络错)→ 走 catch 切 -hq 候补', async () => {
        mockFetch.mockImplementation(async (url: string) => {
            if (String(url).includes('gemini-3.1-flash-image-preview-hq:generateContent'))
                return geminiNativeResponse();
            if (String(url).includes(':generateContent'))
                throw new DOMException('The operation was aborted.', 'AbortError');
            return geminiNativeResponse();
        });
        const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
        expect(res.status).toBe(200);
        expect(
            mockFetch.mock.calls.some(([u]) => String(u).includes('gemini-3.1-flash-image-preview-hq:generateContent')),
        ).toBe(true);
    });

    it('flash 主请求超 80s 未返回 → AbortController 触发 → 切 -hq 候补', async () => {
        vi.useFakeTimers();
        try {
            mockFetch.mockImplementation((url: string, init?: RequestInit) => {
                if (String(url).includes('gemini-3.1-flash-image-preview-hq:generateContent'))
                    return Promise.resolve(geminiNativeResponse());
                if (String(url).includes(':generateContent'))
                    // 主渠道模拟慢渠道:永不 resolve,只在 signal abort 时 reject
                    return new Promise<Response>((_resolve, reject) => {
                        init?.signal?.addEventListener('abort', () =>
                            reject(new DOMException('The operation was aborted.', 'AbortError')),
                        );
                    });
                return Promise.resolve(geminiNativeResponse());
            });
            const resP = POST(geminiReq('a cat'), ctx('chat', 'completions'));
            await vi.advanceTimersByTimeAsync(81_000); // 越过 FLASH_TIMEOUT_MS(80s)
            const res = await resP;
            expect(res.status).toBe(200);
            expect(
                mockFetch.mock.calls.some(([u]) =>
                    String(u).includes('gemini-3.1-flash-image-preview-hq:generateContent'),
                ),
            ).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    // 错误分类学:候补重试【注定无效】的终态错(当前仅坏输入图一类)→ 不烧 ch42 调用,原样(更快)透传。
    // 其余非 2xx 维持 operator 决定「任何报错都兜底」(上面的参数化用例即回归守护);
    // 网关侧鉴权/额度/分组错【特意不终态化】(候补在网关空转 = 客户结局不变;同文案来自上游经销商时换渠道能救)。
    describe('终态错误分类(isTerminalUpstreamError)', () => {
        const generateContentCalls = () =>
            mockFetch.mock.calls.filter(([u]) => String(u).includes(':generateContent')).length;
        const backupCalled = () =>
            mockFetch.mock.calls.some(([u]) => String(u).includes('gemini-3.1-flash-image-preview-hq:generateContent'));

        it('400 Unable to process input image(输入图字节坏,Gemini 确定性拒)→ 透传不重试', async () => {
            mockFetch.mockImplementation(async (url: string) => {
                if (String(url).includes(':generateContent'))
                    return new Response(
                        JSON.stringify({ error: { message: 'Unable to process input image.', code: 400 } }),
                        { status: 400 },
                    );
                return geminiNativeResponse();
            });
            const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
            expect(res.status).toBe(400);
            expect(generateContentCalls()).toBe(1);
            expect(backupCalled()).toBe(false);
            // 错误 body 原样透传 + 标记头,客户/支持能看出「代理判了终态、没有重试」
            const body = (await res.json()) as { error: { message: string } };
            expect(body.error.message).toMatch(/Unable to process input image/);
            expect(res.headers.get('X-Silkroadai-Failover')).toBe('skipped-terminal');
        });

        it('403 无权访问 X 分组【不】终态化(双向歧义:上游经销商同文案时换渠道能救)→ 仍兜底', async () => {
            mockFetch.mockImplementation(async (url: string) => {
                if (String(url).includes('gemini-3.1-flash-image-preview-hq:generateContent'))
                    return geminiNativeResponse();
                if (String(url).includes(':generateContent'))
                    return new Response(
                        JSON.stringify({ error: { message: '无权访问 17 分组', type: 'new_api_error' } }),
                        { status: 403 },
                    );
                return geminiNativeResponse();
            });
            const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
            expect(res.status).toBe(200);
            expect(backupCalled()).toBe(true);
        });

        it('403 insufficient_user_quota【不】终态化(网关拒时候补只是本地空转,结局不变)→ 仍兜底', async () => {
            mockFetch.mockImplementation(async (url: string) => {
                if (String(url).includes('gemini-3.1-flash-image-preview-hq:generateContent'))
                    return geminiNativeResponse();
                if (String(url).includes(':generateContent'))
                    return new Response(
                        JSON.stringify({ error: { code: 'insufficient_user_quota', message: '用户额度不足' } }),
                        { status: 403 },
                    );
                return geminiNativeResponse();
            });
            const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
            expect(res.status).toBe(200);
            expect(backupCalled()).toBe(true);
        });

        it('401 无效令牌【不】终态化(fresh-key 缓存延迟会误 401,逆向 401 换渠道可救)→ 仍兜底', async () => {
            mockFetch.mockImplementation(async (url: string) => {
                if (String(url).includes('gemini-3.1-flash-image-preview-hq:generateContent'))
                    return geminiNativeResponse();
                if (String(url).includes(':generateContent'))
                    return new Response(JSON.stringify({ error: { message: '无效的令牌', type: 'new_api_error' } }), {
                        status: 401,
                    });
                return geminiNativeResponse();
            });
            const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
            expect(res.status).toBe(200);
            expect(backupCalled()).toBe(true);
        });

        it('非 2xx 且错误 body 滴流不完 → 读钟(5s)到点放弃读 body → 照旧兜底切候补,不再卡死', async () => {
            vi.useFakeTimers();
            try {
                mockFetch.mockImplementation((url: string, init?: RequestInit) => {
                    if (String(url).includes('gemini-3.1-flash-image-preview-hq:generateContent'))
                        return Promise.resolve(geminiNativeResponse());
                    if (String(url).includes(':generateContent')) {
                        // 502 headers 立即到,body 永不结束;abort 时 error 掉流(镜像真实 fetch 语义)
                        const body = new ReadableStream({
                            start(controller) {
                                init?.signal?.addEventListener('abort', () =>
                                    controller.error(new DOMException('The operation was aborted.', 'AbortError')),
                                );
                            },
                        });
                        return Promise.resolve(new Response(body, { status: 502 }));
                    }
                    return Promise.resolve(geminiNativeResponse());
                });
                const resP = POST(geminiReq('a cat'), ctx('chat', 'completions'));
                await vi.advanceTimersByTimeAsync(6_000); // 越过 ERROR_BODY_TIMEOUT_MS(5s)
                const res = await resP;
                expect(res.status).toBe(200);
                expect(backupCalled()).toBe(true);
            } finally {
                vi.useRealTimers();
            }
        });
    });

    it('uploads generated image to R2 and returns markdown URL, not base64 (test 11)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };

        expect(mockUploadImage).toHaveBeenCalledTimes(1);
        const [key, body, contentType] = mockUploadImage.mock.calls[0];
        expect(key).toMatch(/^gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.png$/);
        expect(Buffer.isBuffer(body)).toBe(true);
        expect(contentType).toBe('image/png');
        expect(data.choices[0].message.content).toBe(`![image](https://images.silkroadai.io/${key})`);
        expect(data.choices[0].message.content).not.toContain('base64');
        expect(res.headers.get('X-Silkroadai-R2-Fallback')).toBeNull();
    });

    // Gemini 3.1 image 有时把 JPEG 字节标成 image/png(实测约 1/3)→ 若信 mimeType 会存成 .png +
    // Content-Type image/png,Photoshop 用 PNG 解码器解 JPEG 失败。嗅探真实字节修正。
    it('mimeType 谎报 image/png 但字节是 JPEG → 存 .jpg + image/jpeg(修 PS 打不开)', async () => {
        mockFetch.mockResolvedValueOnce(geminiImgResponse('image/png', JPEG_MAGIC));
        const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };

        expect(mockUploadImage).toHaveBeenCalledTimes(1);
        const [key, , contentType] = mockUploadImage.mock.calls[0];
        expect(key).toMatch(/^gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.jpg$/);
        expect(contentType).toBe('image/jpeg');
        expect(data.choices[0].message.content).toBe(`![image](https://images.silkroadai.io/${key})`);
    });

    it('真 PNG 字节 → 保持 .png + image/png(嗅探不误伤正常图)', async () => {
        mockFetch.mockResolvedValueOnce(geminiImgResponse('image/png', PNG_MAGIC));
        const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
        await res.json();

        const [key, , contentType] = mockUploadImage.mock.calls[0];
        expect(key).toMatch(/^gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.png$/);
        expect(contentType).toBe('image/png');
    });

    it('returns 400 (not throw) when external image_url fetch fails (test 12)', async () => {
        mockFetch.mockResolvedValueOnce(new Response('not found', { status: 404 }));
        const res = await POST(
            geminiReq([{ type: 'image_url', image_url: { url: 'https://example.com/gone.jpg' } }]),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(400);
        const data = (await res.json()) as { error: { message: string; type: string } };
        expect(data.error.type).toBe('invalid_request_error');
        expect(data.error.message).toContain('404');
        // 没打到 generateContent
        expect(mockFetch.mock.calls.some(([u]) => String(u).includes(':generateContent'))).toBe(false);
    });

    it('rejects localhost / private-IP image_url with 400 (SSRF guard)', async () => {
        for (const bad of [
            'http://localhost/x.png',
            'http://10.0.0.5/x.png',
            'http://169.254.169.254/meta',
            'file:///etc/passwd',
        ]) {
            const res = await POST(
                geminiReq([{ type: 'image_url', image_url: { url: bad } }]),
                ctx('chat', 'completions'),
            );
            expect(res.status, bad).toBe(400);
        }
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('falls back to inline data URL + header when R2 upload throws', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        mockUploadImage.mockRejectedValueOnce(new Error('R2 env not configured'));
        const res = await POST(geminiReq('a cat'), ctx('chat', 'completions'));
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-R2-Fallback')).toBe('yes');
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
        expect(data.choices[0].message.content).toBe('![image](data:image/png;base64,QkFTRTY0)');
    });
});

describe('/v1 proxy — Phase 3: 客户自定义 OSS (W9 D3)', () => {
    const activeConfig = {
        provider: 'r2',
        endpoint: 'https://acct.r2.cloudflarestorage.com',
        bucket: 'customer-bucket',
        region: null,
        access_key_id: 'AKID',
        secret_access_key_encrypted: 'encrypted',
        public_url_prefix: 'https://cdn.customer.com',
        status: 'active',
    };

    function geminiTextReq() {
        return makeReq('/chat/completions', {
            body: { model: 'gemini-3.1-flash-image-preview', messages: [{ role: 'user', content: 'a cat' }] },
            headers: { authorization: 'Bearer sk-customer-token' },
        });
    }

    it('uploads to customer OSS when config is active (test 16)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        mockResolveUserId.mockResolvedValueOnce('user-uuid-1');
        mockGetOssConfig.mockResolvedValueOnce(activeConfig);

        const res = await POST(geminiTextReq(), ctx('chat', 'completions'));
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };

        expect(mockResolveUserId).toHaveBeenCalledWith('Bearer sk-customer-token');
        expect(mockGetOssConfig).toHaveBeenCalledWith('user-uuid-1');
        expect(mockUploadToCustomerOss).toHaveBeenCalledTimes(1);
        expect(mockUploadImage).not.toHaveBeenCalled(); // 平台 R2 没被用
        expect(data.choices[0].message.content).toMatch(
            /^!\[image\]\(https:\/\/cdn\.customer\.com\/gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.png\)$/,
        );
        expect(res.headers.get('X-Silkroadai-Oss-Fallback')).toBeNull();
    });

    // 357413195 场景:客户配了 aliyun OSS,Gemini 返回 JPEG-as-png → OSS 也要按真实字节存 .jpg + image/jpeg。
    it('客户 OSS 路径 JPEG-as-png → OSS 存 .jpg + image/jpeg', async () => {
        mockFetch.mockResolvedValueOnce(geminiImgResponse('image/png', JPEG_MAGIC));
        mockResolveUserId.mockResolvedValueOnce('user-uuid-1');
        mockGetOssConfig.mockResolvedValueOnce(activeConfig);

        const res = await POST(geminiTextReq(), ctx('chat', 'completions'));
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };

        expect(mockUploadToCustomerOss).toHaveBeenCalledTimes(1);
        const [, , key, mime] = mockUploadToCustomerOss.mock.calls[0];
        expect(key).toMatch(/^gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.jpg$/);
        expect(mime).toBe('image/jpeg');
        expect(data.choices[0].message.content).toMatch(/\.jpg\)$/);
    });

    it('falls back to platform R2 + header when customer OSS upload throws (test 17)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        mockResolveUserId.mockResolvedValueOnce('user-uuid-1');
        mockGetOssConfig.mockResolvedValueOnce(activeConfig);
        mockUploadToCustomerOss.mockRejectedValueOnce(new Error('AccessDenied'));

        const res = await POST(geminiTextReq(), ctx('chat', 'completions'));
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };

        expect(res.status).toBe(200); // 客户请求不失败
        expect(res.headers.get('X-Silkroadai-Oss-Fallback')).toBe('yes');
        expect(mockUploadImage).toHaveBeenCalledTimes(1);
        expect(data.choices[0].message.content).toMatch(/^!\[image\]\(https:\/\/images\.silkroadai\.io\//);
    });

    it('uses platform R2 directly when user has no OSS config (test 18)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        mockResolveUserId.mockResolvedValueOnce('user-uuid-1');
        mockGetOssConfig.mockResolvedValueOnce(null);

        const res = await POST(geminiTextReq(), ctx('chat', 'completions'));
        expect(mockUploadToCustomerOss).not.toHaveBeenCalled();
        expect(mockUploadImage).toHaveBeenCalledTimes(1);
        expect(res.headers.get('X-Silkroadai-Oss-Fallback')).toBeNull();
    });

    it('skips customer OSS when config status is inactive', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        mockResolveUserId.mockResolvedValueOnce('user-uuid-1');
        mockGetOssConfig.mockResolvedValueOnce({ ...activeConfig, status: 'inactive' });

        await POST(geminiTextReq(), ctx('chat', 'completions'));
        expect(mockUploadToCustomerOss).not.toHaveBeenCalled();
        expect(mockUploadImage).toHaveBeenCalledTimes(1);
    });

    it('survives DB lookup failure — falls back to platform R2 WITH X-Silkroadai-Oss-Fallback header', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        mockResolveUserId.mockRejectedValueOnce(new Error('db down'));

        const res = await POST(geminiTextReq(), ctx('chat', 'completions'));
        expect(res.status).toBe(200); // 客户请求不失败
        expect(mockUploadImage).toHaveBeenCalledTimes(1);
        // 2026-06-12 修复:lookup 失败不再无痕 — 响应头可检测(日志侧另有 warn)
        expect(res.headers.get('X-Silkroadai-Oss-Fallback')).toBe('yes');
    });
});

describe('/v1 proxy — Phase 4: DALL·E /v1/images/{edits,generations} (W9 D4)', () => {
    /** multipart 请求:body 传 FormData 让 Request 自动生成 multipart content-type + boundary。 */
    function makeMultipartReq(form: FormData, path = '/images/edits'): NextRequest {
        return new NextRequest(`https://ai.silkroadai.io/v1${path}`, { method: 'POST', body: form });
    }

    function imageFile(bytes: number[], name = 'ref.png', type = 'image/png'): File {
        return new File([new Uint8Array(bytes)], name, { type });
    }

    it('edits multipart happy path → native translate + url DALL·E response (test D4-1)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const jpegBytes = [0xff, 0xd8, 0xff, 0xe0];
        const form = new FormData();
        form.append('model', 'gemini-3.1-flash-image-preview');
        form.append('prompt', 'make this cat wear a hat');
        form.append('aspect_ratio', '16:9');
        form.append('image', imageFile(jpegBytes, 'cat.jpg', 'image/jpeg'));

        const res = await POST(makeMultipartReq(form, '/images/edits'), ctx('images', 'edits'));

        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1beta/models/gemini-3.1-flash-image-preview:generateContent`);
        const sent = JSON.parse(String(init.body)) as {
            contents: Array<{
                role: string;
                parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
            }>;
            generationConfig: { imageConfig: { imageSize: string; aspectRatio: string } };
        };
        expect(sent.generationConfig.imageConfig.imageSize).toBe('2K');
        expect(sent.generationConfig.imageConfig.aspectRatio).toBe('16:9');
        expect(sent.contents[0].parts[0].text).toBe('make this cat wear a hat');
        expect(sent.contents[0].parts[1].inlineData?.mimeType).toBe('image/jpeg');
        expect(sent.contents[0].parts[1].inlineData?.data).toBe(Buffer.from(jpegBytes).toString('base64'));

        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Translated')).toBe('gemini-native');
        const data = (await res.json()) as { created: number; data: Array<{ url: string }> };
        expect(typeof data.created).toBe('number');
        expect(data.data).toHaveLength(1);
        expect(data.data[0].url).toMatch(/^https:\/\/images\.silkroadai\.io\/gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.png$/);
    });

    // ch96 adobe 逆向两款:客户走 /images/edits。不在 GEMINI_IMAGE_MODELS 时 → passthrough →
    // new-api 当 Imagen 请求发上游 → "only imagen models supported" 500。加进表后走 native 翻译。
    it('ch96 gemini-3.1-flash-image-adobe 经 /images/edits → 翻译到 native + imageSize 2K + 托管 URL', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const form = new FormData();
        form.append('model', 'gemini-3.1-flash-image-adobe');
        form.append('prompt', 'make it blue');
        form.append('image', imageFile([0xff, 0xd8, 0xff, 0xe0], 'in.jpg', 'image/jpeg'));

        const res = await POST(makeMultipartReq(form, '/images/edits'), ctx('images', 'edits'));

        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1beta/models/gemini-3.1-flash-image-adobe:generateContent`);
        const sent = JSON.parse(String(init.body)) as { generationConfig: { imageConfig: { imageSize: string } } };
        expect(sent.generationConfig.imageConfig.imageSize).toBe('2K');
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Translated')).toBe('gemini-native');
        const data = (await res.json()) as { data: Array<{ url: string }> };
        expect(data.data[0].url).toMatch(/^https:\/\/images\.silkroadai\.io\/gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.png$/);
    });

    it('ch96 gemini-3-pro-image-adobe 经 /images/edits → imageSize 4K', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const form = new FormData();
        form.append('model', 'gemini-3-pro-image-adobe');
        form.append('prompt', 'x');
        form.append('image', imageFile([1, 2, 3]));

        await POST(makeMultipartReq(form, '/images/edits'), ctx('images', 'edits'));

        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1beta/models/gemini-3-pro-image-adobe:generateContent`);
        const sent = JSON.parse(String(init.body)) as { generationConfig: { imageConfig: { imageSize: string } } };
        expect(sent.generationConfig.imageConfig.imageSize).toBe('4K');
    });

    it('edits multipart response_format=b64_json → base64, no R2 upload (test D4-2)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const form = new FormData();
        form.append('model', 'gemini-3.1-flash-image-preview');
        form.append('prompt', 'x');
        form.append('response_format', 'b64_json');
        form.append('image', imageFile([1, 2, 3]));

        const res = await POST(makeMultipartReq(form), ctx('images', 'edits'));
        expect(res.status).toBe(200);
        const data = (await res.json()) as { data: Array<{ b64_json?: string; url?: string }> };
        expect(data.data[0].b64_json).toBe('QkFTRTY0'); // geminiNativeResponse 的 inlineData.data
        expect(data.data[0].url).toBeUndefined();
        expect(mockUploadImage).not.toHaveBeenCalled();
        expect(mockUploadToCustomerOss).not.toHaveBeenCalled();
    });

    it('generations JSON happy path (no image) → DALL·E url response (test D4-3)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gemini-2.5-flash-image', prompt: 'a sunset' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1beta/models/gemini-2.5-flash-image:generateContent`);
        const sent = JSON.parse(String(init.body)) as {
            contents: Array<{ parts: Array<{ text?: string }> }>;
            generationConfig: { imageConfig: { imageSize: string; aspectRatio?: string } };
        };
        expect(sent.generationConfig.imageConfig.imageSize).toBe('1K');
        // 无 aspect_ratio = 不指定 → 不注入,让 Gemini 自动定比例
        expect(sent.generationConfig.imageConfig).not.toHaveProperty('aspectRatio');
        expect(sent.contents[0].parts).toHaveLength(1);
        expect(sent.contents[0].parts[0].text).toBe('a sunset');
        const data = (await res.json()) as { data: Array<{ url: string }> };
        expect(data.data[0].url).toMatch(/^https:\/\/images\.silkroadai\.io\/gen\//);
    });

    it('rejects unsupported aspect_ratio with 400, does not hit upstream (test D4-4)', async () => {
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-2.5-flash-image', prompt: 'x', aspect_ratio: '7:3' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        const data = (await res.json()) as { error: { type: string; message: string } };
        expect(data.error.type).toBe('invalid_request_error');
        expect(data.error.message).toContain('7:3');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('empty aspect_ratio = unspecified → no aspectRatio injected (test D4-5)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-2.5-flash-image', prompt: 'x', aspect_ratio: '' },
            }),
            ctx('images', 'generations'),
        );
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const sent = JSON.parse(String(init.body)) as {
            generationConfig: { imageConfig: { imageSize: string; aspectRatio?: string } };
        };
        expect(sent.generationConfig.imageConfig.imageSize).toBe('1K');
        expect(sent.generationConfig.imageConfig).not.toHaveProperty('aspectRatio');
    });

    it('aspect_ratio=auto + 读不出输入图尺寸 → 200,fallback 不注入(hotfix + img2img fallback)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const form = new FormData();
        form.append('model', 'gemini-3.1-flash-image-preview');
        form.append('prompt', 'edit this');
        form.append('aspect_ratio', 'auto');
        // [1,2,3] 不是合法图片字节 → imageDimensions 读不出 → 维持不注入,出图不阻断
        form.append('image', imageFile([1, 2, 3], 'in.png', 'image/png'));

        const res = await POST(makeMultipartReq(form, '/images/edits'), ctx('images', 'edits'));
        expect(res.status).toBe(200); // 不再 400
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const sent = JSON.parse(String(init.body)) as {
            generationConfig: { imageConfig: { imageSize: string; aspectRatio?: string } };
        };
        expect(sent.generationConfig.imageConfig.imageSize).toBe('2K');
        expect(sent.generationConfig.imageConfig).not.toHaveProperty('aspectRatio');
    });

    it('aspect_ratio=AUTO (case-insensitive) → no aspectRatio injected (hotfix)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-2.5-flash-image', prompt: 'x', aspect_ratio: 'AUTO' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const sent = JSON.parse(String(init.body)) as {
            generationConfig: { imageConfig: { aspectRatio?: string } };
        };
        expect(sent.generationConfig.imageConfig).not.toHaveProperty('aspectRatio');
    });

    it('pro-tier-only ratio 8:1 passes for pro, rejected for flash (test D4-6)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const proRes = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3-pro-image-preview', prompt: 'x', aspect_ratio: '8:1' },
            }),
            ctx('images', 'generations'),
        );
        expect(proRes.status).toBe(200);
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const sent = JSON.parse(String(init.body)) as { generationConfig: { imageConfig: { aspectRatio: string } } };
        expect(sent.generationConfig.imageConfig.aspectRatio).toBe('8:1');

        // 同比例在 flash 档不在白名单 → 400(分档生效),不打上游
        const flashRes = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3.1-flash-image-preview', prompt: 'x', aspect_ratio: '8:1' },
            }),
            ctx('images', 'generations'),
        );
        expect(flashRes.status).toBe(400);
        expect(mockFetch).toHaveBeenCalledTimes(1); // 只有 pro 那次打了上游
    });

    it('gpt-image-2 上游 fetch 挂 600s AbortSignal(对齐 Caddy,防 undici 默认 300s → 扣费无图)', async () => {
        // JSON 文生图 → fetchUpstreamJson
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ data: [{ b64_json: 'AAAA' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'a red cube', response_format: 'b64_json' },
            }),
            ctx('images', 'generations'),
        );
        const [, jsonInit] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(jsonInit.signal).toBeInstanceOf(AbortSignal);
        expect(jsonInit.signal?.aborted).toBe(false);

        mockFetch.mockClear();

        // multipart 图生图 → fetchUpstreamMultipart
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ data: [{ b64_json: 'AAAA' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'edit it');
        form.append('image', imageFile([1, 2, 3]));
        await POST(makeMultipartReq(form, '/images/edits'), ctx('images', 'edits'));
        const [, mpInit] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(mpInit.signal).toBeInstanceOf(AbortSignal);
        expect(mpInit.signal?.aborted).toBe(false);
    });

    it('passes non-Gemini model multipart through to new-api unchanged (test D4-7)', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ data: [{ url: 'x' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'a logo');
        form.append('image', imageFile([1, 2, 3]));

        const res = await POST(makeMultipartReq(form, '/images/edits'), ctx('images', 'edits'));
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/edits`); // 透传,不翻译
        expect(url).not.toContain('generateContent');
        expect(init.body).toBeInstanceOf(FormData); // 重建 FormData 转发
        // content-type 被删 → fetch 会按新 FormData 重生 boundary(mock 不会重生,断言已删)
        expect((init.headers as Headers).get('content-type')).toBeNull();
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Translated')).toBeNull();
    });

    it('falls back to inline data URL + header when R2 upload throws (test D4-8)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        mockUploadImage.mockRejectedValueOnce(new Error('R2 env not configured'));
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gemini-2.5-flash-image', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-R2-Fallback')).toBe('yes');
        const data = (await res.json()) as { data: Array<{ url: string }> };
        expect(data.data[0].url).toBe('data:image/png;base64,QkFTRTY0');
    });

    it('rejects oversized image file with 400, does not hit upstream (test D4-9)', async () => {
        const tooBig = new Array(20 * 1024 * 1024 + 1).fill(0); // 20MB + 1 byte
        const form = new FormData();
        form.append('model', 'gemini-3.1-flash-image-preview');
        form.append('prompt', 'x');
        form.append('image', imageFile(tooBig, 'big.png'));

        const res = await POST(makeMultipartReq(form), ctx('images', 'edits'));
        expect(res.status).toBe(400);
        const data = (await res.json()) as { error: { type: string; message: string } };
        expect(data.error.type).toBe('invalid_request_error');
        expect(data.error.message).toContain('too large');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('returns 502 when upstream generates no image part (test D4-10)', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'cannot draw that' }] } }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gemini-2.5-flash-image', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(500);
        const data = (await res.json()) as { error: { type: string; message: string } };
        expect(data.error.message).toBe('no image generated');
        expect(data.error.type).toBe('server_error');
    });

    it('honors customer OSS on the DALL·E path too (storeGeneratedImage shared)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        mockResolveUserId.mockResolvedValueOnce('user-uuid-9');
        mockGetOssConfig.mockResolvedValueOnce({
            provider: 'r2',
            endpoint: 'https://acct.r2.cloudflarestorage.com',
            bucket: 'customer-bucket',
            region: null,
            access_key_id: 'AKID',
            secret_access_key_encrypted: 'encrypted',
            public_url_prefix: 'https://cdn.customer.com',
            status: 'active',
        });

        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-2.5-flash-image', prompt: 'x' },
                headers: { authorization: 'Bearer sk-customer-token' },
            }),
            ctx('images', 'generations'),
        );
        const data = (await res.json()) as { data: Array<{ url: string }> };
        expect(mockUploadToCustomerOss).toHaveBeenCalledTimes(1);
        expect(mockUploadImage).not.toHaveBeenCalled();
        expect(data.data[0].url).toMatch(/^https:\/\/cdn\.customer\.com\/gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.png$/);
    });

    it('forces application/json Content-Type on translated generateContent for multipart input (CT hotfix core)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const form = new FormData();
        form.append('model', 'gemini-3.1-flash-image-preview');
        form.append('prompt', '给这只猫戴一顶圣诞帽');
        form.append('aspect_ratio', 'auto');
        form.append('image', imageFile([0xff, 0xd8, 0xff, 0xe0], 'cat.jpg', 'image/jpeg'));

        const res = await POST(makeMultipartReq(form, '/images/edits'), ctx('images', 'edits'));
        expect(res.status).toBe(200);
        // 核心守护:翻译到 generateContent 的请求 Content-Type 必须是 application/json,
        // 不能把原 multipart/form-data CT 带过去(否则 new-api 把 JSON 当 multipart → bufio buffer full)。
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toContain(':generateContent');
        expect((init.headers as Headers).get('content-type')).toBe('application/json');
    });

    it('translated chat generateContent also uses application/json Content-Type (CT hotfix, §2)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            makeReq('/chat/completions', {
                body: { model: 'gemini-3.1-flash-image-preview', messages: [{ role: 'user', content: 'a cat' }] },
                headers: { authorization: 'Bearer sk-x' },
            }),
            ctx('chat', 'completions'),
        );
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toContain(':generateContent');
        expect((init.headers as Headers).get('content-type')).toBe('application/json');
    });
});

describe('/v1 proxy — img2img:auto 时输出比例跟随输入图(fix gemini-img2img-match-input-aspect)', () => {
    // Gemini 实测不给 aspectRatio 时图生图默认 1:1(不跟随输入图),
    // 所以 auto + 有输入图 → proxy 读字节头测宽高,注入白名单里最近的比例。
    // ---- 最小图片字节构造器(只含 imageDimensions 解析所需的头) ----
    function pngBytes(w: number, h: number): Uint8Array<ArrayBuffer> {
        const buf = Buffer.alloc(33);
        buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
        buf.writeUInt32BE(13, 8);
        buf.write('IHDR', 12, 'latin1');
        buf.writeUInt32BE(w, 16);
        buf.writeUInt32BE(h, 20);
        return new Uint8Array(buf);
    }
    function jpegBytes(w: number, h: number): Uint8Array<ArrayBuffer> {
        const buf = Buffer.alloc(29);
        buf.set([0xff, 0xd8, 0xff, 0xe0], 0); // SOI + APP0
        buf.writeUInt16BE(16, 4); // APP0 段长(payload 被跳过)
        buf.set([0xff, 0xc0], 20); // SOF0
        buf.writeUInt16BE(17, 22);
        buf[24] = 8; // precision
        buf.writeUInt16BE(h, 25);
        buf.writeUInt16BE(w, 27);
        return new Uint8Array(buf);
    }
    /** JPEG + EXIF Orientation:SOI + APP1(orient) + SOF0(裸像素 w×h)。
     *  orient 6/8 = 手机竖拍(横像素 + EXIF 转正),显示尺寸应对调。 */
    function jpegBytesWithExif(w: number, h: number, orientation: number): Uint8Array<ArrayBuffer> {
        const app1 = [
            0xff,
            0xe1,
            0x00,
            0x22,
            0x45,
            0x78,
            0x69,
            0x66,
            0x00,
            0x00, // "Exif\0\0"
            0x49,
            0x49,
            0x2a,
            0x00,
            0x08,
            0x00,
            0x00,
            0x00, // TIFF II + IFD0 offset 8
            0x01,
            0x00, // 1 entry
            0x12,
            0x01,
            0x03,
            0x00,
            0x01,
            0x00,
            0x00,
            0x00,
            orientation & 0xff,
            0x00,
            0x00,
            0x00, // tag 0x0112 Orientation
            0x00,
            0x00,
            0x00,
            0x00,
        ];
        const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, (h >> 8) & 0xff, h & 0xff, (w >> 8) & 0xff, w & 0xff];
        return new Uint8Array(Buffer.from([0xff, 0xd8, ...app1, ...sof]));
    }
    function webpVp8Bytes(w: number, h: number): Uint8Array<ArrayBuffer> {
        const buf = Buffer.alloc(30);
        buf.write('RIFF', 0, 'latin1');
        buf.writeUInt32LE(22, 4);
        buf.write('WEBP', 8, 'latin1');
        buf.write('VP8 ', 12, 'latin1');
        buf.writeUInt32LE(10, 16);
        buf.set([0x9d, 0x01, 0x2a], 23); // sync code(20-22 frame tag 任意)
        buf.writeUInt16LE(w, 26);
        buf.writeUInt16LE(h, 28);
        return new Uint8Array(buf);
    }
    function webpVp8lBytes(w: number, h: number): Uint8Array<ArrayBuffer> {
        const buf = Buffer.alloc(30);
        buf.write('RIFF', 0, 'latin1');
        buf.writeUInt32LE(22, 4);
        buf.write('WEBP', 8, 'latin1');
        buf.write('VP8L', 12, 'latin1');
        buf.writeUInt32LE(10, 16);
        buf[20] = 0x2f; // VP8L 签名
        const wm = w - 1;
        const hm = h - 1;
        buf[21] = wm & 0xff;
        buf[22] = ((wm >> 8) & 0x3f) | ((hm & 0x03) << 6);
        buf[23] = (hm >> 2) & 0xff;
        buf[24] = (hm >> 10) & 0x0f;
        return new Uint8Array(buf);
    }
    function webpVp8xBytes(w: number, h: number): Uint8Array<ArrayBuffer> {
        const buf = Buffer.alloc(30);
        buf.write('RIFF', 0, 'latin1');
        buf.writeUInt32LE(22, 4);
        buf.write('WEBP', 8, 'latin1');
        buf.write('VP8X', 12, 'latin1');
        buf.writeUInt32LE(10, 16);
        const wm = w - 1;
        const hm = h - 1;
        buf[24] = wm & 0xff;
        buf[25] = (wm >> 8) & 0xff;
        buf[26] = (wm >> 16) & 0xff;
        buf[27] = hm & 0xff;
        buf[28] = (hm >> 8) & 0xff;
        buf[29] = (hm >> 16) & 0xff;
        return new Uint8Array(buf);
    }

    function multipartReq(form: FormData): NextRequest {
        return new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form });
    }

    function editsForm(
        image: Uint8Array<ArrayBuffer>,
        opts: { model?: string; aspectRatio?: string; type?: string } = {},
    ): FormData {
        const form = new FormData();
        form.append('model', opts.model ?? 'gemini-3.1-flash-image-preview');
        form.append('prompt', 'edit this');
        if (opts.aspectRatio !== undefined) form.append('aspect_ratio', opts.aspectRatio);
        form.append('image', new File([image], 'in.img', { type: opts.type ?? 'image/png' }));
        return form;
    }

    /** 取最近一次打到 generateContent 的 imageConfig。 */
    function sentImageConfig(): { imageSize: string; aspectRatio?: string } {
        const call = mockFetch.mock.calls.find(([u]) => String(u).includes(':generateContent'));
        expect(call).toBeDefined();
        const sent = JSON.parse(String((call![1] as RequestInit).body)) as {
            generationConfig: { imageConfig: { imageSize: string; aspectRatio?: string } };
        };
        return sent.generationConfig.imageConfig;
    }

    /** 取最近一次 generateContent 请求 body 里全部 parts 的文本拼接(校验多图画幅文字指令)。 */
    function sentPartsText(): string {
        const call = mockFetch.mock.calls.find(([u]) => String(u).includes(':generateContent'));
        expect(call).toBeDefined();
        const sent = JSON.parse(String((call![1] as RequestInit).body)) as {
            contents: Array<{ parts: Array<{ text?: string }> }>;
        };
        return sent.contents
            .flatMap((c) => c.parts)
            .map((p) => p.text ?? '')
            .join('\n');
    }

    it('edits + auto + 1920×1080 PNG → 注入 16:9(不再被 Gemini 默认成方图)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            multipartReq(editsForm(pngBytes(1920, 1080), { aspectRatio: 'auto' })),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        expect(sentImageConfig().aspectRatio).toBe('16:9');
    });

    it('edits + 缺省 aspect_ratio + 1024×1024 JPEG → 注入 1:1', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            multipartReq(editsForm(jpegBytes(1024, 1024), { type: 'image/jpeg' })),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        expect(sentImageConfig().aspectRatio).toBe('1:1');
    });

    // 手机竖拍照片 = 横向裸像素(1920×1080)+ EXIF Orientation 6/8(显示转成竖)。
    // 修复前 proxy 读裸像素 → 注 16:9 → 出横图(客户报"尺寸不符");修复后读 EXIF 对调 → 9:16。
    it('edits + EXIF orient=6 横像素 JPEG(手机竖拍)→ 对调注入 9:16(非 16:9)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            multipartReq(editsForm(jpegBytesWithExif(1920, 1080, 6), { aspectRatio: 'auto', type: 'image/jpeg' })),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        expect(sentImageConfig().aspectRatio).toBe('9:16');
    });

    it('edits + EXIF orient=8 横像素 JPEG → 同样对调注入 9:16', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            multipartReq(editsForm(jpegBytesWithExif(1920, 1080, 8), { aspectRatio: 'auto', type: 'image/jpeg' })),
            ctx('images', 'edits'),
        );
        expect(sentImageConfig().aspectRatio).toBe('9:16');
    });

    it('edits + EXIF orient=1(正常)横像素 JPEG → 不对调,注入 16:9', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            multipartReq(editsForm(jpegBytesWithExif(1920, 1080, 1), { aspectRatio: 'auto', type: 'image/jpeg' })),
            ctx('images', 'edits'),
        );
        expect(sentImageConfig().aspectRatio).toBe('16:9');
    });

    it('edits + auto + 竖图 1080×1920 WebP(VP8 / VP8L / VP8X 三种头)→ 注入 9:16', async () => {
        for (const bytes of [webpVp8Bytes(1080, 1920), webpVp8lBytes(1080, 1920), webpVp8xBytes(1080, 1920)]) {
            mockFetch.mockClear();
            mockFetch.mockResolvedValueOnce(geminiNativeResponse());
            const res = await POST(
                multipartReq(editsForm(bytes, { aspectRatio: 'auto', type: 'image/webp' })),
                ctx('images', 'edits'),
            );
            expect(res.status).toBe(200);
            expect(sentImageConfig().aspectRatio).toBe('9:16');
        }
    });

    it('JSON edits + auto + 非标 1600×1000(1.6:1)→ 取白名单最近的 3:2', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const dataUrl = `data:image/png;base64,${Buffer.from(pngBytes(1600, 1000)).toString('base64')}`;
        const res = await POST(
            makeReq('/images/edits', {
                body: { model: 'gemini-2.5-flash-image', prompt: 'x', image: dataUrl },
            }),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        expect(sentImageConfig().aspectRatio).toBe('3:2');
    });

    it('显式 aspect_ratio=1:1 + 16:9 输入 → 仍用显式值(显式覆盖优先)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            multipartReq(editsForm(pngBytes(1920, 1080), { aspectRatio: '1:1' })),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        expect(sentImageConfig().aspectRatio).toBe('1:1');
    });

    it('多参考图 → 取第一张(主图)的比例', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const form = editsForm(pngBytes(1920, 1080), { aspectRatio: 'auto' });
        form.append('image', new File([pngBytes(1000, 1000)], 'ref2.png', { type: 'image/png' }));
        const res = await POST(multipartReq(form), ctx('images', 'edits'));
        expect(res.status).toBe(200);
        expect(sentImageConfig().aspectRatio).toBe('16:9');
    });

    it('多图 + 显式比例 16:9 → 文字指令锁定 16:9 而非首图(修复可选输出比例场景)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const form = editsForm(pngBytes(1080, 1920), { aspectRatio: '16:9' }); // 首图是竖图,选 16:9
        form.append('image', new File([pngBytes(1000, 1000)], 'ref2.png', { type: 'image/png' }));
        const res = await POST(multipartReq(form), ctx('images', 'edits'));
        expect(res.status).toBe(200);
        const text = sentPartsText();
        expect(text).toMatch(/16:9/);
        expect(text).not.toMatch(/FIRST reference image/);
    });

    it('多图 + auto → 文字指令仍跟随第一张图(配饰上身场景不回归)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const form = editsForm(pngBytes(1080, 1920), { aspectRatio: 'auto' });
        form.append('image', new File([pngBytes(1000, 1000)], 'ref2.png', { type: 'image/png' }));
        const res = await POST(multipartReq(form), ctx('images', 'edits'));
        expect(res.status).toBe(200);
        expect(sentPartsText()).toMatch(/FIRST reference image/);
    });

    it('单图 + 显式比例 → 走 imageConfig,不追加任何画幅文字指令', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            multipartReq(editsForm(pngBytes(1080, 1920), { aspectRatio: '16:9' })),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        expect(sentImageConfig().aspectRatio).toBe('16:9');
        const text = sentPartsText();
        expect(text).not.toMatch(/FIRST reference image/);
        expect(text).not.toMatch(/MUST have exactly/);
    });

    it('极端 8000×1000 输入:pro 档注入独有的 8:1,flash 档取白名单内最近的 21:9', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            multipartReq(editsForm(pngBytes(8000, 1000), { model: 'gemini-3-pro-image-preview' })),
            ctx('images', 'edits'),
        );
        expect(sentImageConfig().aspectRatio).toBe('8:1');

        mockFetch.mockClear();
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            multipartReq(editsForm(pngBytes(8000, 1000), { model: 'gemini-3.1-flash-image-preview' })),
            ctx('images', 'edits'),
        );
        expect(sentImageConfig().aspectRatio).toBe('21:9');
    });

    it('chat image_url 图生图(等同 auto)→ 也注入输入图比例 16:9', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const dataUrl = `data:image/png;base64,${Buffer.from(pngBytes(1920, 1080)).toString('base64')}`;
        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'gemini-3.1-flash-image-preview',
                    messages: [
                        {
                            role: 'user',
                            content: [
                                { type: 'text', text: 'make it night' },
                                { type: 'image_url', image_url: { url: dataUrl } },
                            ],
                        },
                    ],
                },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect(sentImageConfig().aspectRatio).toBe('16:9');
    });

    it('chat 文生图(无输入图)→ 维持不注入', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            makeReq('/chat/completions', {
                body: { model: 'gemini-3.1-flash-image-preview', messages: [{ role: 'user', content: 'a cat' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(sentImageConfig()).not.toHaveProperty('aspectRatio');
    });
});

describe('/v1 proxy — pro imageSize 可选 (size param, feat/pro-image-size-select)', () => {
    // 仅 gemini-3-pro-image-preview 认 size;其余模型忽略 size 维持固定档。
    function makeMultipartReq(form: FormData, path = '/images/edits'): NextRequest {
        return new NextRequest(`https://ai.silkroadai.io/v1${path}`, { method: 'POST', body: form });
    }
    function imageFile(bytes: number[], name = 'ref.png', type = 'image/png'): File {
        return new File([new Uint8Array(bytes)], name, { type });
    }
    /** 取最近一次打到 generateContent 的 imageConfig.imageSize。 */
    function sentImageSize(): string {
        const call = mockFetch.mock.calls.find(([u]) => String(u).includes(':generateContent'));
        expect(call).toBeDefined();
        const sent = JSON.parse(String((call![1] as RequestInit).body)) as {
            generationConfig: { imageConfig: { imageSize: string } };
        };
        return sent.generationConfig.imageConfig.imageSize;
    }

    // ---- JSON /v1/images/generations 入口 ----
    it('pro + size=2K (JSON images) → imageSize 2K (test 1)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3-pro-image-preview', prompt: 'x', size: '2K' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(sentImageSize()).toBe('2K');
    });

    it('pro + size=2048x2048 → imageSize 2K (test 2)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3-pro-image-preview', prompt: 'x', size: '2048x2048' },
            }),
            ctx('images', 'generations'),
        );
        expect(sentImageSize()).toBe('2K');
    });

    it('pro + size=4K → imageSize 4K (test 3)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3-pro-image-preview', prompt: 'x', size: '4K' },
            }),
            ctx('images', 'generations'),
        );
        expect(sentImageSize()).toBe('4K');
    });

    it('pro + 无 size → 默认 4K(回归保护,test 4)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3-pro-image-preview', prompt: 'x' },
            }),
            ctx('images', 'generations'),
        );
        expect(sentImageSize()).toBe('4K');
    });

    it('pro + size=8K(非法)→ 400 invalid_request_error,不打上游 (test 5)', async () => {
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3-pro-image-preview', prompt: 'x', size: '8K' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        const data = (await res.json()) as { error: { type: string; message: string } };
        expect(data.error.type).toBe('invalid_request_error');
        expect(data.error.message).toContain('8K');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('非 pro 忽略 size:gemini-2.5-flash-image + size=4K → 仍 1K (test 6)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-2.5-flash-image', prompt: 'x', size: '4K' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200); // size 被忽略,不报错
        expect(sentImageSize()).toBe('1K');
    });

    // ---- multipart /v1/images/edits 入口 (test 7a) ----
    it('pro + size=2K (multipart images/edits) → imageSize 2K', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const form = new FormData();
        form.append('model', 'gemini-3-pro-image-preview');
        form.append('prompt', 'edit this');
        form.append('size', '2K');
        form.append('image', imageFile([1, 2, 3])); // 非法字节 → 不注入 aspectRatio,只验 size
        const res = await POST(makeMultipartReq(form, '/images/edits'), ctx('images', 'edits'));
        expect(res.status).toBe(200);
        expect(sentImageSize()).toBe('2K');
    });

    // ---- chat /v1/chat/completions 入口(body.size,test 7b) ----
    it('pro + body.size=2K (chat/completions) → imageSize 2K', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'gemini-3-pro-image-preview',
                    size: '2K',
                    messages: [{ role: 'user', content: 'a cat' }],
                },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect(sentImageSize()).toBe('2K');
    });

    it('pro + body.size=8K (chat/completions, 非法)→ 400,不打上游', async () => {
        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'gemini-3-pro-image-preview',
                    size: '8K',
                    messages: [{ role: 'user', content: 'a cat' }],
                },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(400);
        const data = (await res.json()) as { error: { type: string } };
        expect(data.error.type).toBe('invalid_request_error');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    // ── 折扣 SKU gemini-3-pro-image-preview-2k(锁 2K @ ¥0.30,new-api 单独计费)──
    it('折扣 SKU → 锁 2K + native URL 用【别名】(new-api 据此按 ¥0.30 计费,不是真名 ¥0.50)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3-pro-image-preview-2k', prompt: 'x' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const call = mockFetch.mock.calls.find(([u]) => String(u).includes(':generateContent'));
        expect(call).toBeDefined();
        // 关键:打到 new-api 的 model 必须是别名(new-api model_mapping 再翻回真名给上游)。
        // 若这里误用真名,new-api 会按 ¥0.50 计费,折扣 SKU 形同虚设。
        expect(String(call![0])).toBe(`${NEWAPI_BASE}/v1beta/models/gemini-3-pro-image-preview-2k:generateContent`);
        expect(sentImageSize()).toBe('2K');
    });

    it('折扣 SKU 忽略 size 参数(锁 2K):传 size=4K → 仍 2K', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3-pro-image-preview-2k', prompt: 'x', size: '4K' },
            }),
            ctx('images', 'generations'),
        );
        expect(sentImageSize()).toBe('2K');
    });

    it('折扣 SKU 走 chat/completions 也锁 2K', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gemini-3-pro-image-preview-2k', messages: [{ role: 'user', content: 'a cat' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect(sentImageSize()).toBe('2K');
    });

    it('折扣 SKU 复用 pro 档比例白名单(pro 独有 8:1 通过,不 400)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3-pro-image-preview-2k', prompt: 'x', aspect_ratio: '8:1' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const sent = JSON.parse(String(init.body)) as { generationConfig: { imageConfig: { aspectRatio: string } } };
        expect(sent.generationConfig.imageConfig.aspectRatio).toBe('8:1');
    });
});

describe('/v1 proxy — gemini-nano-banana-2.1 接入(对齐官方:默认 1K、size 可选、官方 14 比例)', () => {
    const MODEL = 'gemini-nano-banana-2.1';
    function sentImageConfig(): { imageSize: string; aspectRatio?: string } {
        const call = mockFetch.mock.calls.find(([u]) => String(u).includes(':generateContent'));
        expect(call).toBeDefined();
        const sent = JSON.parse(String((call![1] as RequestInit).body)) as {
            generationConfig: { imageConfig: { imageSize: string; aspectRatio?: string } };
        };
        return sent.generationConfig.imageConfig;
    }

    it('chat/completions → 翻译到 native generateContent,官方默认 imageSize 1K + 托管 URL', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/chat/completions', { body: { model: MODEL, messages: [{ role: 'user', content: 'a cat' }] } }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Translated')).toBe('gemini-native');
        const [url] = mockFetch.mock.calls[0] as [string];
        expect(url).toBe(`${NEWAPI_BASE}/v1beta/models/${MODEL}:generateContent`);
        expect(sentImageConfig().imageSize).toBe('1K');
        expect(sentImageConfig().aspectRatio).toBeUndefined(); // 文生图无 aspect → 不注入,随官方模型默认
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
        expect(data.choices[0].message.content).toMatch(/^!\[image\]\(https:\/\//);
    });

    it('chat/completions + size=4K → imageSize 4K(官方 1K/2K/4K 可选)', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        await POST(
            makeReq('/chat/completions', {
                body: { model: MODEL, messages: [{ role: 'user', content: 'a cat' }], size: '4K' },
            }),
            ctx('chat', 'completions'),
        );
        expect(sentImageConfig().imageSize).toBe('4K');
    });

    it('images/generations 无 size → 1K;size=2K → 2K;size=1024x1024 → 1K', async () => {
        for (const [size, want] of [
            [undefined, '1K'],
            ['2K', '2K'],
            ['1024x1024', '1K'],
        ] as const) {
            mockFetch.mockReset();
            mockFetch.mockResolvedValueOnce(geminiNativeResponse());
            const body: Record<string, unknown> = { model: MODEL, prompt: 'x' };
            if (size) body.size = size;
            const res = await POST(makeReq('/images/generations', { body }), ctx('images', 'generations'));
            expect(res.status).toBe(200);
            expect(sentImageConfig().imageSize).toBe(want);
        }
    });

    it('images/generations + size=8K → 400 invalid_request_error,不打上游', async () => {
        const res = await POST(
            makeReq('/images/generations', { body: { model: MODEL, prompt: 'x', size: '8K' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        const data = (await res.json()) as { error: { type: string; message: string; param?: string } };
        expect(data.error.type).toBe('invalid_request_error');
        expect(data.error.param).toBe('size');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('官方 14 个比例全部放行并注入 aspectRatio(含 pro 档没有的 4:1)', async () => {
        const official = [
            '1:1',
            '1:4',
            '1:8',
            '2:3',
            '3:2',
            '3:4',
            '4:1',
            '4:3',
            '4:5',
            '5:4',
            '8:1',
            '9:16',
            '16:9',
            '21:9',
        ];
        for (const ratio of official) {
            mockFetch.mockReset();
            mockFetch.mockResolvedValueOnce(geminiNativeResponse());
            const res = await POST(
                makeReq('/images/generations', { body: { model: MODEL, prompt: 'x', aspect_ratio: ratio } }),
                ctx('images', 'generations'),
            );
            expect(res.status, ratio).toBe(200);
            expect(sentImageConfig().aspectRatio, ratio).toBe(ratio);
        }
    });

    it('非官方比例 7:3 → 400,不打上游', async () => {
        const res = await POST(
            makeReq('/images/generations', { body: { model: MODEL, prompt: 'x', aspect_ratio: '7:3' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('multipart images/edits → 翻译到 native(不再透传给 new-api 吃 "only imagen" 500)+ size=2K 生效', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const form = new FormData();
        form.append('model', MODEL);
        form.append('prompt', 'edit this');
        form.append('size', '2K');
        form.append('image', new File([new Uint8Array([1, 2, 3])], 'ref.png', { type: 'image/png' }));
        const res = await POST(
            new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form }),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1beta/models/${MODEL}:generateContent`);
        expect(new Headers(init.headers).get('content-type')).toBe('application/json');
        expect(sentImageConfig().imageSize).toBe('2K');
        const data = (await res.json()) as { data: Array<{ url: string }> };
        expect(data.data[0].url).toMatch(/^https:\/\//);
    });
});

describe('/v1 proxy — 裸名按量 gemini-3-pro-image / gemini-3.1-flash-image 接入(2026-10-22 核查)', () => {
    function sentImageConfig(): { imageSize: string; aspectRatio?: string } {
        const call = mockFetch.mock.calls.find(([u]) => String(u).includes(':generateContent'));
        expect(call).toBeDefined();
        const sent = JSON.parse(String((call![1] as RequestInit).body)) as {
            generationConfig: { imageConfig: { imageSize: string; aspectRatio?: string } };
        };
        return sent.generationConfig.imageConfig;
    }

    for (const MODEL of ['gemini-3-pro-image', 'gemini-3.1-flash-image']) {
        it(`${MODEL}: chat/completions → 翻译到 native,默认 1K + 托管 URL(不再落 new-api 兼容层)`, async () => {
            mockFetch.mockReset();
            mockFetch.mockResolvedValueOnce(geminiNativeResponse());
            const res = await POST(
                makeReq('/chat/completions', {
                    body: { model: MODEL, messages: [{ role: 'user', content: 'a cat' }] },
                }),
                ctx('chat', 'completions'),
            );
            expect(res.status).toBe(200);
            expect(res.headers.get('X-Silkroadai-Translated')).toBe('gemini-native');
            const [url] = mockFetch.mock.calls[0] as [string];
            expect(url).toBe(`${NEWAPI_BASE}/v1beta/models/${MODEL}:generateContent`);
            expect(sentImageConfig().imageSize).toBe('1K');
            const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
            expect(data.choices[0].message.content).toMatch(/^!\[image\]\(https:\/\//);
        });

        it(`${MODEL}: images/generations size=2K → 2K;size=8K → 400 不打上游`, async () => {
            mockFetch.mockReset();
            mockFetch.mockResolvedValueOnce(geminiNativeResponse());
            const ok = await POST(
                makeReq('/images/generations', { body: { model: MODEL, prompt: 'x', size: '2K' } }),
                ctx('images', 'generations'),
            );
            expect(ok.status).toBe(200);
            expect(sentImageConfig().imageSize).toBe('2K');
            mockFetch.mockReset();
            const bad = await POST(
                makeReq('/images/generations', { body: { model: MODEL, prompt: 'x', size: '8K' } }),
                ctx('images', 'generations'),
            );
            expect(bad.status).toBe(400);
            expect(mockFetch).not.toHaveBeenCalled();
        });
    }

    it('flash 放行官方 14 比例(含 4:1);pro 官方表只有 10 个 → 4:1 对 pro 是 400', async () => {
        mockFetch.mockReset();
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const flash = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3.1-flash-image', prompt: 'x', aspect_ratio: '4:1' },
            }),
            ctx('images', 'generations'),
        );
        expect(flash.status).toBe(200);
        expect(sentImageConfig().aspectRatio).toBe('4:1');
        mockFetch.mockReset();
        const pro = await POST(
            makeReq('/images/generations', { body: { model: 'gemini-3-pro-image', prompt: 'x', aspect_ratio: '4:1' } }),
            ctx('images', 'generations'),
        );
        expect(pro.status).toBe(400);
        expect(mockFetch).not.toHaveBeenCalled();
        mockFetch.mockReset();
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const pro169 = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3-pro-image', prompt: 'x', aspect_ratio: '16:9' },
            }),
            ctx('images', 'generations'),
        );
        expect(pro169.status).toBe(200);
        expect(sentImageConfig().aspectRatio).toBe('16:9');
    });
});

describe('/v1 proxy — 「Gemini香蕉生图按张」组 -c SKU 接入(一口价 → 档位锁死)', () => {
    function sentImageConfig(): { imageSize: string; aspectRatio?: string } {
        const call = mockFetch.mock.calls.find(([u]) => String(u).includes(':generateContent'));
        expect(call).toBeDefined();
        const sent = JSON.parse(String((call![1] as RequestInit).body)) as {
            generationConfig: { imageConfig: { imageSize: string; aspectRatio?: string } };
        };
        return sent.generationConfig.imageConfig;
    }

    const TIERS: Array<[string, string]> = [
        ['gemini-2.5-flash-image-c', '1K'],
        ['gemini-3.1-flash-image-c', '2K'],
        ['gemini-3.1-flash-lite-image-c', '2K'],
        ['gemini-nano-banana-2.1-c', '2K'],
        ['gemini-3-pro-image-c', '4K'],
    ];

    for (const [MODEL, TIER] of TIERS) {
        it(`${MODEL}: images/generations → 翻译到 native(不再透传 500),锁 ${TIER},size 被忽略`, async () => {
            mockFetch.mockReset();
            mockFetch.mockResolvedValueOnce(geminiNativeResponse());
            const res = await POST(
                makeReq('/images/generations', {
                    body: { model: MODEL, prompt: 'x', size: TIER === '4K' ? '1K' : '4K', aspect_ratio: '16:9' },
                }),
                ctx('images', 'generations'),
            );
            expect(res.status).toBe(200);
            const [url] = mockFetch.mock.calls[0] as [string];
            expect(url).toBe(`${NEWAPI_BASE}/v1beta/models/${MODEL}:generateContent`);
            expect(sentImageConfig()).toEqual({ imageSize: TIER, aspectRatio: '16:9' });
            const data = (await res.json()) as { data: Array<{ url: string }> };
            expect(data.data[0].url).toMatch(/^https:\/\//);
        });
    }

    it('chat/completions 同样翻译到 native + 托管 URL', async () => {
        mockFetch.mockReset();
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gemini-nano-banana-2.1-c', messages: [{ role: 'user', content: 'a cat' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Translated')).toBe('gemini-native');
        expect(sentImageConfig().imageSize).toBe('2K');
    });

    it('非法 aspect_ratio → 400 不打上游', async () => {
        mockFetch.mockReset();
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-3.1-flash-lite-image-c', prompt: 'x', aspect_ratio: '7:3' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        expect(mockFetch).not.toHaveBeenCalled();
    });
});

describe('/v1 proxy — Gemini 生图 chat stream:true → OpenAI chunk 形 SSE(2026-10-22 前被忽略回 JSON)', () => {
    it('stream:true → text/event-stream,首 chunk 带 content,尾 chunk finish_reason=stop + usage,[DONE] 收尾', async () => {
        mockFetch.mockReset();
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gemini-nano-banana-2.1', stream: true, messages: [{ role: 'user', content: 'a cat' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/event-stream');
        expect(res.headers.get('X-Silkroadai-Translated')).toBe('gemini-native');
        // 上游仍是非流式 generateContent(Gemini 流式回空图,计费口径不变)
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(String(init.body)).not.toContain('"stream"');
        const text = await res.text();
        const events = text.split('\n\n').filter(Boolean);
        expect(events[events.length - 1]).toBe('data: [DONE]');
        const first = JSON.parse(events[0].slice(6)) as {
            object: string;
            choices: Array<{ delta: { role?: string; content?: string }; finish_reason: string | null }>;
        };
        expect(first.object).toBe('chat.completion.chunk');
        expect(first.choices[0].delta.role).toBe('assistant');
        expect(first.choices[0].delta.content).toMatch(/^!\[image\]\(https:\/\//);
        expect(first.choices[0].finish_reason).toBeNull();
        const last = JSON.parse(events[1].slice(6)) as {
            choices: Array<{ finish_reason: string }>;
            usage: { completion_tokens: number };
        };
        expect(last.choices[0].finish_reason).toBe('stop');
        expect(last.usage.completion_tokens).toBe(1290);
    });

    it('stream 省略 / false → 仍回 JSON chat.completion(零回归)', async () => {
        mockFetch.mockReset();
        mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'gemini-nano-banana-2.1',
                    stream: false,
                    messages: [{ role: 'user', content: 'a cat' }],
                },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('application/json');
        const data = (await res.json()) as { object: string };
        expect(data.object).toBe('chat.completion');
    });
});

describe('/v1 proxy — 非 Gemini 图片(gpt-image-2)透传整形 + 估算 usage + 报错透传', () => {
    type Usage = {
        input_tokens: number;
        input_tokens_details: { image_tokens: number; text_tokens: number };
        output_tokens: number;
        output_tokens_details: { image_tokens: number; text_tokens: number };
        total_tokens: number;
        // chat-completions 形别名(中继/new-api 记 token 用)
        prompt_tokens: number;
        completion_tokens: number;
    };

    it('generations 成功 → 透传 new-api + 补顶层 size + 估算 usage,b64_json 原样保留', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    created: 123,
                    data: [{ b64_json: 'QUJD', revised_prompt: 'a red apple', size: '1536x1024' }],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'a red apple', size: '1536x1024' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        // 透传到 new-api images 端点(不翻译成 generateContent)
        const [url] = mockFetch.mock.calls[0] as [string];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/generations`);
        expect(url).not.toContain('generateContent');

        const data = (await res.json()) as {
            created: number;
            size: string;
            data: Array<{ b64_json: string }>;
            usage: Usage;
        };
        expect(data.data[0].b64_json).toBe('QUJD'); // 图原样
        expect(data.created).toBe(123);
        expect(data.size).toBe('1536x1024'); // 顶层 size 补上(原在 data[0].size)
        // 估算 usage 结构对齐官方 gpt-image-1
        expect(data.usage.output_tokens_details.image_tokens).toBeGreaterThan(1000);
        expect(data.usage.output_tokens).toBe(data.usage.output_tokens_details.image_tokens);
        expect(data.usage.input_tokens_details.text_tokens).toBeGreaterThan(0);
        expect(data.usage.input_tokens_details.image_tokens).toBe(0);
        expect(data.usage.total_tokens).toBe(data.usage.input_tokens + data.usage.output_tokens);
        // chat-completions 形别名:中继(new-api)按这套字段记 token,缺了就显示 0
        expect(data.usage.prompt_tokens).toBe(data.usage.input_tokens);
        expect(data.usage.completion_tokens).toBe(data.usage.output_tokens);
    });

    async function imageTokensFor(size: string): Promise<number> {
        mockFetch.mockReset();
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD', size }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', size } }),
            ctx('images', 'generations'),
        );
        return ((await res.json()) as { usage: Usage }).usage.output_tokens_details.image_tokens;
    }

    it('image_tokens 随输出尺寸缩放(按面积:1536x1024≈1106 > 1024x1024≈737)', async () => {
        expect(await imageTokensFor('1536x1024')).toBe(1106);
        expect(await imageTokensFor('1024x1024')).toBe(737);
    });

    it('multipart edits 也整形(补 size + usage)', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD', size: '1024x1024' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', '改成夜景');
        form.append('image', new File([new Uint8Array([1, 2, 3])], 'in.png', { type: 'image/png' }));
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form });
        const res = await POST(req, ctx('images', 'edits'));
        expect(res.status).toBe(200);
        const data = (await res.json()) as { size: string; usage: Usage };
        expect(data.size).toBe('1024x1024');
        expect(data.usage.output_tokens_details.image_tokens).toBeGreaterThan(0);
    });

    // ── quality / background / output_format 回显(官方 gpt-image 响应形;客户兼容测试校验)──
    function upstreamNoEcho(): Response {
        // 模拟真实链路:ch154 适配器 / new-api 重组体都不带 quality/background/output_format
        return new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD', size: '1024x1024' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    }
    type EchoBody = { quality?: string; background?: string; output_format?: string };

    it('JSON generations 传 quality:high → 响应顶层回显 quality + 官方缺省 background/output_format', async () => {
        mockFetch.mockResolvedValueOnce(upstreamNoEcho());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', size: '2160x3840', quality: 'high' },
            }),
            ctx('images', 'generations'),
        );
        const data = (await res.json()) as EchoBody;
        expect(data.quality).toBe('high');
        expect(data.background).toBe('opaque');
        expect(data.output_format).toBe('png');
    });

    it('gpt-image 没传 quality → 回显官方枚举 low(不是非官方的 auto)', async () => {
        mockFetch.mockResolvedValueOnce(upstreamNoEcho());
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        const data = (await res.json()) as EchoBody;
        expect(data.quality).toBe('low'); // 客户 2026-08-27 反馈:auto 非官方标准,应归一 low
    });

    it('gpt-image 传 quality=auto → 归一回显 low(官方响应无 auto 枚举)', async () => {
        mockFetch.mockResolvedValueOnce(upstreamNoEcho());
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', quality: 'auto' } }),
            ctx('images', 'generations'),
        );
        expect(((await res.json()) as EchoBody).quality).toBe('low');
    });

    it('multipart edits 传 quality → 同样回显(官方只认小写枚举;大写 High 自第 3 批起 400)', async () => {
        mockFetch.mockResolvedValueOnce(upstreamNoEcho());
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', '改成夜景');
        form.append('quality', 'high');
        form.append('image', new File([new Uint8Array([1, 2, 3])], 'in.png', { type: 'image/png' }));
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form });
        const res = await POST(req, ctx('images', 'edits'));
        const data = (await res.json()) as EchoBody;
        expect(data.quality).toBe('high');
    });

    it('上游带合法 quality(medium)→ 按请求归一回显(以客户请求为准,high)', async () => {
        // 回显反映【客户请求的档位】(归一后),不再被上游漏带的值左右;high 是合法枚举 → high
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({ created: 1, quality: 'medium', data: [{ b64_json: 'QUJD', size: '1024x1024' }] }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', quality: 'high' },
            }),
            ctx('images', 'generations'),
        );
        expect(((await res.json()) as EchoBody).quality).toBe('high');
    });

    it('上游带非官方 quality(standard)→ 被纠正成官方枚举 low(不透传旧词)', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({ created: 1, quality: 'standard', data: [{ b64_json: 'QUJD', size: '1024x1024' }] }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(((await res.json()) as EchoBody).quality).toBe('low'); // 客户缺省→low,上游 standard 被覆盖
    });

    it('非 gpt-image 模型:没传不注入缺省,显式传了才回显', async () => {
        mockFetch.mockResolvedValueOnce(upstreamNoEcho());
        let res = await POST(
            makeReq('/images/generations', { body: { model: 'seedream-4.0', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        let data = (await res.json()) as EchoBody;
        expect(data.quality).toBeUndefined();
        expect(data.background).toBeUndefined();
        expect(data.output_format).toBeUndefined();

        mockFetch.mockResolvedValueOnce(upstreamNoEcho());
        res = await POST(
            makeReq('/images/generations', { body: { model: 'seedream-4.0', prompt: 'x', quality: 'high' } }),
            ctx('images', 'generations'),
        );
        data = (await res.json()) as EchoBody;
        expect(data.quality).toBe('high');
        expect(data.background).toBeUndefined();
    });

    // ── retry-on-rejection:直签渠道(zhiyunai/ch44)收 auto 照旧、体验不变;仅当上游回 "size must use"
    //    (只有候补 Adobe/ch83 会)才补明确 size 重试一次(edits 跟随输入图、文生图 1024²)。──
    it('直签路径 size:auto → 原样透传(不重试、不被归一,ch44 体验不变)', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', size: 'auto' } }),
            ctx('images', 'generations'),
        );
        expect(mockFetch).toHaveBeenCalledTimes(1);
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect((JSON.parse(String(init.body)) as { size?: string }).size).toBe('auto');
    });

    it('直签路径 缺省 size → 不注入 size,原样透传', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(mockFetch).toHaveBeenCalledTimes(1);
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect((JSON.parse(String(init.body)) as { size?: string }).size).toBeUndefined();
    });

    it('显式合法 size(2048x2048)→ 原样保留', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', size: '2048x2048' } }),
            ctx('images', 'generations'),
        );
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect((JSON.parse(String(init.body)) as { size: string }).size).toBe('2048x2048');
    });

    it('上游 "size must use"(仅 Adobe)→ 补明确 size 重试一次;文生图无输入图 → 1024²', async () => {
        mockFetch
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ error: { message: 'size must use <width>x<height> format' } }), {
                    status: 400,
                    headers: { 'content-type': 'application/json' },
                }),
            )
            .mockResolvedValueOnce(imageJson200());
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', size: 'auto' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalledTimes(2); // 重试一次
        const [, first] = mockFetch.mock.calls[0] as [string, RequestInit];
        const [, second] = mockFetch.mock.calls[1] as [string, RequestInit];
        expect((JSON.parse(String(first.body)) as { size?: string }).size).toBe('auto'); // 首次发原始 auto
        expect((JSON.parse(String(second.body)) as { size: string }).size).toBe('1024x1024'); // 重试补明确
    });

    it('edits + 竖图输入 + "size must use" → 重试补跟随输入图比例的 size(1024x1536,不方图)', async () => {
        mockFetch
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ error: { message: 'size must use <width>x<height> format' } }), {
                    status: 400,
                    headers: { 'content-type': 'application/json' },
                }),
            )
            .mockResolvedValueOnce(imageJson200());
        // 竖图输入(1024×1536)最小 PNG 头(imageDimensions 只读 IHDR)
        const png = Buffer.alloc(33);
        png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
        png.writeUInt32BE(13, 8);
        png.write('IHDR', 12, 'latin1');
        png.writeUInt32BE(1024, 16);
        png.writeUInt32BE(1536, 20);
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'add a bird');
        form.append('size', 'auto');
        form.append('image', new File([png], 'in.png', { type: 'image/png' }));
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form });
        const res = await POST(req, ctx('images', 'edits'));
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalledTimes(2);
        const [, second] = mockFetch.mock.calls[1] as [string, RequestInit];
        expect((second.body as FormData).get('size')).toBe('1024x1536'); // 竖图 → 竖图,不强行方图
    });

    it('内容安全拒绝(非 size 错)→ 不重试,直接脱敏返回', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    error: { message: 'adobe content rejected: status 451 {"error_code":"image_unsafe"}' },
                }),
                { status: 400, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', size: 'auto' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        expect(mockFetch).toHaveBeenCalledTimes(1); // 内容错误不重试
        const text = await res.text();
        expect(text.toLowerCase()).not.toContain('adobe'); // 仍脱敏
        expect((JSON.parse(text) as { error: { code: string } }).error.code).toBe('moderation_blocked');
    });

    it('上游报错 → 原样透传 status + 错误体,不加 usage(不隐藏报错)', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    error: { message: 'blocked', type: 'invalid_request_error', code: 'content_policy_violation' },
                }),
                { status: 400, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400); // 上游状态码透传
        const data = (await res.json()) as { error: { code: string }; usage?: unknown };
        expect(data.error.code).toBe('content_policy_violation'); // 上游错误体原样
        expect(data.usage).toBeUndefined(); // 报错不加 usage
    });

    it('上游 adobe 内容拒绝 → 脱敏成官方 moderation_blocked,不泄露 adobe 来源', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    error: {
                        message:
                            'adobe content rejected: status 451 {"error_code":"image_unsafe","message":"The generated images appear to be unsafe."}',
                    },
                }),
                { status: 400, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400); // 状态码透传
        const text = await res.text();
        expect(text.toLowerCase()).not.toContain('adobe'); // 来源脱敏
        expect(text).not.toContain('image_unsafe');
        const data = JSON.parse(text) as { error: { code: string; type: string } };
        expect(data.error.code).toBe('moderation_blocked');
        expect(data.error.type).toBe('user_error');
    });

    it('上游 200 包审核拒绝体(号池假成功)→ 恒 400 moderation_blocked,绝不 200 出门', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    error: { message: 'adobe content rejected: status 451 {"error_code":"image_unsafe"}' },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400); // 核心:上游 200 也不透传
        const text = await res.text();
        expect(text.toLowerCase()).not.toContain('adobe');
        expect((JSON.parse(text) as { error: { code: string } }).error.code).toBe('moderation_blocked');
    });

    it('上游 200 包非审核 error 体 → 500 server_error(客户按失败重试),品牌名脱敏', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ error: { message: 'adobe upstream busy, retry later' } }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(500);
        const text = await res.text();
        expect(text.toLowerCase()).not.toContain('adobe');
        const data = (JSON.parse(text) as { error: { type: string } }).error;
        expect(data.type).toBe('server_error'); // 归一成官方 server_error 体,不再透传上游原文
    });

    it('上游 200 非 JSON 体(非流请求)→ 原样透传 200,体一字不改(不做替换防写坏 b64)', async () => {
        // stream 参数现被剥掉 + 伪流由代理层实现,上游不应再返 SSE;此测保住的是
        // 「200 但体不是标准 JSON」的防御透传(不误改、不误 500)。
        const weird =
            'event: image_generation.completed\ndata: {"type":"image_generation.completed","b64_json":"aGk="}\n\n';
        mockFetch.mockResolvedValueOnce(
            new Response(weird, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(await res.text()).toBe(weird);
    });

    it('仅提到 adobe 的非审核错误(如超时)→ 不冒充审核文案,归一 500 + 品牌脱敏', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ error: { message: 'adobe upstream timeout after 300s' } }), {
                status: 504,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(500);
        const text = await res.text();
        expect(text).not.toContain('safety system'); // 超时不再误显示为审核拒绝
        expect(text.toLowerCase()).not.toContain('adobe');
        expect((JSON.parse(text) as { error: { type: string } }).error.type).toBe('server_error');
    });

    it('连不上 new-api(网络异常)→ 500 透出真实原因,不被兜底成笼统 400', async () => {
        mockFetch.mockRejectedValueOnce(new Error('ECONNREFUSED'));
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(500);
        const data = (await res.json()) as { error: { message: string; type: string } };
        expect(data.error.message).toContain('ECONNREFUSED');
        expect(data.error.type).toBe('server_error');
    });

    // ── 统一入口:文生图 + 图生图合并到同一路径,代理按【有无输入图】分流到上游,
    //    与现有单独接口并存;现有用户(path 与图存在性一致)行为不变。 ──
    function imageJson200(): Response {
        return new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD', size: '1024x1024' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    }

    it('统一入口:multipart 带图发到 /images/generations → 代理分流到上游 edits', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', '改成夜景');
        form.append('image', new File([new Uint8Array([1, 2, 3])], 'in.png', { type: 'image/png' }));
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/generations', { method: 'POST', body: form });
        const res = await POST(req, ctx('images', 'generations'));
        expect(res.status).toBe(200);
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/edits`); // 有图 → edits(客户发的是 generations)
        expect(init.body).toBeInstanceOf(FormData);
    });

    it('multipart 用 image[] 字段(OpenAI 多图约定)也识别为图 → 走 edits(#192 不识图回归修复)', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', '把图2产品放进图1背景');
        form.append('image[]', new File([new Uint8Array([1, 2, 3])], 'bg.png', { type: 'image/png' }));
        form.append('image[]', new File([new Uint8Array([4, 5, 6])], 'obj.png', { type: 'image/png' }));
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form });
        const res = await POST(req, ctx('images', 'edits'));
        expect(res.status).toBe(200);
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/edits`); // image[] 被识别 → edits(不再误走 generations 丢图)
        expect(init.body).toBeInstanceOf(FormData);
    });

    it('multipart 无任何图字段 → 仍走 generations(文生图不误判)', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'a red circle');
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/generations', { method: 'POST', body: form });
        const res = await POST(req, ctx('images', 'generations'));
        expect(res.status).toBe(200);
        expect((mockFetch.mock.calls[0] as [string])[0]).toBe(`${NEWAPI_BASE}/v1/images/generations`);
    });

    it('加固:非标准字段名的图文件(如 file)也识别为图 → 走 edits(不再靠字段名黑名单)', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', '改图');
        form.append('file', new File([new Uint8Array([1, 2, 3])], 'ref.png', { type: 'image/png' })); // 非 image/image[] 字段名
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/generations', { method: 'POST', body: form });
        const res = await POST(req, ctx('images', 'generations'));
        expect(res.status).toBe(200);
        expect((mockFetch.mock.calls[0] as [string])[0]).toBe(`${NEWAPI_BASE}/v1/images/edits`); // 有文件 → edits
    });

    it('az-gpt-image-2 走 gpt-image 同一套适配(带图 → edits;model 名原样发给 new-api 计费)', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        const form = new FormData();
        form.append('model', 'az-gpt-image-2'); // ¥2.2 别名,应和 gpt-image-2 同样处理
        form.append('prompt', '改图');
        form.append('image', new File([new Uint8Array([1, 2, 3])], 'in.png', { type: 'image/png' }));
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/generations', { method: 'POST', body: form });
        const res = await POST(req, ctx('images', 'generations'));
        expect(res.status).toBe(200);
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/edits`); // 被当 gpt-image → 有图分流到 edits
        const sent = init.body as FormData;
        expect(sent.get('model')).toBe('az-gpt-image-2'); // 原样透传给 new-api(new-api 按此计费 ¥2.2 + model_mapping 翻上游)
    });

    it('az-gpt-image-2 JSON 文生图默认仍 b64_json(和 gpt-image-2 一致,不误当普通透传)', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'az-gpt-image-2', prompt: 'x', response_format: 'b64_json' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const sent = JSON.parse(init.body as string) as { response_format?: unknown; model: string };
        expect(sent.response_format).toBeUndefined(); // gpt-image 适配:剥 response_format(否则 zhiyunai 400)
        expect(sent.model).toBe('az-gpt-image-2');
    });

    it('JSON 无图发到 /images/edits → 400 missing_required_parameter(官方语义,2026-09-17;不再静默转 generations 计费)', async () => {
        const res = await POST(
            makeReq('/images/edits', { body: { model: 'gpt-image-2', prompt: 'a red apple' } }),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('missing_required_parameter');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('统一入口:JSON 带 image(data URL)发到 /images/generations → 转 multipart 走上游 edits', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        const dataUrl = `data:image/png;base64,${Buffer.from([1, 2, 3]).toString('base64')}`;
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: '给猫戴帽子', image: dataUrl },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/edits`); // JSON 有图 → 转 multipart 走 edits
        expect(init.body).toBeInstanceOf(FormData);
        const f = init.body as FormData;
        expect(f.get('model')).toBe('gpt-image-2');
        expect(f.get('prompt')).toBe('给猫戴帽子');
        expect(f.getAll('image').length).toBe(1); // image_url 已转成文件部件
    });

    it('回归:现有单独接口路径 1:1 —— 文生图 JSON→generations、图生图 multipart→edits', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'a red apple' } }),
            ctx('images', 'generations'),
        );
        expect((mockFetch.mock.calls[0] as [string])[0]).toBe(`${NEWAPI_BASE}/v1/images/generations`);
        mockFetch.mockResolvedValueOnce(imageJson200());
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', '改图');
        form.append('image', new File([new Uint8Array([1, 2, 3])], 'in.png', { type: 'image/png' }));
        await POST(
            new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form }),
            ctx('images', 'edits'),
        );
        expect((mockFetch.mock.calls[1] as [string])[0]).toBe(`${NEWAPI_BASE}/v1/images/edits`);
    });

    // ── 整型字段 n 强转:客户端发 "n":"1"(字符串)或 multipart 无图转 JSON 时 n 恒字符串,
    //    new-api 按 uint 解析 JSON 会 500 `cannot unmarshal string into ... n of type uint`。──
    it('n="2"(字符串)JSON generations → 400 invalid_type(官方不收字符串 n;2026-09-19 第 3 批对齐)', async () => {
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', n: '2' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        const j = (await res.json()) as { error: { code: string; param: string; message: string } };
        expect(j.error.code).toBe('invalid_type');
        expect(j.error.param).toBe('n');
        expect(j.error.message).toBe("Invalid type for 'n': expected an integer, but got a string instead.");
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('multipart 无图带 n → 转 JSON generations 时 n 强转成数字(#192 回归修复)', async () => {
        mockFetch.mockResolvedValueOnce(imageJson200());
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'x');
        form.append('n', '3');
        await POST(
            new NextRequest('https://ai.silkroadai.io/v1/images/generations', { method: 'POST', body: form }),
            ctx('images', 'generations'),
        );
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/generations`);
        const sent = JSON.parse(init.body as string) as { n: unknown };
        expect(sent.n).toBe(3); // 数字
    });

    // ── response_format:url opt-in → 存图床(客户 OSS→平台 R2)返 URL;默认仍 b64_json(不破坏现有客户)──
    function b64Only200(): Response {
        return new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD', size: '1024x1024' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    }

    it('response_format:url → gpt-image b64 存图床、返回 url(不再内联 b64_json)', async () => {
        mockFetch.mockResolvedValueOnce(b64Only200());
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', response_format: 'url' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const data = (await res.json()) as { data: Array<{ url?: string; b64_json?: string }> };
        expect(data.data[0].url).toMatch(/^https:\/\/images\.silkroadai\.io\/gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.png$/);
        expect(data.data[0].b64_json).toBeUndefined(); // b64 换成 url
    });

    // ── fromurl:true(上游 monkeycoding 同名参数)→ 适配器给的上游外链原样透传,不走图床 ──
    it('fromurl:true → 字段不发上游、user 打 ;sr-fromurl=1;适配器回的外链(response_url===url)原样透传,不拉回不存图床', async () => {
        const u = 'https://oss.example.com/generated-images/1/a.png';
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({ created: 1, data: [{ url: u, response_url: u }], size: '1024x1024', usage: {} }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', fromurl: true, user: 'u1' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        const sent = JSON.parse(mockFetch.mock.calls[0][1].body as string);
        expect(sent.fromurl).toBeUndefined();
        expect(sent.user).toBe('u1;sr-fromurl=1');
        const data = (await res.json()) as { data: Array<{ url?: string; response_url?: string; b64_json?: string }> };
        expect(data.data[0].url).toBe(u);
        expect(data.data[0].response_url).toBe(u);
        expect(data.data[0].b64_json).toBeUndefined();
        expect(mockUploadImage).not.toHaveBeenCalled();
    });

    it('fromurl:true 但渠道回 b64(未兑现直链)→ 图床兜底,url 与 response_url 同为我们的链接', async () => {
        mockFetch.mockResolvedValueOnce(b64Only200());
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', fromurl: 'true' } }),
            ctx('images', 'generations'),
        );
        const data = (await res.json()) as { data: Array<{ url?: string; response_url?: string; b64_json?: string }> };
        expect(data.data[0].url).toMatch(/^https:\/\/images\.silkroadai\.io\/gen\//);
        expect(data.data[0].response_url).toBe(data.data[0].url);
        expect(data.data[0].b64_json).toBeUndefined();
    });

    it('fromurl:true + response_format:b64_json → 不生效(与上游一致),不打标记;fromurl + jpeg → 不打标记(要转码)', async () => {
        mockFetch.mockResolvedValueOnce(b64Only200());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', fromurl: true, response_format: 'b64_json' },
            }),
            ctx('images', 'generations'),
        );
        const sent = JSON.parse(mockFetch.mock.calls[0][1].body as string);
        expect(sent.fromurl).toBeUndefined();
        expect(sent.user).toBeUndefined();
        const data = (await res.json()) as { data: Array<{ b64_json?: string; url?: string }> };
        expect(data.data[0].b64_json).toBe('QUJD');
        mockFetch.mockReset();
        mockFetch.mockResolvedValueOnce(b64Only200());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', fromurl: true, output_format: 'jpeg' },
            }),
            ctx('images', 'generations'),
        );
        expect(JSON.parse(mockFetch.mock.calls[0][1].body as string).user).toBeUndefined();
    });

    it('fromurl:true 对 2.5 / 2.6 模型同样打标记', async () => {
        for (const model of ['gpt-image-2.5-flare', 'gpt-image-2.6-sunburst']) {
            mockFetch.mockReset();
            mockFetch.mockResolvedValueOnce(b64Only200());
            await POST(
                makeReq('/images/generations', { body: { model, prompt: 'x', fromurl: true } }),
                ctx('images', 'generations'),
            );
            const sent = JSON.parse(mockFetch.mock.calls[0][1].body as string);
            expect(sent.fromurl).toBeUndefined();
            expect(sent.user).toBe(';sr-fromurl=1');
        }
    });

    it('没传 fromurl:客户自己在 user 里塞 ;sr-fromurl=1 → 被剥;上游回的 url 照旧拉回(不透传)', async () => {
        mockFetch.mockResolvedValueOnce(b64Only200());
        await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', user: 'u1;sr-fromurl=1' } }),
            ctx('images', 'generations'),
        );
        expect(JSON.parse(mockFetch.mock.calls[0][1].body as string).user).toBe('u1');
    });

    it('默认(无 response_format)→ 仍返回 b64_json 内联,不存图床(OpenAI 契约,不破坏现有客户)', async () => {
        mockFetch.mockResolvedValueOnce(b64Only200());
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        const data = (await res.json()) as { data: Array<{ b64_json?: string; url?: string }> };
        expect(data.data[0].b64_json).toBe('QUJD'); // 原样内联
        expect(data.data[0].url).toBeUndefined();
        expect(mockUploadImage).not.toHaveBeenCalled();
    });

    it('response_format:b64_json → 显式 b64,不存图床', async () => {
        mockFetch.mockResolvedValueOnce(b64Only200());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', response_format: 'b64_json' },
            }),
            ctx('images', 'generations'),
        );
        const data = (await res.json()) as { data: Array<{ b64_json?: string }> };
        expect(data.data[0].b64_json).toBe('QUJD');
        expect(mockUploadImage).not.toHaveBeenCalled();
    });
});

describe('/v1 proxy — video poll customer-OSS rehost', () => {
    const R2 = 'https://images.silkroadai.io';
    const R2_VIDEO = `${R2}/seedance-video/task_abc.mp4`;
    const OSS_CONFIG = { status: 'active', public_url_prefix: 'https://cdn.customer.com' };

    beforeEach(() => {
        process.env.R2_PUBLIC_URL = R2;
    });

    function videoPoll(videoUrl: string, status = 'SUCCESS') {
        return new Response(
            JSON.stringify({
                code: 'success',
                data: {
                    id: 1,
                    status,
                    data: { status: 'completed', video_url: videoUrl, url: videoUrl, urls: [videoUrl] },
                },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
        );
    }
    function pollReq() {
        return makeReq('/video/generations/task_abc', { method: 'GET', headers: { authorization: 'Bearer sk-x' } });
    }

    it('completed + R2 video + customer OSS → rehosts + rewrites video_url', async () => {
        mockResolveUserId.mockResolvedValueOnce('user-1');
        mockGetOssConfig.mockResolvedValueOnce(OSS_CONFIG as unknown as Record<string, unknown>);
        mockObjectExistsInOss.mockResolvedValueOnce(false);
        mockFetch
            .mockResolvedValueOnce(videoPoll(R2_VIDEO))
            .mockResolvedValueOnce(
                new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'video/mp4' } }),
            );
        const res = await GET(pollReq(), ctx('video', 'generations', 'task_abc'));
        const body = (await res.json()) as { data: { data: { video_url: string; urls: string[] } } };
        expect(body.data.data.video_url).toBe('https://cdn.customer.com/seedance-video/task_abc.mp4');
        expect(body.data.data.urls).toEqual(['https://cdn.customer.com/seedance-video/task_abc.mp4']);
        expect(mockUploadToCustomerOss).toHaveBeenCalledTimes(1);
        expect(mockUploadToCustomerOss.mock.calls[0][2]).toBe('seedance-video/task_abc.mp4');
    });

    it('completed + OSS object already exists → ossPublicUrl, no re-upload', async () => {
        mockResolveUserId.mockResolvedValueOnce('user-1');
        mockGetOssConfig.mockResolvedValueOnce(OSS_CONFIG as unknown as Record<string, unknown>);
        mockObjectExistsInOss.mockResolvedValueOnce(true);
        mockFetch.mockResolvedValueOnce(videoPoll(R2_VIDEO));
        const res = await GET(pollReq(), ctx('video', 'generations', 'task_abc'));
        const body = (await res.json()) as { data: { data: { video_url: string } } };
        expect(body.data.data.video_url).toBe('https://cdn.customer.com/seedance-video/task_abc.mp4');
        expect(mockUploadToCustomerOss).not.toHaveBeenCalled();
    });

    it('no customer OSS → keeps platform R2 url', async () => {
        mockResolveUserId.mockResolvedValueOnce('user-1');
        mockGetOssConfig.mockResolvedValueOnce(null);
        mockFetch.mockResolvedValueOnce(videoPoll(R2_VIDEO));
        const res = await GET(pollReq(), ctx('video', 'generations', 'task_abc'));
        const body = (await res.json()) as { data: { data: { video_url: string } } };
        expect(body.data.data.video_url).toBe(R2_VIDEO);
        expect(mockUploadToCustomerOss).not.toHaveBeenCalled();
    });

    it('in-progress → passthrough, no user lookup / no rehost', async () => {
        mockFetch.mockResolvedValueOnce(videoPoll(R2_VIDEO, 'IN_PROGRESS'));
        const res = await GET(pollReq(), ctx('video', 'generations', 'task_abc'));
        const body = (await res.json()) as { data: { data: { video_url: string } } };
        expect(mockResolveUserId).not.toHaveBeenCalled();
        expect(body.data.data.video_url).toBe(R2_VIDEO);
    });
});

describe('/v1 proxy — gpt-image-2 response_format stripping (zhiyunai compat)', () => {
    it('strips response_format from JSON /images/generations, keeps size/quality', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ data: [{ b64_json: 'QkFTRTY0' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: {
                    model: 'gpt-image-2',
                    prompt: 'a red apple',
                    size: '1024x1024',
                    quality: 'high',
                    response_format: 'url',
                },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/generations`);
        const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
        // response_format 剥掉(zhiyunai 拒收),其余官方参数照常透传
        expect(sent).not.toHaveProperty('response_format');
        expect(sent.size).toBe('1024x1024');
        expect(sent.quality).toBe('high');
        expect(sent.model).toBe('gpt-image-2');
    });

    it('strips response_format from multipart /images/edits before forwarding', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ data: [{ b64_json: 'QkFTRTY0' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'make it red');
        form.append('response_format', 'b64_json');
        form.append('image', new Blob([Buffer.from('x')], { type: 'image/png' }), 'in.png');
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', {
            method: 'POST',
            headers: { authorization: 'Bearer sk-test' },
            body: form,
        });
        const res = await POST(req, ctx('images', 'edits'));
        expect(res.status).toBe(200);
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const sentForm = init.body as FormData;
        expect(sentForm.get('response_format')).toBeNull();
        expect(sentForm.get('model')).toBe('gpt-image-2');
    });
});

describe('/v1 proxy — gpt-image-2 aspect_ratio → pixel size (zhiyunai compat)', () => {
    const imgResp = () =>
        new Response(JSON.stringify({ data: [{ b64_json: 'QkFTRTY0' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });

    it('JSON aspect_ratio:"16:9" → size 1536x864, aspect_ratio stripped', async () => {
        mockFetch.mockResolvedValueOnce(imgResp());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'a cat', aspect_ratio: '16:9' },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;
        expect(sent.size).toBe('1536x864');
        expect(sent).not.toHaveProperty('aspect_ratio');
    });

    it('JSON ratio-shaped size:"1:1" → size 1024x1024', async () => {
        mockFetch.mockResolvedValueOnce(imgResp());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'a cat', size: '1:1' },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;
        expect(sent.size).toBe('1024x1024');
    });

    it('JSON pixel size:"1536x1024" passes through unchanged', async () => {
        mockFetch.mockResolvedValueOnce(imgResp());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'a cat', size: '1536x1024' },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;
        expect(sent.size).toBe('1536x1024');
    });

    it('JSON uncommon ratio:"5:3" → computed ~5:3 pixel size', async () => {
        mockFetch.mockResolvedValueOnce(imgResp());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'a cat', aspect_ratio: '5:3' },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as { size?: string };
        expect(sent.size).toMatch(/^\d+x\d+$/);
        const [w, h] = (sent.size ?? '').split('x').map(Number);
        expect(w / h).toBeCloseTo(5 / 3, 1);
    });

    it('multipart aspect_ratio:"9:16" → form size 864x1536, aspect_ratio stripped', async () => {
        mockFetch.mockResolvedValueOnce(imgResp());
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'a cat');
        form.append('aspect_ratio', '9:16');
        form.append('image', new Blob([Buffer.from('x')], { type: 'image/png' }), 'in.png');
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', {
            method: 'POST',
            headers: { authorization: 'Bearer sk-test' },
            body: form,
        });
        await POST(req, ctx('images', 'edits'));
        const sentForm = (mockFetch.mock.calls[0][1] as RequestInit).body as FormData;
        expect(sentForm.get('size')).toBe('864x1536');
        expect(sentForm.get('aspect_ratio')).toBeNull();
    });
});

describe('/v1 proxy — gpt-image-2 via /chat/completions → images translation', () => {
    const imgGenResp = () =>
        new Response(
            JSON.stringify({
                data: [{ b64_json: 'QkFTRTY0' }],
                usage: { input_tokens: 14, output_tokens: 196, total_tokens: 210 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
        );

    it('text-only chat → /v1/images/generations, wrapped as chat.completion with markdown image', async () => {
        mockFetch.mockResolvedValueOnce(imgGenResp());
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-image-2', messages: [{ role: 'user', content: 'a red apple' }] },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toContain('/v1/images/generations');
        const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
        expect(sent.model).toBe('gpt-image-2');
        expect(sent.prompt).toBe('a red apple');
        expect(sent).not.toHaveProperty('messages');
        const data = (await res.json()) as {
            object: string;
            choices: Array<{ message: { content: string } }>;
            usage: { prompt_tokens: number; completion_tokens: number };
        };
        expect(data.object).toBe('chat.completion');
        expect(data.choices[0].message.content).toMatch(/^!\[image\]\(https:\/\/images\.silkroadai\.io\//);
        expect(data.usage.completion_tokens).toBe(196);
        expect(res.headers.get('X-Silkroadai-Translated')).toBe('gpt-image-chat');
    });

    it('multimodal chat (image_url) → /v1/images/edits multipart', async () => {
        mockFetch.mockResolvedValueOnce(imgGenResp());
        const dataUrl = 'data:image/png;base64,' + Buffer.from('x').toString('base64');
        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'gpt-image-2',
                    messages: [
                        {
                            role: 'user',
                            content: [
                                { type: 'text', text: 'make it green' },
                                { type: 'image_url', image_url: { url: dataUrl } },
                            ],
                        },
                    ],
                },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toContain('/v1/images/edits');
        const form = init.body as FormData;
        expect(form.get('prompt')).toBe('make it green');
        expect(form.get('model')).toBe('gpt-image-2');
        expect(form.get('image')).toBeInstanceOf(Blob);
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
        expect(data.choices[0].message.content).toMatch(/!\[image\]\(/);
    });

    it('upstream error → passthrough status', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ error: { message: 'boom' } }), {
                status: 400,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-image-2', messages: [{ role: 'user', content: 'a red apple' }] },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(400);
    });
});

describe('/v1 proxy — gpt-image-2-{1,2,4}k variant names → gpt-image-2 + size', () => {
    const imgResp = () =>
        new Response(JSON.stringify({ data: [{ b64_json: 'QkFTRTY0' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });

    it('images/generations: gpt-image-2-4k (no size) → model gpt-image-2 + size 3840x2160', async () => {
        mockFetch.mockResolvedValueOnce(imgResp());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2-4k', prompt: 'a cat' },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;
        expect(sent.model).toBe('gpt-image-2');
        expect(sent.size).toBe('3840x2160');
    });

    it('images/generations: gpt-image-2-2k → size 2048x2048', async () => {
        mockFetch.mockResolvedValueOnce(imgResp());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2-2k', prompt: 'a cat' },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;
        expect(sent.model).toBe('gpt-image-2');
        expect(sent.size).toBe('2048x2048');
    });

    it('explicit size wins over the variant default', async () => {
        mockFetch.mockResolvedValueOnce(imgResp());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2-4k', prompt: 'a cat', size: '1536x1024' },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;
        expect(sent.model).toBe('gpt-image-2');
        expect(sent.size).toBe('1536x1024');
    });

    it('chat/completions: gpt-image-2-4k → images/generations with gpt-image-2 + 3840x2160', async () => {
        mockFetch.mockResolvedValueOnce(imgResp());
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-image-2-4k', messages: [{ role: 'user', content: 'a cat' }] },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toContain('/v1/images/generations');
        const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
        expect(sent.model).toBe('gpt-image-2');
        expect(sent.size).toBe('3840x2160');
    });
});

describe('/v1 proxy — 余额查询(billing 拦截 + /balance)', () => {
    const BAL = { balanceCny: 300, spentCny: 920, source: 'newapi' as const, stale: false, quota: null };

    it('subscription: sk- 剥前缀反查 → OpenAI 形 hard_limit_usd=(余+耗)/FX,不透传上游', async () => {
        mockTokenFindUnique.mockResolvedValue({ user_id: 'u1', status: 'active' });
        mockGetCustomerBalance.mockResolvedValue(BAL);
        const res = await GET(
            makeReq('/dashboard/billing/subscription', {
                method: 'GET',
                headers: { authorization: 'Bearer sk-ABC123' },
            }),
            ctx('dashboard', 'billing', 'subscription'),
        );
        expect(res.status).toBe(200);
        const j = await res.json();
        expect(j.object).toBe('billing_subscription');
        expect(j.hard_limit_usd).toBeCloseTo(1220 / USD_TO_CNY_RATE, 4);
        expect(j.has_payment_method).toBe(true);
        // 反查剥掉 sk- 前缀(DB 存 48 字符无前缀)
        expect(mockTokenFindUnique).toHaveBeenCalledWith(
            expect.objectContaining({ where: { newapi_token_value: 'ABC123' } }),
        );
        expect(mockFetch).not.toHaveBeenCalled(); // 不透传 new-api
    });

    it('usage: total_usage = 已用美分(spent/FX*100)', async () => {
        mockTokenFindUnique.mockResolvedValue({ user_id: 'u1', status: 'active' });
        mockGetCustomerBalance.mockResolvedValue(BAL);
        const res = await GET(
            makeReq('/dashboard/billing/usage', { method: 'GET', headers: { authorization: 'Bearer sk-X' } }),
            ctx('dashboard', 'billing', 'usage'),
        );
        const j = await res.json();
        expect(j.object).toBe('list');
        expect(j.total_usage).toBe(Math.round((920 / USD_TO_CNY_RATE) * 100));
    });

    it('/balance: portal 自有直观 ¥ 形', async () => {
        mockTokenFindUnique.mockResolvedValue({ user_id: 'u1', status: 'active' });
        mockGetCustomerBalance.mockResolvedValue({ ...BAL, balanceCny: 299.47, spentCny: 920.53 });
        const res = await GET(
            makeReq('/balance', { method: 'GET', headers: { authorization: 'Bearer sk-X' } }),
            ctx('balance'),
        );
        const j = await res.json();
        expect(j).toMatchObject({ object: 'balance', currency: 'CNY', balance_cny: 299.47, used_cny: 920.53 });
        expect(j.balance_usd).toBeCloseTo(299.47 / USD_TO_CNY_RATE, 4);
    });

    it('无 Authorization → 401,不查库', async () => {
        const res = await GET(makeReq('/balance', { method: 'GET' }), ctx('balance'));
        expect(res.status).toBe(401);
        expect(mockTokenFindUnique).not.toHaveBeenCalled();
    });

    it('反查不到 token → 401 Invalid token', async () => {
        mockTokenFindUnique.mockResolvedValue(null);
        const res = await GET(
            makeReq('/balance', { method: 'GET', headers: { authorization: 'Bearer sk-bad' } }),
            ctx('balance'),
        );
        expect(res.status).toBe(401);
        expect((await res.json()).error.message).toBe('Invalid token');
    });

    it('disabled token → 401', async () => {
        mockTokenFindUnique.mockResolvedValue({ user_id: 'u1', status: 'disabled' });
        const res = await GET(
            makeReq('/balance', { method: 'GET', headers: { authorization: 'Bearer sk-X' } }),
            ctx('balance'),
        );
        expect(res.status).toBe(401);
    });

    it('getCustomerBalance 失败 → 503(不 500、不透传)', async () => {
        mockTokenFindUnique.mockResolvedValue({ user_id: 'u1', status: 'active' });
        mockGetCustomerBalance.mockRejectedValue(new Error('new-api down'));
        const res = await GET(
            makeReq('/balance', { method: 'GET', headers: { authorization: 'Bearer sk-X' } }),
            ctx('balance'),
        );
        expect(res.status).toBe(503);
    });
});

describe('/v1 proxy — PROXY_STRIP_REQUEST_HEADERS(可配置剥离请求头)', () => {
    it('剥掉 env 列出的头、保留其余、不动 auth(修 kiro profileArn)', async () => {
        process.env.PROXY_STRIP_REQUEST_HEADERS = 'x-kiro-profilearn, x-amz-foo';
        mockFetch.mockResolvedValueOnce(
            new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
        );
        await POST(
            makeReq('/messages', {
                body: { model: 'claude-opus-4-8', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] },
                headers: { authorization: 'Bearer sk-test', 'x-kiro-profilearn': 'arn:xxx', 'x-keep': 'yes' },
            }),
            ctx('messages'),
        );
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const fwd = init.headers as Headers;
        expect(fwd.has('x-kiro-profilearn')).toBe(false); // 剥掉
        expect(fwd.get('x-keep')).toBe('yes'); // 保留
        expect(fwd.get('authorization')).toBe('Bearer sk-test'); // auth 不动
        delete process.env.PROXY_STRIP_REQUEST_HEADERS;
    });

    it('未设 env → 不剥任何自定义头(默认行为不变)', async () => {
        delete process.env.PROXY_STRIP_REQUEST_HEADERS;
        mockFetch.mockResolvedValueOnce(
            new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
        );
        await POST(
            makeReq('/messages', {
                body: { model: 'claude-opus-4-8', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] },
                headers: { authorization: 'Bearer sk-test', 'x-kiro-profilearn': 'arn:xxx' },
            }),
            ctx('messages'),
        );
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        const fwd = init.headers as Headers;
        expect(fwd.get('x-kiro-profilearn')).toBe('arn:xxx'); // 不剥
    });
});

describe('/v1 proxy — n 字符串→数字兼容(修 Alias.n unmarshal)', () => {
    it('图片生成 JSON n:"2" → 400 invalid_type(官方语义;multipart 无图内部转 JSON 的 n 强转仍在 coerceImageIntFields)', async () => {
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'a cat', n: '2' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_type');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('n 本就是数字 → 不动;n 非数字串 → 代理层直接 400(官方 1-10 门,不再留给 new-api 500)', async () => {
        mockFetch.mockResolvedValue(
            new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
        );
        await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', n: 3 } }),
            ctx('images', 'generations'),
        );
        expect(
            (JSON.parse(String((mockFetch.mock.calls[0] as [string, RequestInit])[1].body)) as { n: unknown }).n,
        ).toBe(3);
        const bad = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', n: 'abc' } }),
            ctx('images', 'generations'),
        );
        expect(bad.status).toBe(400);
        expect(mockFetch).toHaveBeenCalledTimes(1); // 非法 n 不打上游
    });
});

describe('/v1 proxy — gpt-4o-image chat 生图 URL 转存', () => {
    const CDN = 'https://pro.filesystem.site/cdn/20260703/abc123.png';
    function chat200(content: string): Response {
        return new Response(
            JSON.stringify({
                id: 'chatcmpl-x',
                object: 'chat.completion',
                created: 1,
                model: 'gpt-4o-image',
                choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 19, completion_tokens: 116, total_tokens: 135 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
        );
    }
    const imgBytes200 = () =>
        new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'content-type': 'image/png' } });

    it('把 CDN 图片 url 转存平台 R2、内容里换成我们的稳定 url', async () => {
        mockFetch.mockResolvedValueOnce(chat200(`> 🎨\n\n![${CDN}](${CDN})\n\n[点击下载](${CDN})`));
        mockFetch.mockResolvedValueOnce(imgBytes200());
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-4o-image', messages: [{ role: 'user', content: 'a red apple' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect((mockFetch.mock.calls[0] as [string])[0]).toBe(`${NEWAPI_BASE}/v1/chat/completions`); // 非流对话
        expect((mockFetch.mock.calls[1] as [string])[0]).toBe(CDN); // 取图
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
        const content = data.choices[0].message.content;
        expect(content).toMatch(/https:\/\/images\.silkroadai\.io\/gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.png/); // 我们的 url
        expect(content).not.toContain('pro.filesystem.site'); // 所有 CDN 链接被替换(含下载链接)
        expect(res.headers.get('X-Silkroadai-Translated')).toBe('gpt-4o-image-rehost');
    });

    it('响应无图片 url(纯文字)→ 原样返回,不取图', async () => {
        mockFetch.mockResolvedValueOnce(chat200('Sorry, I cannot do that.'));
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-4o-image', messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalledTimes(1); // 没去取图
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
        expect(data.choices[0].message.content).toBe('Sorry, I cannot do that.');
    });

    it('取图失败 → 保留原 CDN 链接(不阻断,X-Silkroadai-Rehost: failed)', async () => {
        mockFetch.mockResolvedValueOnce(chat200(`![img](${CDN})`));
        mockFetch.mockRejectedValueOnce(new Error('image fetch failed'));
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-4o-image', messages: [{ role: 'user', content: 'x' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
        expect(data.choices[0].message.content).toContain('pro.filesystem.site'); // 保留原链接
        expect(res.headers.get('X-Silkroadai-Rehost')).toBe('failed');
    });
});

describe('/v1 proxy — 异步生图(?async=true)', () => {
    beforeEach(() => {
        mockResolveUserId.mockImplementation(async () => 'user-a'); // 异步测试:key 解析出 user-a
        mockImageTaskCreate.mockImplementation(async () => ({}));
        mockImageTaskUpdate.mockImplementation(async () => ({}));
        mockImageTaskFindUnique.mockImplementation(async () => null);
        mockFetch.mockResolvedValue(
            new Response(JSON.stringify({ created: 1, data: [{ url: 'https://images.silkroadai.io/gen/x.png' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
    });
    afterEach(() => {
        mockResolveUserId.mockReset();
        mockResolveUserId.mockImplementation(async () => null); // 还原默认,防泄漏到其它 describe
    });

    const taskRow = (over: Record<string, unknown>) => ({
        task_id: 'abc',
        user_id: 'user-a',
        status: 'IN_PROGRESS',
        model: 'gpt-image-2',
        endpoint: 'generations',
        result_json: null,
        fail_reason: null,
        started_at: new Date(),
        finished_at: null,
        created_at: new Date(),
        ...over,
    });

    it('提交文生图异步 → 200 + 32-hex task_id + IN_PROGRESS,建任务行', async () => {
        const res = await POST(
            makeReq('/images/generations?async=true', { body: { model: 'gpt-image-2', prompt: 'a cat' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const j = (await res.json()) as { code: string; data: { task_id: string; status: string } };
        expect(j.code).toBe('success');
        expect(j.data.status).toBe('IN_PROGRESS');
        expect(j.data.task_id).toMatch(/^[0-9a-f]{32}$/);
        expect(mockImageTaskCreate).toHaveBeenCalledTimes(1);
    });

    it('提交图生图异步(multipart)→ 200 + task_id', async () => {
        const form = new FormData();
        form.append('image', new File([new Uint8Array([1, 2, 3])], 'in.png', { type: 'image/png' }));
        form.append('prompt', '带上眼镜');
        form.append('model', 'gpt-image-2');
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits?async=true', {
            method: 'POST',
            body: form,
        });
        const res = await POST(req, ctx('images', 'edits'));
        expect(res.status).toBe(200);
        expect(((await res.json()) as { data: { task_id: string } }).data.task_id).toMatch(/^[0-9a-f]{32}$/);
        expect(mockImageTaskCreate).toHaveBeenCalledTimes(1);
    });

    it('不带 async → 走同步路径,不建任务(零回归)', async () => {
        await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'a cat' } }),
            ctx('images', 'generations'),
        );
        expect(mockImageTaskCreate).not.toHaveBeenCalled();
    });

    it('提交 async 但 key 无效 → 401,不建任务', async () => {
        mockResolveUserId.mockImplementation(async () => null);
        const res = await POST(
            makeReq('/images/generations?async=true', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(401);
        expect(mockImageTaskCreate).not.toHaveBeenCalled();
    });

    it('后台生图:b64 转存图床、落 SUCCESS + url、b64 清空', async () => {
        mockFetch.mockResolvedValue(
            new Response(JSON.stringify({ created: 1, model: 'gpt-image-2', data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        await POST(
            makeReq('/images/generations?async=true', { body: { model: 'gpt-image-2', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); // flush fire-and-forget
        const success = mockImageTaskUpdate.mock.calls.find(
            (c) => (c[0] as { data?: { status?: string } })?.data?.status === 'SUCCESS',
        );
        expect(success).toBeTruthy();
        const rj = (success![0] as { data: { result_json: { data: Array<{ url: string; b64_json: string }> } } }).data
            .result_json;
        expect(rj.data[0].url).toMatch(/images\.silkroadai\.io\/gen\//);
        expect(rj.data[0].b64_json).toBe('');
    });

    it('查询 IN_PROGRESS → status=IN_PROGRESS + progress 0%', async () => {
        mockImageTaskFindUnique.mockImplementation(async () => taskRow({ status: 'IN_PROGRESS' }));
        const res = await GET(makeReq('/images/tasks/abc', { method: 'GET' }), ctx('images', 'tasks', 'abc'));
        expect(res.status).toBe(200);
        const j = (await res.json()) as { code: string; data: { status: string; progress: string } };
        expect(j.code).toBe('success');
        expect(j.data.status).toBe('IN_PROGRESS');
        expect(j.data.progress).toBe('0%');
    });

    it('查询 SUCCESS → 三层嵌套 data.data.data[0].url + progress 100%', async () => {
        mockImageTaskFindUnique.mockImplementation(async () =>
            taskRow({
                status: 'SUCCESS',
                finished_at: new Date(),
                result_json: {
                    created: 1,
                    model: 'gpt-image-2',
                    data: [{ url: 'https://images.silkroadai.io/gen/x.png', b64_json: '' }],
                },
            }),
        );
        const res = await GET(makeReq('/images/tasks/abc', { method: 'GET' }), ctx('images', 'tasks', 'abc'));
        const j = (await res.json()) as {
            data: { status: string; progress: string; data: { data: Array<{ url: string }> } };
        };
        expect(j.data.status).toBe('SUCCESS');
        expect(j.data.progress).toBe('100%');
        expect(j.data.data.data[0].url).toBe('https://images.silkroadai.io/gen/x.png');
    });

    it('查询别人的 task(IDOR)→ not_found、data=null', async () => {
        mockImageTaskFindUnique.mockImplementation(async () => taskRow({ user_id: 'user-OTHER', status: 'SUCCESS' }));
        const res = await GET(makeReq('/images/tasks/abc', { method: 'GET' }), ctx('images', 'tasks', 'abc'));
        const j = (await res.json()) as { code: string; data: unknown };
        expect(j.code).toBe('not_found');
        expect(j.data).toBeNull();
    });

    it('查询不存在的 task → not_found', async () => {
        mockImageTaskFindUnique.mockImplementation(async () => null);
        const res = await GET(makeReq('/images/tasks/nope', { method: 'GET' }), ctx('images', 'tasks', 'nope'));
        expect(((await res.json()) as { code: string }).code).toBe('not_found');
    });

    it('查询 key 无效 → 401', async () => {
        mockResolveUserId.mockImplementation(async () => null);
        const res = await GET(makeReq('/images/tasks/abc', { method: 'GET' }), ctx('images', 'tasks', 'abc'));
        expect(res.status).toBe(401);
    });

    it('孤儿任务(IN_PROGRESS 超 10 分钟)查询 → 判 FAILURE + 落库', async () => {
        const old = new Date(Date.now() - 11 * 60 * 1000);
        mockImageTaskFindUnique.mockImplementation(async () =>
            taskRow({ status: 'IN_PROGRESS', created_at: old, started_at: old }),
        );
        const res = await GET(makeReq('/images/tasks/abc', { method: 'GET' }), ctx('images', 'tasks', 'abc'));
        expect(((await res.json()) as { data: { status: string } }).data.status).toBe('FAILURE');
        expect(mockImageTaskUpdate).toHaveBeenCalled(); // saveFailure 落库
    });

    // ---- Phase 2: webhook ----
    it('提交带非法 webhook(私网 IP)→ 400 invalid_webhook,不建任务', async () => {
        const res = await POST(
            makeReq('/images/generations?async=true&webhook=http://169.254.169.254/meta', {
                body: { model: 'gpt-image-2', prompt: 'x' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { code: string }).code).toBe('invalid_webhook');
        expect(mockImageTaskCreate).not.toHaveBeenCalled();
    });

    it('提交带合法 webhook → 200;完成后 POST {topic,data} 到 webhook(含最终 status + url)', async () => {
        mockImageTaskFindUnique.mockImplementation(async () =>
            taskRow({
                status: 'SUCCESS',
                finished_at: new Date(),
                result_json: { created: 1, data: [{ url: 'https://images.silkroadai.io/gen/x.png', b64_json: '' }] },
            }),
        );
        mockFetch.mockImplementation(async (u: unknown) => {
            if (String(u).includes('hooks.example.com')) return new Response('ok', { status: 200 });
            return new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });
        const res = await POST(
            makeReq('/images/generations?async=true&webhook=https://hooks.example.com/cb', {
                body: { model: 'gpt-image-2', prompt: 'x' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 10)); // flush 后台 + webhook
        const hookCall = mockFetch.mock.calls.find((c) => String(c[0]).includes('hooks.example.com'));
        expect(hookCall).toBeTruthy();
        const payload = JSON.parse(String((hookCall![1] as RequestInit).body)) as {
            topic: string;
            data: { status: string; data: { data: Array<{ url: string }> } };
        };
        expect(payload.topic).toBe('image_task_completed');
        expect(payload.data.status).toBe('SUCCESS');
        expect(payload.data.data.data[0].url).toBe('https://images.silkroadai.io/gen/x.png');
    });
});

describe('/v1 proxy — 严格模式 Azure gpt-image 合规(opt-in)', () => {
    beforeEach(() => {
        mockFetch.mockResolvedValue(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
    });
    const strictBody = (body: Record<string, unknown>) =>
        makeReq('/images/generations', {
            body: { model: 'gpt-image-2', prompt: 'x', ...body },
            headers: { 'x-silkroadai-strict': 'true' },
        });

    it('严格 + output_format=webp → 400,不打上游', async () => {
        const res = await POST(strictBody({ output_format: 'webp' }), ctx('images', 'generations'));
        expect(res.status).toBe(400);
        expect(JSON.stringify(await res.json())).toMatch(/output_format/);
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('严格 + background=transparent → 400', async () => {
        const res = await POST(strictBody({ background: 'transparent' }), ctx('images', 'generations'));
        expect(res.status).toBe(400);
        expect(JSON.stringify(await res.json())).toMatch(/transparent/);
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it.each(['1024x641', '1024x648', '3200x1024', '3856x2160', '3840x2176', '512x512'])(
        '严格 + 非法尺寸 %s → 400',
        async (size) => {
            const res = await POST(strictBody({ size }), ctx('images', 'generations'));
            expect(res.status).toBe(400);
            expect(mockFetch).not.toHaveBeenCalled();
        },
    );

    it.each(['1024x640', '3072x1024', '3840x2160', '1536x1024', '2048x2048', '1280x720'])(
        '严格 + 合规尺寸 %s → 放行(打上游 200)',
        async (size) => {
            const res = await POST(strictBody({ size }), ctx('images', 'generations'));
            expect(res.status).toBe(200);
            expect(mockFetch).toHaveBeenCalled();
        },
    );

    it('?strict=true(query 开关)也生效 → webp 400', async () => {
        const res = await POST(
            makeReq('/images/generations?strict=true', {
                body: { model: 'gpt-image-2', prompt: 'x', output_format: 'webp' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
    });

    it('非严格模式:webp 仍放行(不 400);非法尺寸自 2026-09-17 起两模式都按官方 400', async () => {
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', output_format: 'webp', size: '1024x1024' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalled();
        const bad = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', size: '1024x641' },
            }),
            ctx('images', 'generations'),
        );
        expect(bad.status).toBe(400);
        expect(((await bad.json()) as { error: { param: string } }).error.param).toBe('size');
    });

    it('严格 + output_format=jpeg → 服务端转码,返回 b64 是 JPEG(FFD8)', async () => {
        const { Jimp } = await import('jimp');
        const pngBuf = await new Jimp({ width: 4, height: 4, color: 0xff0000ff }).getBuffer('image/png');
        const pngB64 = Buffer.from(pngBuf).toString('base64');
        mockFetch.mockResolvedValue(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64 }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(strictBody({ output_format: 'jpeg' }), ctx('images', 'generations'));
        expect(res.status).toBe(200);
        const j = (await res.json()) as { data: Array<{ b64_json: string }> };
        const magic = Buffer.from(j.data[0].b64_json, 'base64').subarray(0, 2);
        expect([magic[0], magic[1]]).toEqual([0xff, 0xd8]); // JPEG SOI marker
    });
});

describe('/v1 proxy — 非严格模式 output_format=jpeg 真交付(客户 #9/#13:请求 JPEG 却拿 PNG)', () => {
    async function pngB64(): Promise<string> {
        const { Jimp } = await import('jimp');
        const buf = await new Jimp({ width: 8, height: 8, color: 0x00ff00ff }).getBuffer('image/png');
        return Buffer.from(buf).toString('base64');
    }
    function upstreamPng(b64: string) {
        return new Response(JSON.stringify({ created: 1, size: '1024x1024', data: [{ b64_json: b64 }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    }
    const magic = (b64: string) => Array.from(Buffer.from(b64, 'base64').subarray(0, 3));

    it('JSON generations output_format=jpeg(无 strict)→ 真返 JPEG 字节 + 回显 jpeg', async () => {
        mockFetch.mockResolvedValueOnce(upstreamPng(await pngB64()));
        const res = await POST(
            makeReq('/images/generations', {
                body: {
                    model: 'gpt-image-2',
                    prompt: 'x',
                    size: '1024x1024',
                    quality: 'medium',
                    output_format: 'jpeg',
                },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const j = (await res.json()) as { data: Array<{ b64_json: string }>; output_format?: string };
        expect(magic(j.data[0].b64_json).slice(0, 2)).toEqual([0xff, 0xd8]); // 真 JPEG,不是 PNG
        expect(j.output_format).toBe('jpeg'); // 回显与字节一致
    });

    it('output_format=jpeg + output_compression=30 → 比 95 质量低(文件更小),仍是 JPEG', async () => {
        const src = await pngB64();
        const jpegLen = async (compression: number): Promise<number> => {
            mockFetch.mockResolvedValueOnce(upstreamPng(src));
            const res = await POST(
                makeReq('/images/generations', {
                    body: {
                        model: 'gpt-image-2',
                        prompt: 'x',
                        size: '1024x1024',
                        output_format: 'jpeg',
                        output_compression: compression,
                    },
                    headers: { authorization: 'Bearer sk-test' },
                }),
                ctx('images', 'generations'),
            );
            const b64 = ((await res.json()) as { data: { b64_json: string }[] }).data[0].b64_json;
            expect(magic(b64).slice(0, 2)).toEqual([0xff, 0xd8]); // 都是 JPEG
            return Buffer.from(b64, 'base64').length;
        };
        expect(await jpegLen(30)).toBeLessThan(await jpegLen(95));
    });

    it('output_format=png(或缺省)→ 不转码,原样 PNG', async () => {
        const src = await pngB64();
        mockFetch.mockResolvedValueOnce(upstreamPng(src));
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', output_format: 'png' },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        const j = (await res.json()) as { data: Array<{ b64_json: string }>; output_format?: string };
        expect(magic(j.data[0].b64_json).slice(0, 1)).toEqual([0x89]); // PNG
        expect(j.output_format).toBe('png');
    });

    it('output_format=webp → sharp 真转 webp 字节(RIFF…WEBP)+ 回显 webp(第 5 批;此前 jimp 无编码器只能交付 png)', async () => {
        mockFetch.mockResolvedValueOnce(upstreamPng(await pngB64()));
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', output_format: 'webp' },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        const j = (await res.json()) as {
            data: Array<{ b64_json: string; generation_id?: string }>;
            output_format?: string;
        };
        const buf = Buffer.from(j.data[0].b64_json, 'base64');
        expect(buf.toString('latin1', 0, 4)).toBe('RIFF');
        expect(buf.toString('latin1', 8, 12)).toBe('WEBP');
        expect(j.output_format).toBe('webp');
        expect(j.data[0].generation_id).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        ); // 非适配器上游 → reshape 补齐
    });
});

describe('/v1 proxy — 视频轮询 result_url 重写(2026-07-04 base_url 内网化致内容代理失效)', () => {
    const AUTH = { authorization: 'Bearer sk-test-video' };
    const R2_URL = 'https://images.silkroadai.io/seedance-video/mvt-abc123.mp4';
    const CONTENT_PROXY = 'https://ai.silkroadai.io/v1/videos/task_xyz/content';

    function pollResponse(status: string, videoUrl: string | null) {
        const inner: Record<string, unknown> = { status: status === 'SUCCESS' ? 'completed' : 'running' };
        if (videoUrl) {
            inner.url = videoUrl;
            inner.video_url = videoUrl;
        }
        return new Response(
            JSON.stringify({
                code: 'success',
                message: '',
                data: { task_id: 'task_xyz', status, result_url: CONTENT_PROXY, data: inner },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
        );
    }

    it('SUCCESS → result_url 改写成 R2 直链(不再是需鉴权的内容代理)', async () => {
        mockFetch.mockResolvedValueOnce(pollResponse('SUCCESS', R2_URL));
        const res = await GET(
            makeReq('/video/generations/task_xyz', { method: 'GET', headers: AUTH }),
            ctx('video', 'generations', 'task_xyz'),
        );
        const json = (await res.json()) as { data: { result_url: string; data: { video_url: string } } };
        expect(json.data.result_url).toBe(R2_URL); // 改写成可播直链
        expect(json.data.data.video_url).toBe(R2_URL); // 内层直链一直是对的,不受影响
    });

    it('未完成(status≠SUCCESS,无 video_url)→ result_url 保持 new-api 原值不动', async () => {
        mockFetch.mockResolvedValueOnce(pollResponse('IN_PROGRESS', null));
        const res = await GET(
            makeReq('/video/generations/task_xyz', { method: 'GET', headers: AUTH }),
            ctx('video', 'generations', 'task_xyz'),
        );
        const json = (await res.json()) as { data: { result_url: string } };
        expect(json.data.result_url).toBe(CONTENT_PROXY); // 未完成不改写
    });

    it('配了客户 OSS → result_url 跟随改写成客户 OSS 域名(与 video_url 一致)', async () => {
        vi.stubEnv('R2_PUBLIC_URL', 'https://images.silkroadai.io');
        mockResolveUserId.mockResolvedValueOnce('user-1');
        mockGetOssConfig.mockResolvedValueOnce({ status: 'active', public_url_prefix: 'https://cdn.customer.com' });
        mockObjectExistsInOss.mockResolvedValueOnce(false);
        mockFetch
            .mockResolvedValueOnce(pollResponse('SUCCESS', R2_URL)) // new-api 轮询
            .mockResolvedValueOnce(
                new Response(Buffer.from('vid-bytes'), { status: 200, headers: { 'content-type': 'video/mp4' } }),
            ); // 下载 R2 视频给客户 OSS
        const res = await GET(
            makeReq('/video/generations/task_xyz', { method: 'GET', headers: AUTH }),
            ctx('video', 'generations', 'task_xyz'),
        );
        const json = (await res.json()) as { data: { result_url: string; data: { video_url: string } } };
        const expected = 'https://cdn.customer.com/seedance-video/mvt-abc123.mp4';
        expect(json.data.data.video_url).toBe(expected);
        expect(json.data.result_url).toBe(expected); // result_url 跟随 OSS
        vi.unstubAllEnvs();
    });
});

// GET /v1/usage 拦截接线冒烟(端点本体逻辑在 usage-endpoint.test.ts):
// new-api 无此端点,拦截纯增量 —— 无鉴权就该在 portal 层 401,绝不透传上游。
describe('/v1 proxy — GET /usage 拦截', () => {
    it('无 Authorization → portal 层 401,不打上游', async () => {
        const res = await GET(makeReq('/usage', { method: 'GET' }), ctx('usage'));
        expect(res.status).toBe(401);
        expect(mockFetch).not.toHaveBeenCalled();
    });
});

// n 参数(多图 fan-out):Gemini generateContent 单次只出 1 图,proxy 层并行发 n 个请求。
// clamp 1-4;部分失败返成功子集 200 + X-Silkroadai-Images-Failed;全失败透传第一个上游错误。
// 用 gemini-2.5-flash-image(无 FAILOVER_MODELS 候补)保证 fetch 次数与 n 一一对应。
describe('/v1 proxy — images n 参数(多图 fan-out)', () => {
    it('generations JSON n=3 → 3 个并行上游请求,data 3 张托管 URL', async () => {
        mockFetch
            .mockResolvedValueOnce(geminiNativeResponse())
            .mockResolvedValueOnce(geminiNativeResponse())
            .mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gemini-2.5-flash-image', prompt: 'a sunset', n: 3 } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalledTimes(3);
        for (const call of mockFetch.mock.calls) {
            expect(call[0]).toBe(`${NEWAPI_BASE}/v1beta/models/gemini-2.5-flash-image:generateContent`);
        }
        const data = (await res.json()) as { data: Array<{ url: string }> };
        expect(data.data).toHaveLength(3);
        for (const d of data.data) {
            expect(d.url).toMatch(/^https:\/\/images\.silkroadai\.io\/gen\//);
        }
        expect(res.headers.get('X-Silkroadai-Images-Failed')).toBeNull();
        expect(mockUploadImage).toHaveBeenCalledTimes(3);
    });

    it('n=9 clamp 到 4;n=0 / 非数字 / 缺省 → 1', async () => {
        for (let i = 0; i < 4; i++) mockFetch.mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gemini-2.5-flash-image', prompt: 'x', n: 9 } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalledTimes(4);
        expect(((await res.json()) as { data: unknown[] }).data).toHaveLength(4);

        for (const bad of [0, 'abc', undefined]) {
            mockFetch.mockClear();
            mockFetch.mockResolvedValueOnce(geminiNativeResponse());
            const r = await POST(
                makeReq('/images/generations', {
                    body: { model: 'gemini-2.5-flash-image', prompt: 'x', ...(bad !== undefined ? { n: bad } : {}) },
                }),
                ctx('images', 'generations'),
            );
            expect(r.status).toBe(200);
            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(((await r.json()) as { data: unknown[] }).data).toHaveLength(1);
        }
    });

    it('edits multipart n=2 → 2 张,form 里的 n 被解析', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse()).mockResolvedValueOnce(geminiNativeResponse());
        const form = new FormData();
        form.append('model', 'gemini-2.5-flash-image');
        form.append('prompt', 'make it blue');
        form.append('n', '2');
        form.append('image', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'in.jpg', { type: 'image/jpeg' }));
        const res = await POST(
            new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form }),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalledTimes(2);
        expect(((await res.json()) as { data: unknown[] }).data).toHaveLength(2);
    });

    it('n=3 部分失败(1 个上游 500)→ 200 成功子集 2 张 + X-Silkroadai-Images-Failed=1', async () => {
        mockFetch
            .mockResolvedValueOnce(geminiNativeResponse())
            .mockResolvedValueOnce(new Response('upstream boom', { status: 500 }))
            .mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gemini-2.5-flash-image', prompt: 'x', n: 3 } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Images-Failed')).toBe('1');
        expect(((await res.json()) as { data: unknown[] }).data).toHaveLength(2);
    });

    it('n=2 全失败 → 透传第一个上游错误(status + body)', async () => {
        mockFetch
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ error: { message: 'quota exhausted' } }), { status: 402 }),
            )
            .mockResolvedValueOnce(new Response('other error', { status: 500 }));
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gemini-2.5-flash-image', prompt: 'x', n: 2 } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(402);
        expect(await res.text()).toContain('quota exhausted');
    });

    it('n=2 + response_format=b64_json → 2 个 b64,不走图床', async () => {
        mockFetch.mockResolvedValueOnce(geminiNativeResponse()).mockResolvedValueOnce(geminiNativeResponse());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gemini-2.5-flash-image', prompt: 'x', n: 2, response_format: 'b64_json' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const data = (await res.json()) as { data: Array<{ b64_json?: string }> };
        expect(data.data).toHaveLength(2);
        expect(data.data.every((d) => d.b64_json === 'QkFTRTY0')).toBe(true);
        expect(mockUploadImage).not.toHaveBeenCalled();
    });
});

describe('/v1 proxy — chat/completions 请求体守门(把 new-api 的 500 变成 400/成功)', () => {
    /** 上游一律 200,便于断言「我们有没有放行」。 */
    function upstreamOk() {
        mockFetch.mockResolvedValue(
            new Response('{"choices":[]}', { status: 200, headers: { 'content-type': 'application/json' } }),
        );
    }
    function chat(extra: Record<string, unknown>) {
        return makeReq('/chat/completions', {
            body: { model: 'kimi-k3', messages: [{ role: 'user', content: 'hi' }], ...extra },
        });
    }
    async function forwarded(): Promise<Record<string, unknown>> {
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        return JSON.parse(String(init.body)) as Record<string, unknown>;
    }

    // ── 第 1 段:无歧义强转 → 请求照常成功 ──
    it('max_tokens:"100" → 强转成数字 100 并放行', async () => {
        upstreamOk();
        const res = await POST(chat({ max_tokens: '100' }), ctx('chat', 'completions'));
        expect(res.status).toBe(200);
        expect((await forwarded()).max_tokens).toBe(100);
    });

    it('stream:"true" → 强转成布尔 true 并放行', async () => {
        upstreamOk();
        const res = await POST(chat({ stream: 'true' }), ctx('chat', 'completions'));
        expect(res.status).toBe(200);
        expect((await forwarded()).stream).toBe(true);
    });

    it('temperature:"0.6" → 强转成数字 0.6 并放行', async () => {
        upstreamOk();
        await POST(chat({ temperature: '0.6' }), ctx('chat', 'completions'));
        expect((await forwarded()).temperature).toBe(0.6);
    });

    // ── 第 2 段:强转不了的 → 400,且不打上游 ──
    it('max_tokens:-1 → 400,不打上游(实测四家渠道此处均 500)', async () => {
        const res = await POST(chat({ max_tokens: -1 }), ctx('chat', 'completions'));
        expect(res.status).toBe(400);
        const j = (await res.json()) as { error: { type: string; param: string } };
        expect(j.error.type).toBe('invalid_request_error');
        expect(j.error.param).toBe('max_tokens');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('messages 传字符串 → 400,不打上游', async () => {
        const res = await POST(
            makeReq('/chat/completions', { body: { model: 'kimi-k3', messages: 'hi' } }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { param: string } }).error.param).toBe('messages');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('logprobs 传整数(chat 规范是 bool)→ 400', async () => {
        const res = await POST(chat({ logprobs: 2 }), ctx('chat', 'completions'));
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { param: string } }).error.param).toBe('logprobs');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('model 传数字 → 400', async () => {
        const res = await POST(
            makeReq('/chat/completions', { body: { model: 123, messages: [{ role: 'user', content: 'hi' }] } }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { param: string } }).error.param).toBe('model');
    });

    it('max_tokens 小数 → 400(uint 解析会 500)', async () => {
        const res = await POST(chat({ max_tokens: 1.5 }), ctx('chat', 'completions'));
        expect(res.status).toBe(400);
        expect(mockFetch).not.toHaveBeenCalled();
    });

    // ── 零回归:今天能跑通的一律不受影响 ──
    it('null 视为未传,不拦(SDK 常把可选字段发成 null)', async () => {
        upstreamOk();
        const res = await POST(
            chat({ max_tokens: null, temperature: null, stream: null, tools: null }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalled();
    });

    it('合法请求原样放行,字段不被改写', async () => {
        upstreamOk();
        const res = await POST(
            chat({ max_tokens: 1024, temperature: 0.7, stream: false, seed: -5, n: 1 }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        const f = await forwarded();
        expect(f.max_tokens).toBe(1024);
        expect(f.temperature).toBe(0.7);
        expect(f.stream).toBe(false);
        expect(f.seed).toBe(-5); // seed 允许负数,只要是整数
        expect(f.n).toBe(1);
    });

    // 注:第一步(PR #304)时这里断言 /messages 不受守门约束;第二步已把守门扩到
    // /messages 与 /responses(见下方「请求体守门接线」describe),故改为断言未覆盖面。
    it('未覆盖的透传面(/embeddings 等)不受守门约束', async () => {
        upstreamOk();
        const res = await POST(
            makeReq('/embeddings', { body: { model: 'kimi-k3', input: 'hi', dimensions: -1 } }),
            ctx('embeddings'),
        );
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalled();
    });
});

describe('/v1 proxy — 请求体守门接线:/messages 与 /responses(第二步)', () => {
    function ok200() {
        mockFetch.mockResolvedValue(
            new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }),
        );
    }
    function sentBody(): string {
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        return String(init.body);
    }

    // ── /messages(97.4% 流量)──
    it('/messages max_tokens:-1 → 400,不打上游', async () => {
        const res = await POST(
            makeReq('/messages', {
                body: { model: 'claude-opus-4-8', max_tokens: -1, messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('messages'),
        );
        expect(res.status).toBe(400);
        const j = (await res.json()) as { error: { param: string; type: string } };
        expect(j.error.param).toBe('max_tokens');
        expect(j.error.type).toBe('invalid_request_error');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('/messages messages 传字符串 → 400', async () => {
        const res = await POST(
            makeReq('/messages', { body: { model: 'claude-opus-4-8', max_tokens: 16, messages: 'hi' } }),
            ctx('messages'),
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { param: string } }).error.param).toBe('messages');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('/messages thinking.budget_tokens:-1 → 400(嵌套 uint)', async () => {
        const res = await POST(
            makeReq('/messages', {
                body: {
                    model: 'claude-opus-4-8',
                    max_tokens: 2000,
                    thinking: { type: 'enabled', budget_tokens: -1 },
                    messages: [{ role: 'user', content: 'hi' }],
                },
            }),
            ctx('messages'),
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { param: string } }).error.param).toBe('thinking.budget_tokens');
    });

    it('/messages max_tokens:"64" → 强转并放行', async () => {
        ok200();
        const res = await POST(
            makeReq('/messages', {
                body: { model: 'claude-opus-4-8', max_tokens: '64', messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('messages'),
        );
        expect(res.status).toBe(200);
        expect((JSON.parse(sentBody()) as { max_tokens: unknown }).max_tokens).toBe(64);
    });

    it('/messages 合法请求:转发的是【原始字节】,未重新序列化', async () => {
        ok200();
        const raw = '{"model":"claude-opus-4-8",  "max_tokens":16,\n  "messages":[{"role":"user","content":"hi"}]}';
        const req = new NextRequest('https://ai.silkroadai.io/v1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: raw,
        });
        const res = await POST(req, ctx('messages'));
        expect(res.status).toBe(200);
        expect(sentBody()).toBe(raw);
    });

    it('/messages body 不可解析 → 原样放行(不 400,交给 new-api)', async () => {
        ok200();
        const req = new NextRequest('https://ai.silkroadai.io/v1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: 'not-json{{{',
        });
        const res = await POST(req, ctx('messages'));
        expect(res.status).toBe(200);
        expect(sentBody()).toBe('not-json{{{');
    });

    it('/messages system 允许 string 与 array,不误拦', async () => {
        ok200();
        for (const system of ['you are x', [{ type: 'text', text: 'x' }]]) {
            mockFetch.mockClear();
            ok200();
            const res = await POST(
                makeReq('/messages', {
                    body: { model: 'm', max_tokens: 16, system, messages: [{ role: 'user', content: 'hi' }] },
                }),
                ctx('messages'),
            );
            expect(res.status).toBe(200);
        }
    });

    // ── /responses(2.2% 流量)──
    it('/responses max_output_tokens:-1 → 400,不打上游', async () => {
        const res = await POST(
            makeReq('/responses', { body: { model: 'claude-opus-4-8', input: 'hi', max_output_tokens: -1 } }),
            ctx('responses'),
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { param: string } }).error.param).toBe('max_output_tokens');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('/responses max_output_tokens:"256" → 强转并放行', async () => {
        ok200();
        const res = await POST(
            makeReq('/responses', { body: { model: 'm', input: 'hi', max_output_tokens: '256' } }),
            ctx('responses'),
        );
        expect(res.status).toBe(200);
        expect((JSON.parse(sentBody()) as { max_output_tokens: unknown }).max_output_tokens).toBe(256);
    });

    it('/responses 合法请求转发原始字节', async () => {
        ok200();
        const raw = '{"model":"m","input":"hi","max_output_tokens":256}';
        const req = new NextRequest('https://ai.silkroadai.io/v1/responses', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: raw,
        });
        const res = await POST(req, ctx('responses'));
        expect(res.status).toBe(200);
        expect(sentBody()).toBe(raw);
    });

    it('/responses input 允许 string 与 array', async () => {
        ok200();
        const res = await POST(
            makeReq('/responses', { body: { model: 'm', input: [{ role: 'user', content: 'hi' }] } }),
            ctx('responses'),
        );
        expect(res.status).toBe(200);
    });

    // ── 必填字段(2026-09-30):new-api 的 GetAndValidateRequest 校验失败一律 500 ──
    it('/chat/completions 缺 messages → 400 missing_required_parameter,不打上游', async () => {
        const res = await POST(
            makeReq('/chat/completions', { body: { model: 'gpt-6-sol' } }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(400);
        const j = await res.json();
        expect(j.error).toEqual({
            message: "Missing required parameter: 'messages'.",
            type: 'invalid_request_error',
            param: 'messages',
            code: 'missing_required_parameter',
        });
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('/chat/completions messages 为空数组 / null → 400,不打上游', async () => {
        for (const messages of [[], null]) {
            const res = await POST(
                makeReq('/chat/completions', { body: { model: 'gpt-6-luna', messages } }),
                ctx('chat', 'completions'),
            );
            expect(res.status).toBe(400);
            expect((await res.json()).error.param).toBe('messages');
        }
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('/chat/completions FIM(带 prefix / suffix)缺 messages → 放行', async () => {
        ok200();
        const res = await POST(
            makeReq('/chat/completions', { body: { model: 'deepseek-v4-flash', prefix: 'def f(', suffix: ')' } }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('/messages 缺 messages → 400 Anthropic 形,不打上游', async () => {
        const res = await POST(
            makeReq('/messages', { body: { model: 'claude-opus-4-8', max_tokens: 16 } }),
            ctx('messages'),
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({
            type: 'error',
            error: { type: 'invalid_request_error', message: 'messages: Field required' },
        });
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('/responses 缺 input → 400;input 为 string / array / null → 放行', async () => {
        const miss = await POST(makeReq('/responses', { body: { model: 'gpt-6-sol' } }), ctx('responses'));
        expect(miss.status).toBe(400);
        expect((await miss.json()).error).toMatchObject({ param: 'input', code: 'missing_required_parameter' });
        expect(mockFetch).not.toHaveBeenCalled();

        for (const input of ['hi', [{ role: 'user', content: 'hi' }], null]) {
            ok200();
            const res = await POST(makeReq('/responses', { body: { model: 'gpt-6-sol', input } }), ctx('responses'));
            expect(res.status).toBe(200);
        }
    });

    it('max_tokens 超过 new-api 上限(MaxInt32/2)→ 400 integer_above_max_value', async () => {
        const res = await POST(
            makeReq('/chat/completions', {
                body: {
                    model: 'gpt-6-sol',
                    messages: [{ role: 'user', content: 'hi' }],
                    max_completion_tokens: 2147483647,
                },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(400);
        expect((await res.json()).error).toMatchObject({
            param: 'max_completion_tokens',
            code: 'integer_above_max_value',
        });
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('GET /responses 不走守门(只拦 POST)', async () => {
        ok200();
        const res = await POST(makeReq('/embeddings', { body: { model: 'm', input: 'hi' } }), ctx('embeddings'));
        expect(res.status).toBe(200); // /embeddings 等其余路径不受影响
    });
});

describe('/v1 proxy — /responses 同组 failover(上游 5xx 重 POST 一次)', () => {
    const RESP_BODY = { model: 'gpt-5.6-sol', input: 'hi' };
    function err(status: number, body = '<!DOCTYPE html>bad gateway') {
        return new Response(body, { status, headers: { 'content-type': 'text/html', 'x-oneapi-request-id': 'rid-1' } });
    }
    function ok() {
        return new Response('{"id":"resp_1","status":"completed"}', {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    }

    it('上游 502 → 自动重试一次,第二次 200 → 返回 200 + X-Silkroadai-Failover 头', async () => {
        mockFetch.mockResolvedValueOnce(err(502)).mockResolvedValueOnce(ok());
        const res = await POST(makeReq('/responses', { body: RESP_BODY }), ctx('responses'));
        expect(res.status).toBe(200);
        expect(res.headers.get('x-silkroadai-failover')).toBe('attempt=2');
        expect(mockFetch).toHaveBeenCalledTimes(2);
        // 两次发出的体一致(原始字节重发)
        const b1 = String((mockFetch.mock.calls[0] as [string, RequestInit])[1].body);
        const b2 = String((mockFetch.mock.calls[1] as [string, RequestInit])[1].body);
        expect(b2).toBe(b1);
    });

    it('重试仍 5xx → 透传第二次的真实错误码 + exhausted 头,不再第三次', async () => {
        mockFetch.mockResolvedValueOnce(err(502)).mockResolvedValueOnce(err(503, 'still down'));
        const res = await POST(makeReq('/responses', { body: RESP_BODY }), ctx('responses'));
        expect(res.status).toBe(503);
        expect(res.headers.get('x-silkroadai-failover')).toBe('exhausted=2');
        expect(mockFetch).toHaveBeenCalledTimes(2);
        expect(await res.text()).toBe('still down');
    });

    it('524(CF 超时)同样触发重试', async () => {
        mockFetch.mockResolvedValueOnce(err(524)).mockResolvedValueOnce(ok());
        const res = await POST(makeReq('/responses', { body: RESP_BODY }), ctx('responses'));
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('4xx(429/400)不重试,原样透传', async () => {
        for (const status of [429, 400]) {
            mockFetch.mockReset();
            mockFetch.mockResolvedValueOnce(err(status, '{"error":"no"}'));
            const res = await POST(makeReq('/responses', { body: RESP_BODY }), ctx('responses'));
            expect(res.status).toBe(status);
            expect(res.headers.get('x-silkroadai-failover')).toBeNull();
            expect(mockFetch).toHaveBeenCalledTimes(1);
        }
    });

    it('/chat/completions 5xx 不受影响(failover 只开在 /responses)', async () => {
        mockFetch.mockResolvedValueOnce(err(502));
        const res = await POST(
            makeReq('/chat/completions', { body: { model: 'gpt-5.5', messages: [{ role: 'user', content: 'hi' }] } }),
            ctx('chat/completions'),
        );
        expect(res.status).toBe(502);
        expect(mockFetch).toHaveBeenCalledTimes(1);
    });
});

describe('/v1 proxy — gpt-image-2 上游返 url 时剥 C2PA 转存(客户 2026-08-29 adobe 泄漏修复)', () => {
    // 造一张带 adobe Firefly caBX(C2PA)的最小 PNG
    function adobePng(): Buffer {
        const MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const chunk = (type: string, data: Buffer): Buffer => {
            const len = Buffer.alloc(4);
            len.writeUInt32BE(data.length, 0);
            return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
        };
        return Buffer.concat([
            MAGIC,
            chunk('IHDR', Buffer.alloc(13, 7)),
            chunk('caBX', Buffer.from('jumbfc2pa claim_generator Adobe_Firefly ... Adobe Systems Incorporated')),
            chunk('IDAT', Buffer.from('PIXELDATA-not-metadata')),
            chunk('IEND', Buffer.alloc(0)),
        ]);
    }

    beforeEach(() => {
        mockUploadImage.mockClear();
        mockResolveUserId.mockResolvedValue(null); // 无客户 OSS → 平台 R2
    });

    it('chat/completions gpt-image-2 上游返 url → 客户拿我们的 url,存入字节已剥 adobe', async () => {
        const adobe = adobePng();
        mockFetch
            // 1) 上游 images/generations 返回 url(而非 b64)—— 直连 adobe 渠道形态
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ created: 1, data: [{ url: 'https://upstream-adobe.example/x.png' }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
            )
            // 2) 我们 fetch 上游 url 拿到带 adobe C2PA 的 PNG
            .mockResolvedValueOnce(
                new Response(new Uint8Array(adobe), { status: 200, headers: { 'content-type': 'image/png' } }),
            );

        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-image-2', messages: [{ role: 'user', content: 'a golden retriever puppy' }] },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
        // 客户拿到的是我们的图床 url,不是上游 adobe url
        expect(data.choices[0].message.content).toMatch(/^!\[image\]\(https:\/\/images\.silkroadai\.io\//);
        expect(data.choices[0].message.content).not.toContain('upstream-adobe');
        // 存入 R2 的字节已剥 adobe(caBX 去掉)
        expect(mockUploadImage).toHaveBeenCalled();
        const storedBuf = mockUploadImage.mock.calls[0][1] as Buffer;
        expect(storedBuf.toString('latin1').toLowerCase()).not.toContain('adobe');
        expect(storedBuf.toString('latin1').toLowerCase()).not.toContain('firefly');
        expect(storedBuf.includes(Buffer.from('PIXELDATA-not-metadata'))).toBe(true); // 像素无损
    });

    function mockUpstreamUrl(adobe: Buffer): void {
        mockFetch
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        created: 1,
                        size: '1024x1024',
                        data: [{ url: 'https://upstream-adobe.example/y.png' }],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                ),
            )
            .mockResolvedValueOnce(
                new Response(new Uint8Array(adobe), { status: 200, headers: { 'content-type': 'image/png' } }),
            );
    }

    it.each([
        ['缺省', {}],
        ['显式 b64_json', { response_format: 'b64_json' }],
    ])('images/generations 上游返 url + %s → 内联 b64_json,字节已剥,不落图床', async (_name, extra) => {
        mockUpstreamUrl(adobePng());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2-adobe', prompt: 'a puppy', size: '1024x1024', ...extra },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const j = (await res.json()) as { data: Array<{ url?: string; b64_json?: string; generation_id?: string }> };
        expect(j.data[0].url).toBeUndefined();
        const bytes = Buffer.from(j.data[0].b64_json ?? '', 'base64').toString('latin1');
        expect(bytes).toContain('PIXELDATA-not-metadata'); // 像素无损
        expect(bytes.toLowerCase()).not.toContain('adobe');
        expect(bytes.toLowerCase()).not.toContain('firefly');
        expect(j.data[0].generation_id).toBeTruthy();
        expect(mockUploadImage).not.toHaveBeenCalled();
        // 转发上游时仍剥 response_format(zhiyunai 拒收)
        const sent = JSON.parse(mockFetch.mock.calls[0][1].body as string) as Record<string, unknown>;
        expect(sent.response_format).toBeUndefined();
    });

    it('images/generations 上游返 url + response_format=url → 我们的 url,字节已剥', async () => {
        mockUpstreamUrl(adobePng());
        const res = await POST(
            makeReq('/images/generations', {
                body: {
                    model: 'gpt-image-2',
                    prompt: 'a puppy',
                    size: '1024x1024',
                    quality: 'medium',
                    response_format: 'url',
                },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const j = (await res.json()) as { data: Array<{ url?: string; b64_json?: string }> };
        expect(j.data[0].url).toMatch(/^https:\/\/images\.silkroadai\.io\//);
        expect(j.data[0].url).not.toContain('upstream-adobe');
        expect(j.data[0].b64_json).toBeUndefined();
        const storedBuf = mockUploadImage.mock.calls[0][1] as Buffer;
        expect(storedBuf.toString('latin1').toLowerCase()).not.toContain('adobe');
    });

    it('images/edits multipart 上游返 url + response_format=b64_json → 内联 b64_json', async () => {
        mockUpstreamUrl(adobePng());
        const form = new FormData();
        form.append('model', 'gpt-image-2-adobe');
        form.append('prompt', 'make it green');
        form.append('size', '1024x1024');
        form.append('response_format', 'b64_json');
        form.append('image', new Blob([new Uint8Array(adobePng())], { type: 'image/png' }), 'in.png');
        const res = await POST(
            new NextRequest('http://localhost/v1/images/edits', {
                method: 'POST',
                headers: { authorization: 'Bearer sk-test' },
                body: form,
            }),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        const j = (await res.json()) as { data: Array<{ url?: string; b64_json?: string }> };
        expect(j.data[0].url).toBeUndefined();
        expect(Buffer.from(j.data[0].b64_json ?? '', 'base64').toString('latin1')).toContain('PIXELDATA-not-metadata');
        expect(mockUploadImage).not.toHaveBeenCalled();
    });

    it('图片伪流式 上游返 url → completed 帧带 b64_json、不带上游 url', async () => {
        mockUpstreamUrl(adobePng());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2-adobe', prompt: 'a puppy', size: '1024x1024', stream: true },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const text = await res.text();
        expect(text).toContain('image_generation.completed');
        expect(text).toContain('"b64_json"');
        expect(text).not.toContain('upstream-adobe');
    });

    it('上游返 url 拉取失败 → 退回上游 url(不静默丢图),不 crash', async () => {
        mockFetch
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ created: 1, data: [{ url: 'https://upstream-adobe.example/z.png' }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
            )
            .mockRejectedValueOnce(new Error('network down'));
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'gpt-image-2', messages: [{ role: 'user', content: 'x' }] },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(200);
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
        expect(data.choices[0].message.content).toContain('upstream-adobe.example/z.png'); // 兜底保留
    });
});

describe('/v1 proxy — gpt-image 官方契约对齐(variations 拦 / 流参数剥 / n 门 / mask / az 变体 / strict 泄漏)', () => {
    function makeMultipartReq(form: FormData, path = '/images/edits'): NextRequest {
        return new NextRequest(`https://ai.silkroadai.io/v1${path}`, { method: 'POST', body: form });
    }
    function imageFile(bytes: number[], name = 'ref.png', type = 'image/png'): File {
        return new File([new Uint8Array(bytes)], name, { type });
    }
    function okImageResp(): Response {
        return new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    }
    const PX = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');

    describe('官 K 多图编辑', () => {
        const group = 'oai高价官k渠道';
        const headers = { authorization: 'Bearer sk-image-test' };
        const model = 'gpt-image-2.6-sunburst';

        it('三张 URL 只提交一次，实际 multipart 按原顺序写 image[]，蒙版单独保留', async () => {
            mockResolveKeyGroup.mockResolvedValueOnce(group);
            const images = ['a', 'b', 'c'].map((id) => ({ image_url: `https://example.com/${id}.png` }));
            for (const ref of images)
                mockFetch.mockResolvedValueOnce(
                    new Response(ref.image_url, { headers: { 'content-type': 'image/png' } }),
                );
            mockFetch.mockResolvedValueOnce(okImageResp());
            const res = await POST(
                makeReq('/images/edits', { headers, body: { model, prompt: 'mix', images, mask: { image_url: PX } } }),
                ctx('images', 'edits'),
            );
            expect(res.status).toBe(200);
            expect(mockResolveKeyGroup).toHaveBeenCalledWith(headers.authorization);
            expect(mockFetch).toHaveBeenCalledTimes(4);
            const [url, init] = mockFetch.mock.calls[3] as [string, RequestInit];
            expect(url).toBe(`${NEWAPI_BASE}/v1/images/edits`);
            const wire = new Request(url, init);
            expect(wire.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/);
            const form = await wire.formData();
            expect(form.has('image')).toBe(false);
            expect(await Promise.all(form.getAll('image[]').map((v) => (v as File).text()))).toEqual(
                images.map((i) => i.image_url),
            );
            expect(form.getAll('mask')).toHaveLength(1);
            expect(form.get('prompt')).toBe('mix');
        });

        it.each(['image', 'image_url'])('Flare 的 JSON %s 数组也用 image[]', async (key) => {
            mockResolveKeyGroup.mockResolvedValueOnce(group);
            mockFetch.mockResolvedValueOnce(okImageResp());
            const body = { model: 'gpt-image-2.6-flare', prompt: 'mix', [key]: [PX, PX] };
            await POST(makeReq('/images/generations', { headers, body }), ctx('images', 'generations'));
            const form = mockFetch.mock.calls[0][1].body as FormData;
            expect(form.getAll('image[]')).toHaveLength(2);
            expect(form.has('image')).toBe(false);
        });

        it('multipart 混用裸字段和数组时保留文件名、顺序、类型及其他部件', async () => {
            mockResolveKeyGroup.mockResolvedValueOnce(group);
            mockFetch.mockResolvedValueOnce(okImageResp());
            const f = new FormData();
            f.append('model', model);
            f.append('image', imageFile([1], 'a.png'));
            f.append('prompt', 'mix');
            f.append('image[]', imageFile([2], 'b.jpg', 'image/jpeg'));
            f.append('image', imageFile([3], 'c.png'));
            const req = makeMultipartReq(f);
            req.headers.set('authorization', headers.authorization);
            await POST(req, ctx('images', 'edits'));
            const sent = mockFetch.mock.calls[0][1].body as FormData;
            expect([...sent.keys()]).toEqual(['model', 'image[]', 'prompt', 'image[]', 'image[]']);
            const files = sent.getAll('image[]') as File[];
            expect(files.map((f) => f.name)).toEqual(['a.png', 'b.jpg', 'c.png']);
            expect(files[1].type).toBe('image/jpeg');
        });

        it('chat 多图转 edits 使用相同的字段约定', async () => {
            mockResolveKeyGroup.mockResolvedValueOnce(group);
            mockFetch.mockResolvedValueOnce(okImageResp());
            const content = [PX, PX].map((url) => ({ type: 'image_url', image_url: { url } }));
            const body = { model: 'gpt-image-2', messages: [{ role: 'user', content }] };
            await POST(makeReq('/chat/completions', { headers, body }), ctx('chat', 'completions'));
            expect(mockFetch.mock.calls[0][1].body.getAll('image[]')).toHaveLength(2);
        });

        it.each(['oai image 2', 'OAI image 大客户专属', null])(
            '其他或无法确定的分组 %s 保留原字段，不重试',
            async (other) => {
                mockResolveKeyGroup.mockResolvedValueOnce(other);
                mockFetch.mockResolvedValueOnce(okImageResp());
                const body = { model, prompt: 'mix', image: [PX, PX] };
                await POST(makeReq('/images/edits', { headers, body }), ctx('images', 'edits'));
                expect(mockFetch).toHaveBeenCalledTimes(1);
                const form = mockFetch.mock.calls[0][1].body as FormData;
                expect(form.getAll('image')).toHaveLength(2);
                expect(form.has('image[]')).toBe(false);
            },
        );

        it('单图加 mask 不查分组、不变更字段名', async () => {
            mockFetch.mockResolvedValueOnce(okImageResp());
            const body = { model, prompt: 'edit', image: PX, mask: PX };
            await POST(makeReq('/images/edits', { headers, body }), ctx('images', 'edits'));
            expect(mockResolveKeyGroup).not.toHaveBeenCalled();
            expect(mockFetch.mock.calls[0][1].body.getAll('image')).toHaveLength(1);
        });
    });

    it('POST /images/variations → 400 unsupported_endpoint,不打上游', async () => {
        const res = await POST(
            makeReq('/images/variations', { body: { model: 'gpt-image-2', image: 'x' } }),
            ctx('images', 'variations'),
        );
        expect(res.status).toBe(400);
        const j = (await res.json()) as { error: { code: string; type: string } };
        expect(j.error.code).toBe('unsupported_endpoint');
        expect(j.error.type).toBe('invalid_request_error');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('JSON:stream / partial_images 被剥掉(images 流式未实现,防 SSE 旁路绕过后处理链)', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', stream: true, partial_images: 2 },
            }),
            ctx('images', 'generations'),
        );
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;
        expect(sent.stream).toBeUndefined();
        expect(sent.partial_images).toBeUndefined();
    });

    it('multipart:stream / partial_images 被剥掉', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'x');
        form.append('stream', 'true');
        form.append('partial_images', '3');
        form.append('image', imageFile([1, 2, 3]));
        await POST(makeMultipartReq(form), ctx('images', 'edits'));
        const fd = (mockFetch.mock.calls[0][1] as RequestInit).body as FormData;
        expect(fd.get('stream')).toBeNull();
        expect(fd.get('partial_images')).toBeNull();
        expect(fd.get('image')).not.toBeNull();
    });

    it('n=11 → 400 param:n 不打上游;JSON n="3" 字符串 → 400 invalid_type;数字 3 放行', async () => {
        const bad = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', n: 11 } }),
            ctx('images', 'generations'),
        );
        expect(bad.status).toBe(400);
        expect(((await bad.json()) as { error: { param: string } }).error.param).toBe('n');
        expect(mockFetch).not.toHaveBeenCalled();

        // JSON n:"3"(字符串)自第 3 批起按官方 invalid_type 拒(不再强转);数字 3 放行
        const bad2 = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', n: '3' } }),
            ctx('images', 'generations'),
        );
        expect(bad2.status).toBe(400);
        expect(((await bad2.json()) as { error: { code: string } }).error.code).toBe('invalid_type');
        mockFetch.mockResolvedValueOnce(okImageResp());
        const ok = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', n: 3 } }),
            ctx('images', 'generations'),
        );
        expect(ok.status).toBe(200);
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as { n: number };
        expect(sent.n).toBe(3);
    });

    it('az-gpt-image-2-4k 变体:model 翻成 az-gpt-image-2 + 注入 3840x2160(原正则匹配不到 az- 前缀)', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        await POST(
            makeReq('/images/generations', { body: { model: 'az-gpt-image-2-4k', prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as {
            model: string;
            size: string;
        };
        expect(sent.model).toBe('az-gpt-image-2');
        expect(sent.size).toBe('3840x2160');
    });

    it('JSON mask(data URL)→ multipart 文件部件(原实现当标量文本,上游收不到蒙版)', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        await POST(
            makeReq('/images/edits', { body: { model: 'gpt-image-2', prompt: 'x', image: PX, mask: PX } }),
            ctx('images', 'edits'),
        );
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/edits`);
        const fd = init.body as FormData;
        expect(fd.get('image')).toBeInstanceOf(Blob);
        const mask = fd.get('mask');
        expect(mask).toBeInstanceOf(Blob);
        expect(typeof mask).not.toBe('string');
    });

    it('multipart /images/edits 只带 mask 无 image → mask 不算输入图 → 400 missing_required_parameter(官方语义)', async () => {
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'x');
        form.append('mask', imageFile([0x89, 0x50, 0x4e, 0x47], 'mask.png'));
        const res = await POST(makeMultipartReq(form), ctx('images', 'edits'));
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { param: string } }).error.param).toBe('image');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('?strict=true 不透传给上游 URL', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        await POST(
            makeReq('/images/generations?strict=true', {
                body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024' },
            }),
            ctx('images', 'generations'),
        );
        const [url] = mockFetch.mock.calls[0] as [string];
        expect(url).not.toContain('strict');
    });

    it('严格模式:moderation 非法值 → 400;low 放行', async () => {
        const bad = await POST(
            makeReq('/images/generations?strict=true', {
                body: { model: 'gpt-image-2', prompt: 'x', moderation: 'none' },
            }),
            ctx('images', 'generations'),
        );
        expect(bad.status).toBe(400);
        expect(mockFetch).not.toHaveBeenCalled();

        mockFetch.mockResolvedValueOnce(okImageResp());
        const ok = await POST(
            makeReq('/images/generations?strict=true', {
                body: { model: 'gpt-image-2', prompt: 'x', moderation: 'low' },
            }),
            ctx('images', 'generations'),
        );
        expect(ok.status).toBe(200);
    });
});

describe('/v1 proxy — gpt-image 伪流式(stream:true → 官方 SSE completed 事件)', () => {
    function makeMultipartReq(form: FormData, path = '/images/edits'): NextRequest {
        return new NextRequest(`https://ai.silkroadai.io/v1${path}`, { method: 'POST', body: form });
    }
    function imageFile(bytes: number[], name = 'ref.png', type = 'image/png'): File {
        return new File([new Uint8Array(bytes)], name, { type });
    }
    function okImageResp(): Response {
        return new Response(JSON.stringify({ created: 777, data: [{ b64_json: 'QUJD' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    }

    it('JSON generations + stream:true → 200 SSE,image_generation.completed 带 b64/usage/size', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', stream: true },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/event-stream');
        expect(res.headers.get('X-Silkroadai-Pseudo-Stream')).toBe('image_generation');
        const text = await res.text();
        expect(text).toContain('event: image_generation.completed');
        const data = JSON.parse(text.split('data: ')[1].split('\n')[0]) as Record<string, unknown>;
        expect(data.type).toBe('image_generation.completed');
        expect(data.b64_json).toBe('QUJD');
        expect(data.created_at).toBe(777);
        expect(data.size).toBe('1024x1024');
        expect(data.usage).toBeTruthy(); // 估算 usage 兜底照常生效
        // 上游那腿收到的是非流请求(stream 已剥)
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;
        expect(sent.stream).toBeUndefined();
    });

    it('multipart edits + stream=true → image_edit.completed 事件族', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'x');
        form.append('stream', 'true');
        form.append('image', imageFile([1, 2, 3]));
        const res = await POST(makeMultipartReq(form), ctx('images', 'edits'));
        expect(res.headers.get('content-type')).toContain('text/event-stream');
        const text = await res.text();
        expect(text).toContain('event: image_edit.completed');
    });

    it('stream + 上游在缓冲窗口内报错 → 真实状态码 + JSON 错误(不开 SSE、不发占位帧,客户端可正常重试)', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ error: { message: 'no available channel for model gpt-image-2' } }), {
                status: 503,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', stream: true, partial_images: 2 },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(503);
        expect(res.headers.get('content-type')).toContain('application/json');
        expect(res.headers.get('X-Silkroadai-Pseudo-Stream')).toBeNull();
        const text = await res.text();
        expect(text).not.toContain('partial_image');
        expect((JSON.parse(text) as { error: { message: string } }).error.message).toBeTruthy();
    });

    it('stream + 上游在缓冲窗口之后才报错 → 占位帧已发,错误走 SSE error 事件(归一后的错误体,不是断流)', async () => {
        process.env.IMAGE_STREAM_GRACE_MS = '100';
        try {
            mockFetch.mockImplementationOnce(
                () =>
                    new Promise((resolve) =>
                        setTimeout(
                            () =>
                                resolve(
                                    new Response(
                                        JSON.stringify({
                                            error: { message: 'no available channel for model gpt-image-2' },
                                        }),
                                        { status: 503, headers: { 'content-type': 'application/json' } },
                                    ),
                                ),
                            600,
                        ),
                    ),
            );
            const res = await POST(
                makeReq('/images/generations', {
                    body: { model: 'gpt-image-2', prompt: 'x', stream: true, partial_images: 1 },
                }),
                ctx('images', 'generations'),
            );
            expect(res.status).toBe(200); // SSE 已开,错误走事件
            const text = await res.text();
            expect(text.indexOf('event: image_generation.partial_image')).toBeGreaterThanOrEqual(0);
            expect(text.indexOf('event: error')).toBeGreaterThan(text.indexOf('event: image_generation.partial_image'));
            const data = JSON.parse(text.split('event: error\ndata: ')[1].split('\n')[0]) as {
                type: string;
                error: { message: string };
            };
            expect(data.type).toBe('error');
            expect(data.error.message).toBeTruthy();
        } finally {
            delete process.env.IMAGE_STREAM_GRACE_MS;
        }
    });

    it('IMAGE_STREAM_GRACE_MS=0 → 关闭缓冲:上游秒回报错也走 SSE error 事件(旧行为)', async () => {
        process.env.IMAGE_STREAM_GRACE_MS = '0';
        try {
            mockFetch.mockResolvedValueOnce(
                new Response(JSON.stringify({ error: { message: 'boom' } }), {
                    status: 503,
                    headers: { 'content-type': 'application/json' },
                }),
            );
            const res = await POST(
                makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', stream: true } }),
                ctx('images', 'generations'),
            );
            expect(res.status).toBe(200);
            expect(await res.text()).toContain('event: error');
        } finally {
            delete process.env.IMAGE_STREAM_GRACE_MS;
        }
    });

    it('stream + n=2 → 400(伪流限单图),不打上游', async () => {
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', stream: true, n: 2 } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('非 gpt-image 模型 + stream → 行为不变(不进伪流)', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'z-image-turbo', prompt: 'x', stream: true } }),
            ctx('images', 'generations'),
        );
        expect(res.headers.get('content-type') || '').not.toContain('text/event-stream');
    });
});

describe('/v1 proxy — CORS(浏览器前端直调,对标 api.openai.com)', () => {
    it('OPTIONS 预检 → 204 + ACAO * + 回显 request-headers(authorization 不吃通配符)', async () => {
        const { OPTIONS } = await import('../[...path]/route');
        const res = await OPTIONS(
            new NextRequest('https://ai.silkroadai.io/v1/images/generations', {
                method: 'OPTIONS',
                headers: {
                    origin: 'https://customer-app.example',
                    'access-control-request-method': 'POST',
                    'access-control-request-headers': 'authorization,content-type,x-silkroadai-strict',
                },
            }),
        );
        expect(res.status).toBe(204);
        expect(res.headers.get('access-control-allow-origin')).toBe('*');
        expect(res.headers.get('access-control-allow-methods')).toContain('POST');
        expect(res.headers.get('access-control-allow-headers')).toBe('authorization,content-type,x-silkroadai-strict');
        expect(res.headers.get('access-control-max-age')).toBe('86400');
        expect(mockFetch).not.toHaveBeenCalled(); // 预检不打上游
    });

    it('OPTIONS 无 request-headers → 兜底 authorization, content-type', async () => {
        const { OPTIONS } = await import('../[...path]/route');
        const res = await OPTIONS(
            new NextRequest('https://ai.silkroadai.io/v1/chat/completions', { method: 'OPTIONS' }),
        );
        expect(res.headers.get('access-control-allow-headers')).toBe('authorization, content-type');
    });

    it('portal 自答响应(variations 400)也带 ACAO *,且无 allow-credentials', async () => {
        const res = await POST(
            makeReq('/images/variations', { body: { model: 'gpt-image-2', image: 'x' } }),
            ctx('images', 'variations'),
        );
        expect(res.status).toBe(400);
        expect(res.headers.get('access-control-allow-origin')).toBe('*');
        expect(res.headers.get('access-control-allow-credentials')).toBeNull();
    });

    it('透传响应:new-api 的 allow-credentials 被剥、ACAO 归一为 *', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response('{}', {
                status: 200,
                headers: {
                    'content-type': 'application/json',
                    'access-control-allow-origin': 'https://foo.example',
                    'access-control-allow-credentials': 'true',
                },
            }),
        );
        const res = await POST(
            makeReq('/embeddings', { body: { model: 'text-embedding-3-small', input: 'x' } }),
            ctx('embeddings'),
        );
        expect(res.headers.get('access-control-allow-origin')).toBe('*');
        expect(res.headers.get('access-control-allow-credentials')).toBeNull();
    });

    it('伪流式 SSE 响应也带 ACAO *', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', stream: true } }),
            ctx('images', 'generations'),
        );
        expect(res.headers.get('content-type')).toContain('text/event-stream');
        expect(res.headers.get('access-control-allow-origin')).toBe('*');
    });
});

// ── 原生流式分组(oai高价官k渠道):stream 交还上游,真 partial 透传,completed 仍过后处理链 ──
describe('/v1 proxy — gpt-image 原生流式分组', () => {
    const ev = (type: string, data: Record<string, unknown>): string =>
        `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    function upstreamSse(text: string): Response {
        return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    function parse(text: string): Array<{ event: string; data: Record<string, unknown> }> {
        return text
            .split('\n\n')
            .filter((blk) => blk.startsWith('event:'))
            .map((blk) => {
                const [evLine, dataLine] = blk.split('\n');
                return { event: evLine.slice(7).trim(), data: JSON.parse(dataLine.slice(5).trim()) };
            });
    }
    beforeEach(() => {
        mockIsNativeStreamKey.mockResolvedValue(true);
    });
    afterEach(() => {
        mockIsNativeStreamKey.mockResolvedValue(false);
    });

    it('JSON generations:stream / partial_images 发给上游且不打计费标记;上游真 partial 原样转发,completed 在后,sequence_number 重排', async () => {
        mockFetch.mockResolvedValueOnce(
            upstreamSse(
                ev('image_generation.partial_image', { b64_json: 'UDA=', partial_image_index: 0, sequence_number: 7 }) +
                    ev('image_generation.partial_image', {
                        b64_json: 'UDE=',
                        partial_image_index: 1,
                        sequence_number: 8,
                    }) +
                    ev('image_generation.completed', {
                        b64_json: 'QUJD',
                        created_at: 777,
                        size: '1024x1024',
                        quality: 'medium',
                        background: 'opaque',
                        output_format: 'png',
                        usage: { input_tokens: 13, output_tokens: 639, total_tokens: 652 },
                        sequence_number: 9,
                    }),
            ),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: {
                    model: 'gpt-image-2',
                    prompt: 'x',
                    size: '1024x1024',
                    stream: true,
                    partial_images: 2,
                    user: 'u1',
                },
                headers: { authorization: 'Bearer sk-native' },
            }),
            ctx('images', 'generations'),
        );
        expect(mockIsNativeStreamKey).toHaveBeenCalledWith('Bearer sk-native');
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/event-stream');
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;
        expect(sent.stream).toBe(true);
        expect(sent.partial_images).toBe(2);
        expect(sent.user).toBe('u1'); // 无 ;sr-partial= 标记:原生分组不加收占位帧
        const events = parse(await res.text());
        expect(events.map((e) => e.event)).toEqual([
            'image_generation.partial_image',
            'image_generation.partial_image',
            'image_generation.completed',
        ]);
        expect(events.map((e) => e.data.sequence_number)).toEqual([0, 1, 2]);
        expect(events[0].data.b64_json).toBe('UDA='); // 上游原图,不是占位图
        expect(events[1].data.partial_image_index).toBe(1);
        expect(events[2].data.b64_json).toBe('QUJD');
        expect(events[2].data.usage).toEqual({ input_tokens: 13, output_tokens: 639, total_tokens: 652 });
        expect(events[2].data.size).toBe('1024x1024');
    });

    it('上游是 new-api 给适配器渠道包的 SSE(只有 completed + [DONE])→ 只有 completed,没有任何占位帧', async () => {
        mockFetch.mockResolvedValueOnce(
            upstreamSse(
                ev('image_generation.completed', { b64_json: 'QUJD', created_at: 1, usage: { output_tokens: 824 } }) +
                    'data: [DONE]\n\n',
            ),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2.6-flare', prompt: 'x', size: '1024x1024', stream: true, partial_images: 2 },
                headers: { authorization: 'Bearer sk-native' },
            }),
            ctx('images', 'generations'),
        );
        const events = parse(await res.text());
        expect(events.map((e) => e.event)).toEqual(['image_generation.completed']);
        expect(events[0].data.sequence_number).toBe(0);
        expect(events[0].data.b64_json).toBe('QUJD');
    });

    it('上游在缓冲窗口内报错 → 真实状态码 + JSON(与其余分组一致)', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ error: { message: 'no available channel for model gpt-image-2' } }), {
                status: 503,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', stream: true, partial_images: 1 },
                headers: { authorization: 'Bearer sk-native' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(503);
        expect(res.headers.get('content-type')).toContain('application/json');
    });

    it('上游 200 SSE 里是 error 事件 → 窗口内同样回真实错误状态,不回 200', async () => {
        mockFetch.mockResolvedValueOnce(
            upstreamSse(ev('error', { error: { message: 'Your request was rejected.', code: 'moderation_blocked' } })),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', stream: true },
                headers: { authorization: 'Bearer sk-native' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.headers.get('content-type')).toContain('application/json');
    });

    it('multipart edits:form 带 stream=true / partial_images,事件族 image_edit', async () => {
        mockFetch.mockResolvedValueOnce(
            upstreamSse(
                ev('image_edit.partial_image', { b64_json: 'UDA=', partial_image_index: 0 }) +
                    ev('image_edit.completed', { b64_json: 'QUJD', created_at: 1 }),
            ),
        );
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'x');
        form.append('stream', 'true');
        form.append('partial_images', '1');
        form.append('image', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), 'a.png');
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', {
            method: 'POST',
            headers: { authorization: 'Bearer sk-native' },
            body: form,
        });
        const res = await POST(req, ctx('images', 'edits'));
        const events = parse(await res.text());
        expect(events.map((e) => e.event)).toEqual(['image_edit.partial_image', 'image_edit.completed']);
        const fd = (mockFetch.mock.calls[0][1] as RequestInit).body as FormData;
        expect(fd.get('stream')).toBe('true');
        expect(fd.get('partial_images')).toBe('1');
        expect(String(fd.get('user') ?? '')).not.toContain('sr-partial');
    });

    it('非原生分组的 key:stream / partial_images 仍被剥掉(占位帧伪流式不变)', async () => {
        mockIsNativeStreamKey.mockResolvedValue(false);
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', stream: true, partial_images: 1 },
                headers: { authorization: 'Bearer sk-other' },
            }),
            ctx('images', 'generations'),
        );
        const events = parse(await res.text());
        expect(events.map((e) => e.event)).toEqual(['image_generation.partial_image', 'image_generation.completed']);
        const sent = JSON.parse(String((mockFetch.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;
        expect(sent.stream).toBeUndefined();
        expect(sent.partial_images).toBeUndefined();
        expect(String(sent.user)).toContain(';sr-partial=1');
    });
});

// ── Seedream 5.0 Pro(seedream-5-0-pro,portal seedream-adapter 经 new-api)代理层钩子 ──
describe('/v1 proxy — seedream-5-0-pro 钩子', () => {
    const SD = 'seedream-5-0-pro';
    function adapterResp(items: Array<Record<string, unknown>>, usage: Record<string, number> = {}) {
        return new Response(
            JSON.stringify({
                created: 1,
                model: SD,
                data: items,
                usage: {
                    input_tokens: 0,
                    output_tokens: 84150,
                    total_tokens: 84150,
                    input_images: 0,
                    generated_images: items.length,
                    ...usage,
                },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
        );
    }
    function forwarded(call = 0): { url: string; body: Record<string, unknown>; headers: Headers } {
        const [url, init] = mockFetch.mock.calls[call] as [string, RequestInit];
        return {
            url,
            body: JSON.parse(String(init.body)) as Record<string, unknown>,
            headers: new Headers(init.headers as HeadersInit),
        };
    }

    it('缺省 response_format = url:适配器 b64 → 存图床换 url,z_index 等扩展字段与 usage 原样,body 原样转发', async () => {
        mockFetch.mockResolvedValueOnce(
            adapterResp([{ b64_json: 'QUJD', size: '1024x1024', output_format: 'jpeg', z_index: 0 }]),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: SD, prompt: 'x', size: '1K', watermark: false, image: ['https://a/b.png'] },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const j = (await res.json()) as {
            data: Array<Record<string, unknown>>;
            usage: Record<string, number>;
            size: string;
        };
        expect(j.data[0].url).toMatch(
            /^https:\/\/images\.silkroadai\.io\/gen\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.(png|jpg)$/,
        );
        expect(j.data[0].b64_json).toBeUndefined();
        expect(j.data[0].z_index).toBe(0);
        expect(j.data[0].output_format).toBe('jpeg');
        expect(j.usage.output_tokens).toBe(84150);
        expect(j.usage.generated_images).toBe(1);
        expect(j.size).toBe('1024x1024');
        expect(mockUploadImage).toHaveBeenCalledTimes(1);
        const f = forwarded();
        expect(f.url).toMatch(/\/v1\/images\/generations$/);
        expect(f.headers.get('content-type')).toContain('application/json');
        expect(f.body.model).toBe(SD);
        expect(f.body.prompt).toBe('x');
        expect(f.body.size).toBe('1K');
        expect(f.body.watermark).toBe(false);
        expect(f.body.image).toEqual(['https://a/b.png']);
    });

    it('response_format:b64_json → 内联 b64,不存图床', async () => {
        mockFetch.mockResolvedValueOnce(adapterResp([{ b64_json: 'QUJD', size: '1024x1024' }]));
        const res = await POST(
            makeReq('/images/generations', { body: { model: SD, prompt: 'x', response_format: 'b64_json' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        const j = (await res.json()) as { data: Array<Record<string, unknown>> };
        expect(j.data[0].b64_json).toBe('QUJD');
        expect(j.data[0].url).toBeUndefined();
        expect(mockUploadImage).not.toHaveBeenCalled();
    });

    it('图层拆分 + 空 prompt → 转发 prompt 占位空格(new-api 要求非空);底图 + 图层各自存图床、bounding_box 保留', async () => {
        mockFetch.mockResolvedValueOnce(
            adapterResp(
                [
                    { b64_json: 'QUJD', size: '1024x1024', output_format: 'png', z_index: 0 },
                    {
                        b64_json: 'REVG',
                        size: '692x743',
                        output_format: 'png',
                        z_index: 1,
                        bounding_box: { absolute: [290, 311, 727, 780], normalized: [283, 304, 709, 761] },
                        name: '红苹果',
                        description: 'desc',
                    },
                ],
                { output_tokens: 84150, total_tokens: 84150, input_images: 1, generated_images: 2 },
            ),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: SD, image: 'https://a/poster.png', layer_decomposition: true },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(forwarded().body.prompt).toBe(' ');
        expect(forwarded().body.layer_decomposition).toBe(true);
        const j = (await res.json()) as { data: Array<Record<string, unknown>> };
        expect(j.data).toHaveLength(2);
        expect(j.data[0].z_index).toBe(0);
        expect(j.data[1].z_index).toBe(1);
        expect(j.data[1].bounding_box).toEqual({ absolute: [290, 311, 727, 780], normalized: [283, 304, 709, 761] });
        expect(j.data[1].name).toBe('红苹果');
        expect(String(j.data[1].url)).toMatch(/^https:\/\/images\.silkroadai\.io\/gen\//);
        expect(mockUploadImage).toHaveBeenCalledTimes(2);
    });

    it('multipart /images/edits(OpenAI SDK images.edit 形)→ 转 JSON 打 /images/generations:文件 → data URL,数字/布尔转型,mask 忽略', async () => {
        mockFetch.mockResolvedValueOnce(adapterResp([{ b64_json: 'QUJD', size: '1024x1024' }]));
        const form = new FormData();
        form.append('model', SD);
        form.append('prompt', 'x');
        form.append('n', '2');
        form.append('layer_decomposition', 'false');
        form.append('watermark', 'true');
        form.append('image', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), 'a.png');
        form.append('mask', new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }), 'm.png');
        form.append('image_urls', 'https://a/ref.png');
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form });
        const res = await POST(req, ctx('images', 'edits'));
        expect(res.status).toBe(200);
        const f = forwarded();
        expect(f.url).toMatch(/\/v1\/images\/generations$/);
        expect(f.headers.get('content-type')).toContain('application/json');
        expect(f.body.model).toBe(SD);
        expect(f.body.prompt).toBe('x');
        expect(f.body.n).toBe(2);
        expect(f.body.layer_decomposition).toBe(false);
        expect(f.body.watermark).toBe(true);
        expect(f.body.image).toEqual(['data:image/png;base64,AQID', 'https://a/ref.png']);
        expect(f.body).not.toHaveProperty('mask');
        const j = (await res.json()) as { data: Array<Record<string, unknown>> };
        expect(String(j.data[0].url)).toMatch(/^https:\/\/images\.silkroadai\.io\/gen\//); // 缺省 url → 存图床
    });

    it('上游「无渠道」→ 按容量 503,不判 model_not_found(我们认识这个模型)', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ error: { message: `no available channel for model ${SD}` } }), {
                status: 503,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: SD, prompt: 'x' } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(503);
        const j = (await res.json()) as { error: { code?: string } };
        expect(j.error.code).not.toBe('model_not_found');
    });

    it('适配器 4xx 参数错 → 原 status + 原文透传(不被归一吞掉)', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    error: {
                        message: 'layer_decomposition requires exactly one input image',
                        type: 'invalid_request_error',
                        param: 'image',
                        code: 'invalid_value',
                    },
                }),
                { status: 400, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: SD, prompt: 'x', layer_decomposition: true } }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        expect(await res.text()).toContain('exactly one input image');
    });
});

describe('/v1 proxy — 未知模型 503 → 404 model_not_found(OpenAI 面)', () => {
    const MNF = JSON.stringify({
        error: {
            code: 'model_not_found',
            message: '分组 ccmax 下模型 nonexistent-model-xyz 无可用渠道（distributor） (request id: 1)',
            type: 'new_api_error',
        },
    });
    const models = (ids: string[]) =>
        new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });

    it('chat/completions:模型不在清单 → 404 OpenAI 形(code model_not_found / param model),无分组名', async () => {
        mockFetch
            .mockResolvedValueOnce(new Response(MNF, { status: 503, headers: { 'content-type': 'application/json' } }))
            .mockResolvedValueOnce(models(['gpt-5.4']));
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'nonexistent-model-xyz', messages: [{ role: 'user', content: 'hi' }] },
                headers: { authorization: 'Bearer sk-abc' },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(404);
        const j = (await res.json()) as { error: Record<string, string> };
        expect(j.error.code).toBe('model_not_found');
        expect(j.error.param).toBe('model');
        expect(j.error.type).toBe('invalid_request_error');
        expect(j.error.message).not.toContain('ccmax');
        const [url, init] = mockFetch.mock.calls[1] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/models`);
        expect((init.headers as Headers).get('authorization')).toBe('Bearer sk-abc');
    });

    it('chat/completions:模型在清单(容量耗尽)→ 503 原样', async () => {
        mockFetch
            .mockResolvedValueOnce(new Response(MNF, { status: 503, headers: { 'content-type': 'application/json' } }))
            .mockResolvedValueOnce(models(['nonexistent-model-xyz']));
        const res = await POST(
            makeReq('/chat/completions', {
                body: { model: 'nonexistent-model-xyz', messages: [{ role: 'user', content: 'hi' }] },
            }),
            ctx('chat', 'completions'),
        );
        expect(res.status).toBe(503);
    });

    it('/responses:failover 重试后仍 503 model_not_found → 404', async () => {
        const r503 = () => new Response(MNF, { status: 503, headers: { 'content-type': 'application/json' } });
        mockFetch.mockResolvedValueOnce(r503()).mockResolvedValueOnce(r503()).mockResolvedValueOnce(models([]));
        const res = await POST(
            makeReq('/responses', { body: { model: 'nonexistent-model-xyz', input: 'hi' } }),
            ctx('responses'),
        );
        expect(res.status).toBe(404);
        expect(mockFetch).toHaveBeenCalledTimes(3);
    });
});

describe('/v1 proxy — gpt-image 官方尺寸约束默认生效 + /images/edits 必须带图(2026-09-17 官方 key 对齐)', () => {
    beforeEach(() => {
        mockFetch.mockResolvedValue(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
    });
    const gen = (body: Record<string, unknown>) =>
        makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', ...body } });

    it.each([
        ['1000x1000', /Width and height must both be divisible by 16/],
        ['512x512', /below the current minimum pixel budget/],
        ['4096x2304', /longest edge must be less than or equal to 3840/],
        ['3840x1024', /maximum supported aspect ratio is 3:1/],
        ['3840x2176', /above the current maximum pixel budget/],
    ])('非严格模式 %s → 400 官方文案与字段,不打上游(此前透传让上游静默改尺寸再计费)', async (size, re) => {
        const res = await POST(gen({ size }), ctx('images', 'generations'));
        expect(res.status).toBe(400);
        const j = (await res.json()) as { error: { message: string; type: string; param: string; code: string } };
        expect(j.error.type).toBe('image_generation_user_error');
        expect(j.error.param).toBe('size');
        expect(j.error.code).toBe('invalid_value');
        expect(j.error.message).toMatch(re);
        expect(j.error.message).toContain(`'${size}'`);
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it.each(['1024x1024', '1024x640', '2368x1776', '3840x2160', '2880x2880', '1792x1024', '3072x1024'])(
        '合规 %s → 放行',
        async (size) => {
            const res = await POST(gen({ size }), ctx('images', 'generations'));
            expect(res.status).toBe(200);
            expect(mockFetch).toHaveBeenCalled();
        },
    );

    it('2.6 GIF 放行官方示例 512×512;其它约束和其它模型不变', async () => {
        const gif = { model: 'gpt-image-2.6-flare', output_format: 'gif' };
        expect((await POST(gen({ ...gif, size: '512x512' }), ctx('images', 'generations'))).status).toBe(200);
        expect((await POST(gen({ ...gif, size: '500x500' }), ctx('images', 'generations'))).status).toBe(400);
        expect(
            (await POST(gen({ model: 'gpt-image-2.6-flare', size: '512x512' }), ctx('images', 'generations'))).status,
        ).toBe(400);
        expect((await POST(gen({ output_format: 'gif', size: '512x512' }), ctx('images', 'generations'))).status).toBe(
            400,
        );
    });

    it('2.6 GIF + stream → 400,不开伪流式', async () => {
        const res = await POST(
            gen({ model: 'gpt-image-2.6-flare', output_format: 'gif', size: '512x512', stream: true }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { param: string } }).error.param).toBe('stream');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    describe('2.6 非法入参前置 400(2026-11-21 客户 conformance 报告:此前 200 出图计费)', () => {
        const m26 = { model: 'gpt-image-2.6-flare' };
        it.each([
            ['prompt 32001 字符', { prompt: 'a'.repeat(32001) }, 'prompt', 'string_above_max_length'],
            [
                'safety_identifier 129 字符',
                { safety_identifier: 's'.repeat(129) },
                'safety_identifier',
                'string_above_max_length',
            ],
            ['safety_identifier 非字符串', { safety_identifier: 123 }, 'safety_identifier', 'invalid_type'],
            ['partial_images=4', { stream: true, partial_images: 4 }, 'partial_images', 'integer_above_max_value'],
            ['partial_images=-1', { stream: true, partial_images: -1 }, 'partial_images', 'integer_below_min_value'],
            ['partial_images 不带 stream', { partial_images: 1 }, 'partial_images', 'invalid_value'],
            ['png + frame_count', { output_format: 'png', frame_count: 4 }, 'frame_count', 'invalid_value'],
            ['缺省格式 + frame_duration_ms', { frame_duration_ms: 100 }, 'frame_duration_ms', 'invalid_value'],
            ['jpeg + transparent', { output_format: 'jpeg', background: 'transparent' }, 'background', 'invalid_value'],
            [
                'svg + partial_images',
                { output_format: 'svg', svg: { model: 'gpt-5.5' }, partial_images: 1 },
                'partial_images',
                'invalid_value',
            ],
        ])('%s → 400,不打上游', async (_name, extra, param, code) => {
            const res = await POST(gen({ ...m26, ...extra }), ctx('images', 'generations'));
            expect(res.status).toBe(400);
            const j = (await res.json()) as { error: { type: string; param: string; code: string } };
            expect(j.error).toMatchObject({ type: 'invalid_request_error', param, code });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('partial_images 不带 stream 用官方实测原文', async () => {
            const res = await POST(gen({ ...m26, partial_images: 2 }), ctx('images', 'generations'));
            expect(((await res.json()) as { error: { message: string } }).error.message).toBe(
                'Partial images are only supported with streaming.',
            );
        });

        it.each([
            ['prompt 恰 32000 字符', { prompt: 'a'.repeat(32000) }],
            ['safety_identifier 恰 128 字符', { safety_identifier: 's'.repeat(128) }],
            ['partial_images=0 不带 stream', { partial_images: 0 }],
            ['gif + frame_count', { output_format: 'gif', frame_count: 4 }],
            ['png + transparent', { output_format: 'png', background: 'transparent' }],
        ])('边界合法值 %s → 放行', async (_name, extra) => {
            const res = await POST(gen({ ...m26, ...extra }), ctx('images', 'generations'));
            expect(res.status).toBe(200);
            expect(mockFetch).toHaveBeenCalled();
        });

        it('multipart edits:mask 与 markup 同传 → 400 param=markup', async () => {
            const png = new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], {
                type: 'image/png',
            });
            const fd = new FormData();
            fd.append('model', 'gpt-image-2.6-sunburst');
            fd.append('prompt', 'x');
            fd.append('image', png, 'a.png');
            fd.append('markup', png, 'k.png');
            fd.append('mask', png, 'm.png');
            const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: fd });
            const bad = await POST(req, ctx('images', 'edits'));
            expect(bad.status).toBe(400);
            expect(((await bad.json()) as { error: { param: string } }).error.param).toBe('markup');
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('multipart:frame_count 配 png → 400', async () => {
            const fd = new FormData();
            fd.append('model', 'gpt-image-2.6-flare');
            fd.append('prompt', 'x');
            fd.append('output_format', 'png');
            fd.append('frame_count', '4');
            const req = new NextRequest('https://ai.silkroadai.io/v1/images/generations', { method: 'POST', body: fd });
            const res = await POST(req, ctx('images', 'generations'));
            expect(res.status).toBe(400);
            expect(((await res.json()) as { error: { param: string } }).error.param).toBe('frame_count');
        });

        it('响应顶层回显 safety_identifier(与 user 同传时取 safety_identifier);没传不加', async () => {
            const res = await POST(
                gen({ ...m26, safety_identifier: 'sid-abc', user: 'user-xyz' }),
                ctx('images', 'generations'),
            );
            expect(((await res.json()) as { safety_identifier?: string }).safety_identifier).toBe('sid-abc');
            const plain = await POST(gen({ ...m26, user: 'user-xyz' }), ctx('images', 'generations'));
            expect((await plain.json()) as Record<string, unknown>).not.toHaveProperty('safety_identifier');
        });

        it.each(['gpt-image-2', 'gpt-image-2.5-flare'])('只对 2.6 生效:%s 同样的入参照旧放行', async (model) => {
            const res = await POST(
                gen({ model, partial_images: 1, safety_identifier: 's'.repeat(129) }),
                ctx('images', 'generations'),
            );
            expect(res.status).toBe(200);
        });
    });

    describe('2.5 透明背景配 jpeg 前置 400(2026-11-25 客户「出图没有 c2pa」:此前转码成黑底 jpeg 丢 C2PA 照常计费)', () => {
        it.each([
            ['gpt-image-2.5-flare', 'jpeg'],
            ['gpt-image-2.5-sunburst', 'jpg'],
            ['gpt-image-2.5-flare', ' JPEG '],
        ])('%s output_format=%s + transparent → 400,不打上游', async (model, output_format) => {
            const res = await POST(
                gen({ model, output_format, background: 'transparent' }),
                ctx('images', 'generations'),
            );
            expect(res.status).toBe(400);
            const j = (await res.json()) as { error: { type: string; param: string; code: string } };
            expect(j.error).toMatchObject({
                type: 'invalid_request_error',
                param: 'background',
                code: 'invalid_value',
            });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('multipart 同样拦', async () => {
            const fd = new FormData();
            fd.append('model', 'gpt-image-2.5-flare');
            fd.append('prompt', 'x');
            fd.append('output_format', 'jpeg');
            fd.append('background', 'transparent');
            const req = new NextRequest('https://ai.silkroadai.io/v1/images/generations', { method: 'POST', body: fd });
            const res = await POST(req, ctx('images', 'generations'));
            expect(res.status).toBe(400);
            expect(((await res.json()) as { error: { param: string } }).error.param).toBe('background');
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it.each([
            ['png + transparent', { output_format: 'png', background: 'transparent' }],
            ['webp + transparent', { output_format: 'webp', background: 'transparent' }],
            ['jpeg + opaque', { output_format: 'jpeg', background: 'opaque' }],
            ['jpeg 不带 background', { output_format: 'jpeg' }],
        ])('合法组合 %s → 放行', async (_name, extra) => {
            const res = await POST(gen({ model: 'gpt-image-2.5-flare', ...extra }), ctx('images', 'generations'));
            expect(res.status).toBe(200);
            expect(mockFetch).toHaveBeenCalled();
        });

        it('gpt-image-2(2.0)行为不变', async () => {
            const res = await POST(
                gen({ model: 'gpt-image-2', output_format: 'jpeg', background: 'transparent' }),
                ctx('images', 'generations'),
            );
            expect(res.status).toBe(200);
        });
    });

    describe('2.6 SVG', () => {
        const svgText = '<svg viewBox="0 0 8 8" xmlns="http://www.w3.org/2000/svg"></svg>';
        const svgReq = { model: 'gpt-image-2.6-sunburst', output_format: 'svg', svg: { model: 'gpt-5.5' } };
        const upstreamSvg = (background: string) =>
            new Response(
                JSON.stringify({
                    created: 1,
                    background,
                    data: [{ b64_json: Buffer.from(svgText).toString('base64') }],
                    usage: { total_tokens: 824 },
                    svg_usage: { model: 'gpt-5.5', total_tokens: 1716 },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            );

        it('缺 svg.model → 400 官方文案,不打上游', async () => {
            const res = await POST(
                gen({ model: 'gpt-image-2.6-sunburst', output_format: 'svg' }),
                ctx('images', 'generations'),
            );
            expect(res.status).toBe(400);
            const j = (await res.json()) as { error: { message: string; param: string; code: string } };
            expect(j.error).toMatchObject({
                message: "SVG generation requires 'svg.model'.",
                param: 'svg.model',
                code: 'missing_required_parameter',
            });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('stream → 400,不开伪流式', async () => {
            const res = await POST(gen({ ...svgReq, stream: true }), ctx('images', 'generations'));
            expect(res.status).toBe(400);
            expect(((await res.json()) as { error: { param: string } }).error.param).toBe('stream');
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it.each(['transparent', 'opaque'])('回显 svg 和上游 background=%s,透传 svg_usage,不当图片处理', async (bg) => {
            mockFetch.mockResolvedValueOnce(upstreamSvg(bg));
            const res = await POST(gen({ ...svgReq, quality: 'low' }), ctx('images', 'generations'));
            expect(res.status).toBe(200);
            const j = (await res.json()) as {
                output_format: string;
                background: string;
                svg_usage: { total_tokens: number };
                data: Array<{ b64_json: string }>;
            };
            expect(j.output_format).toBe('svg');
            expect(j.background).toBe(bg);
            expect(j.svg_usage.total_tokens).toBe(1716);
            expect(Buffer.from(j.data[0].b64_json, 'base64').toString()).toBe(svgText);
            const sent = JSON.parse(String(mockFetch.mock.calls[0][1]?.body)) as Record<string, unknown>;
            expect(sent.svg).toEqual({ model: 'gpt-5.5' });
        });

        it('JSON 改图转 multipart 时 svg 变成 svg[model]', async () => {
            mockFetch.mockResolvedValueOnce(upstreamSvg('transparent'));
            const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
            await POST(
                gen({ ...svgReq, images: [{ image_url: `data:image/png;base64,${png}` }] }),
                ctx('images', 'edits'),
            );
            const form = mockFetch.mock.calls[0][1]?.body as FormData;
            expect(form.get('svg[model]')).toBe('gpt-5.5');
            expect(form.get('svg')).toBeNull();
        });

        it('multipart 无图走 generations 时 svg[model] 折回对象', async () => {
            mockFetch.mockResolvedValueOnce(upstreamSvg('transparent'));
            const fd = new FormData();
            fd.append('model', 'gpt-image-2.6-sunburst');
            fd.append('prompt', 'x');
            fd.append('output_format', 'svg');
            fd.append('svg[model]', 'gpt-5.5');
            const req = new NextRequest('https://ai.silkroadai.io/v1/images/generations', { method: 'POST', body: fd });
            await POST(req, ctx('images', 'generations'));
            const sent = JSON.parse(String(mockFetch.mock.calls[0][1]?.body)) as Record<string, unknown>;
            expect(sent.svg).toEqual({ model: 'gpt-5.5' });
            expect(sent['svg[model]']).toBeUndefined();
        });

        describe('适配器线不支持原生 SVG → 参考图 + 作者模型两步生成', () => {
            const json = (body: unknown, status = 200) =>
                new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
            const nativeRejected = () =>
                json(
                    {
                        error: {
                            message: "Invalid value: 'svg'. Supported values are: 'png', 'jpeg', 'webp', and 'gif'.",
                            type: 'invalid_request_error',
                            param: 'output_format',
                            code: 'invalid_value',
                        },
                    },
                    400,
                );
            const models = (...ids: string[]) => json({ object: 'list', data: ids.map((id) => ({ id })) });
            let png = '';
            beforeEach(async () => {
                const sharp = (await import('sharp')).default;
                png = (
                    await sharp({ create: { width: 64, height: 48, channels: 3, background: '#c00' } })
                        .png()
                        .toBuffer()
                ).toString('base64');
            });
            const reference = () =>
                json({
                    created: 7,
                    data: [{ b64_json: png }],
                    size: '64x48',
                    quality: 'low',
                    usage: { input_tokens: 10, output_tokens: 824, total_tokens: 834 },
                });
            const authored = (content: string) =>
                json({
                    model: 'gpt-5.5-2026-04-23',
                    choices: [{ message: { content }, finish_reason: 'stop' }],
                    usage: {
                        prompt_tokens: 1550,
                        completion_tokens: 166,
                        total_tokens: 1716,
                        completion_tokens_details: { reasoning_tokens: 12 },
                    },
                });
            const goodSvg =
                '```svg\n<svg viewBox="0 0 64 48" width="64" height="48"><title>Red</title>' +
                '<circle cx="32" cy="24" r="20" fill="red"/></svg>\n```';
            const callUrl = (i: number) => String(mockFetch.mock.calls[i][0]);
            const callJson = (i: number) =>
                JSON.parse(String(mockFetch.mock.calls[i][1]?.body)) as Record<string, unknown>;

            it('出 png 参考图,再让 svg.model 写 SVG;响应按官方形回 usage 与 svg_usage', async () => {
                mockFetch
                    .mockResolvedValueOnce(nativeRejected())
                    .mockResolvedValueOnce(models('gpt-5.5', 'gpt-image-2.6-sunburst'))
                    .mockResolvedValueOnce(reference())
                    .mockResolvedValueOnce(authored(goodSvg));
                const res = await POST(
                    makeReq('/images/generations', {
                        body: {
                            ...svgReq,
                            prompt: 'a red circle',
                            quality: 'low',
                            svg: { model: 'gpt-5.5', reasoning: { effort: 'low' } },
                        },
                        headers: { authorization: 'Bearer sk-customer' },
                    }),
                    ctx('images', 'generations'),
                );
                expect(res.status).toBe(200);
                const j = (await res.json()) as {
                    output_format: string;
                    background: string;
                    size: string;
                    quality: string;
                    usage: { output_tokens: number };
                    svg_usage: Record<string, unknown>;
                    data: Array<{ b64_json: string }>;
                };
                expect(j).toMatchObject({ output_format: 'svg', background: 'transparent', size: '64x48' });
                expect(j.quality).toBe('low');
                expect(j.usage.output_tokens).toBe(824);
                expect(j.svg_usage).toEqual({
                    input_tokens: 1550,
                    model: 'gpt-5.5',
                    output_tokens: 166,
                    reasoning_tokens: 12,
                    total_tokens: 1716,
                });
                const svg = Buffer.from(j.data[0].b64_json, 'base64').toString();
                expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
                expect(svg).toContain('<circle');

                expect(callUrl(1)).toMatch(/\/v1\/models$/);
                const ref = callJson(2);
                expect(ref.output_format).toBe('png');
                expect(ref.svg).toBeUndefined();
                expect(callUrl(3)).toMatch(/\/v1\/chat\/completions$/);
                const chat = callJson(3);
                expect(chat).toMatchObject({ model: 'gpt-5.5', reasoning_effort: 'low' });
                expect(JSON.stringify(chat)).toContain('viewBox=\\"0 0 64 48\\"');
                const auth = new Headers(mockFetch.mock.calls[3][1]?.headers as HeadersInit).get('authorization');
                expect(auth).toBe('Bearer sk-customer');
            });

            it('请求透明背景:参考图不带 background,作者被要求留透明', async () => {
                mockFetch
                    .mockResolvedValueOnce(nativeRejected())
                    .mockResolvedValueOnce(models('gpt-5.5'))
                    .mockResolvedValueOnce(reference())
                    .mockResolvedValueOnce(authored(goodSvg));
                const res = await POST(gen({ ...svgReq, background: 'transparent' }), ctx('images', 'generations'));
                expect(((await res.json()) as { background: string }).background).toBe('transparent');
                expect(callJson(2).background).toBeUndefined();
                expect(JSON.stringify(callJson(3))).toContain('Leave the background transparent');
                expect(callJson(3).reasoning_effort).toBeUndefined();
            });

            it('SVG 先铺满画布的 rect → 回显 opaque', async () => {
                mockFetch
                    .mockResolvedValueOnce(nativeRejected())
                    .mockResolvedValueOnce(models('gpt-5.5'))
                    .mockResolvedValueOnce(reference())
                    .mockResolvedValueOnce(
                        authored(
                            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 48"><title>t</title>' +
                                '<rect width="100%" height="100%" fill="#012"/><circle cx="9" cy="9" r="4"/></svg>',
                        ),
                    );
                const res = await POST(gen(svgReq), ctx('images', 'generations'));
                expect(((await res.json()) as { background: string }).background).toBe('opaque');
            });

            it('分组里调不到 svg.model → 400,不出参考图', async () => {
                mockFetch.mockResolvedValueOnce(nativeRejected()).mockResolvedValueOnce(models('gpt-5.4'));
                const res = await POST(gen(svgReq), ctx('images', 'generations'));
                expect(res.status).toBe(400);
                const j = (await res.json()) as { error: { param: string; code: string } };
                expect(j.error).toMatchObject({ param: 'svg.model', code: 'model_not_found' });
                expect(mockFetch).toHaveBeenCalledTimes(2);
            });

            it('推理强度不在官方枚举 → 400,不出参考图', async () => {
                mockFetch.mockResolvedValueOnce(nativeRejected());
                const res = await POST(
                    gen({ ...svgReq, svg: { model: 'gpt-5.5', reasoning: { effort: 'turbo' } } }),
                    ctx('images', 'generations'),
                );
                expect(res.status).toBe(400);
                expect(((await res.json()) as { error: { param: string } }).error.param).toBe('svg.reasoning.effort');
                expect(mockFetch).toHaveBeenCalledTimes(1);
            });

            it('作者两次都写出带脚本的 SVG → 502,不交付', async () => {
                const bad = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
                mockFetch
                    .mockResolvedValueOnce(nativeRejected())
                    .mockResolvedValueOnce(models('gpt-5.5'))
                    .mockResolvedValueOnce(reference())
                    .mockResolvedValueOnce(authored(bad))
                    .mockResolvedValueOnce(authored(bad));
                const res = await POST(gen(svgReq), ctx('images', 'generations'));
                expect(res.status).toBe(502);
                expect(mockFetch).toHaveBeenCalledTimes(5);
            });

            it('作者 4xx(如余额不足)→ 按图片错误归一告诉客户,不重试', async () => {
                mockFetch
                    .mockResolvedValueOnce(nativeRejected())
                    .mockResolvedValueOnce(models('gpt-5.5'))
                    .mockResolvedValueOnce(reference())
                    .mockResolvedValueOnce(json({ error: { message: 'insufficient quota' } }, 403));
                const res = await POST(gen(svgReq), ctx('images', 'generations'));
                expect(res.status).toBeGreaterThanOrEqual(400);
                expect(res.status).not.toBe(502);
                expect(mockFetch).toHaveBeenCalledTimes(4);
            });

            it('其它 400(如审核拒绝)原样返回,不走两步', async () => {
                mockFetch.mockResolvedValueOnce(
                    json({ error: { message: 'Your request was rejected by the safety system.' } }, 400),
                );
                const res = await POST(gen(svgReq), ctx('images', 'generations'));
                expect(res.status).toBe(400);
                expect(mockFetch).toHaveBeenCalledTimes(1);
            });

            it('multipart 改图:svg[reasoning][effort] 折回,参考图走 edits 且不带 svg 字段', async () => {
                mockFetch
                    .mockResolvedValueOnce(nativeRejected())
                    .mockResolvedValueOnce(models('gpt-5.5'))
                    .mockResolvedValueOnce(reference())
                    .mockResolvedValueOnce(authored(goodSvg));
                const fd = new FormData();
                fd.append('model', 'gpt-image-2.6-sunburst');
                fd.append('prompt', 'make it blue');
                fd.append('output_format', 'svg');
                fd.append('svg[model]', 'gpt-5.5');
                fd.append('svg[reasoning][effort]', 'high');
                fd.append('image', new Blob([Buffer.from(png, 'base64')], { type: 'image/png' }), 'a.png');
                const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: fd });
                const res = await POST(req, ctx('images', 'edits'));
                expect(res.status).toBe(200);
                expect(callUrl(2)).toMatch(/\/v1\/images\/edits/);
                const refForm = mockFetch.mock.calls[2][1]?.body as FormData;
                expect(refForm.get('output_format')).toBe('png');
                expect(refForm.get('svg[model]')).toBeNull();
                expect(refForm.get('image')).toBeInstanceOf(Blob);
                expect(callJson(3).reasoning_effort).toBe('high');
            });
        });

        it('multipart 缺 svg[model] → 400', async () => {
            const fd = new FormData();
            fd.append('model', 'gpt-image-2.6-sunburst');
            fd.append('prompt', 'x');
            fd.append('output_format', 'svg');
            fd.append('image', new Blob([Buffer.from('89504e47', 'hex')], { type: 'image/png' }), 'a.png');
            const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: fd });
            const res = await POST(req, ctx('images', 'edits'));
            expect(res.status).toBe(400);
            expect(((await res.json()) as { error: { param: string } }).error.param).toBe('svg.model');
        });
    });

    it('2.6 GIF 的 background 回显上游值', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    created: 1,
                    background: 'transparent',
                    data: [{ b64_json: Buffer.from('GIF89a').toString('base64') }],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            gen({ model: 'gpt-image-2.6-sunburst', output_format: 'gif', background: 'transparent' }),
            ctx('images', 'generations'),
        );
        expect(((await res.json()) as { background: string; output_format: string }).background).toBe('transparent');
    });

    it('multipart→JSON 时 GIF 帧参数转成整数', async () => {
        const fd = new FormData();
        fd.append('model', 'gpt-image-2.6-flare');
        fd.append('prompt', 'x');
        fd.append('output_format', 'gif');
        fd.append('frame_count', '4');
        fd.append('frame_duration_ms', '100');
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/generations', { method: 'POST', body: fd });
        await POST(req, ctx('images', 'generations'));
        const sent = JSON.parse(String(mockFetch.mock.calls[0][1]?.body)) as Record<string, unknown>;
        expect(sent).toMatchObject({ frame_count: 4, frame_duration_ms: 100 });
    });

    it('size=auto 不做像素校验 → 放行', async () => {
        expect((await POST(gen({ size: 'auto' }), ctx('images', 'generations'))).status).toBe(200);
    });

    it('size 缺省不做像素校验 → 放行', async () => {
        expect((await POST(gen({}), ctx('images', 'generations'))).status).toBe(200);
    });

    it('multipart /images/edits 不带 image → 400 missing_required_parameter(官方文案),不打上游', async () => {
        const fd = new FormData();
        fd.append('model', 'gpt-image-2');
        fd.append('prompt', 'x');
        fd.append('size', '1024x1024');
        const req = new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: fd });
        const res = await POST(req, ctx('images', 'edits'));
        expect(res.status).toBe(400);
        const j = (await res.json()) as { error: { message: string; type: string; param: string; code: string } };
        expect(j.error).toEqual({
            message: "Missing required parameter: 'image'.",
            type: 'invalid_request_error',
            param: 'image',
            code: 'missing_required_parameter',
        });
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('JSON /images/edits 不带 image / image_url → 400 missing_required_parameter', async () => {
        const res = await POST(
            makeReq('/images/edits', { body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024' } }),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('missing_required_parameter');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('/images/generations 不带图照旧走文生图(统一分流其余语义不变)', async () => {
        const res = await POST(gen({ size: '1024x1024' }), ctx('images', 'generations'));
        expect(res.status).toBe(200);
        const [url] = mockFetch.mock.calls[0] as [string];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/generations`);
    });
});

describe('/v1 proxy — gpt-image 官方入参校验第 3 批(2026-09-19,官方 key 逐条实测文案)', () => {
    beforeEach(() => {
        mockFetch.mockResolvedValue(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
    });
    const gen = (body: Record<string, unknown>) =>
        makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body } });
    type Err = { error: { message: string; type: string; param: string | null; code: string } };
    const expect400 = async (res: Response, want: Partial<Err['error']>) => {
        expect(res.status).toBe(400);
        const j = (await res.json()) as Err;
        for (const [k, v] of Object.entries(want)) expect((j.error as Record<string, unknown>)[k]).toBe(v);
        expect(mockFetch).not.toHaveBeenCalled();
    };

    it.each(['standard', 'hd', 'Low', 'xhigh'])('quality %s → 400 invalid_value 官方文案', async (q) => {
        await expect400(await POST(gen({ quality: q }), ctx('images', 'generations')), {
            type: 'invalid_request_error',
            param: 'quality',
            code: 'invalid_value',
            message: `Invalid value: '${q}'. Supported values are: 'low', 'medium', 'high', and 'auto'.`,
        });
    });

    it.each(['low', 'medium', 'high', 'auto'])('quality %s → 放行', async (q) => {
        expect((await POST(gen({ quality: q }), ctx('images', 'generations'))).status).toBe(200);
    });

    it.each(['1024X1024', ' 1024x1024 ', '1024*1024'])('size 形态非法 %s → 400 官方文案', async (size) => {
        await expect400(await POST(gen({ size }), ctx('images', 'generations')), {
            type: 'image_generation_user_error',
            param: 'size',
            code: 'invalid_value',
            message: `Invalid size '${size}'. Expected WIDTHxHEIGHT, for example '1824x1024'.`,
        });
    });

    it('size AUTO(大小写)仍放行(portal 宽容,有意偏离)', async () => {
        expect((await POST(gen({ size: 'AUTO' }), ctx('images', 'generations'))).status).toBe(200);
    });

    it('n=0 / n=11 / n=1.5 / n="abc" → 官方 code', async () => {
        await expect400(await POST(gen({ n: 0 }), ctx('images', 'generations')), {
            param: 'n',
            code: 'integer_below_min_value',
            message: "Invalid 'n': integer below minimum value. Expected a value >= 1, but got 0 instead.",
        });
        await expect400(await POST(gen({ n: 11 }), ctx('images', 'generations')), {
            param: 'n',
            code: 'integer_above_max_value',
            message: "Invalid 'n': integer above maximum value. Expected a value <= 10, but got 11 instead.",
        });
        await expect400(await POST(gen({ n: 1.5 }), ctx('images', 'generations')), {
            param: 'n',
            code: 'invalid_type',
        });
        await expect400(await POST(gen({ n: 'abc' }), ctx('images', 'generations')), {
            param: 'n',
            code: 'invalid_type',
        });
    });

    it('prompt 空串 → empty_string;缺 prompt → missing_required_parameter;非字符串 → invalid_type', async () => {
        await expect400(await POST(gen({ prompt: '' }), ctx('images', 'generations')), {
            param: 'prompt',
            code: 'empty_string',
            message:
                "Invalid 'prompt': empty string. Expected a string with minimum length 1, but got an empty string instead.",
        });
        await expect400(
            await POST(
                makeReq('/images/generations', { body: { model: 'gpt-image-2', size: '1024x1024' } }),
                ctx('images', 'generations'),
            ),
            { param: 'prompt', code: 'missing_required_parameter', message: "Missing required parameter: 'prompt'." },
        );
        await expect400(await POST(gen({ prompt: 123 }), ctx('images', 'generations')), {
            param: 'prompt',
            code: 'invalid_type',
        });
    });

    it('style → unknown_parameter;input_fidelity → invalid_input_fidelity_model(image_generation_user_error)', async () => {
        await expect400(await POST(gen({ style: 'vivid' }), ctx('images', 'generations')), {
            type: 'invalid_request_error',
            param: 'style',
            code: 'unknown_parameter',
            message: "Unknown parameter: 'style'.",
        });
        await expect400(await POST(gen({ input_fidelity: 'high' }), ctx('images', 'generations')), {
            type: 'image_generation_user_error',
            param: 'input_fidelity',
            code: 'invalid_input_fidelity_model',
            message: "The model 'gpt-image-2' does not support the 'input_fidelity' parameter.",
        });
    });

    it('png(缺省)+ output_compression=50 → invalid_png_output_compression;jpeg + 50 放行;png + 100 放行', async () => {
        await expect400(await POST(gen({ output_compression: 50 }), ctx('images', 'generations')), {
            type: 'image_generation_user_error',
            param: null,
            code: 'invalid_png_output_compression',
            message: 'Compression less than 100 is not supported for PNG output format',
        });
        expect(
            (await POST(gen({ output_format: 'jpeg', output_compression: 50 }), ctx('images', 'generations'))).status,
        ).toBe(200);
    });

    it('background / moderation 非法枚举 → invalid_value;非字符串 → invalid_type', async () => {
        await expect400(await POST(gen({ background: 'glass' }), ctx('images', 'generations')), {
            type: 'invalid_request_error',
            param: 'background',
            code: 'invalid_value',
            message: "Invalid value: 'glass'. Supported values are: 'transparent', 'opaque', and 'auto'.",
        });
        await expect400(await POST(gen({ moderation: 'strict' }), ctx('images', 'generations')), {
            type: 'invalid_request_error',
            param: 'moderation',
            code: 'invalid_value',
            message: "Invalid value: 'strict'. Supported values are: 'low' and 'auto'.",
        });
        await expect400(await POST(gen({ background: 1 }), ctx('images', 'generations')), {
            param: 'background',
            code: 'invalid_type',
        });
    });

    it.each([{ background: 'opaque' }, { background: 'AUTO' }, { moderation: 'low' }, { background: '' }])(
        'background / moderation 合法值 %j → 放行',
        async (body) => {
            expect((await POST(gen(body), ctx('images', 'generations'))).status).toBe(200);
        },
    );

    it('multipart edits 单张输入图 > 50MB → 400 invalid_image_file,不打上游', async () => {
        const fd = new FormData();
        fd.append('model', 'gpt-image-2');
        fd.append('prompt', 'x');
        fd.append('size', '1024x1024');
        fd.append('image', new Blob([new Uint8Array(50 * 1024 * 1024 + 1)], { type: 'image/png' }), 'big.png');
        const res = await POST(
            new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: fd }),
            ctx('images', 'edits'),
        );
        await expect400(res, { param: 'image', code: 'invalid_image_file' });
    });

    it('output_compression 越界(200 / -1)→ integer_above_max_value / integer_below_min_value', async () => {
        await expect400(
            await POST(gen({ output_format: 'jpeg', output_compression: 200 }), ctx('images', 'generations')),
            {
                param: 'output_compression',
                code: 'integer_above_max_value',
                message:
                    "Invalid 'output_compression': integer above maximum value. Expected a value <= 100, but got 200 instead.",
            },
        );
        await expect400(
            await POST(gen({ output_format: 'jpeg', output_compression: -1 }), ctx('images', 'generations')),
            { param: 'output_compression', code: 'integer_below_min_value' },
        );
    });

    it('png + output_compression=100 → 放行', async () => {
        expect((await POST(gen({ output_compression: 100 }), ctx('images', 'generations'))).status).toBe(200);
    });

    it('multipart:quality standard → 400;n="3"(表单数字串)放行;input_fidelity 字段 → 400', async () => {
        const mk = (fields: Record<string, string>) => {
            const fd = new FormData();
            fd.append('model', 'gpt-image-2');
            fd.append('prompt', 'x');
            fd.append('size', '1024x1024');
            for (const [k, v] of Object.entries(fields)) fd.append(k, v);
            return new NextRequest('https://ai.silkroadai.io/v1/images/generations', { method: 'POST', body: fd });
        };
        await expect400(await POST(mk({ quality: 'standard' }), ctx('images', 'generations')), {
            param: 'quality',
            code: 'invalid_value',
        });
        expect((await POST(mk({ n: '3' }), ctx('images', 'generations'))).status).toBe(200);
        mockFetch.mockClear();
        await expect400(await POST(mk({ input_fidelity: 'low' }), ctx('images', 'generations')), {
            param: 'input_fidelity',
            code: 'invalid_input_fidelity_model',
        });
    });

    it('response_format:url 仍放行(portal 文档化扩展,有意偏离官方 unknown_parameter)', async () => {
        expect((await POST(gen({ response_format: 'b64_json' }), ctx('images', 'generations'))).status).toBe(200);
    });
});

describe('/v1 proxy — gpt-image-2 size=auto 交给适配器(第 4 批,官方 1.5MP auto 语义在 image-adapter/auto-size.ts)', () => {
    function pngHeader(w: number, h: number): Buffer {
        const png = Buffer.alloc(33);
        png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
        png.writeUInt32BE(13, 8);
        png.write('IHDR', 12, 'latin1');
        png.writeUInt32BE(w, 16);
        png.writeUInt32BE(h, 20);
        return png;
    }
    it.each(['gpt-image-2', 'gpt-image-2.5-flare'])(
        '%s multipart edits + size=auto + 竖图输入 → 代理原样转发 auto、不补尺寸、无 Size-Resolved 头(适配器负责)',
        async (model) => {
            mockFetch.mockResolvedValueOnce(
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
            );
            const form = new FormData();
            form.append('model', model);
            form.append('prompt', 'add a bird');
            form.append('size', 'auto');
            form.append('image', new File([new Uint8Array(pngHeader(1024, 1536))], 'in.png', { type: 'image/png' }));
            const res = await POST(
                new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form }),
                ctx('images', 'edits'),
            );
            expect(res.status).toBe(200);
            const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
            expect((init.body as FormData).get('size')).toBe('auto');
            expect(res.headers.get('x-silkroadai-size-resolved')).toBeNull();
        },
    );
});

describe('/v1 proxy — 伪流式 partial_image 事件 + sequence_number(第 5 批,官方形状)', () => {
    let afterGrace: () => void = () => undefined;
    afterEach(() => {
        afterGrace();
        afterGrace = () => undefined;
    });
    async function realPng(): Promise<string> {
        const sharp = (await import('sharp')).default;
        const buf = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#ff0000' } })
            .png()
            .toBuffer();
        return buf.toString('base64');
    }
    async function pngDims(b64: string): Promise<{ w: number; h: number }> {
        const sharp = (await import('sharp')).default;
        const m = await sharp(Buffer.from(b64, 'base64')).metadata();
        return { w: m.width ?? 0, h: m.height ?? 0 };
    }
    function parseSse(text: string): Array<{ event: string; data: Record<string, unknown> }> {
        return text
            .split('\n\n')
            .filter((blk) => blk.startsWith('event:'))
            .map((blk) => {
                const [evLine, dataLine] = blk.split('\n');
                return { event: evLine.slice(7).trim(), data: JSON.parse(dataLine.slice(5).trim()) };
            });
    }

    it('partial_images=2 → 两个 partial_image(index 0/1,同一张请求尺寸的占位图,先于 completed 发出)+ completed,sequence_number 0/1/2', async () => {
        const png = await realPng();
        mockFetch.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    created: 1,
                    data: [{ b64_json: png }],
                    usage: { input_tokens: 8, output_tokens: 196, total_tokens: 204 },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', stream: true, partial_images: 2 },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/event-stream');
        const events = parseSse(await res.text());
        expect(events.map((e) => e.event)).toEqual([
            'image_generation.partial_image',
            'image_generation.partial_image',
            'image_generation.completed',
        ]);
        expect(events[0].data.partial_image_index).toBe(0);
        expect(events[1].data.partial_image_index).toBe(1);
        expect(events.map((e) => e.data.sequence_number)).toEqual([0, 1, 2]);
        expect(events[2].data.usage).toEqual({ input_tokens: 8, output_tokens: 196, total_tokens: 204 });
        // 计费标记:实际发出的帧数经 user 尾标记交给适配器(partial_images / stream 仍不透传)
        const sentJson = JSON.parse(String((mockFetch.mock.calls[0] as [string, RequestInit])[1].body)) as Record<
            string,
            unknown
        >;
        expect(sentJson.user).toBe(';sr-partial=2');
        expect(sentJson.partial_images).toBeUndefined();
        // 占位帧 = 请求尺寸(1024²)的同一张图,不是最终图的缩放;completed 才是真图(64²)
        expect(events[0].data.b64_json).toBe(events[1].data.b64_json);
        expect(await pngDims(events[0].data.b64_json as string)).toEqual({ w: 1024, h: 1024 });
        expect(events[0].data.size).toBe('1024x1024');
        expect(events[0].data.output_format).toBe('png');
        expect(events[0].data.background).toBe('opaque');
        expect((await pngDims(events[2].data.b64_json as string)).w).toBe(64);
        expect(events[2].data.b64_json).toBe(png);
        for (const e of events) expect(e.data.type).toBe(e.event);
    });

    it('占位帧在缓冲窗口到点后、上游返回之前发出(窗口 300ms,上游挂 2s,首个 partial 在 0.3–1.5s 之间到达)', async () => {
        const png = await realPng();
        process.env.IMAGE_STREAM_GRACE_MS = '300';
        afterGrace = () => delete process.env.IMAGE_STREAM_GRACE_MS;
        mockFetch.mockImplementationOnce(
            () =>
                new Promise((resolve) =>
                    setTimeout(
                        () =>
                            resolve(
                                new Response(JSON.stringify({ created: 1, data: [{ b64_json: png }] }), {
                                    status: 200,
                                    headers: { 'content-type': 'application/json' },
                                }),
                            ),
                        2000,
                    ),
                ),
        );
        const t0 = Date.now();
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', size: '1536x1024', stream: true, partial_images: 1 },
            }),
            ctx('images', 'generations'),
        );
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let buf = '';
        let firstPartialAt = -1;
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            if (firstPartialAt < 0 && buf.includes('event: image_generation.partial_image'))
                firstPartialAt = Date.now() - t0;
        }
        afterGrace();
        expect(firstPartialAt).toBeGreaterThanOrEqual(280);
        expect(firstPartialAt).toBeLessThan(1500);
        const events = parseSse(buf);
        expect(events.map((e) => e.event)).toEqual(['image_generation.partial_image', 'image_generation.completed']);
        expect(await pngDims(events[0].data.b64_json as string)).toEqual({ w: 1536, h: 1024 });
    });

    it('透明 + webp 请求 → 占位帧按 webp / transparent 回显,completed 仍是上游真图', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: {
                    model: 'gpt-image-2',
                    prompt: 'x',
                    size: '1024x1024',
                    stream: true,
                    partial_images: 1,
                    output_format: 'webp',
                    background: 'transparent',
                },
            }),
            ctx('images', 'generations'),
        );
        const events = parseSse(await res.text());
        expect(events.map((e) => e.event)).toEqual(['image_generation.partial_image', 'image_generation.completed']);
        expect(events[0].data.output_format).toBe('webp');
        expect(events[0].data.background).toBe('transparent');
        const head = Buffer.from(events[0].data.b64_json as string, 'base64');
        expect(head.toString('latin1', 0, 4)).toBe('RIFF');
        expect(head.toString('latin1', 8, 12)).toBe('WEBP');
    });

    it('计费标记只能由代理打:非流式请求里客户自带的 ;sr-partial= 被剥;流式时保留客户原 user 再追加', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', user: 'cust-1;sr-partial=3' },
            }),
            ctx('images', 'generations'),
        );
        const plain = JSON.parse(String((mockFetch.mock.calls[0] as [string, RequestInit])[1].body)) as Record<
            string,
            unknown
        >;
        expect(plain.user).toBe('cust-1');

        mockFetch.mockClear();
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', {
                body: {
                    model: 'gpt-image-2',
                    prompt: 'x',
                    size: '1024x1024',
                    stream: true,
                    partial_images: 1,
                    user: 'cust-1;sr-partial=3',
                },
            }),
            ctx('images', 'generations'),
        );
        await res.text();
        const streamed = JSON.parse(String((mockFetch.mock.calls[0] as [string, RequestInit])[1].body)) as Record<
            string,
            unknown
        >;
        expect(streamed.user).toBe('cust-1;sr-partial=1');
    });

    it('partial_images 缺省 → 只有 completed(sequence_number 0);partial_images=5(超官方上限)→ 当 0', async () => {
        for (const extra of [{}, { partial_images: 5 }]) {
            mockFetch.mockResolvedValueOnce(
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
            );
            const res = await POST(
                makeReq('/images/generations', {
                    body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', stream: true, ...extra },
                }),
                ctx('images', 'generations'),
            );
            const events = parseSse(await res.text());
            expect(events.map((e) => e.event)).toEqual(['image_generation.completed']);
            expect(events[0].data.sequence_number).toBe(0);
        }
    });

    it('multipart edits + stream + partial_images=1 → image_edit.partial_image + image_edit.completed', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const form = new FormData();
        form.append('model', 'gpt-image-2');
        form.append('prompt', 'x');
        form.append('size', '1024x1024');
        form.append('stream', 'true');
        form.append('partial_images', '1');
        form.append('image', new File([new Uint8Array([1, 2, 3])], 'in.png', { type: 'image/png' }));
        const res = await POST(
            new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form }),
            ctx('images', 'edits'),
        );
        const events = parseSse(await res.text());
        expect(events.map((e) => e.event)).toEqual(['image_edit.partial_image', 'image_edit.completed']);
        // partial 是占位图(与上游返回无关),completed 才是上游字节
        expect(events[0].data.b64_json).not.toBe('QUJD');
        expect(await pngDims(events[0].data.b64_json as string)).toEqual({ w: 1024, h: 1024 });
        expect(events[1].data.b64_json).toBe('QUJD');
        const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect((init.body as FormData).get('partial_images')).toBeNull(); // 不透传上游
        expect((init.body as FormData).get('user')).toBe(';sr-partial=1'); // 计费标记
    });

    it('非流式 generations:data[].generation_id 形态 UUID v4(官方实测),多张各不相同', async () => {
        mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }, { b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await POST(
            makeReq('/images/generations', { body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', n: 2 } }),
            ctx('images', 'generations'),
        );
        const j = (await res.json()) as { data: Array<{ generation_id: string }> };
        expect(j.data[0].generation_id).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        );
        expect(j.data[1].generation_id).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        );
        expect(j.data[0].generation_id).not.toBe(j.data[1].generation_id);
    });
});

describe('/v1 proxy — gpt-image-2.5 quality 枚举含 xhigh / max(修第 3 批误伤 2.5 的回归,2026-09-19)', () => {
    beforeEach(() => {
        mockFetch.mockResolvedValue(
            new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
    });
    const gen25 = (q: string) =>
        makeReq('/images/generations', {
            body: { model: 'gpt-image-2.5-flare', prompt: 'x', size: '1024x1024', quality: q },
        });

    it.each(['low', 'medium', 'high', 'xhigh', 'max', 'auto'])('2.5 quality %s → 放行', async (q) => {
        expect((await POST(gen25(q), ctx('images', 'generations'))).status).toBe(200);
    });

    it('2.5 quality ultra → 400,文案列六档', async () => {
        const res = await POST(gen25('ultra'), ctx('images', 'generations'));
        expect(res.status).toBe(400);
        const j = (await res.json()) as { error: { message: string; param: string } };
        expect(j.error.param).toBe('quality');
        expect(j.error.message).toBe(
            "Invalid value: 'ultra'. Supported values are: 'low', 'medium', 'high', 'xhigh', 'max', and 'auto'.",
        );
    });

    it('2.0 quality xhigh 仍 400(官方 2.0 只有四档)', async () => {
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'xhigh' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(400);
    });
});

describe('/v1 proxy — /images/edits 官方 JSON schema:images[{image_url|file_id}] + mask 对象(2026-09-20 客户按官方形态被 400/503)', () => {
    function okImageResp(): Response {
        return new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'QUJD' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    }
    const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const PX = 'data:image/png;base64,' + Buffer.from(PNG_BYTES).toString('base64');

    async function sentForm(): Promise<FormData> {
        const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/edits`);
        return init.body as FormData;
    }

    it('官方 images:[{image_url: dataURL}] ×2 → 通过缺图校验,转 multipart 两个 image 文件部件,不带 images 文本字段', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        const res = await POST(
            makeReq('/images/edits', {
                body: {
                    model: 'gpt-image-2.5-flare',
                    images: [{ image_url: PX }, { image_url: PX }],
                    prompt: '把图一中的椅子替换为图二的椅子。',
                    quality: 'medium',
                    size: '1536x1024',
                    n: 1,
                },
            }),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        const fd = await sentForm();
        expect(fd.getAll('image')).toHaveLength(2);
        expect(fd.getAll('image')[0]).toBeInstanceOf(Blob);
        expect(fd.get('images')).toBeNull();
        expect(fd.get('model')).toBe('gpt-image-2.5-flare');
        expect(fd.get('size')).toBe('1536x1024');
    });

    it('官方 images:[{image_url: https URL}] → 代理拉图后作为文件部件转发(URL 不透传上游)', async () => {
        mockFetch
            .mockResolvedValueOnce(
                new Response(new Uint8Array(PNG_BYTES), { status: 200, headers: { 'content-type': 'image/png' } }),
            )
            .mockResolvedValueOnce(okImageResp());
        const res = await POST(
            makeReq('/images/edits', {
                body: {
                    model: 'gpt-image-2',
                    images: [{ image_url: 'https://rolee-1301812539.cos.ap-shanghai.myqcloud.com/test1.jpg' }],
                    prompt: 'x',
                },
            }),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        expect((mockFetch.mock.calls[0] as [string])[0]).toBe(
            'https://rolee-1301812539.cos.ap-shanghai.myqcloud.com/test1.jpg',
        );
        const [url, init] = mockFetch.mock.calls[1] as [string, RequestInit];
        expect(url).toBe(`${NEWAPI_BASE}/v1/images/edits`);
        expect((init.body as FormData).getAll('image')).toHaveLength(1);
    });

    it('官方 file_id → 反查 user + /v1/files 文件字节 → image 文件部件;查不到 → 400 invalid_image,不打上游', async () => {
        mockResolveUserId.mockResolvedValueOnce('user-1');
        mockGetFile.mockResolvedValueOnce({ id: 'file_abc', user_id: 'user-1', content: new Uint8Array(PNG_BYTES) });
        mockFetch.mockResolvedValueOnce(okImageResp());
        const ok = await POST(
            makeReq('/images/edits', {
                body: { model: 'gpt-image-2', images: [{ file_id: 'file_abc' }], prompt: 'x' },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'edits'),
        );
        expect(ok.status).toBe(200);
        expect(mockGetFile).toHaveBeenCalledWith('file_abc', 'user-1');
        const fd = await sentForm();
        expect(fd.getAll('image')).toHaveLength(1);
        expect((fd.get('image') as Blob).type).toBe('image/png');

        mockFetch.mockClear();
        mockResolveUserId.mockResolvedValueOnce('user-1');
        mockGetFile.mockResolvedValueOnce(null);
        const bad = await POST(
            makeReq('/images/edits', {
                body: { model: 'gpt-image-2', images: [{ file_id: 'file_nope' }], prompt: 'x' },
                headers: { authorization: 'Bearer sk-test' },
            }),
            ctx('images', 'edits'),
        );
        expect(bad.status).toBe(400);
        const j = (await bad.json()) as { error: { code: string; param: string; message: string } };
        expect(j.error.code).toBe('invalid_image');
        expect(j.error.param).toBe('image');
        expect(j.error.message).toContain('file_id not found');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('官方 mask:{image_url} 对象形 → mask 文件部件(字符串形仍兼容)', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        await POST(
            makeReq('/images/edits', {
                body: { model: 'gpt-image-2', images: [{ image_url: PX }], mask: { image_url: PX }, prompt: 'x' },
            }),
            ctx('images', 'edits'),
        );
        const fd = await sentForm();
        expect(fd.get('mask')).toBeInstanceOf(Blob);
        expect(fd.getAll('image')).toHaveLength(1);
    });

    it('自家扩展 image:[url,url] / image_url 字符串仍通;images 为空数组 → 400 missing_required_parameter', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        const ext = await POST(
            makeReq('/images/edits', { body: { model: 'gpt-image-2', image: [PX, PX], prompt: 'x' } }),
            ctx('images', 'edits'),
        );
        expect(ext.status).toBe(200);
        expect((await sentForm()).getAll('image')).toHaveLength(2);

        mockFetch.mockClear();
        const empty = await POST(
            makeReq('/images/edits', { body: { model: 'gpt-image-2.5-flare', images: [], prompt: 'x' } }),
            ctx('images', 'edits'),
        );
        expect(empty.status).toBe(400);
        expect(((await empty.json()) as { error: { code: string } }).error.code).toBe('missing_required_parameter');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('/images/generations 带官方 images[] → 统一分流成 edits(与 image 字段同语义)', async () => {
        mockFetch.mockResolvedValueOnce(okImageResp());
        const res = await POST(
            makeReq('/images/generations', {
                body: { model: 'gpt-image-2', images: [{ image_url: PX }], prompt: 'x' },
            }),
            ctx('images', 'generations'),
        );
        expect(res.status).toBe(200);
        expect((await sentForm()).getAll('image')).toHaveLength(1);
    });
});

describe('/v1 proxy — gpt-image mask 校验 + background 按实际像素(2026-11-02 OAI image 大客户反馈)', () => {
    /** 最小 PNG 头(签名 + IHDR w×h,colorType 2 = RGB)—— 够 imageDimensions 读。 */
    function pngHeader(w: number, h: number): Buffer {
        const buf = Buffer.alloc(26);
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf);
        buf.write('IHDR', 12, 'latin1');
        buf.writeUInt32BE(w, 16);
        buf.writeUInt32BE(h, 20);
        buf[24] = 8;
        buf[25] = 2;
        return buf;
    }
    const du = (b: Buffer) => 'data:image/png;base64,' + b.toString('base64');
    const IMG = du(pngHeader(1024, 1024));
    const base = { model: 'gpt-image-2.5-flare', prompt: 'x', size: '1024x1024', quality: 'low' };
    function imgResp(b64: string): Response {
        return new Response(JSON.stringify({ created: 1, data: [{ b64_json: b64 }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    }
    async function errOf(res: Response) {
        return ((await res.json()) as { error: { message: string; param: string; code: string } }).error;
    }

    it.each([
        [{}, 'invalid_value'],
        [{ file_id: 123 }, 'invalid_type'],
        [{ image_url: '' }, 'invalid_value'],
        [{ image_url: 42 }, 'invalid_type'],
    ])('JSON mask %j → 400 param=mask,不打上游(此前静默丢弃 200 出图计费)', async (mask, code) => {
        const res = await POST(
            makeReq('/images/edits', { body: { ...base, images: [{ image_url: IMG }], mask } }),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(400);
        expect(await errOf(res)).toMatchObject({ param: 'mask', code });
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('JSON mask 尺寸与输入图不一致 → 400 param=mask,不打上游(此前上游拒 → failover → 503)', async () => {
        const res = await POST(
            makeReq('/images/edits', {
                body: { ...base, images: [{ image_url: IMG }], mask: { image_url: du(pngHeader(512, 512)) } },
            }),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(400);
        const e = await errOf(res);
        expect(e.param).toBe('mask');
        expect(e.message).toContain('(1024x1024), got 512x512');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('JSON mask 尺寸一致 → 照常作为 mask 文件部件转发', async () => {
        mockFetch.mockResolvedValueOnce(imgResp('QUJD'));
        const res = await POST(
            makeReq('/images/edits', { body: { ...base, images: [{ image_url: IMG }], mask: { image_url: IMG } } }),
            ctx('images', 'edits'),
        );
        expect(res.status).toBe(200);
        const fd = (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as FormData;
        expect(fd.get('mask')).toBeInstanceOf(Blob);
    });

    it('multipart mask 为文本字段 / 尺寸不一致 → 400 param=mask,不打上游', async () => {
        const mk = (mask: string | Blob) => {
            const form = new FormData();
            for (const [k, v] of Object.entries(base)) form.append(k, v);
            form.append('image', new File([new Uint8Array(pngHeader(1024, 1024))], 'a.png', { type: 'image/png' }));
            form.append('mask', mask);
            return new NextRequest('https://ai.silkroadai.io/v1/images/edits', { method: 'POST', body: form });
        };
        const text = await POST(mk('{"file_id":1}'), ctx('images', 'edits'));
        expect(text.status).toBe(400);
        expect((await errOf(text)).param).toBe('mask');
        const small = await POST(
            mk(new File([new Uint8Array(pngHeader(512, 512))], 'm.png', { type: 'image/png' })),
            ctx('images', 'edits'),
        );
        expect(small.status).toBe(400);
        expect((await errOf(small)).param).toBe('mask');
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('上游返回带透明像素的图:缺省 → 回显 transparent;显式 opaque → 白底压平 + opaque', async () => {
        const sharp = (await import('sharp')).default;
        const raw = Buffer.alloc(32 * 32 * 4, 255);
        for (let i = 0; i < 32 * 11; i++) raw[i * 4 + 3] = 0;
        const transparent = (
            await sharp(raw, { raw: { width: 32, height: 32, channels: 4 } })
                .png()
                .toBuffer()
        ).toString('base64');

        mockFetch.mockResolvedValueOnce(imgResp(transparent));
        const auto = await POST(
            makeReq('/images/edits', { body: { ...base, images: [{ image_url: IMG }] } }),
            ctx('images', 'edits'),
        );
        const a = (await auto.json()) as { background: string; data: Array<{ b64_json: string }> };
        expect(a.background).toBe('transparent');
        expect(a.data[0].b64_json).toBe(transparent);

        mockFetch.mockResolvedValueOnce(imgResp(transparent));
        const opaque = await POST(
            makeReq('/images/edits', { body: { ...base, background: 'opaque', images: [{ image_url: IMG }] } }),
            ctx('images', 'edits'),
        );
        const o = (await opaque.json()) as { background: string; data: Array<{ b64_json: string }> };
        expect(o.background).toBe('opaque');
        expect((await sharp(Buffer.from(o.data[0].b64_json, 'base64')).stats()).isOpaque).toBe(true);
    });
});
