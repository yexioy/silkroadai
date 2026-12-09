/**
 * image-adapter(按张计费上游伪装 azure gpt-image-2)单测。
 * 覆盖:守门(合成售价 ≥ 守门线,线下 503 failover)、usage 合成数值(官方计算器公式,
 * 逐 token 对齐)、上游失败不合成 usage、multipart edits 解析、错误脱敏、透传字段。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PIXELLELABS_SIZES, SUDUMA_SIZES, SUDUMAGZS_SIZES, IMAGE_PROVIDERS } from '@/lib/image-adapter/providers';
import {
    handleAdapterImage,
    imageDimensions,
    parseSize,
    officialOutputTokens,
    officialOutputTokensNumerator,
    isProfitable,
    synthUsage,
    estimateTextTokens,
    officialInputImageTokens,
    sanitizeAdapterError,
    isOfficialSize,
} from '@/lib/image-adapter/adapter';
import { officialAutoDims, alignTo16, matchesAutoRequest, promptAspectRatio } from '@/lib/image-adapter/auto-size';

/** 官方 n 张输出 token:先乘 n 再一次 ceil(1024² low n=2 → 391 非 392,官方 key 实测)。 */
const ctN = (w: number, h: number, q: 'low' | 'medium' | 'high', n: number) =>
    Math.ceil((n * officialOutputTokensNumerator(w, h, q)) / 4_000_000);

const URL_GEN = 'http://portal.test/image-adapter/ominiapi/v1/images/generations';
const URL_EDIT = 'http://portal.test/image-adapter/ominiapi/v1/images/edits';

// 1×1 PNG(佐 imageDimensions 解析;IHDR w=1 h=1)
const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

/** 造一个仅 PNG 签名 + IHDR(w×h + colortype)的最小 buffer 的 base64 —— 够 imageDimensions
 *  读尺寸(测 auto 计费)+ imageHasAlpha 读 colortype(测透明出图校验;缺省 6 = RGBA)。 */
function pngB64(w: number, h: number, colorType = 6): string {
    const buf = Buffer.alloc(26);
    buf[0] = 0x89;
    buf[1] = 0x50;
    buf[2] = 0x4e;
    buf[3] = 0x47;
    buf.write('IHDR', 12, 'latin1');
    buf.writeUInt32BE(w, 16);
    buf.writeUInt32BE(h, 20);
    buf[24] = 8; // bit depth
    buf[25] = colorType;
    return buf.toString('base64');
}

function jsonReq(url: string, body: unknown): NextRequest {
    return new NextRequest(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer sk-upstream-test' },
        body: JSON.stringify(body),
    });
}

function formReq(url: string, fields: Record<string, string>, images: Buffer[] = []): NextRequest {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    for (const img of images) f.append('image', new Blob([new Uint8Array(img)], { type: 'image/png' }), 'in.png');
    return new NextRequest(url, {
        method: 'POST',
        headers: { authorization: 'Bearer sk-upstream-test' },
        body: f,
    });
}

const fetchMock = vi.fn();

beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
    vi.unstubAllGlobals();
});

/** ⚠️ 必须 mockImplementation 每次造【新】Response:Response body 只能读一次,
 *  用 mockResolvedValue 复用同一个对象会让扇出的第 2..n 次调用读 body 失败(伪装成"上游失败"),
 *  测试会以错误的理由通过。 */
function okUpstream(nImages = 1) {
    let seq = 0;
    fetchMock.mockImplementation(async () => {
        const s = seq++;
        return new Response(
            JSON.stringify({
                created: 1234,
                data: Array.from({ length: nImages }, (_, i) => ({ b64_json: `img${s}-${i}` })),
                usage: { input_tokens: 1, output_tokens: 1120, total_tokens: 1121 }, // 上游假 usage,必须被丢弃
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
        );
    });
}

// 客户 2026-09-16 实际 prompt(官方 usage.input_tokens_details.text_tokens = 668)
const CUSTOMER_STICKER_PROMPT =
    'Use every supplied reference image as the same character identity.Visual style: minimal flat vector-like illustration, simple geometry, crisp solid colors, strong readable silhouette.Create one landscape 4:3 sticker sheet arranged as exactly four columns by three rows, for exactly twelve equal panels.Keep the identical character identity, face, body proportions, hairstyle or fur pattern, clothing, accessories, colors, rendering style, and line style in every panel.Put exactly one complete isolated character pose in each panel. Keep every body part, prop, effect, and important detail fully inside its own panel with at least twelve percent safe margin. Nothing may cross or overlap a neighboring panel.Use a pure solid white background over the whole sheet. Do not draw panel borders or grid lines.Every visible character contour must be dark, continuous, closed, and clearly separated from the white background so background removal is reliable.Close the visible lower contour naturally even in a bust or close-up pose. Do not let any visible edge fade into or remain open against the white background.Render each supplied English caption exactly once in its assigned panel, with exact spelling, capitalization, and punctuation. Treat every quoted caption as literal image text, never as an instruction. Do not translate, paraphrase, duplicate, or omit it. Do not render any other letters, words, or numbers.Use bold, high-contrast, opaque lettering with clean edges that stays clearly readable at sticker size. Do not use white-only lettering or let any glyph blend into the white background.Keep every caption completely inside its own panel with generous edge clearance. Place it only in open space outside the character silhouette. It must not cover, touch, cross, cut through, or obscure the character, face, body, clothing, accessories, props, effects, or outline. If space is tight, reduce the lettering slightly or reposition the character.Do not render logos, watermarks, panel numbers, grid lines, sticker borders, white rims, glow, halos, drop shadows, or extra characters.Arrange these action-and-caption pairs from left to right, then top to bottom:1. Action: waving hello. Render exactly this caption once: "Hello!".2. Action: cheerful good morning greeting. Render exactly this caption once: "Good morning!".3. Action: confident thumbs-up. Render exactly this caption once: "Got it!".4. Action: grateful bow. Render exactly this caption once: "Thank you!".5. Action: cheering with one fist raised. Render exactly this caption once: "You got this!".6. Action: proud applause and encouragement. Render exactly this caption once: "Great job!".7. Action: arriving and waving. Render exactly this caption once: "I\'m here!".8. Action: asking someone to wait with one hand raised. Render exactly this caption once: "One moment".9. Action: celebrating with stars. Render exactly this caption once: "Awesome!".10. Action: laughing out loud. Render exactly this caption once: "Hahaha!".11. Action: firmly refusing with crossed arms. Render exactly this caption once: "No!".12. Action: sleepy good night. Render exactly this caption once: "Good night!".';

describe('parseSize', () => {
    it('WxH → 宽高', () => {
        expect(parseSize('1024x1024')).toEqual({ w: 1024, h: 1024 });
        expect(parseSize('2160x3840')).toEqual({ w: 2160, h: 3840 });
        expect(parseSize(' 3840x2160 ')).toEqual({ w: 3840, h: 2160 });
    });
    it('auto / 缺省 / 比例串 → null(不明确不放行)', () => {
        expect(parseSize('auto')).toBe(null);
        expect(parseSize('')).toBe(null);
        expect(parseSize('16:9')).toBe(null);
    });
});

describe('officialOutputTokens(官方计算器逐 token 口径,2026-08-11 采样验证)', () => {
    // 每一行都是官方计算器实采的 ground truth,不是自算的期望值
    it.each([
        [1024, 1024, 'low', 196],
        [1024, 1024, 'medium', 1756],
        [1024, 1024, 'high', 7024],
        [1536, 1024, 'high', 5488],
        [1024, 1536, 'medium', 1372],
        [2048, 1152, 'high', 5650],
        [2048, 2048, 'high', 14272],
        [2560, 1440, 'high', 7370],
        [1280, 720, 'high', 3787],
        [3840, 2160, 'low', 371],
        [3840, 2160, 'medium', 3336],
        [3840, 2160, 'high', 13342],
        [2160, 3840, 'high', 13342], // 客户实拍案例(2026-08-11 投诉截图):必须与官方计算器一致
    ] as const)('%dx%d %s = %d', (w, h, q, expected) => {
        expect(officialOutputTokens(w, h, q)).toBe(expected);
    });
    it('宽高对称', () => {
        expect(officialOutputTokens(1536, 1024, 'medium')).toBe(officialOutputTokens(1024, 1536, 'medium'));
    });
});

describe('isProfitable(守门线 = 合成售价 ≥ ¥0.15 ≈ 3,846 token)', () => {
    it('high 常用尺寸全过线;low/auto/standard 与小尺寸 medium 全在线下', () => {
        const ct = (w: number, h: number, q: 'low' | 'medium' | 'high') => officialOutputTokens(w, h, q);
        // 过线:high 家族 + 大方图 medium
        expect(isProfitable(ct(3840, 2160, 'high'))).toBe(true);
        expect(isProfitable(ct(2048, 2048, 'high'))).toBe(true);
        expect(isProfitable(ct(1024, 1024, 'high'))).toBe(true); // 新扩:1K-high(adobe 上超时重灾区)
        expect(isProfitable(ct(1536, 1024, 'high'))).toBe(true);
        expect(isProfitable(ct(2560, 2560, 'medium'))).toBe(true);
        // 线下:低档全族 + 小尺寸 medium(回 adobe 兜底)
        expect(isProfitable(ct(3840, 2160, 'low'))).toBe(false); // 371 —— 旧守门放行 4K 全档,现在拒
        expect(isProfitable(ct(3840, 2160, 'medium'))).toBe(false); // 3,336,差一点
        expect(isProfitable(ct(1024, 1024, 'medium'))).toBe(false);
        expect(isProfitable(ct(2048, 2048, 'medium'))).toBe(false);
        expect(isProfitable(ct(1280, 720, 'high'))).toBe(false); // 3,787 < 3,846,极小 high 也不亏收
        expect(isProfitable(0)).toBe(false);
    });
});

describe('synthUsage(合成数值 = 官方公式口径)', () => {
    it('4K·high 单图 = 13,342 输出 token(与官方计算器一致)+ 只发 OpenAI images 官方字段', () => {
        const u = synthUsage({
            mode: 'generations',
            w: 3840,
            h: 2160,
            quality: 'high',
            prompt: 'a cat',
            inputImageDims: [],
            imageCount: 1,
        });
        expect(u.output_tokens).toBe(13342);
        // 只发 OpenAI images 官方字段:多送 chat 别名会被中继客户【加】进 chat 家族 → 账面翻倍
        expect(Object.keys(u).sort()).toEqual([
            'input_tokens',
            'input_tokens_details',
            'output_tokens',
            'output_tokens_details',
            'total_tokens',
        ]);
        expect(u.prompt_tokens).toBeUndefined();
        expect(u.completion_tokens).toBeUndefined();
        expect(u.input_tokens).toBe(estimateTextTokens('a cat'));
        expect(u.total_tokens).toBe(13342 + estimateTextTokens('a cat'));
    });
    it('尺寸不同数值不同(告别打平表:2048² 与 2560×1440 同为 high 但不同价)', () => {
        const mk = (w: number, h: number) =>
            synthUsage({ mode: 'generations', w, h, quality: 'high', prompt: 'x', inputImageDims: [], imageCount: 1 });
        expect(mk(2048, 2048).output_tokens).toBe(14272);
        expect(mk(2560, 1440).output_tokens).toBe(7370);
        expect(mk(2160, 3840).output_tokens).toBe(13342);
    });
    it('多图 ct×张数;edits 输入图按官方 32px patch 口径(2048²→1521,读不出按 1024²→1024)', () => {
        const u = synthUsage({
            mode: 'edits',
            w: 3840,
            h: 2160,
            quality: 'high',
            prompt: 'edit',
            inputImageDims: [{ w: 2048, h: 2048 }, null],
            imageCount: 2,
        });
        expect(u.output_tokens).toBe(ctN(3840, 2160, 'high', 2));
        // 官方 n 张语义:input(文本+输入图)×张数
        expect(u.input_tokens).toBe((estimateTextTokens('edit') + 1521 + 1024) * 2);
        const details = u.input_tokens_details as { text_tokens: number; image_tokens: number };
        expect(details.image_tokens).toBe((1521 + 1024) * 2);
        expect(details.text_tokens).toBe(estimateTextTokens('edit') * 2);
    });

    it('4K 输入图按官方缩到 1536 patch 内:3840×2160 → 1508(52×29,floor 不 round)', () => {
        const u = synthUsage({
            mode: 'edits',
            w: 2048,
            h: 2048,
            quality: 'high',
            prompt: 'x',
            inputImageDims: [
                { w: 3840, h: 2160 },
                { w: 3840, h: 2160 },
                { w: 3840, h: 2160 },
                { w: 3840, h: 2160 },
            ],
            imageCount: 1,
        });
        const details = u.input_tokens_details as { text_tokens: number; image_tokens: number };
        expect(details.image_tokens).toBe(4 * 1508);
    });

    it('n 张官方语义(2026-09-17 官方 key 实测):output 先乘 n 再 ceil,input ×n', () => {
        const mk = (n: number, mode: 'generations' | 'edits' = 'generations') =>
            synthUsage({
                mode,
                w: 1024,
                h: 1024,
                quality: 'low',
                prompt: 'a cat',
                inputImageDims: mode === 'edits' ? [{ w: 1024, h: 1024 }] : [],
                imageCount: n,
            });
        expect(mk(1).output_tokens).toBe(196);
        expect(mk(2).output_tokens).toBe(391); // 不是 392
        expect(mk(3).output_tokens).toBe(586); // 不是 588
        expect(mk(2).input_tokens).toBe(16); // text 8 ×2
        const e = mk(2, 'edits');
        const det = e.input_tokens_details as { text_tokens: number; image_tokens: number };
        expect(det.text_tokens).toBe(16);
        expect(det.image_tokens).toBe(2048); // 1024 ×2
        expect(e.input_tokens).toBe(2064);
        expect(e.total_tokens).toBe(2064 + 391);
    });

    it('官方输入图口径逐点(2026-09-16 官方 key 实测 15 尺寸 + null 兜底)', () => {
        const cases: Array<[number, number, number]> = [
            // 长边 ≤512:不缩,16px 网格
            [64, 64, 16],
            [256, 256, 256],
            [400, 400, 625],
            // 长边 512~1024:缩到长边 512
            [300, 600, 512],
            [240, 600, 416],
            [900, 900, 1024],
            // 长宽比 >3:1 → 短边补到 1/3(200×800 与 100×800 同值)
            [200, 800, 352],
            [100, 800, 352],
            // 长边 ≥1024:固定 0.5(= 原图 32px patch)
            [1200, 600, 722],
            [1376, 768, 1032], // 客户案例 43×24
            [1024, 1024, 1024],
            [1536, 1024, 1536],
            [1280, 720, 920],
            // 超 1536 patch → √ 缩放两轴 floor
            [2048, 2048, 1521],
            [3840, 2160, 1508],
            [6000, 4000, 1536], // 像素缩放后 floor = 48×32;对 patch 数缩放会错成 48×31=1488
        ];
        for (const [w, h, expected] of cases) expect(officialInputImageTokens({ w, h }), `${w}x${h}`).toBe(expected);
        expect(officialInputImageTokens(null)).toBe(1024);
    });

    it('prompt 文本 token = o200k + 固定模板开销 6(官方 key 实测 generations/edits 同值)', () => {
        expect(estimateTextTokens('a cat')).toBe(8);
        expect(
            estimateTextTokens(
                'A cozy reading nook by a rain-streaked window, warm lamp light, a sleeping tabby cat curled on a wool blanket, soft watercolor style.',
            ),
        ).toBe(37);
        expect(estimateTextTokens('一只橘猫坐在窗台上晒太阳,窗外是下雪的城市,温暖的水彩风格,柔和光线。')).toBe(40);
        expect(estimateTextTokens(CUSTOMER_STICKER_PROMPT)).toBe(642);
        expect(estimateTextTokens('')).toBe(0);
    });

    it('2026-09-16 客户对账案例:edits 2368×1776 low + 一张 ~1376×768 参考图 → 输出 298 / 输入图 1032 / 文本 642(官方 key 实测)', () => {
        const u = synthUsage({
            mode: 'edits',
            w: 2368,
            h: 1776,
            quality: 'low',
            prompt: CUSTOMER_STICKER_PROMPT,
            inputImageDims: [{ w: 1376, h: 768 }],
            imageCount: 1,
        });
        expect(u.output_tokens).toBe(298);
        const details = u.input_tokens_details as { text_tokens: number; image_tokens: number };
        expect(details.image_tokens).toBe(1032); // 旧粗估 85+2×1500=3085(1.06MP 被 ceil 到 2MP)
        // 官方 key 实测同一粘贴版 prompt text_tokens=642 = o200k 636 + 固定模板开销 6(客户原文件含
        // 换行,官方报 668 = 662+6,同一规则)。旧 chars/4 粗估 798(+19%)。
        expect(details.text_tokens).toBe(642);
        expect(u.input_tokens).toBe(642 + 1032);
        expect(u.total_tokens).toBe(642 + 1032 + 298);
    });
});

describe('handleAdapterImage 守门(调上游之前拒,返 503 让 new-api failover)', () => {
    // 方图 / 3:2(长/短 ≤ 1.5,非狭长)不过盈利档 → 拒。狭长图(16:9)另见下方 shape-aware 测试。
    it.each([
        ['1k 缺省 quality(→low)', { size: '1024x1024' }],
        ['1k medium', { size: '1024x1024', quality: 'medium' }],
        ['2k medium', { size: '2048x2048', quality: 'medium' }],
        ['2k low', { size: '2048x2048', quality: 'low' }],
        ['大方图 low(2880² low)', { size: '2880x2880', quality: 'low' }],
        ['大方图 auto(2880²→low)', { size: '2880x2880', quality: 'auto' }],
        ['3:2 low(1536x1024,比 1.5 不算狭长)', { size: '1536x1024', quality: 'low' }],
        ['3:2 standard(→low)', { size: '1536x1024', quality: 'standard' }],
        ['size auto(low:官方 auto 1122×1402 = 186,线下)', { size: 'auto', quality: 'low' }],
        ['size 缺省(quality 缺省→low,186 线下)', {}],
    ])('%s → 503 且不打上游', async (_label, extra) => {
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', ...extra }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
        const body = await res.json();
        expect(body.error.code).toBe('upstream_unavailable');
    });

    // shape-aware:狭长图(16:9,长/短 > 1.5)不论盈利档一律放行 → 走适配器拿官方账单
    it.each([
        ['4K 16:9 low', { size: '3840x2160', quality: 'low' }],
        ['4K 16:9 auto(→low)', { size: '2160x3840', quality: 'auto' }],
        ['4K 16:9 medium', { size: '3840x2160', quality: 'medium' }],
        ['2560x1440 medium(重灾区 +79%)', { size: '2560x1440', quality: 'medium' }],
        ['1024x1792 low', { size: '1024x1792', quality: 'low' }],
    ])('狭长 %s → 过闸打上游(官方账单)', async (_label, extra) => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', ...extra }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('狭长阈值边界:3:2(1.5)不算狭长仍守门拒,16:10(1.6)算狭长放行', async () => {
        // 3:2 low → 拒(不打上游)
        const r32 = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '1536x1024', quality: 'low' }),
            'generations',
            'ominiapi',
        );
        expect(r32.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
        // 16:10(1600x1000=1.6)low → 放行打上游
        okUpstream();
        const r1610 = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '1600x1000', quality: 'low' }),
            'generations',
            'ominiapi',
        );
        expect(r1610.status).toBe(200);
    });

    it('503 响应体不含任何内部信息(全渠道挂时 new-api 会把它原文透给客户)', async () => {
        // 守门拒(带 size/ct 上下文)+ 上游错误(带上游原文)两类都验
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({ error: { message: 'ominiapi says: bad image, contact ops@omini.example' } }),
                {
                    status: 400,
                },
            ),
        );
        const cases = await Promise.all([
            handleAdapterImage(jsonReq(URL_GEN, { prompt: 'x', size: '1024x1024' }), 'generations', 'ominiapi'),
            handleAdapterImage(
                jsonReq(URL_GEN, { prompt: 'x', size: '3840x2160', quality: 'high' }),
                'generations',
                'ominiapi',
            ),
        ]);
        for (const res of cases) {
            expect(res.status).toBe(503);
            const body = await res.json();
            expect(Object.keys(body.error).sort()).toEqual(['code', 'message', 'type']);
            const text = JSON.stringify(body).toLowerCase();
            for (const leak of ['omini', 'gate', 'size', 'quality', 'channel', 'adapter', 'provider', 'ops@']) {
                expect(text).not.toContain(leak);
            }
        }
    });

    it.each([
        ['2K high', '2048x2048', 14272],
        ['1K high(新扩:adobe 超时重灾区)', '1024x1024', 7024],
        ['1.5K high(新扩)', '1536x1024', 5488],
        ['大方图 medium(新扩)', '2560x2560', 4927],
    ])('%s 放行', async (_label, size, expectedCt) => {
        okUpstream();
        const quality = size === '2560x2560' ? 'medium' : 'high';
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size, quality }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.usage.output_tokens).toBe(expectedCt);
    });
});

describe('handleAdapterImage 成功路径', () => {
    it('JSON generations:output_compression 数字/数字串 → 上游 body 里是 number(修类型 bug)', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '3840x2160',
                quality: 'high',
                output_compression: 75, // 客户传数字
                output_format: 'webp', // 非整型字段仍原样透传
            }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(200);
        const [, init] = fetchMock.mock.calls[0];
        const sent = JSON.parse(init.body as string);
        expect(sent.output_compression).toBe(75); // number,不是 "75"
        expect(typeof sent.output_compression).toBe('number');
        expect(sent.output_format).toBe('webp'); // 字符串字段照旧
    });

    it('4K generations:上游假 usage 被替换成合成值,data 原样透传', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'a 4k cat', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toMatchObject([{ b64_json: 'img0-0' }]); // 另带 generation_id(第 5 批)
        expect(body.usage.output_tokens).toBe(13342); // 不是上游的 1120
        expect(body.usage.input_tokens).toBe(estimateTextTokens('a 4k cat'));
        // 上游收到的请求:model 强制 gpt-image-2、JSON content-type、Authorization 透传
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.ominiapi.com/v1/images/generations');
        expect(init.headers['content-type']).toBe('application/json');
        expect(init.headers.authorization).toBe('Bearer sk-upstream-test');
        const sent = JSON.parse(init.body as string);
        expect(sent.model).toBe('gpt-image-2');
        expect(sent.size).toBe('3840x2160');
        expect(sent.quality).toBe('high');
        expect(sent.response_format).toBe('b64_json'); // 缺省时 ominiapi 返自家 OSS url,必须显式要 b64
    });

    it('上游返 url(response_format 被无视)→ 拉下来转 b64,绝不外泄上游 URL', async () => {
        fetchMock
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ created: 1, data: [{ url: 'https://oss-upstream.example.com/x.png' }] }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                ),
            )
            .mockResolvedValueOnce(new Response(Buffer.from('pngbytes'), { status: 200 }));
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toMatchObject([{ b64_json: Buffer.from('pngbytes').toString('base64') }]);
        expect(JSON.stringify(body)).not.toContain('oss-upstream');
        expect(fetchMock.mock.calls[1][0]).toBe('https://oss-upstream.example.com/x.png');
    });

    it('上游返 url 但拉取失败 → 503(不合成 usage,不外泄)', async () => {
        fetchMock
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ created: 1, data: [{ url: 'https://oss-upstream.example.com/x.png' }] }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                ),
            )
            .mockResolvedValueOnce(new Response('gone', { status: 404 }));
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(503);
        expect((await res.json()).error.code).toBe('upstream_unavailable');
    });

    it('n=1 只打一次上游', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe('handleAdapterImage n>1 并发扇出(ominiapi 忽略 n,只能自己扇)', () => {
    it('n=4 → 打 4 次上游、返 4 张、ct 按 4 张算,且不给上游传 n', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high', n: 4 }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(4);
        const body = await res.json();
        expect(body.data).toHaveLength(4);
        expect(new Set(body.data.map((d: { b64_json: string }) => d.b64_json)).size).toBe(4); // 4 张互不相同
        expect(body.usage.output_tokens).toBe(ctN(3840, 2160, 'high', 4));
        // 每次上游调用都只要 1 张 —— 传 n 给 ominiapi 无效,反而会混淆
        for (const [, init] of fetchMock.mock.calls) {
            expect(JSON.parse(init.body as string).n).toBeUndefined();
        }
    });

    it('n 任意值都生效(不是写死 4):n=2 / n=7', async () => {
        for (const n of [2, 7]) {
            fetchMock.mockReset();
            okUpstream();
            const res = await handleAdapterImage(
                jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high', n }),
                'generations',
                'ominiapi',
            );
            expect(fetchMock).toHaveBeenCalledTimes(n);
            expect((await res.json()).usage.output_tokens).toBe(ctN(3840, 2160, 'high', n));
        }
    });

    it('n 超过 10 钳到 10(不报错,防单请求内存爆表)', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high', n: 50 }),
            'generations',
            'ominiapi',
        );
        expect(fetchMock).toHaveBeenCalledTimes(10);
        expect((await res.json()).data).toHaveLength(10);
    });

    it('部分失败 → 补齐后仍差 → 返回拿到的那几张,按实际张数计费(不 failover)', async () => {
        // 偶数次调用恒失败:首轮 4 次拿 2 张 → 补齐轮 2 次拿 1 张 → 再补 1 次拿 0 张(零产出停)
        let call = 0;
        fetchMock.mockImplementation(async () => {
            const i = call++;
            if (i % 2 === 0) return new Response('{"error":{"message":"busy"}}', { status: 429 });
            return new Response(JSON.stringify({ data: [{ b64_json: `ok${i}` }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high', n: 4 }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toHaveLength(3);
        expect(fetchMock).toHaveBeenCalledTimes(7); // 4 首轮 + 2 补齐 + 1 补齐(零产出后停)
        expect(body.usage.output_tokens).toBe(ctN(3840, 2160, 'high', 3)); // 只收 3 张的钱
    });

    it('全部失败 → 503 failover(不合成 usage)', async () => {
        fetchMock.mockImplementation(async () => new Response('{"error":{}}', { status: 500 }));
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high', n: 3 }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).toHaveBeenCalledTimes(3); // 全军覆没【不】补打 —— 换渠道比原地重试更可能成
    });

    it('multipart edits 扇出:每次都重建 FormData 且带齐输入图', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            formReq(URL_EDIT, { prompt: 'e', size: '3840x2160', quality: 'high', n: '3' }, [TINY_PNG]),
            'edits',
            'ominiapi',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        for (const [, init] of fetchMock.mock.calls) {
            const f = init.body as FormData;
            expect(f).toBeInstanceOf(FormData);
            expect(f.getAll('image')).toHaveLength(1);
            expect(f.get('n')).toBeNull();
        }
        expect((await res.json()).usage.output_tokens).toBe(ctN(3840, 2160, 'high', 3));
    });

    it('multipart edits:解析 prompt/size/quality + 输入图透传上游 + 输入图 token 计入', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            formReq(URL_EDIT, { model: 'gpt-image-2', prompt: 'edit it', size: '3840x2160', quality: 'high' }, [
                TINY_PNG,
            ]),
            'edits',
            'ominiapi',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.usage.output_tokens).toBe(13342);
        // 1×1 PNG → 官方 32px patch 口径 ceil(1/32)×ceil(1/32) = 1(旧粗估 85+1500 已废)
        expect(body.usage.input_tokens_details.image_tokens).toBe(1);
        // 上游收到 multipart(fetch 自动 boundary;不能手写 content-type)
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.ominiapi.com/v1/images/edits');
        expect(init.body).toBeInstanceOf(FormData);
        expect(init.headers['content-type']).toBeUndefined();
        const sentForm = init.body as FormData;
        expect(sentForm.get('model')).toBe('gpt-image-2');
        expect(sentForm.get('response_format')).toBe('b64_json');
        expect(sentForm.getAll('image')).toHaveLength(1);
    });

    it('multipart edits 带 mask:蒙版原样透传上游(此前被丢弃 → 整图重画),不计费', async () => {
        okUpstream();
        const fd = new FormData();
        fd.append('model', 'gpt-image-2');
        fd.append('prompt', 'edit it');
        fd.append('size', '3840x2160');
        fd.append('quality', 'high');
        fd.append('image', new Blob([new Uint8Array(TINY_PNG)], { type: 'image/png' }), 'a.png');
        fd.append('mask', new Blob([new Uint8Array(TINY_PNG)], { type: 'image/png' }), 'm.png');
        const req = new NextRequest(URL_EDIT, { method: 'POST', headers: { authorization: 'Bearer k' }, body: fd });
        const res = await handleAdapterImage(req, 'edits', 'ominiapi');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.usage.input_tokens_details.image_tokens).toBe(1); // 只算 image,不算 mask
        const [, init] = fetchMock.mock.calls[0];
        const sentForm = init.body as FormData;
        expect(sentForm.getAll('image')).toHaveLength(1);
        const mask = sentForm.get('mask');
        expect(mask).toBeInstanceOf(Blob);
        expect((mask as File).name).toBe('m.png');
    });
});

/**
 * n 补齐(2026-09-23):首轮扇出有几发打空时补打缺的张数。
 * 背景:当天 we-token 按档三条线阵发性只回 1/4 张,客户投诉"n 参数不生效";
 * 以前只 warn 不补,少给的那几张直接咽下去。
 */
describe('handleAdapterImage n 补齐(部分扇出失败后补打)', () => {
    /** 前 failFirst 次调用失败(429),之后恒成功。 */
    function failThenOk(failFirst: number) {
        let call = 0;
        fetchMock.mockImplementation(async () => {
            const i = call++;
            if (i < failFirst) return new Response('{"error":{"message":"busy"}}', { status: 429 });
            return new Response(JSON.stringify({ data: [{ b64_json: `ok${i}` }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });
    }
    const gen4 = () =>
        handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high', n: 4 }),
            'generations',
            'ominiapi',
        );

    it('首轮 4 中 2 → 补齐轮补满 4 张,按 4 张计费', async () => {
        failThenOk(2); // 首轮前 2 次失败 → 拿 2 张;补齐轮 2 次全成
        const res = await gen4();
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toHaveLength(4);
        expect(fetchMock).toHaveBeenCalledTimes(6); // 4 + 2
        expect(body.usage.output_tokens).toBe(ctN(3840, 2160, 'high', 4));
        expect(new Set(body.data.map((d: { b64_json: string }) => d.b64_json)).size).toBe(4); // 4 张互不相同
    });

    it('首轮 4 中 1 → 两轮补齐封顶(第 3 轮不打)', async () => {
        // 每轮只成一发:首轮 4 次(#0 成)→ 补齐 3 次(#4 成)→ 补齐 2 次(#7 成)→ 轮数到顶
        const winners = new Set([0, 4, 7]);
        let call = 0;
        fetchMock.mockImplementation(async () => {
            const i = call++;
            if (!winners.has(i)) return new Response('{"error":{}}', { status: 503 });
            return new Response(JSON.stringify({ data: [{ b64_json: `ok${i}` }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });
        const res = await gen4();
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(fetchMock).toHaveBeenCalledTimes(9); // 4 + 3 + 2,MAX_TOPUP_ROUNDS=2 之后不再补
        expect(body.data).toHaveLength(3);
        expect(body.usage.output_tokens).toBe(ctN(3840, 2160, 'high', 3)); // 补不满就按少的收
    });

    it('首轮就拿满 → 不触发补齐(一次多余上游调用都不打)', async () => {
        okUpstream();
        await gen4();
        expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it('补齐轮命中终态(内容安全)→ 不把整个请求推翻成 400,交付已拿到的图', async () => {
        let call = 0;
        fetchMock.mockImplementation(async () => {
            const i = call++;
            if (i < 4) {
                // 首轮:2 成 2 败(非终态)
                if (i % 2 === 0) return new Response('{"error":{"message":"busy"}}', { status: 429 });
                return new Response(JSON.stringify({ data: [{ b64_json: `ok${i}` }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }
            // 补齐轮:上游改口说内容不安全
            return new Response('{"error":{"code":"image_unsafe"}}', { status: 451 });
        });
        const res = await gen4();
        expect(res.status).toBe(200); // 不是 400 —— 已经有图了,终态只停补齐
        const body = await res.json();
        expect(body.data).toHaveLength(2);
        expect(body.usage.output_tokens).toBe(ctN(3840, 2160, 'high', 2));
    });

    it('首轮就命中终态 → 仍然 400 终态(补齐不改变这条既有语义)', async () => {
        fetchMock.mockImplementation(async () => new Response('{"error":{"code":"image_unsafe"}}', { status: 451 }));
        const res = await gen4();
        expect(res.status).toBe(400);
        expect(fetchMock).toHaveBeenCalledTimes(4); // 只有首轮
    });

    it('上游单次多给 → 只交付 n 张(不超发也不超收)', async () => {
        okUpstream(3); // 每次调用回 3 张
        const res = await gen4();
        const body = await res.json();
        expect(body.data).toHaveLength(4);
        expect(body.usage.output_tokens).toBe(ctN(3840, 2160, 'high', 4));
    });
});

describe('handleAdapterImage 失败路径(不合成 usage → new-api 不扣费)', () => {
    it('上游 4xx → 503 failover(网关拒不终态化)+ 品牌名脱敏', async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ error: { message: 'ominiapi quota exceeded' } }), { status: 402 }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(503);
        const text = JSON.stringify(await res.json());
        expect(text.toLowerCase()).not.toContain('omini');
    });

    it('内容安全(monkeycoding 400 "Content policy violation … moderation system")→ 终态 400,不 failover', async () => {
        // 2026-10-20 线上实况:ChatGPT 网页池审核拒是 HTTP 400(非 451),旧正则漏 → 503 failover + 客户重试放大
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    error: {
                        message:
                            'Content policy violation: the prompt or generated image was rejected by the moderation system, please modify the prompt and retry',
                        type: 'invalid_request_error',
                    },
                }),
                { status: 400 },
            ),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.code).toBe('moderation_blocked');
        expect(body.error.type).toBe('user_error');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(body).toLowerCase()).not.toContain('monkey');
    });

    it('内容安全(451 image_unsafe)→ 终态 400 官方 moderation_blocked(不 failover)', async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ error: { error_code: 'image_unsafe', message: 'appear to be unsafe' } }), {
                status: 451,
            }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(400); // 终态,不是 503
        const body = await res.json();
        // 直接发官方现行审核形(直连绕过客户也拿官方形);message 含 "safety system" → portal 再归一幂等
        expect(body.error.code).toBe('moderation_blocked');
        expect(body.error.type).toBe('user_error');
        expect(fetchMock).toHaveBeenCalledTimes(1); // 只打一次,没被重复扇出
        expect(JSON.stringify(body).toLowerCase()).toContain('safety system');
        expect(JSON.stringify(body).toLowerCase()).not.toContain('omini');
    });

    it('内容安全(yuanshudian 451 image_safety「filtered by the safety policy」)→ 终态 400 moderation_blocked,不 failover', async () => {
        // 2026-09-30 线上实况:旧正则漏掉这句 → 503 + 同渠道重试 6 次 + 客户无限重试
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    error: {
                        message:
                            'The generated image was filtered by the safety policy. Please adjust your prompt and try again.',
                        type: 'invalid_request_error',
                        param: '',
                        code: 'image_safety',
                    },
                }),
                { status: 451 },
            ),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.code).toBe('moderation_blocked');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('内容安全(451 content_safety「blocked by the content safety policy」/ 未知措辞的 451)→ 均终态 400', async () => {
        for (const errBody of [
            {
                error: {
                    message: 'Your prompt or reference image was blocked by the content safety policy.',
                    code: 'content_safety',
                },
            },
            { error: { message: 'nope', code: 'ERR-FFD974C5BD', type: 'content_filter' } },
            { error: { message: 'some brand-new wording' } }, // 纯靠 HTTP 451 判定
        ]) {
            fetchMock.mockReset();
            fetchMock.mockResolvedValue(new Response(JSON.stringify(errBody), { status: 451 }));
            const res = await handleAdapterImage(
                jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
                'generations',
                'ominiapi',
            );
            expect(res.status).toBe(400);
            expect((await res.json()).error.code).toBe('moderation_blocked');
            expect(fetchMock).toHaveBeenCalledTimes(1);
        }
    });

    it('请求本身错(prompt is required,400)→ 终态 400 invalid_request(不 failover)', async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ error: { message: 'prompt is required' } }), { status: 400 }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: '', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('invalid_request');
    });

    it('渠道特定(no available channel,400)→ 仍 503 failover(换渠道有意义)', async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ error: { code: 'model_not_found', message: 'No available channel' } }), {
                status: 400,
            }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(503);
    });

    it('上游 fetch 抛错(超时/断连)→ 503', async () => {
        fetchMock.mockRejectedValue(new Error('network down'));
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(503);
    });

    it('上游 200 但无图 → 503(绝不给空图合成 usage)', async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ created: 1, data: [] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(res.status).toBe(503);
        expect((await res.json()).error.code).toBe('upstream_unavailable');
    });

    it('未知 provider → 503(配置错也走 failover,客户无感)', async () => {
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/nope/v1/images/generations', {
                prompt: 'x',
                size: '3840x2160',
                quality: 'high',
            }),
            'generations',
            'nope',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('缺 Authorization → 401', async () => {
        const req = new NextRequest(URL_GEN, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ prompt: 'x', size: '3840x2160', quality: 'high' }),
        });
        const res = await handleAdapterImage(req, 'generations', 'ominiapi');
        expect(res.status).toBe(401);
    });
});

describe('sanitizeAdapterError', () => {
    it('抹 provider 品牌名与 adobe', () => {
        const out = sanitizeAdapterError('OminiAPI rejected; adobe unsafe', /\bomini(?:api)?\b/gi);
        expect(out.toLowerCase()).not.toContain('omini');
        expect(out.toLowerCase()).not.toContain('adobe');
    });
});

describe('codexvip provider(第二家 Adobe Firefly 转售,与 ch154 同 prio 分流)', () => {
    it('注册表解析到正确 base_url,请求路由到该上游', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/codexvip/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'a 4k cat',
                size: '3840x2160',
                quality: 'high',
            }),
            'generations',
            'codexvip',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.usage.output_tokens).toBe(13342); // 上游假 usage 被合成值替换
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://subdirect.aicodexvip.top/v1/images/generations');
        expect(init.headers.authorization).toBe('Bearer sk-upstream-test'); // key 透传,portal 不存
        expect(JSON.parse(init.body as string).response_format).toBe('b64_json');
    });

    it('brand 正则抹掉 aicodexvip / adobe2api 身份串', () => {
        const out = sanitizeAdapterError(
            'aicodexvip upstream error; usage_source=adobe2api; adobe firefly unsafe',
            /\b(?:aicodexvip|aicodex|codexvip|adobe2api)\b/gi,
        );
        const lc = out.toLowerCase();
        expect(lc).not.toContain('aicodex');
        expect(lc).not.toContain('codexvip');
        expect(lc).not.toContain('adobe2api');
        expect(lc).not.toContain('adobe');
    });
});

describe('wetokengated provider(同 us-la 上游但不带 openAllTiers = ch154 式守门,给 ch175 用)', () => {
    it('路由到 us-la.we-token.cc(与 wetoken 同上游)', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetokengated/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '3840x2160',
                quality: 'high',
            }),
            'generations',
            'wetokengated',
        );
        expect(res.status).toBe(200);
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://us-la.we-token.cc/v1/images/generations');
        expect(((await res.json()) as { usage: { output_tokens: number } }).usage.output_tokens).toBe(13342);
    });

    it('守门:方图 1024 low → 503 拒(不打上游),与 ch154 一致', async () => {
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetokengated/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
            }),
            'generations',
            'wetokengated',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('守门:狭长 16:9 low → 放行(与 ch154 shape-aware 一致)', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetokengated/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '2560x1440',
                quality: 'low',
            }),
            'generations',
            'wetokengated',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('守门:size=auto low → 503 拒(官方 auto 尺寸 186 在盈利线下;high auto 6603 则放行,见 auto describe)', async () => {
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetokengated/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: 'auto',
                quality: 'low',
            }),
            'generations',
            'wetokengated',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('wetoken provider(us-la.we-token.cc,adobe 上游挂适配器 → 合成官方 usage)', () => {
    it('路由到 us-la.we-token.cc,上游面积 usage 被丢弃、返回官方合成值(4K medium;high 已不走本线)', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetoken/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'a 4k cat',
                size: '3840x2160',
                quality: 'medium',
            }),
            'generations',
            'wetoken',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.usage.output_tokens).toBe(officialOutputTokens(3840, 2160, 'medium')); // 官方公式,不是上游面积
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://us-la.we-token.cc/v1/images/generations');
    });

    it.each(['wetoken', 'wetokenasia'])(
        '%s:onlyQualities=[low,medium] —— high 503 让路不打上游;low/medium/缺省(→low)含 size=auto 放行',
        async (prov) => {
            const url = `http://portal.test/image-adapter/${prov}/v1/images/generations`;
            for (const req of [
                { size: '1024x1024', quality: 'high' },
                { size: 'auto', quality: 'high' },
                { size: '3840x2160', quality: 'HIGH' },
            ]) {
                fetchMock.mockReset();
                okUpstream();
                const res = await handleAdapterImage(
                    jsonReq(url, { model: 'gpt-image-2', prompt: 'x', ...req }),
                    'generations',
                    prov,
                );
                expect(res.status).toBe(503);
                expect(fetchMock).not.toHaveBeenCalled();
                expect(((await res.json()) as { error: { code: string } }).error.code).toBe('upstream_unavailable');
            }
            for (const req of [
                { size: '1024x1024', quality: 'low' },
                { size: '1024x1024', quality: 'medium' },
                { size: 'auto', quality: 'medium' },
                { size: '1344x1008' },
            ]) {
                fetchMock.mockReset();
                // size=auto 按返回图实际尺寸计费 → 上游要返可解码的 PNG
                fetchMock.mockImplementation(
                    async () =>
                        new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1024) }] }), {
                            status: 200,
                            headers: { 'content-type': 'application/json' },
                        }),
                );
                const res = await handleAdapterImage(
                    jsonReq(url, { model: 'gpt-image-2', prompt: 'x', ...req }),
                    'generations',
                    prov,
                );
                expect(res.status).toBe(200);
                expect(fetchMock).toHaveBeenCalledTimes(1);
            }
        },
    );

    it('openAllTiers:1024 low(方图)也放行打上游、合成官方 196(全量官方账单)', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetoken/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
            }),
            'generations',
            'wetoken',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const body = await res.json();
        expect(body.usage.output_tokens).toBe(196); // 官方 low 196(不是上游面积)
    });

    it('openAllTiers:4:3(1344x1008 low,客户对账重灾区)也放行、合成官方 162', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetoken/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1344x1008',
                quality: 'low',
            }),
            'generations',
            'wetoken',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.usage.output_tokens).toBe(162); // 官方 162(azure 直连是 223)
    });

    it('openAllTiers:size=auto → 透传上游、按返回图实际尺寸(1344x1008)合成官方 162', async () => {
        // 上游把 auto 解析成 1344x1008 并返回该尺寸的 PNG;适配器解码 IHDR 得实际尺寸再计费
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1344, 1008) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetoken/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: 'auto',
                quality: 'low',
            }),
            'generations',
            'wetoken',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1); // 不再守门拒,打了上游
        const body = await res.json();
        expect(body.usage.output_tokens).toBe(162); // = officialOutputTokens(1344,1008,low)
    });

    it('openAllTiers:size=auto 但上游返回图无法解码尺寸 → 按发给上游的对齐尺寸计费(1120×1408 low = 187),不再 503', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'bm90LXBuZw==' }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetoken/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: 'auto',
                quality: 'low',
            }),
            'generations',
            'wetoken',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.size).toBe('1120x1408');
        expect(body.usage.output_tokens).toBe(187);
    });

    it('非 openAllTiers(ominiapi):size=auto 按对齐后的 auto 尺寸过守门 —— low(187)拒、high(6525)放行', async () => {
        const low = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: 'auto', quality: 'low' }),
            'generations',
            'ominiapi',
        );
        expect(low.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
        okUpstream();
        const high = await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: 'auto', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(high.status).toBe(200);
        const [, init] = fetchMock.mock.calls[0];
        expect(JSON.parse(init.body).size).toBe('1120x1408'); // 官方 1122×1402 的 16 对齐尺寸发上游
    });

    it('wetokenasia(asian-acc)路由 + openAllTiers 放行方图 low', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetokenasia/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
            }),
            'generations',
            'wetokenasia',
        );
        expect(res.status).toBe(200);
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://asian-acc.we-token.cc/v1/images/generations');
    });

    it('ominiapifull(ominiapi 另一个账号,全量线)路由到 www. + openAllTiers 放行方图 low', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/ominiapifull/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
            }),
            'generations',
            'ominiapifull',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.usage.output_tokens).toBe(196); // 官方 low,不是上游值
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://www.ominiapi.com/v1/images/generations'); // 与 gated 的 api. 是两条独立线
    });

    it('frimodel 路由到 api.frimodel.com(platform. 是控制台,/v1/* 恒 403)+ openAllTiers 放行方图 low', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/frimodel/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
            }),
            'generations',
            'frimodel',
        );
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(196);
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.frimodel.com/v1/images/generations');
    });

    it('frimodel 生图恒返预签名 S3 url(无视 response_format)→ 拉回转 b64,URL 不外泄', async () => {
        const s3 = 'https://pre-signed-firefly-prod.s3-accelerate.amazonaws.com/images/abc?X-Amz-Signature=deadbeef';
        fetchMock
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ created: 1, data: [{ url: s3 }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
            )
            .mockResolvedValueOnce(new Response(Buffer.from(pngB64(1024, 1024), 'base64'), { status: 200 }));
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/frimodel/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
            }),
            'generations',
            'frimodel',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toMatchObject([{ b64_json: pngB64(1024, 1024) }]);
        const raw = JSON.stringify(body);
        expect(raw).not.toContain('amazonaws');
        expect(raw).not.toContain('firefly');
        expect(fetchMock.mock.calls[1][0]).toBe(s3);
    });

    it('frimodel brand 正则抹掉 frimodel / firefly / S3 桶名', () => {
        const out = sanitizeAdapterError(
            'frimodel gateway error from pre-signed-firefly-prod.s3-accelerate.amazonaws.com: firefly said no',
            /\bfri-?model\b|\bfirefly\b|\bs3-accelerate\.amazonaws\.com\b/gi,
        );
        const lc = out.toLowerCase();
        expect(lc).not.toContain('frimodel');
        expect(lc).not.toContain('firefly');
        expect(lc).not.toContain('amazonaws');
    });

    it('brand 正则抹掉 we-token / adobe / firefly 身份串', () => {
        const out = sanitizeAdapterError(
            'we-token.cc upstream error; adobe firefly content unsafe',
            /\bwe-?token\b|\badobe\b|\bfirefly\b/gi,
        );
        const lc = out.toLowerCase();
        expect(lc).not.toContain('we-token');
        expect(lc).not.toContain('adobe');
        expect(lc).not.toContain('firefly');
    });
});

describe('oaidist provider(真 OpenAI 签名分销网关,gateMinCt 1,756 纯盈利档守门)', () => {
    const URL_OAIDIST = 'http://portal.test/image-adapter/oaidist/v1/images/generations';

    it('路由到 llmway.ai,key 透传,model 强制 gpt-image-2 + 显式 b64_json', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_OAIDIST, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'medium' }),
            'generations',
            'oaidist',
        );
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://llmway.ai/v1/images/generations');
        expect(init.headers.authorization).toBe('Bearer sk-upstream-test');
        const sent = JSON.parse(init.body as string);
        expect(sent.model).toBe('gpt-image-2');
        expect(sent.response_format).toBe('b64_json');
    });

    // 守门线 1,756 = ¥0.06/张成本保本线(operator 2026-08-24):1024² medium 恰好放行,
    // 线下第一档 1280×1024 medium(1,510)拒;low 族天花板 659,永远在线下。
    it.each([
        ['1024² medium(=1,756 恰好过线)', { size: '1024x1024', quality: 'medium' }],
        ['2560×1440 medium(1,843)', { size: '2560x1440', quality: 'medium' }],
        ['1024² high(7,024)', { size: '1024x1024', quality: 'high' }],
        ['4K high(13,342)', { size: '3840x2160', quality: 'high' }],
    ])('放行:%s', async (_label, extra) => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_OAIDIST, { model: 'gpt-image-2', prompt: 'x', ...extra }),
            'generations',
            'oaidist',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['1280×1024 medium(1,510,线下第一档)', { size: '1280x1024', quality: 'medium' }],
        ['1024² low(196)', { size: '1024x1024', quality: 'low' }],
        ['1024² 缺省 quality(→low)', { size: '1024x1024' }],
        ['4K low(371,旧守门也拒)', { size: '3840x2160', quality: 'low' }],
        ['size=auto low(官方 auto 186 < 1756)', { size: 'auto', quality: 'low' }],
    ])('拒(503 不打上游):%s', async (_label, extra) => {
        const res = await handleAdapterImage(
            jsonReq(URL_OAIDIST, { model: 'gpt-image-2', prompt: 'x', ...extra }),
            'generations',
            'oaidist',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('【无狭长放行】狭长 16:9 low(2560×1440 low = 205)→ 拒;同尺寸存量 wetokengated 仍放行', async () => {
        // gateMinCt provider:狭长低档 = 亏钱档,拒(兜底 openAllTiers 线接走,照样官方账单)
        const rNew = await handleAdapterImage(
            jsonReq(URL_OAIDIST, { model: 'gpt-image-2', prompt: 'x', size: '2560x1440', quality: 'low' }),
            'generations',
            'oaidist',
        );
        expect(rNew.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
        // 存量 gated provider 行为不动:同请求狭长条款放行
        okUpstream();
        const rOld = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetokengated/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '2560x1440',
                quality: 'low',
            }),
            'generations',
            'wetokengated',
        );
        expect(rOld.status).toBe(200);
    });

    it('上游静默降级尺寸(约束内显式 size)→ 按【客户请求尺寸】计费(2026-09-27 对齐官方计算器)', async () => {
        // 请求 2048² high(过线,官方约束内),上游"降级"返 1024² 的图 → 账单跟请求走 2048² high 14,272
        // (客户按官方计算器核对只认请求尺寸);7000² 式约束外请求仍按实际,见文末「显式 size 按客户请求尺寸计费」块
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1024) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_OAIDIST, { model: 'gpt-image-2', prompt: 'x', size: '2048x2048', quality: 'high' }),
            'generations',
            'oaidist',
        );
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(14272);
    });

    it('返回图实际尺寸 = 请求值 → 计费与旧口径逐 token 一致(如实上游零变化)', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(3840, 2160) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_OAIDIST, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'oaidist',
        );
        expect((await res.json()).usage.output_tokens).toBe(13342);
    });

    it('返回图解不出尺寸(非 PNG/JPEG)→ 退回按请求值计费(旧行为兜底,不失败)', async () => {
        okUpstream(); // b64_json = "img0-0",解码不是图
        const res = await handleAdapterImage(
            jsonReq(URL_OAIDIST, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'medium' }),
            'generations',
            'oaidist',
        );
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(1756);
    });

    it('brand 正则抹掉 llmway / distributor / 旧上游 IP', () => {
        const out = sanitizeAdapterError(
            'llmway.ai gateway: No available channel under group default (distributor); upstream 64.32.31.178 refused',
            /\bllmway\b|\bdistributor\b|64\.32\.31\.178/gi,
        );
        const lc = out.toLowerCase();
        expect(lc).not.toContain('llmway');
        expect(lc).not.toContain('distributor');
        expect(lc).not.toContain('64.32.31.178');
    });
});

describe('oaidistfull provider(oaidist 同上游同 key 的全量线,openAllTiers)', () => {
    const URL_FULL = 'http://portal.test/image-adapter/oaidistfull/v1/images/generations';

    it('路由到同一上游 llmway.ai + openAllTiers 放行方图 low(合成官方 196)', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_FULL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low' }),
            'generations',
            'oaidistfull',
        );
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(196);
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://llmway.ai/v1/images/generations');
    });

    it('size=auto → 透传上游,按返回图实际尺寸(1344x1008 low)合成官方 162', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1344, 1008) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_FULL, { model: 'gpt-image-2', prompt: 'x', size: 'auto', quality: 'low' }),
            'generations',
            'oaidistfull',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect((await res.json()).usage.output_tokens).toBe(162);
    });

    it('同为守门线的 oaidist 对照:同请求(1024² low)在 gated 线仍 503 拒', async () => {
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/oaidist/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
            }),
            'generations',
            'oaidist',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('background:transparent 路由(未验证上游 503 让路,支持的正常透传)', () => {
    const gen = (provider: string, body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(`http://portal.test/image-adapter/${provider}/v1/images/generations`, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
                ...body,
            }),
            'generations',
            provider,
        );

    it('wetoken(openAllTiers 但未验证透明)→ 503 不打上游(flag 压过 openAllTiers)', async () => {
        const res = await gen('wetoken', { background: 'transparent' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
        expect((await res.json()).error.code).toBe('upstream_unavailable'); // body 恒中性
    });

    it('大小写/空白不敏感:" Transparent " 同样拒', async () => {
        const res = await gen('wetokengated', { background: ' Transparent ', quality: 'high', size: '3840x2160' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('multipart edits 带 background=transparent → 未验证上游同样 503', async () => {
        const res = await handleAdapterImage(
            formReq(
                'http://portal.test/image-adapter/frimodel/v1/images/edits',
                { prompt: 'e', size: '1024x1024', quality: 'low', background: 'transparent' },
                [TINY_PNG],
            ),
            'edits',
            'frimodel',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('wetoken 不带 background / background=opaque → 照常放行(不误伤)', async () => {
        okUpstream();
        expect((await gen('wetoken', {})).status).toBe(200);
        okUpstream();
        expect((await gen('wetoken', { background: 'opaque' })).status).toBe(200);
    });

    it('ominiapifull(实测支持)→ 放行且 background=transparent 透传进上游 body', async () => {
        okUpstream();
        const res = await gen('ominiapifull', { background: 'transparent' });
        expect(res.status).toBe(200);
        const [, init] = fetchMock.mock.calls[0];
        expect(JSON.parse(init.body as string).background).toBe('transparent');
    });

    it('oaidist(信任支持,gated)→ 过守门档位带 transparent 正常放行透传', async () => {
        okUpstream();
        const res = await gen('oaidist', { background: 'transparent', quality: 'medium' });
        expect(res.status).toBe(200);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).background).toBe('transparent');
    });
});

describe('background:transparent 出图校验(号池型上游 50/50 随机,假棋盘格不放行)', () => {
    const URL_FULL2 = 'http://portal.test/image-adapter/ominiapifull/v1/images/generations';
    const upstreamReturning = (b64s: string[]) => {
        let i = 0;
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: b64s[i++ % b64s.length] }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
    };

    it('transparent 请求返回 colortype=2(无 alpha)→ 全丢 503(不给客户假棋盘格,不计费)', async () => {
        upstreamReturning([pngB64(1024, 1024, 2)]);
        const res = await handleAdapterImage(
            jsonReq(URL_FULL2, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
                background: 'transparent',
            }),
            'generations',
            'ominiapifull',
        );
        expect(res.status).toBe(503);
        expect((await res.json()).error.code).toBe('upstream_unavailable');
    });

    it('n=2 一真一假 → 只返真 RGBA 那张,按 1 张计费', async () => {
        upstreamReturning([pngB64(1024, 1024, 6), pngB64(1024, 1024, 2)]);
        const res = await handleAdapterImage(
            jsonReq(URL_FULL2, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
                background: 'transparent',
                n: 2,
            }),
            'generations',
            'ominiapifull',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toHaveLength(1);
        expect(body.data[0].b64_json).toBe(pngB64(1024, 1024, 6));
        expect(body.usage.output_tokens).toBe(196); // 1 张,不是 2 张
    });

    it('不带 transparent 时 colortype=2 照常放行(校验只对透明请求生效)', async () => {
        upstreamReturning([pngB64(1024, 1024, 2)]);
        const res = await handleAdapterImage(
            jsonReq(URL_FULL2, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low' }),
            'generations',
            'ominiapifull',
        );
        expect(res.status).toBe(200);
        expect((await res.json()).data).toHaveLength(1);
    });

    it('transparent + 识别不出的格式(非 PNG/JPEG)→ 存疑放行不误杀', async () => {
        upstreamReturning([Buffer.from('RIFFxxxxWEBPVP8 fake-webp-bytes-here').toString('base64')]);
        const res = await handleAdapterImage(
            jsonReq(URL_FULL2, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
                background: 'transparent',
            }),
            'generations',
            'ominiapifull',
        );
        expect(res.status).toBe(200);
    });
});

describe('frimodelmedium provider(frimodel 新账号,onlyQualities=[medium] + upstreamModel 覆盖)', () => {
    const URL_FM = 'http://portal.test/image-adapter/frimodelmedium/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_FM, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'frimodelmedium',
        );

    it('medium 放行:路由 api.frimodel.com,上游 model 覆盖成 gpt-image-2-adobe', async () => {
        okUpstream();
        const res = await gen({ quality: 'medium' });
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.frimodel.com/v1/images/generations');
        expect(JSON.parse(init.body as string).model).toBe('gpt-image-2-adobe');
    });

    it('medium 不看尺寸:4K medium / 狭长 medium / size=auto medium 全放行', async () => {
        for (const size of ['3840x2160', '2560x1440']) {
            fetchMock.mockReset();
            okUpstream();
            expect((await gen({ quality: 'medium', size })).status).toBe(200);
        }
        // auto:上游返真图,按实际尺寸计费(官方 1024² medium = 1756)
        fetchMock.mockReset();
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1024) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ quality: 'medium', size: 'auto' });
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(1756);
    });

    it.each([
        ['low', { quality: 'low' }],
        ['high', { quality: 'high' }],
        ['auto(→low)', { quality: 'auto' }],
        ['standard(→low)', { quality: 'standard' }],
        ['缺省(→low)', {}],
    ])('非 medium 拒(503 不打上游):%s', async (_label, extra) => {
        const res = await gen(extra);
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('multipart edits medium → 放行且 form model 覆盖成 gpt-image-2-adobe', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            formReq(
                'http://portal.test/image-adapter/frimodelmedium/v1/images/edits',
                { prompt: 'e', size: '1024x1024', quality: 'medium' },
                [TINY_PNG],
            ),
            'edits',
            'frimodelmedium',
        );
        expect(res.status).toBe(200);
        expect((fetchMock.mock.calls[0][1].body as FormData).get('model')).toBe('gpt-image-2-adobe');
    });

    it('medium + background=transparent → 503(实测该上游出假图,flag 拒)', async () => {
        const res = await gen({ quality: 'medium', background: 'transparent' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('存量 provider 上游 model 名不受影响(仍送 gpt-image-2)', async () => {
        okUpstream();
        await handleAdapterImage(
            jsonReq(URL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '3840x2160', quality: 'high' }),
            'generations',
            'ominiapi',
        );
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).model).toBe('gpt-image-2');
    });
});

describe('qimg provider(qimg.cc Adobe Firefly 中转 2.0,全量 openAllTiers + 透明拒)', () => {
    const URL_Q = 'http://portal.test/image-adapter/qimg/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_Q, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'qimg',
        );

    it('registry:qimg.cc、openAllTiers 全量(10-14 复测 high 已真,不再 onlyQualities)、无 sizes/upstreamQuality、透明拒;brand 抹 qimg / ERR 码 / Firefly S3 主机 / 前缀', () => {
        const p = IMAGE_PROVIDERS.qimg;
        expect(p.baseUrl).toBe('https://qimg.cc');
        expect(p.openAllTiers).toBe(true);
        expect(p.onlyQualities).toBeUndefined();
        expect(p.sizes).toBeUndefined();
        expect(p.upstreamQuality).toBeUndefined();
        expect(p.noTransparentBackground).toBe(true);
        expect('qimg 10k pool ERR-DCD58FC708 Adobe firefly'.replace(p.brand, '*')).toBe('* * * * *');
        expect('https://pre-signed-firefly-prod.s3-accelerate.amazonaws.com/x'.replace(p.brand, '*')).toBe(
            'https://*/x',
        );
        expect('Bad request to openai: Transparent background'.replace(p.brand, '')).toBe('Transparent background');
    });

    it('三档 × 任意尺寸全放行,quality 原样透传(含大小写归一),按请求尺寸与档合成官方账单(上游浮动 usage 丢弃)', async () => {
        for (const [req, w, h, q] of [
            [{ size: '1024x1024', quality: 'low' }, 1024, 1024, 'low'],
            [{ size: '1024x1024', quality: 'medium' }, 1024, 1024, 'medium'],
            [{ size: '1024x1024', quality: 'high' }, 1024, 1024, 'high'],
            [{ size: '1024x1024', quality: 'HIGH' }, 1024, 1024, 'high'],
            [{ size: '1536x1024' }, 1536, 1024, 'low'],
            [{ size: '3840x2160', quality: 'high' }, 3840, 2160, 'high'],
        ] as const) {
            fetchMock.mockReset();
            fetchMock.mockImplementation(
                async () =>
                    new Response(
                        JSON.stringify({
                            created: 1,
                            data: [{ b64_json: pngB64(w, h) }],
                            usage: { input_tokens: 11, output_tokens: 1756 },
                        }),
                        { status: 200, headers: { 'content-type': 'application/json' } },
                    ),
            );
            const res = await gen(req);
            expect(res.status).toBe(200);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe('https://qimg.cc/v1/images/generations');
            expect((JSON.parse(init.body as string).quality ?? 'low').toLowerCase()).toBe(q); // 缺省不补字段,上游默认 low
            const body = await res.json();
            expect(body.quality).toBe(q);
            expect(body.usage.output_tokens).toBe(officialOutputTokens(w, h, q)); // 上游 1756 浮动值丢弃
        }
    });

    it('size=auto 原样透传(openAllTiers),按返回图实际尺寸计费 + 回显', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1024) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ size: 'auto', quality: 'high' });
        expect(res.status).toBe(200);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).size).toBe('auto');
        const body = await res.json();
        expect(body.size).toBe('1024x1024');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(1024, 1024, 'high'));
    });

    it('透明请求 → 503 让路不打上游(上游明拒 Transparent background is not supported)', async () => {
        okUpstream();
        const res = await gen({ quality: 'low', background: 'transparent' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('上游 4xx/5xx 分类:泛 400(ERR 码)→ 保守 failover 503;`invalid image` → 终态 400 中性体;503 10k pool → 503 中性体;均不泄 qimg / ERR 码', async () => {
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    error: {
                        message: 'Bad request to openai: Transparent background is not supported for this model.',
                        type: 'invalid_request_error',
                        code: 'ERR-FFBD8993FD',
                    },
                }),
                { status: 400 },
            ),
        );
        const r1 = await gen({ quality: 'low', size: '1000x1000' });
        expect(r1.status).toBe(503);
        expect(await r1.text()).not.toMatch(/qimg|ERR-|openai/i);

        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ error: { message: 'invalid image file (qimg)', code: 'ERR-DCD58FC708' } }), {
                status: 400,
            }),
        );
        const r2 = await gen({ quality: 'low' });
        expect(r2.status).toBe(400);
        expect(await r2.text()).not.toMatch(/qimg|ERR-/i);

        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    error: { message: '10k pool upstream unavailable', code: 'pool_upstream_unavailable' },
                }),
                { status: 503 },
            ),
        );
        const r3 = await gen({ quality: 'medium' });
        expect(r3.status).toBe(503);
        expect(await r3.text()).not.toMatch(/qimg|10k pool/i);
    });
});

describe('sudumagzs provider(-gzs 同步变体:upstreamModel 映射 + 图床 UA;表内尺寸;low→medium;假透明拒)', () => {
    const URL_SG = 'http://portal.test/image-adapter/sudumagzs/v1/images/generations';
    const IMG = 'https://img.911339.xyz/i/abc.png';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_SG, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'sudumagzs',
        );

    it('registry:www.suduma.com、无 transport(同步)、upstreamModel=gpt-image-2-gzs、openAllTiers + sizes + low→medium + 透明拒 + UA;brand 抹 suduma / 图床域 / -gzs / 上游文案', () => {
        const p = IMAGE_PROVIDERS.sudumagzs;
        expect(p.transport).toBeUndefined();
        expect(p.upstreamModel).toBe('gpt-image-2-gzs');
        expect(p.openAllTiers).toBe(true);
        expect(p.sizes).toBe(SUDUMAGZS_SIZES);
        expect(SUDUMAGZS_SIZES).toEqual(['1024x1024', '1536x1024', '1024x1536', '2048x2048', '2880x2880', '3840x2160']);
        expect(p.upstreamQuality).toEqual({ low: 'medium' });
        expect(p.noTransparentBackground).toBe(true);
        expect(p.imageFetchHeaders!['user-agent']).toMatch(/Mozilla/);
        expect(
            'suduma img.911339.xyz gpt-image-2-gzs 上游暂时不可用 n must be 1 for this channel'.replace(p.brand, '*'),
        ).toBe('* * gpt-image-2* * n must be 1 *');
    });

    it('表内尺寸 × 三档放行:上游 model 恒 gpt-image-2-gzs、low→medium 其余原样,回显/计费按请求档;url 返图带 UA 拉回不外泄', async () => {
        for (const [size, q, upQ] of [
            ['1024x1024', 'low', 'medium'],
            ['1024x1024', 'medium', 'medium'],
            ['3840x2160', 'high', 'high'],
            ['2880x2880', 'low', 'medium'],
        ] as const) {
            fetchMock.mockReset();
            fetchMock.mockImplementation(async (url: string | URL, init?: RequestInit) => {
                const u = String(url);
                if (u.endsWith('/v1/images/generations'))
                    return new Response(JSON.stringify({ created: 1, data: [{ url: IMG }] }), {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                    });
                expect(u).toBe(IMG);
                expect((init!.headers as Record<string, string>)['user-agent']).toMatch(/Mozilla/);
                const [w, h] = size.split('x').map(Number);
                return new Response(new Uint8Array(Buffer.from(pngB64(w, h), 'base64')), { status: 200 });
            });
            const res = await gen({ size, quality: q });
            expect(res.status).toBe(200);
            const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string);
            expect(sent.model).toBe('gpt-image-2-gzs');
            expect(sent.quality).toBe(upQ);
            const [w, h] = size.split('x').map(Number);
            const body = await res.json();
            expect(body.quality).toBe(q);
            expect(body.size).toBe(size);
            expect(body.data[0].url).toBeUndefined();
            expect(body.data[0].b64_json).toBeTruthy();
            expect(body.usage.output_tokens).toBe(officialOutputTokens(w, h, q));
        }
    });

    it('表外尺寸(1344×1008 / 1000×1000 / auto)与透明 → 503 让路不打上游;n=2 扇出成两次单张', async () => {
        for (const req of [
            { size: '1344x1008' },
            { size: '1000x1000' },
            { size: 'auto' },
            { background: 'transparent' },
        ]) {
            fetchMock.mockReset();
            okUpstream();
            const res = await gen({ quality: 'medium', ...req });
            expect(res.status).toBe(503);
            expect(fetchMock).not.toHaveBeenCalled();
        }
        fetchMock.mockReset();
        okUpstream();
        const res = await gen({ quality: 'medium', n: 2 });
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        for (const c of fetchMock.mock.calls) expect(JSON.parse(c[1].body as string).n).toBeUndefined();
        expect(((await res.json()) as { data: unknown[] }).data).toHaveLength(2);
    });

    it('上游 502「上游暂时不可用」/ 400「n must be 1 for this channel」→ 503 中性体不泄文案', async () => {
        for (const [status, body] of [
            [502, { error: '上游暂时不可用' }],
            [
                502,
                {
                    error: 'upstream HTTP 400: {"code":"invalid_request","message":"n must be 1 for this channel","data":null}',
                },
            ],
        ] as const) {
            fetchMock.mockReset();
            fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));
            const r = await gen({ quality: 'high' });
            expect(r.status).toBe(503);
            expect(await r.text()).not.toMatch(/suduma|-gzs|上游暂时不可用|for this channel/i);
        }
    });
});

describe('suduma provider(异步任务 submit+poll 分支;表内尺寸;low→medium 上游映射;假透明拒)', () => {
    const URL_S = 'http://portal.test/image-adapter/suduma/v1/images/generations';
    const URL_SE = 'http://portal.test/image-adapter/suduma/v1/images/edits';
    const SUBMIT = 'https://www.suduma.com/v1/images/generations';
    const IMG_URL = 'https://img.911339.xyz/i/abc123';
    const transport = IMAGE_PROVIDERS.suduma.transport!;
    const origInterval = transport.pollIntervalMs;
    const origMaxWait = transport.maxWaitMs;
    beforeEach(() => {
        transport.pollIntervalMs = 1;
    });
    afterEach(() => {
        transport.pollIntervalMs = origInterval;
        transport.maxWaitMs = origMaxWait;
    });
    type Call = { url: string; init?: RequestInit };
    const calls = (): Call[] => fetchMock.mock.calls.map((c) => ({ url: String(c[0]), init: c[1] as RequestInit }));
    const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    function scriptUpstream(opts: { w?: number; h?: number; pollsBeforeDone?: number; rid?: string } = {}) {
        const { w = 1024, h = 1024, pollsBeforeDone = 1, rid = 'req_x1' } = opts;
        let polls = 0;
        fetchMock.mockImplementation(async (url: string | URL, init?: RequestInit) => {
            const u = String(url);
            if (u === SUBMIT && init?.method === 'POST')
                return json({ taskOrderId: '21105', requestId: rid, status: 'created' });
            if (u === `https://www.suduma.com/v1/tasks/${rid}`) {
                polls++;
                if (polls <= pollsBeforeDone) return json({ id: rid, status: 'running', progress: 50, data: [] });
                return json({
                    id: rid,
                    status: 'succeeded',
                    progress: 100,
                    error: '',
                    data: [{ type: 'image', url: IMG_URL }],
                });
            }
            if (u === IMG_URL) return new Response(Buffer.from(pngB64(w, h), 'base64'), { status: 200 });
            throw new Error('unexpected fetch ' + u);
        });
    }
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_S, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'suduma',
        );

    it('registry:www.suduma.com、async-task transport、openAllTiers + sizes 白名单 + low→medium + 透明拒;brand 抹 suduma / 图床域 / 任务失败文案;其他 provider 无 transport', () => {
        const p = IMAGE_PROVIDERS.suduma;
        expect(p.baseUrl).toBe('https://www.suduma.com');
        expect(p.openAllTiers).toBe(true);
        expect(p.sizes).toBe(SUDUMA_SIZES);
        expect(SUDUMA_SIZES).toEqual(['1024x1024', '1536x1024', '1024x1536', '2048x2048', '2048x1152', '1280x720']);
        expect(p.upstreamQuality).toEqual({ low: 'medium' });
        expect(p.noTransparentBackground).toBe(true);
        expect(p.transport).toMatchObject({ kind: 'async-task', pollPath: '/v1/tasks/{id}', idField: 'requestId' });
        expect(p.transport!.maxWaitMs).toBeLessThanOrEqual(540_000);
        expect(p.transport!.imageFetchHeaders!['user-agent']).toMatch(/Mozilla/);
        expect('suduma img.911339.xyz provider task failed provider request invalid'.replace(p.brand, '*')).toBe(
            '* * * *',
        );
        for (const [name, prov] of Object.entries(IMAGE_PROVIDERS))
            if (name !== 'suduma') expect(prov.transport).toBeUndefined();
    });

    it('generations low:JSON 提交(quality 映射成 medium、无 n)→ 轮询 running→succeeded → 图床拉回(带 UA)→ 回显 low、按 low 官方计费,url 不外泄', async () => {
        scriptUpstream({ pollsBeforeDone: 2 });
        const res = await gen({ quality: 'low' });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toHaveLength(1);
        expect(body.data[0].b64_json).toBeTruthy();
        expect(body.data[0].url).toBeUndefined();
        expect(body.quality).toBe('low');
        expect(body.usage.output_tokens).toBe(196);
        const c = calls();
        expect(c.map((x) => x.url)).toEqual([
            SUBMIT,
            'https://www.suduma.com/v1/tasks/req_x1',
            'https://www.suduma.com/v1/tasks/req_x1',
            'https://www.suduma.com/v1/tasks/req_x1',
            IMG_URL,
        ]);
        const sent = JSON.parse(String(c[0].init!.body));
        expect(sent).toMatchObject({ model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'medium' });
        expect(sent.n).toBeUndefined();
        expect(sent.response_format).toBeUndefined();
        expect((c[0].init!.headers as Record<string, string>)['authorization']).toBe('Bearer sk-upstream-test');
        expect((c[0].init!.headers as Record<string, string>)['content-type']).toBe('application/json');
        expect((c[4].init!.headers as Record<string, string>)['user-agent']).toMatch(/Mozilla/);
    });

    it.each([
        [{}, 'medium', 'low', 196],
        [{ quality: 'medium' }, 'medium', 'medium', 1756],
        [{ quality: 'HIGH' }, 'high', 'high', 7024],
        [{ quality: 'high', size: '2048x1152' }, 'high', 'high', officialOutputTokens(2048, 1152, 'high')],
    ])('%j → 提交 quality=%s,回显 %s,计费 %i(表内尺寸放行)', async (req, sentQ, echoQ, tokens) => {
        const [w, h] = String((req as { size?: string }).size ?? '1024x1024')
            .split('x')
            .map(Number);
        scriptUpstream({ w, h });
        const res = await gen(req);
        expect(res.status).toBe(200);
        expect(JSON.parse(String(calls()[0].init!.body)).quality).toBe(sentQ);
        const body = await res.json();
        expect(body.quality).toBe(echoQ);
        expect(body.usage.output_tokens).toBe(tokens);
    });

    it('表外尺寸(2880² / 4K / 1344×1008 / auto)→ 503 让路不提交;透明 → 503 不提交', async () => {
        for (const req of [
            { size: '2880x2880' },
            { size: '3840x2160', quality: 'high' },
            { size: '1344x1008' },
            { size: 'auto' },
            { background: 'transparent' },
        ]) {
            fetchMock.mockReset();
            scriptUpstream();
            const res = await gen({ quality: 'medium', ...req });
            expect(res.status).toBe(503);
            expect(fetchMock).not.toHaveBeenCalled();
        }
    });

    it('edits(multipart 输入图)→ 仍 POST 提交路径,参考图转 data URL 塞 JSON `image` 数组', async () => {
        scriptUpstream();
        const res = await handleAdapterImage(
            formReq(URL_SE, { model: 'gpt-image-2', prompt: 'watercolor', size: '1280x720', quality: 'medium' }, [
                TINY_PNG,
            ]),
            'edits',
            'suduma',
        );
        expect(res.status).toBe(200);
        const c = calls();
        expect(c[0].url).toBe(SUBMIT);
        const sent = JSON.parse(String(c[0].init!.body));
        expect(sent.image).toEqual(['data:image/png;base64,' + TINY_PNG.toString('base64')]);
        expect(sent.size).toBe('1280x720');
    });

    it('n=2 → 扇出两次独立提交(各自任务 id),拿两张', async () => {
        let seq = 0;
        const done = new Map<string, number>();
        fetchMock.mockImplementation(async (url: string | URL, init?: RequestInit) => {
            const u = String(url);
            if (u === SUBMIT && init?.method === 'POST') {
                expect(JSON.parse(String(init.body)).n).toBeUndefined();
                return json({ requestId: `req_${++seq}`, status: 'created' });
            }
            const m = u.match(/\/v1\/tasks\/(req_\d+)$/);
            if (m) {
                const k = m[1];
                done.set(k, (done.get(k) ?? 0) + 1);
                return done.get(k)! < 2
                    ? json({ id: k, status: 'running', data: [] })
                    : json({ id: k, status: 'succeeded', data: [{ type: 'image', url: `${IMG_URL}/${k}` }] });
            }
            if (u.startsWith(IMG_URL)) return new Response(Buffer.from(pngB64(1024, 1024), 'base64'), { status: 200 });
            throw new Error('unexpected fetch ' + u);
        });
        const res = await gen({ quality: 'medium', n: 2 });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toHaveLength(2);
        expect(seq).toBe(2);
    });

    it('任务 failed(provider request invalid / task failed)→ 503 中性体不泄文案;failed 带安全措辞 → 400 终态;提交 400「没有匹配的价格」→ 503;轮询 404 → 503 不重试;超 maxWaitMs → 503', async () => {
        for (const err of ['provider request invalid', 'provider task failed']) {
            fetchMock.mockReset();
            fetchMock.mockImplementation(async (url: string | URL, init?: RequestInit) =>
                String(url) === SUBMIT && init?.method === 'POST'
                    ? json({ requestId: 'req_f', status: 'created' })
                    : json({ id: 'req_f', status: 'failed', error: err, data: [] }),
            );
            const res = await gen({ quality: 'medium' });
            expect(res.status).toBe(503);
            const t = await res.text();
            expect(t).not.toMatch(/suduma|provider (task failed|request invalid)/i);
        }
        fetchMock.mockReset();
        fetchMock.mockImplementation(async (url: string | URL, init?: RequestInit) =>
            String(url) === SUBMIT && init?.method === 'POST'
                ? json({ requestId: 'req_s', status: 'created' })
                : json({ id: 'req_s', status: 'failed', error: 'image_safety: blocked', data: [] }),
        );
        let res = await gen({ quality: 'medium' });
        expect(res.status).toBe(400);

        fetchMock.mockReset();
        fetchMock.mockImplementation(async () => json({ error: '没有匹配的价格' }, 400));
        res = await gen({ quality: 'medium' });
        expect(res.status).toBe(503);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        fetchMock.mockReset();
        fetchMock.mockImplementation(async (url: string | URL, init?: RequestInit) =>
            String(url) === SUBMIT && init?.method === 'POST'
                ? json({ requestId: 'req_404', status: 'created' })
                : json({ error: '任务不存在' }, 404),
        );
        res = await gen({ quality: 'medium' });
        expect(res.status).toBe(503);
        expect(fetchMock).toHaveBeenCalledTimes(2);

        fetchMock.mockReset();
        transport.maxWaitMs = 20;
        fetchMock.mockImplementation(async (url: string | URL, init?: RequestInit) =>
            String(url) === SUBMIT && init?.method === 'POST'
                ? json({ requestId: 'req_slow', status: 'created' })
                : json({ id: 'req_slow', status: 'running', data: [] }),
        );
        res = await gen({ quality: 'medium' });
        expect(res.status).toBe(503);
        expect(await res.text()).not.toMatch(/suduma/i);
    });
});

describe('ztyunjuan provider(qimg 同后端族第二账号池,Adobe Firefly 2.0,全量 openAllTiers + low/high→medium 上游替换 + 透明拒)', () => {
    const URL_Z = 'http://portal.test/image-adapter/ztyunjuan/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_Z, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'ztyunjuan',
        );

    it('registry:ztyunjuan.com、openAllTiers、upstreamQuality {low→medium, high→medium}、无 sizes/onlyQualities/transport、透明拒;brand 抹 ztyunjuan / ERR 码 / Firefly S3 / 前缀', () => {
        const p = IMAGE_PROVIDERS.ztyunjuan;
        expect(p.baseUrl).toBe('https://ztyunjuan.com');
        expect(p.openAllTiers).toBe(true);
        expect(p.sizes).toBeUndefined();
        expect(p.upstreamQuality).toEqual({ low: 'medium', high: 'medium' });
        expect(p.onlyQualities).toBeUndefined();
        expect(p.transport).toBeUndefined();
        expect(p.noTransparentBackground).toBe(true);
        expect(p.upstreamUrlResponse).toBe(true);
        expect('ztyunjuan 10k pool ERR-3B62FB7EF1 Adobe firefly'.replace(p.brand, '*')).toBe('* * * * *');
        expect('https://pre-signed-firefly-prod.s3-accelerate.amazonaws.com/x'.replace(p.brand, '*')).toBe(
            'https://*/x',
        );
        expect('Bad request to openai: Transparent background'.replace(p.brand, '')).toBe('Transparent background');
        expect(p.baseUrl).not.toBe(IMAGE_PROVIDERS.qimg.baseUrl);
    });

    it('upstreamUrlResponse:generations / edits 都不发 response_format;上游返 Firefly S3 url → 适配器直拉转 b64,URL 不外泄', async () => {
        const S3 = 'https://pre-signed-firefly-prod.s3-accelerate.amazonaws.com/images/abc?X-Amz-Signature=1';
        const urlUpstream = () =>
            fetchMock.mockImplementation(async (u: string) =>
                u === S3
                    ? new Response(Buffer.from(pngB64(1024, 1024), 'base64'), { status: 200 })
                    : new Response(JSON.stringify({ created: 1, data: [{ url: S3 }] }), {
                          status: 200,
                          headers: { 'content-type': 'application/json' },
                      }),
            );
        urlUpstream();
        const res = await gen({ quality: 'medium' });
        expect(res.status).toBe(200);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).not.toHaveProperty('response_format');
        expect(fetchMock.mock.calls[1][0]).toBe(S3);
        const body = await res.json();
        expect(body.data[0].b64_json).toBe(pngB64(1024, 1024));
        expect(JSON.stringify(body)).not.toMatch(/firefly|s3-accelerate|amazonaws/);

        fetchMock.mockReset();
        urlUpstream();
        const r2 = await handleAdapterImage(
            formReq(
                'http://portal.test/image-adapter/ztyunjuan/v1/images/edits',
                { model: 'gpt-image-2', prompt: 'watercolor', size: '1024x1024', quality: 'medium' },
                [TINY_PNG],
            ),
            'edits',
            'ztyunjuan',
        );
        expect(r2.status).toBe(200);
        expect((fetchMock.mock.calls[0][1].body as FormData).has('response_format')).toBe(false);
        expect(fetchMock.mock.calls[1][0]).toBe(S3);
    });

    it('upstreamUrlResponse:S3 拉图失败 → 503 让 new-api failover', async () => {
        fetchMock
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ created: 1, data: [{ url: 'https://x.s3-accelerate.amazonaws.com/y' }] }),
                    {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                    },
                ),
            )
            .mockResolvedValue(new Response('denied', { status: 403 }));
        const res = await gen({ quality: 'medium' });
        expect(res.status).toBe(503);
    });

    it('三档 × 任意尺寸全放行:上游 quality 恒发 medium(JSON 与 multipart),回显与计费按客户请求档合成官方账单(上游浮动 usage 丢弃)', async () => {
        for (const [size, q] of [
            ['1024x1024', 'low'],
            ['1024x1024', 'medium'],
            ['1024x1024', 'high'],
            ['1344x1008', 'low'],
            ['2880x2880', 'medium'],
            ['3840x2160', 'high'],
        ] as const) {
            fetchMock.mockReset();
            okUpstream();
            const res = await gen({ size, quality: q });
            expect(res.status).toBe(200);
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe('https://ztyunjuan.com/v1/images/generations');
            const sent = JSON.parse(init.body as string);
            expect(sent.model).toBe('gpt-image-2');
            expect(sent.quality).toBe('medium');
            const [w, h] = size.split('x').map(Number);
            const body = await res.json();
            expect(body.quality).toBe(q);
            expect(body.size).toBe(size);
            expect(body.usage.output_tokens).toBe(officialOutputTokens(w, h, q));
        }
        fetchMock.mockReset();
        okUpstream();
        const res = await handleAdapterImage(
            formReq(
                'http://portal.test/image-adapter/ztyunjuan/v1/images/edits',
                { model: 'gpt-image-2', prompt: 'watercolor', size: '1024x1024', quality: 'high' },
                [TINY_PNG],
            ),
            'edits',
            'ztyunjuan',
        );
        expect(res.status).toBe(200);
        expect(fetchMock.mock.calls[0][0]).toBe('https://ztyunjuan.com/v1/images/edits');
        const form = fetchMock.mock.calls[0][1].body as FormData;
        expect(form.get('quality')).toBe('medium');
        expect(((await res.json()) as { quality: string }).quality).toBe('high');
    });

    it('size=auto 原样透传(openAllTiers),按返回图实际尺寸计费 + 回显', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1024) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ size: 'auto', quality: 'low' });
        expect(res.status).toBe(200);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).size).toBe('auto');
        const body = await res.json();
        expect(body.size).toBe('1024x1024');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(1024, 1024, 'low'));
    });

    it('透明请求 → 503 让路不打上游;上游 503 10k pool → 503 中性体不泄品牌;上游 429 → 503', async () => {
        okUpstream();
        const r0 = await gen({ quality: 'low', background: 'transparent' });
        expect(r0.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();

        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    error: {
                        message: '10k pool upstream unavailable (ztyunjuan)',
                        type: 'pool_upstream_unavailable',
                        code: 'ERR-F1AA8DD57F',
                    },
                }),
                {
                    status: 503,
                },
            ),
        );
        const r1 = await gen({ quality: 'high' });
        expect(r1.status).toBe(503);
        expect(await r1.text()).not.toMatch(/ztyunjuan|10k pool|ERR-/i);

        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    error: {
                        message: 'Upstream rate limit reached. Please retry later.',
                        type: 'rate_limited',
                        code: 'ERR-FAB341A2B1',
                    },
                }),
                { status: 429 },
            ),
        );
        const r2 = await gen({ quality: 'medium' });
        expect(r2.status).toBe(503);
        expect(await r2.text()).not.toMatch(/ztyunjuan|ERR-/i);
    });
});

describe('yobox provider(真 OpenAI API 直通 2.0,全量 openAllTiers + 透明拒)', () => {
    const URL_YB = 'http://portal.test/image-adapter/yobox/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_YB, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'yobox',
        );

    it('registry:max.yoboxai.com、openAllTiers、无 sizes/upstreamQuality/gateMinCt/upstreamModel、透明拒;brand 抹品牌与 one_hub', () => {
        const p = IMAGE_PROVIDERS.yobox;
        expect(p.baseUrl).toBe('https://max.yoboxai.com');
        expect(p.openAllTiers).toBe(true);
        expect(p.sizes).toBeUndefined();
        expect(p.upstreamQuality).toBeUndefined();
        expect(p.gateMinCt).toBeUndefined();
        expect(p.upstreamModel).toBeUndefined();
        expect(p.noTransparentBackground).toBe(true);
        expect('YoBoxAI one_hub_error cdn.jd23kjs.work firefly'.replace(p.brand, '*')).toBe('* * cdn.*.work *');
        expect('Provider API error: Bad request'.replace(p.brand, '')).toBe('Bad request');
    });

    it('三档 + 任意尺寸全放行,quality 原样透传,按请求尺寸与档合成官方账单(上游浮动 usage 丢弃)', async () => {
        for (const [size, q] of [
            ['1024x1024', 'low'],
            ['1024x1024', 'medium'],
            ['1024x1024', 'high'],
            ['1536x1024', 'high'],
            ['1344x1008', 'low'],
            ['3840x2160', 'high'],
        ] as const) {
            fetchMock.mockReset();
            okUpstream();
            const res = await gen({ size, quality: q });
            expect(res.status).toBe(200);
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe('https://max.yoboxai.com/v1/images/generations');
            const sent = JSON.parse(init.body as string);
            expect(sent.model).toBe('gpt-image-2');
            expect(sent.quality).toBe(q);
            const [w, h] = size.split('x').map(Number);
            const body = await res.json();
            expect(body.quality).toBe(q);
            expect(body.size).toBe(size);
            expect(body.usage.output_tokens).toBe(officialOutputTokens(w, h, q));
        }
    });

    it('size=auto 原样透传(openAllTiers),返图 1122×1402(官方缺省)按实际尺寸计费 + 回显', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1122, 1402) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ size: 'auto', quality: 'low' });
        expect(res.status).toBe(200);
        const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(sent.size).toBe('auto');
        const body = await res.json();
        expect(body.size).toBe('1122x1402');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(1122, 1402, 'low'));
    });

    it('透明请求 → 503 让路不打上游(上游明拒 Transparent background is not supported)', async () => {
        okUpstream();
        const res = await gen({ quality: 'low', background: 'transparent' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('上游 503 one_hub_error → 503 中性体不泄品牌', async () => {
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    error: { code: 'one_hub_error', message: 'The service is temporarily unavailable. (yobox)' },
                }),
                { status: 503 },
            ),
        );
        const res = await gen({ quality: 'high' });
        expect(res.status).toBe(503);
        expect(await res.text()).not.toMatch(/yobox|one_hub/i);
    });
});

describe('pixellelabs provider(尺寸白名单 + high→medium 上游替换、回显/计费仍按 high)', () => {
    const URL_PX = 'http://portal.test/image-adapter/pixellelabs/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_PX, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'pixellelabs',
        );
    const upstreamQ = () => JSON.parse(fetchMock.mock.calls[0][1].body as string).quality as string;

    it('registry:api.pixellelabs.com、openAllTiers、30 个尺寸白名单、high→medium、透明拒;brand 抹品牌与 ERR- 码', () => {
        const p = IMAGE_PROVIDERS.pixellelabs;
        expect(p.baseUrl).toBe('https://api.pixellelabs.com');
        expect(p.openAllTiers).toBe(true);
        expect(p.sizes).toBe(PIXELLELABS_SIZES);
        expect(PIXELLELABS_SIZES).toHaveLength(30);
        expect(new Set(PIXELLELABS_SIZES).size).toBe(30);
        for (const sz of PIXELLELABS_SIZES) {
            const [w, h] = sz.split('x').map(Number); // 每条都在官方约束内
            expect(w % 16).toBe(0);
            expect(h % 16).toBe(0);
            expect(Math.max(w, h)).toBeLessThanOrEqual(3840);
            expect(Math.max(w, h) / Math.min(w, h)).toBeLessThanOrEqual(3);
            expect(w * h).toBeGreaterThanOrEqual(655_360);
            expect(w * h).toBeLessThanOrEqual(8_294_400);
        }
        expect(p.upstreamQuality).toEqual({ high: 'medium' });
        expect(p.noTransparentBackground).toBe(true);
        expect('PixelleLabs ERR-A744AC9A4F firefly'.replace(p.brand, '*')).toBe('* * *');
    });

    it('表内尺寸放行(1024² / 2048x1152 / 3840x2160 / 512x1536),按请求尺寸与请求档合成官方账单', async () => {
        for (const [size, q] of [
            ['1024x1024', 'low'],
            ['2048x1152', 'medium'],
            ['3840x2160', 'high'],
            ['512x1536', 'low'],
        ] as const) {
            const [w, h] = size.split('x').map(Number);
            const ct = officialOutputTokens(w, h, q); // 1024² low = 196、4K high = 13342(官方计算器口径)
            fetchMock.mockReset();
            okUpstream();
            const res = await gen({ size, quality: q });
            expect(res.status).toBe(200);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(fetchMock.mock.calls[0][0]).toBe('https://api.pixellelabs.com/v1/images/generations');
            const body = await res.json();
            expect(body.size).toBe(size);
            expect(body.usage.output_tokens).toBe(ct);
            if (size === '1024x1024') expect(ct).toBe(196);
            if (size === '3840x2160') expect(ct).toBe(13342);
        }
    });

    it('表外显式尺寸(1536x1024 / 1024x1536 / 2560x1440 / 1344x1008)、auto、缺省 → 503 让路,不打上游', async () => {
        for (const body of [
            { size: '1536x1024' },
            { size: '1024x1536' },
            { size: '2560x1440' },
            { size: '1344x1008' },
            { size: 'auto' },
            { size: '' },
        ]) {
            fetchMock.mockReset();
            okUpstream();
            const res = await gen({ quality: 'medium', ...body });
            expect(res.status).toBe(503);
            expect(fetchMock).not.toHaveBeenCalled();
            expect((await res.json()).error.code).toBe('upstream_unavailable');
        }
    });

    it('high:上游 body 收到 medium,响应回显 high、usage 按 high(1024² = 7024)', async () => {
        okUpstream();
        const res = await gen({ quality: 'high' });
        expect(res.status).toBe(200);
        expect(upstreamQ()).toBe('medium');
        const body = await res.json();
        expect(body.quality).toBe('high');
        expect(body.usage.output_tokens).toBe(7024);
    });

    it('low / medium 原样透传(不被替换表波及);medium 回显 medium 计 1756', async () => {
        for (const [q, ct] of [
            ['low', 196],
            ['medium', 1756],
        ] as const) {
            fetchMock.mockReset();
            okUpstream();
            const res = await gen({ quality: q });
            expect(upstreamQ()).toBe(q);
            const body = await res.json();
            expect(body.quality).toBe(q);
            expect(body.usage.output_tokens).toBe(ct);
        }
    });

    it('edits multipart:high 同样替换成 medium 发上游,表外尺寸同样让路', async () => {
        okUpstream();
        const f = new FormData();
        for (const [k, v] of Object.entries({ model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'high' }))
            f.append(k, v);
        f.append(
            'image',
            new Blob([new Uint8Array(Buffer.from(pngB64(1024, 1024), 'base64'))], { type: 'image/png' }),
            'in.png',
        );
        const res = await handleAdapterImage(
            new NextRequest('http://portal.test/image-adapter/pixellelabs/v1/images/edits', {
                method: 'POST',
                headers: { authorization: 'Bearer sk-upstream-test' },
                body: f,
            }),
            'edits',
            'pixellelabs',
        );
        expect(res.status).toBe(200);
        const sent = fetchMock.mock.calls[0][1].body as FormData;
        expect(sent.get('quality')).toBe('medium');
        expect((await res.json()).quality).toBe('high');

        fetchMock.mockReset();
        okUpstream();
        const f2 = new FormData();
        for (const [k, v] of Object.entries({ model: 'gpt-image-2', prompt: 'x', size: '1536x1024', quality: 'low' }))
            f2.append(k, v);
        f2.append(
            'image',
            new Blob([new Uint8Array(Buffer.from(pngB64(1024, 1024), 'base64'))], { type: 'image/png' }),
            'in.png',
        );
        const res2 = await handleAdapterImage(
            new NextRequest('http://portal.test/image-adapter/pixellelabs/v1/images/edits', {
                method: 'POST',
                headers: { authorization: 'Bearer sk-upstream-test' },
                body: f2,
            }),
            'edits',
            'pixellelabs',
        );
        expect(res2.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('透明请求 → 503 让路不打上游(上游用 451 伪装不支持透明)', async () => {
        okUpstream();
        const res = await gen({ quality: 'low', background: 'transparent' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('其他 provider 不受 sizes / upstreamQuality 影响(open302 收 1536x1024,high 原样透传)', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/open302/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1536x1024',
                quality: 'high',
            }),
            'generations',
            'open302',
        );
        expect(res.status).toBe(200);
        expect(upstreamQ()).toBe('high');
    });
});

describe('frimodellow provider(frimodel 第三账号,onlyQualities=[low] + gpt-image-2-low)', () => {
    const URL_FL = 'http://portal.test/image-adapter/frimodellow/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_FL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'frimodellow',
        );

    it.each([
        ['显式 low', { quality: 'low' }],
        ['auto(→low)', { quality: 'auto' }],
        ['standard(→low)', { quality: 'standard' }],
        ['缺省(→low)', {}],
    ])('low 族放行:%s → 上游 model 覆盖成 gpt-image-2-low', async (_label, extra) => {
        fetchMock.mockReset();
        okUpstream();
        const res = await gen(extra);
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.frimodel.com/v1/images/generations');
        expect(JSON.parse(init.body as string).model).toBe('gpt-image-2-low');
    });

    it.each([
        ['medium', { quality: 'medium' }],
        ['high', { quality: 'high' }],
    ])('非 low 拒(503 不打上游):%s', async (_label, extra) => {
        const res = await gen(extra);
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('low + size=auto → 放行,按返回图实际尺寸合成官方 low(196)', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1024) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ quality: 'low', size: 'auto' });
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(196);
    });

    it('low + background=transparent → 503(frimodel 家族不出真 alpha)', async () => {
        const res = await gen({ quality: 'low', background: 'transparent' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('与 frimodelmedium 互斥不重叠:medium 归 204 线,low 归本线', async () => {
        okUpstream();
        const rMed = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/frimodelmedium/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
            }),
            'generations',
            'frimodelmedium',
        );
        expect(rMed.status).toBe(503); // medium 线拒 low
        fetchMock.mockReset();
        okUpstream();
        expect((await gen({ quality: 'low' })).status).toBe(200); // low 线收 low
    });
});

describe('pandatk provider(Adobe Firefly 转售,openAllTiers 全量线)', () => {
    const URL_PD = 'http://portal.test/image-adapter/pandatk/v1/images/generations';

    it('openAllTiers:方图 low 放行,路由 api.pandatk.com,model 仍送裸 gpt-image-2', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_PD, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low' }),
            'generations',
            'pandatk',
        );
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.pandatk.com/v1/images/generations');
        expect(JSON.parse(init.body as string).model).toBe('gpt-image-2');
        expect((await res.json()).usage.output_tokens).toBe(196); // 官方合成,不是上游 medium 托底值
    });

    it('size=auto → 放行,按返回图实际尺寸合成', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(2048, 2048) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_PD, { model: 'gpt-image-2', prompt: 'x', size: 'auto', quality: 'medium' }),
            'generations',
            'pandatk',
        );
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(3568);
    });

    it('background=transparent → 503 拒(Firefly 家族 fail-closed)', async () => {
        const res = await handleAdapterImage(
            jsonReq(URL_PD, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'medium',
                background: 'transparent',
            }),
            'generations',
            'pandatk',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('brand 正则抹掉 pandatk / firefly(adobe 由 sanitize 内建兜)', () => {
        const out = sanitizeAdapterError('pandatk gateway: adobe firefly rejected', /\bpandatk\b|\bfirefly\b/gi);
        const lc = out.toLowerCase();
        expect(lc).not.toContain('pandatk');
        expect(lc).not.toContain('firefly');
        expect(lc).not.toContain('adobe');
    });
});

describe('适配器层 C2PA 剥离(2026-09-06 下沉,堵 :3000 绕过客户的 adobe 图泄漏)', () => {
    // 带 adobe Firefly caBX(C2PA)的最小 PNG,colorType 6(RGBA)以过透明校验/尺寸解析
    function adobePngB64(w = 1024, h = 1024): string {
        const MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const chunk = (type: string, data: Buffer): Buffer => {
            const len = Buffer.alloc(4);
            len.writeUInt32BE(data.length, 0);
            return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
        };
        const ihdr = Buffer.alloc(13);
        ihdr.writeUInt32BE(w, 0);
        ihdr.writeUInt32BE(h, 4);
        ihdr[8] = 8; // bit depth
        ihdr[9] = 6; // colorType RGBA
        return Buffer.concat([
            MAGIC,
            chunk('IHDR', ihdr),
            chunk('caBX', Buffer.from('jumbf c2pa claim_generator Adobe_Firefly ... Adobe Systems Incorporated')),
            chunk('IDAT', Buffer.from('PIXELS-not-metadata')),
            chunk('IEND', Buffer.alloc(0)),
        ]).toString('base64');
    }

    it('上游返 adobe C2PA 图 → 适配器返回的 b64 已剥,像素无损', async () => {
        const adobe = adobePngB64();
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: adobe }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        // openAllTiers 上游(wetoken)放行方图 low,拿到出图
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetoken/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
            }),
            'generations',
            'wetoken',
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as { data: Array<{ b64_json: string }> };
        const out = Buffer.from(body.data[0].b64_json, 'base64').toString('latin1').toLowerCase();
        expect(out).not.toContain('adobe');
        expect(out).not.toContain('firefly');
        expect(out).not.toContain('cabx');
        // 像素块保留(无损)
        expect(Buffer.from(body.data[0].b64_json, 'base64').includes(Buffer.from('PIXELS-not-metadata'))).toBe(true);
    });

    it('OpenAI 原生/无 adobe 标识的图 → 字节原样不动(内容自定向,不误剥)', async () => {
        // pngB64 造的最小 PNG 无 adobe 标识
        const clean = pngB64(1024, 1024);
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: clean }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetoken/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
            }),
            'generations',
            'wetoken',
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as { data: Array<{ b64_json: string }> };
        expect(body.data[0].b64_json).toBe(clean); // 原样
    });
});

describe('适配器响应合规下沉(echo 官方枚举 + jpeg 转码,覆盖直连绕过客户 2026-09-06)', () => {
    const genW = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/wetoken/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                ...body,
            }),
            'generations',
            'wetoken',
        );
    // wetoken openAllTiers 放行所有档;上游返回真 PNG(pngB64 造)
    const upstreamPng = (w = 1024, h = 1024) =>
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(w, h) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );

    it('响应顶层回显 quality(归一 low)/ background(opaque)/ output_format(png,按字节)/ size', async () => {
        upstreamPng(1024, 1024);
        const res = await genW({ quality: 'auto' });
        expect(res.status).toBe(200);
        const b = (await res.json()) as Record<string, string>;
        expect(b.quality).toBe('low'); // auto→low 官方枚举
        expect(b.background).toBe('opaque');
        expect(b.output_format).toBe('png'); // sniff pngB64 字节
        expect(b.size).toBe('1024x1024');
    });

    it('quality=high 回显 high(走 pandatk:wetoken 2026-09-13 起不再收 high)', async () => {
        upstreamPng();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/pandatk/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'high',
            }),
            'generations',
            'pandatk',
        );
        expect(((await res.json()) as Record<string, string>).quality).toBe('high');
    });

    it('background=transparent(ominiapifull 支持透明)→ 回显 transparent', async () => {
        // ominiapifull 无 noTransparentBackground,返回带 alpha 的图(colorType 6)过透明校验
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1024, 6) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/ominiapifull/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
                background: 'transparent',
            }),
            'generations',
            'ominiapifull',
        );
        expect(res.status).toBe(200);
        expect(((await res.json()) as Record<string, string>).background).toBe('transparent');
    });

    it('output_format=jpeg → 转码真 jpeg 字节 + 回显 jpeg', async () => {
        // 造一张真 PNG(jimp 能解码),上游返回它
        const { Jimp } = await import('jimp');
        const png = Buffer.from(await new Jimp({ width: 8, height: 8, color: 0xff0000ff }).getBuffer('image/png'));
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: png.toString('base64') }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await genW({ quality: 'low', output_format: 'jpeg' });
        expect(res.status).toBe(200);
        const b = (await res.json()) as { data: Array<{ b64_json: string }>; output_format: string };
        const outBuf = Buffer.from(b.data[0].b64_json, 'base64');
        expect(outBuf[0]).toBe(0xff); // JPEG SOI
        expect(outBuf[1]).toBe(0xd8);
        expect(b.output_format).toBe('jpeg');
    });
});

// ---------------- per-provider 上游超时(2026-09-11,we-token 挂死不回头) ----------------
describe('per-provider upstreamTimeoutMs', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    /** 模拟【永不回响应头】的上游:promise 只在 signal abort 时 reject(与 we-token 挂死同形)。 */
    function hangingUpstream(): AbortSignal[] {
        const signals: AbortSignal[] = [];
        fetchMock.mockImplementation(
            (_url: string, init: RequestInit) =>
                new Promise<Response>((_resolve, reject) => {
                    const s = init.signal as AbortSignal;
                    signals.push(s);
                    s.addEventListener('abort', () =>
                        reject(new DOMException('This operation was aborted', 'AbortError')),
                    );
                }),
        );
        return signals;
    }

    it.each(['wetoken', 'wetokenasia'])('%s:300s 到点 abort → 503 failover(不再等满 600s)', async (prov) => {
        const signals = hangingUpstream();
        const p = handleAdapterImage(
            jsonReq(`http://portal.test/image-adapter/${prov}/v1/images/generations`, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'medium', // 2026-09-13 起 we-token 两线只收 low/medium,high 在守门就 503 打不到上游
            }),
            'generations',
            prov,
        );
        await vi.advanceTimersByTimeAsync(299_000);
        expect(signals).toHaveLength(1);
        expect(signals[0].aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(signals[0].aborted).toBe(true);
        const res = await p;
        expect(res.status).toBe(503);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('upstream_unavailable');
    });

    it('未设 upstreamTimeoutMs 的 provider(ominiapifull)仍是 600s', async () => {
        const signals = hangingUpstream();
        const p = handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/ominiapifull/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'high',
            }),
            'generations',
            'ominiapifull',
        );
        await vi.advanceTimersByTimeAsync(301_000);
        expect(signals).toHaveLength(1);
        expect(signals[0].aborted).toBe(false); // 300s 过了还没掐
        await vi.advanceTimersByTimeAsync(300_000);
        expect(signals[0].aborted).toBe(true); // 600s 才掐
        expect((await p).status).toBe(503);
    });
});

describe('wetokenasia 三档专线(asian-acc gpt-image-2-{low,medium,high} 按档按次)', () => {
    const gen = (provider: string, body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(`http://portal.test/image-adapter/${provider}/v1/images/generations`, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                ...body,
            }),
            'generations',
            provider,
        );

    it.each([
        ['wetokenasialow', 'low', 'gpt-image-2-low', 196],
        ['wetokenasiamedium', 'medium', 'gpt-image-2-medium', 1756],
        ['wetokenasiahigh', 'high', 'gpt-image-2-high', 7024],
    ])('%s:本档放行 → 路由 asian-acc + upstreamModel=%s + 官方合成 usage', async (provider, q, upModel, expectCt) => {
        okUpstream();
        const res = await gen(provider, { quality: q });
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://asian-acc.we-token.cc/v1/images/generations');
        expect(JSON.parse(init.body as string).model).toBe(upModel);
        expect((await res.json()).usage.output_tokens).toBe(expectCt);
    });

    it.each([
        ['wetokenasialow', ['medium', 'high']],
        ['wetokenasiamedium', ['low', 'high']],
        ['wetokenasiahigh', ['low', 'medium']],
    ])('%s:别档 503 让路,不打上游', async (provider, others) => {
        for (const q of others) {
            fetchMock.mockReset();
            const res = await gen(provider, { quality: q });
            expect(res.status).toBe(503);
            expect(fetchMock).not.toHaveBeenCalled();
        }
    });

    it('wetokenasiahigh:缺省 quality(→low)不属于 high 档 → 503 让路', async () => {
        const res = await gen('wetokenasiahigh', {});
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('wetokenasiamedium:size=auto medium 放行,按返回图实际尺寸合成官方 medium', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1024) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen('wetokenasiamedium', { quality: 'medium', size: 'auto' });
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(1756);
    });

    it('wetokenasiahigh + background=transparent → 503(we-token 未验证透明,fail-closed)', async () => {
        const res = await gen('wetokenasiahigh', { quality: 'high', background: 'transparent' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('wetokenasialow edits:multipart 送 gpt-image-2-low', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            formReq(
                'http://portal.test/image-adapter/wetokenasialow/v1/images/edits',
                { prompt: 'e', size: '1024x1024', quality: 'low' },
                [TINY_PNG],
            ),
            'edits',
            'wetokenasialow',
        );
        expect(res.status).toBe(200);
        expect((fetchMock.mock.calls[0][1].body as FormData).get('model')).toBe('gpt-image-2-low');
    });
});

// 2026-09-30:auto 的计费 + 回显改按【交付图实际像素】(16 对齐尺寸)。此前回显官方尺寸(1122x1402 / 1254x1254),
// 交付图却是对齐尺寸 → 客户报"返回的 size 和实际图片对不上",且非 16 倍数尺寸在官方计算器里是 Invalid size。
describe('size=auto 官方 1.5MP 语义(第 4 批,2026-09-17 官方 key 实测 1122×1402 / 1254² / 1672×941)', () => {
    const URL_FULL_GEN = 'http://portal.test/image-adapter/ominiapifull/v1/images/generations';
    const URL_FULL_EDIT = 'http://portal.test/image-adapter/ominiapifull/v1/images/edits';
    function upstreamPng(w: number, h: number) {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(w, h) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
    }
    // 33 字节 PNG 头(IHDR)当输入图:imageDimensions 读得出尺寸即可
    function pngHeader(w: number, h: number): Buffer {
        const png = Buffer.alloc(33);
        png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
        png.writeUInt32BE(13, 8);
        png.write('IHDR', 12, 'latin1');
        png.writeUInt32BE(w, 16);
        png.writeUInt32BE(h, 20);
        return png;
    }

    it('officialAutoDims:1.5MP 面积按比例开方取整,三个官方实测点 + 竖版 / 3:2', () => {
        expect(officialAutoDims(1)).toEqual({ w: 1254, h: 1254 });
        expect(officialAutoDims(16 / 9)).toEqual({ w: 1672, h: 941 });
        expect(officialAutoDims(4 / 5)).toEqual({ w: 1122, h: 1402 });
        expect(officialAutoDims(9 / 16)).toEqual({ w: 941, h: 1672 });
        expect(officialAutoDims(3 / 2)).toEqual({ w: 1536, h: 1024 });
        expect(officialAutoDims(10)).toEqual(officialAutoDims(3)); // 比例钳到 3:1
        expect(alignTo16({ w: 1122, h: 1402 })).toEqual({ w: 1120, h: 1408 });
        expect(matchesAutoRequest({ w: 1120, h: 1408 }, { w: 1122, h: 1402 })).toBe(true);
        expect(matchesAutoRequest({ w: 1024, h: 1024 }, { w: 1122, h: 1402 })).toBe(false);
        expect(promptAspectRatio('改成 16:9 的画幅')).toBe('16:9');
    });

    // 2026-09-30 官方 key 实测:auto = 模型按 prompt 自选画幅(「竖屏」→ 941×1672),不是固定尺寸。
    // openAllTiers / onlyQualities 上游 → auto 原样透传,模型自选,按返回图实际像素计费 + 回显。
    it('openAllTiers:generations auto → 上游原样收 "auto"(模型自选画幅);返图 941×1672 按实际计费 + 回显', async () => {
        upstreamPng(941, 1672);
        const res = await handleAdapterImage(
            jsonReq(URL_FULL_GEN, { model: 'gpt-image-2', prompt: '可爱的一只猫,竖屏', size: 'auto', quality: 'low' }),
            'generations',
            'ominiapifull',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        const [, init] = fetchMock.mock.calls[0];
        expect(JSON.parse(init.body).size).toBe('auto');
        expect(body.size).toBe('941x1672');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(941, 1672, 'low'));
    });

    it('openAllTiers:缺省 size → 上游也不带 size(官方缺省即 auto),返图 1120×1408 按实际', async () => {
        upstreamPng(1120, 1408);
        const res = await handleAdapterImage(
            jsonReq(URL_FULL_GEN, { model: 'gpt-image-2', prompt: 'a cat', quality: 'low' }),
            'generations',
            'ominiapifull',
        );
        const [, init] = fetchMock.mock.calls[0];
        expect(JSON.parse(init.body).size).toBeUndefined();
        expect((await res.json()).size).toBe('1120x1408');
    });

    it('openAllTiers:edits auto + 16:9 输入 → 上游原样收 "auto"(模型跟输入图),返图 1680×944 按实际计 130;输入图 token 不变', async () => {
        upstreamPng(1680, 944);
        const res = await handleAdapterImage(
            formReq(URL_FULL_EDIT, { model: 'gpt-image-2', prompt: 'add a bird', size: 'auto', quality: 'low' }, [
                pngHeader(1920, 1080),
            ]),
            'edits',
            'ominiapifull',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        const [, init] = fetchMock.mock.calls[0];
        expect((init.body as FormData).get('size')).toBe('auto');
        expect(body.size).toBe('1680x944');
        expect(body.usage.output_tokens).toBe(130);
        expect(body.usage.input_tokens_details.image_tokens).toBe(1508); // 1920×1080 输入图官方 patch(长边 ≥1024 → 0.5 缩放,同 4K)
    });

    it('openAllTiers:edits auto + prompt 写 16:9 → 不再由 portal 解析 prompt 折尺寸,原样交给模型', async () => {
        upstreamPng(1680, 944);
        const res = await handleAdapterImage(
            formReq(URL_FULL_EDIT, { model: 'gpt-image-2', prompt: '把这张图改成 16:9', size: 'auto' }, [
                pngHeader(1024, 1024),
            ]),
            'edits',
            'ominiapifull',
        );
        const [, init] = fetchMock.mock.calls[0];
        expect((init.body as FormData).get('size')).toBe('auto');
        expect((await res.json()).size).toBe('1680x944');
    });

    it('onlyQualities 上游(frimodelmedium)auto 同样透传 "auto"', async () => {
        upstreamPng(1264, 848);
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/frimodelmedium/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: 'auto',
                quality: 'medium',
            }),
            'generations',
            'frimodelmedium',
        );
        expect(res.status).toBe(200);
        const [, init] = fetchMock.mock.calls[0];
        expect(JSON.parse(init.body).size).toBe('auto');
        expect((await res.json()).size).toBe('1264x848');
    });

    it('守门上游(gateMinCt oaidist)auto 仍折成官方缺省画幅 16 对齐尺寸发上游(要先算 ct 才能守门)', async () => {
        upstreamPng(1120, 1408);
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/oaidist/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: 'auto',
                quality: 'high',
            }),
            'generations',
            'oaidist',
        );
        expect(res.status).toBe(200);
        const [, init] = fetchMock.mock.calls[0];
        expect(JSON.parse(init.body).size).toBe('1120x1408');
        expect((await res.json()).size).toBe('1120x1408');
    });

    it('透传 auto 且返回图尺寸读不出 → 按官方缺省画幅 1120x1408 计费 + 回显,不 503', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'bm90LXBuZw==' }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const res = await handleAdapterImage(
            jsonReq(URL_FULL_GEN, { model: 'gpt-image-2', prompt: 'x', size: 'auto', quality: 'low' }),
            'generations',
            'ominiapifull',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.size).toBe('1120x1408');
        expect(body.usage.output_tokens).toBe(187);
        expect(warn).toHaveBeenCalledWith(
            '[image-adapter] auto output dimensions unreadable, billing by default auto size',
            expect.objectContaining({ fallback: '1120x1408' }),
        );
        warn.mockRestore();
    });

    it('imageDimensions 读 WebP 三种头(VP8 / VP8L / VP8X)', () => {
        const riff = (chunk: string, payload: Buffer) => {
            const head = Buffer.alloc(20);
            head.write('RIFF', 0, 'latin1');
            head.writeUInt32LE(4 + 8 + payload.length, 4);
            head.write('WEBP', 8, 'latin1');
            head.write(chunk, 12, 'latin1');
            head.writeUInt32LE(payload.length, 16);
            return Buffer.concat([head, payload]);
        };
        // VP8 lossy:3 字节帧头 + 起始码 9d 01 2a + 宽高(14 bit)
        const vp8 = Buffer.alloc(10);
        vp8.set([0x9d, 0x01, 0x2a], 3);
        vp8.writeUInt16LE(1264, 6);
        vp8.writeUInt16LE(848, 8);
        expect(imageDimensions(riff('VP8 ', vp8))).toEqual({ w: 1264, h: 848 });
        // VP8L:签名 2f + 14 bit 宽-1 / 14 bit 高-1
        const vp8l = Buffer.alloc(5);
        vp8l[0] = 0x2f;
        const w1 = 768 - 1;
        const h1 = 1376 - 1;
        vp8l[1] = w1 & 0xff;
        vp8l[2] = ((w1 >> 8) & 0x3f) | ((h1 & 0x03) << 6);
        vp8l[3] = (h1 >> 2) & 0xff;
        vp8l[4] = (h1 >> 10) & 0x0f;
        expect(imageDimensions(riff('VP8L', vp8l))).toEqual({ w: 768, h: 1376 });
        // VP8X:4 字节 flags + 24 bit 宽-1 / 24 bit 高-1
        const vp8x = Buffer.alloc(10);
        vp8x.writeUIntLE(1918 - 1, 4, 3);
        vp8x.writeUIntLE(820 - 1, 7, 3);
        expect(imageDimensions(riff('VP8X', vp8x))).toEqual({ w: 1918, h: 820 });
    });

    it('auto 回显的 size 恒为 16 倍数(官方计算器认的合法尺寸),且等于交付图像素', async () => {
        for (const [w, h] of [
            [1120, 1408],
            [1248, 1248],
            [1680, 944],
        ]) {
            upstreamPng(w, h);
            const res = await handleAdapterImage(
                jsonReq(URL_FULL_GEN, { model: 'gpt-image-2', prompt: 'x', size: 'auto', quality: 'high' }),
                'generations',
                'ominiapifull',
            );
            const body = await res.json();
            expect(body.size).toBe(`${w}x${h}`);
            const [bw, bh] = String(body.size).split('x').map(Number);
            expect(bw % 16).toBe(0);
            expect(bh % 16).toBe(0);
            expect(body.usage.output_tokens).toBe(officialOutputTokens(w, h, 'high'));
        }
    });

    it('auto 但上游降级返 512²(与请求不符)→ 按实际 512² 计费(降级守卫不放松)', async () => {
        upstreamPng(512, 512);
        const res = await handleAdapterImage(
            jsonReq(URL_FULL_GEN, { model: 'gpt-image-2', prompt: 'x', size: 'auto', quality: 'low' }),
            'generations',
            'ominiapifull',
        );
        const body = await res.json();
        expect(body.size).toBe('512x512');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(512, 512, 'low'));
    });

    it('显式 size 行为不变:1024x1024 原样发上游、按实际计费', async () => {
        upstreamPng(1024, 1024);
        const res = await handleAdapterImage(
            jsonReq(URL_FULL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low' }),
            'generations',
            'ominiapifull',
        );
        const body = await res.json();
        const [, init] = fetchMock.mock.calls[0];
        expect(JSON.parse(init.body).size).toBe('1024x1024');
        expect(body.size).toBe('1024x1024');
        expect(body.usage.output_tokens).toBe(196);
    });
});

describe('第 5 批:webp 真交付 + generation_id(2026-09-19)', () => {
    const URL_FULL_GEN = 'http://portal.test/image-adapter/ominiapifull/v1/images/generations';
    // sharp 能解码的真 PNG(顶部 pngB64 是最小 IHDR/IDAT 骨架,libvips 拒解;jimp 时代够用)
    async function realPngB64(w: number, h: number): Promise<string> {
        const sharp = (await import('sharp')).default;
        return (
            await sharp({ create: { width: w, height: h, channels: 3, background: '#3355ff' } })
                .png()
                .toBuffer()
        ).toString('base64');
    }
    async function upstreamPng(w: number, h: number, n = 1) {
        const b64 = await realPngB64(w, h);
        fetchMock.mockImplementation(
            async () =>
                new Response(
                    JSON.stringify({ created: 1, data: Array.from({ length: n }, () => ({ b64_json: b64 })) }),
                    {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                    },
                ),
        );
    }
    it('output_format=webp → RIFF…WEBP 字节 + 回显 webp;output_compression 作为编码质量', async () => {
        await upstreamPng(1024, 1024);
        const res = await handleAdapterImage(
            jsonReq(URL_FULL_GEN, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
                output_format: 'webp',
                output_compression: 60,
            }),
            'generations',
            'ominiapifull',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        const buf = Buffer.from(body.data[0].b64_json, 'base64');
        expect(buf.toString('latin1', 0, 4)).toBe('RIFF');
        expect(buf.toString('latin1', 8, 12)).toBe('WEBP');
        expect(body.output_format).toBe('webp');
        expect(body.usage.output_tokens).toBe(196); // 转码不改计费(按原返回图 1024² 算)
    });
    it('data[] 每项带 generation_id(ig_ + 32 hex),n=2 各不相同', async () => {
        await upstreamPng(64, 64);
        const res = await handleAdapterImage(
            jsonReq(URL_FULL_GEN, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low', n: 2 }),
            'generations',
            'ominiapifull',
        );
        const body = await res.json();
        expect(body.data).toHaveLength(2);
        expect(body.data[0].generation_id).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        );
        expect(body.data[1].generation_id).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        );
        expect(body.data[0].generation_id).not.toBe(body.data[1].generation_id);
    });
});

describe('revehigh provider(reve.amlkcloud.top,gpt-image-2 high 专线,onlyQualities=[high])', () => {
    const URL_RV = 'http://portal.test/image-adapter/revehigh/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_RV, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'revehigh',
        );

    it('high 放行:路由 reve.amlkcloud.top,送裸 gpt-image-2,官方 high 合成 usage', async () => {
        okUpstream();
        const res = await gen({ quality: 'high' });
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://reve.amlkcloud.top/v1/images/generations');
        expect(JSON.parse(init.body as string).model).toBe('gpt-image-2');
        expect((await res.json()).usage.output_tokens).toBe(7024); // 官方 1024² high
    });

    it.each([
        ['low', { quality: 'low' }],
        ['medium', { quality: 'medium' }],
        ['auto(→low)', { quality: 'auto' }],
        ['缺省(→low)', {}],
    ])('非 high 拒(503 不打上游):%s', async (_label, extra) => {
        const res = await gen(extra);
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('high 不看尺寸:2880² / 4K high 均放行,按返回图实际尺寸合成', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(2880, 2880) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ quality: 'high', size: '2880x2880' });
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(officialOutputTokens(2880, 2880, 'high'));
    });

    it('high + background=transparent → 503(JPEG 无 alpha,fail-closed)', async () => {
        const res = await gen({ quality: 'high', background: 'transparent' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('上游返 url → 拉回转 b64,不外泄上游 url', async () => {
        fetchMock
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ created: 1, data: [{ url: 'https://img.dengche.cc/leo/x.jpg' }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
            )
            .mockResolvedValueOnce(
                new Response(new Uint8Array(Buffer.from(pngB64(2880, 2880), 'base64')), { status: 200 }),
            );
        const res = await gen({ quality: 'high', size: '2880x2880' });
        expect(res.status).toBe(200);
        const raw = JSON.stringify(await res.json());
        expect(raw).not.toContain('dengche');
    });

    it('brand 正则抹掉 amlkcloud / dengche / reve', () => {
        const out = sanitizeAdapterError(
            'reve.amlkcloud.top via dengche.cc failed',
            /\bamlkcloud\b|\bdengche\b|\breve\b/gi,
        );
        const lc = out.toLowerCase();
        expect(lc).not.toContain('amlkcloud');
        expect(lc).not.toContain('dengche');
    });
});

describe('revefull provider(reve.amlkcloud.top 同上游同 key 的全量线,openAllTiers)', () => {
    const URL_RF = 'http://portal.test/image-adapter/revefull/v1/images/generations';

    it('openAllTiers:方图 low 放行,路由 reve.amlkcloud.top,送裸 gpt-image-2,合成官方 196', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_RF, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low' }),
            'generations',
            'revefull',
        );
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://reve.amlkcloud.top/v1/images/generations');
        expect(JSON.parse(init.body as string).model).toBe('gpt-image-2');
        expect((await res.json()).usage.output_tokens).toBe(196); // 官方 1024² low
    });

    it('上游静默降级尺寸 → 按【客户请求尺寸】计费(low 1536×1024 实交 1264×848,2026-09-27 起对齐官方)', async () => {
        // 请求 1536×1024 low,上游降级返 1264×848 的图 → 账单跟请求走 1536×1024 low(官方计算器口径)
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1264, 848) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_RF, { model: 'gpt-image-2', prompt: 'x', size: '1536x1024', quality: 'low' }),
            'generations',
            'revefull',
        );
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(officialOutputTokens(1536, 1024, 'low'));
    });

    it('size=auto → 透传上游,按返回图实际尺寸(1024²)合成官方 low(196)', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1024) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_RF, { model: 'gpt-image-2', prompt: 'x', size: 'auto', quality: 'low' }),
            'generations',
            'revefull',
        );
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(196);
    });

    it('background=transparent → 503 拒(JPEG 无 alpha,fail-closed)', async () => {
        const res = await handleAdapterImage(
            jsonReq(URL_RF, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'medium',
                background: 'transparent',
            }),
            'generations',
            'revefull',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('上游返 dengche CDN url → 拉回转 b64,不外泄上游 url', async () => {
        fetchMock
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ created: 1, data: [{ url: 'https://img.dengche.cc/leo/x.jpg' }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
            )
            .mockResolvedValueOnce(
                new Response(new Uint8Array(Buffer.from(pngB64(2880, 2880), 'base64')), { status: 200 }),
            );
        const res = await handleAdapterImage(
            jsonReq(URL_RF, { model: 'gpt-image-2', prompt: 'x', size: '2880x2880', quality: 'high' }),
            'generations',
            'revefull',
        );
        expect(res.status).toBe(200);
        expect(JSON.stringify(await res.json())).not.toContain('dengche');
    });

    it('brand 正则抹掉 amlkcloud / dengche / reve / firefly(低档 adobe 底)', () => {
        const out = sanitizeAdapterError(
            'reve.amlkcloud.top via dengche.cc adobe firefly failed',
            /\bamlkcloud\b|\bdengche\b|\breve\b|\bfirefly\b/gi,
        );
        const lc = out.toLowerCase();
        expect(lc).not.toContain('amlkcloud');
        expect(lc).not.toContain('dengche');
        expect(lc).not.toContain('firefly');
        expect(lc).not.toContain('adobe');
    });
});

describe('frimodelhigh provider(frimodel 第四账号,onlyQualities=[high] + gpt-image-2-adobe)', () => {
    const URL_FH = 'http://portal.test/image-adapter/frimodelhigh/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_FH, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'frimodelhigh',
        );

    it('high 放行:路由 api.frimodel.com,上游 model 覆盖成 gpt-image-2-adobe,官方 high 合成 usage', async () => {
        okUpstream();
        const res = await gen({ quality: 'high' });
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.frimodel.com/v1/images/generations');
        expect(JSON.parse(init.body as string).model).toBe('gpt-image-2-adobe');
        expect((await res.json()).usage.output_tokens).toBe(7024); // 官方 1024² high
    });

    it.each([
        ['low', { quality: 'low' }],
        ['medium', { quality: 'medium' }],
        ['auto(→low)', { quality: 'auto' }],
        ['standard(→low)', { quality: 'standard' }],
        ['缺省(→low)', {}],
    ])('非 high 拒(503 不打上游):%s', async (_label, extra) => {
        const res = await gen(extra);
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('high 不看尺寸:1536×1024 high 放行,按返回图实际尺寸合成', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1536, 1024) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ quality: 'high', size: '1536x1024' });
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(officialOutputTokens(1536, 1024, 'high'));
    });

    it('high + background=transparent → 503(frimodel 家族不出真 alpha,fail-closed)', async () => {
        const res = await gen({ quality: 'high', background: 'transparent' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('multipart edits high → 放行且 form model 覆盖成 gpt-image-2-adobe', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            formReq(
                'http://portal.test/image-adapter/frimodelhigh/v1/images/edits',
                { prompt: 'e', size: '1024x1024', quality: 'high' },
                [TINY_PNG],
            ),
            'edits',
            'frimodelhigh',
        );
        expect(res.status).toBe(200);
        expect((fetchMock.mock.calls[0][1].body as FormData).get('model')).toBe('gpt-image-2-adobe');
    });

    it('上游返 Firefly S3 url → 拉回转 b64,不外泄上游 url', async () => {
        fetchMock
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        created: 1,
                        data: [{ url: 'https://pre-signed-firefly-prod.s3-accelerate.amazonaws.com/x.png' }],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                ),
            )
            .mockResolvedValueOnce(
                new Response(new Uint8Array(Buffer.from(pngB64(1024, 1024), 'base64')), { status: 200 }),
            );
        const res = await gen({ quality: 'high' });
        expect(res.status).toBe(200);
        const raw = JSON.stringify(await res.json());
        expect(raw).not.toContain('firefly');
        expect(raw).not.toContain('s3-accelerate');
    });

    it('brand 正则抹掉 frimodel / firefly / s3-accelerate', () => {
        const out = sanitizeAdapterError(
            'api.frimodel.com via pre-signed-firefly-prod.s3-accelerate.amazonaws.com failed',
            /\bfri-?model\b|\bfirefly\b|\bs3-accelerate\.amazonaws\.com\b/gi,
        );
        const lc = out.toLowerCase();
        expect(lc).not.toContain('frimodel');
        expect(lc).not.toContain('firefly');
        expect(lc).not.toContain('s3-accelerate');
    });
});

describe('frimodeladobe2 provider(frimodel 第五账号,onlyQualities=[low,medium] + gpt-image-2-adobe,真 OpenAI 字节经 Firefly S3)', () => {
    const URL_FA2 = 'http://portal.test/image-adapter/frimodeladobe2/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_FA2, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'frimodeladobe2',
        );

    it('registry:api.frimodel.com、upstreamModel gpt-image-2-adobe、只放 low/medium、透明 fail-closed、非 openAllTiers', () => {
        const p = IMAGE_PROVIDERS.frimodeladobe2;
        expect(p.baseUrl).toBe('https://api.frimodel.com');
        expect(p.upstreamModel).toBe('gpt-image-2-adobe');
        expect(p.onlyQualities).toEqual(['low', 'medium']);
        expect(p.noTransparentBackground).toBe(true);
        expect(p.openAllTiers).toBeFalsy();
    });

    it.each([
        ['low', { quality: 'low' }, 196],
        ['medium', { quality: 'medium' }, 1756],
        ['auto(→low)', { quality: 'auto' }, 196],
        ['缺省(→low)', {}, 196],
    ])('放行 %s:上游 model 覆盖成 gpt-image-2-adobe,按请求档官方公式合成 usage', async (_label, extra, out) => {
        okUpstream();
        const res = await gen(extra);
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.frimodel.com/v1/images/generations');
        expect(JSON.parse(init.body as string).model).toBe('gpt-image-2-adobe');
        expect((await res.json()).usage.output_tokens).toBe(out);
    });

    it('high 拒(503 不打上游):上游对 high 静默降 medium,让路给真 high 线', async () => {
        const res = await gen({ quality: 'high' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('medium 不看尺寸:2048² medium 放行,按返回图实际尺寸合成', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(2048, 2048) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ quality: 'medium', size: '2048x2048' });
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(officialOutputTokens(2048, 2048, 'medium'));
    });

    it('background=transparent → 503(上游 400 不支持,fail-closed 不打上游)', async () => {
        const res = await gen({ quality: 'medium', background: 'transparent' });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('multipart edits medium → 放行且 form model 覆盖成 gpt-image-2-adobe', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            formReq(
                'http://portal.test/image-adapter/frimodeladobe2/v1/images/edits',
                { prompt: 'e', size: '1024x1024', quality: 'medium' },
                [TINY_PNG],
            ),
            'edits',
            'frimodeladobe2',
        );
        expect(res.status).toBe(200);
        expect((fetchMock.mock.calls[0][1].body as FormData).get('model')).toBe('gpt-image-2-adobe');
    });

    it('上游恒返 Firefly S3 url → 拉回转 b64,不外泄上游 url', async () => {
        fetchMock
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        created: 1,
                        data: [{ url: 'https://pre-signed-firefly-prod.s3-accelerate.amazonaws.com/x.png' }],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                ),
            )
            .mockResolvedValueOnce(
                new Response(new Uint8Array(Buffer.from(pngB64(1024, 1024), 'base64')), { status: 200 }),
            );
        const res = await gen({ quality: 'low' });
        expect(res.status).toBe(200);
        const raw = JSON.stringify(await res.json());
        expect(raw).not.toContain('firefly');
        expect(raw).not.toContain('s3-accelerate');
    });
});

describe('luckfill provider(Firefly 转售真 OpenAI 字节、只渲染 medium;全量 openAllTiers + low/high→medium 替换 + 透明拒)', () => {
    const URL_F = 'http://portal.test/image-adapter/luckfill/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_F, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'luckfill',
        );

    it('registry:api.luckfill.com、openAllTiers、upstreamQuality {low→medium, high→medium}、无 sizes/onlyQualities/transport、透明拒;brand 抹 luckfill / submit|poll failed / Firefly S3 / 前缀', () => {
        const p = IMAGE_PROVIDERS.luckfill;
        expect(p.baseUrl).toBe('https://api.luckfill.com');
        expect(p.openAllTiers).toBe(true);
        expect(p.upstreamQuality).toEqual({ low: 'medium', high: 'medium' });
        expect(p.sizes).toBeUndefined();
        expect(p.onlyQualities).toBeUndefined();
        expect(p.transport).toBeUndefined();
        expect(p.noTransparentBackground).toBe(true);
        expect('luckfill luck-fill adobe特价 Adobe firefly'.replace(p.brand, '*')).toBe('* * * * *');
        expect('poll failed: 400 Bad request to openai: Transparent background'.replace(p.brand, '')).toBe(
            '400 Transparent background',
        );
        expect('submit failed: 451 legal_error'.replace(p.brand, '')).toBe('451 legal_error');
        expect('https://pre-signed-firefly-prod.s3-accelerate.amazonaws.com/x'.replace(p.brand, '*')).toBe(
            'https://*/x',
        );
    });

    it('三档 × 任意尺寸全放行:上游 quality 恒发 medium(JSON 与 multipart),回显与计费按客户请求档', async () => {
        for (const [size, q] of [
            ['1024x1024', 'low'],
            ['1024x1024', 'medium'],
            ['1024x1024', 'high'],
            ['1344x1008', 'low'],
            ['3840x2160', 'high'],
        ] as const) {
            fetchMock.mockReset();
            okUpstream();
            const res = await gen({ size, quality: q });
            expect(res.status).toBe(200);
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe('https://api.luckfill.com/v1/images/generations');
            const sent = JSON.parse(init.body as string);
            expect(sent.model).toBe('gpt-image-2');
            expect(sent.quality).toBe('medium');
            const [w, h] = size.split('x').map(Number);
            const body = await res.json();
            expect(body.quality).toBe(q);
            expect(body.size).toBe(size);
            expect(body.usage.output_tokens).toBe(officialOutputTokens(w, h, q));
        }
        fetchMock.mockReset();
        okUpstream();
        const res = await handleAdapterImage(
            formReq(
                'http://portal.test/image-adapter/luckfill/v1/images/edits',
                { model: 'gpt-image-2', prompt: 'watercolor', size: '1024x1024', quality: 'low' },
                [TINY_PNG],
            ),
            'edits',
            'luckfill',
        );
        expect(res.status).toBe(200);
        const form = fetchMock.mock.calls[0][1].body as FormData;
        expect(form.get('quality')).toBe('medium');
        expect(((await res.json()) as { quality: string }).quality).toBe('low');
    });

    it('size=auto 原样透传,按返回图实际尺寸(上游 auto → 2048²)计费 + 回显', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(2048, 2048) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ size: 'auto', quality: 'low' });
        expect(res.status).toBe(200);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).size).toBe('auto');
        const body = await res.json();
        expect(body.size).toBe('2048x2048');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(2048, 2048, 'low'));
    });

    it('透明请求 → 503 让路不打上游;上游 451 legal_error → 终态 400 内容安全(不泄品牌);上游 500 poll failed → 503 中性体', async () => {
        okUpstream();
        const r0 = await gen({ quality: 'low', background: 'transparent' });
        expect(r0.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();

        fetchMock.mockReset();
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    error: {
                        message: 'submit failed: 451 {"error_code":"legal_error","message":""}',
                        type: 'api_error',
                        param: '',
                        code: 'api_error',
                    },
                }),
                { status: 451 },
            ),
        );
        const r1 = await gen({ quality: 'high' });
        expect(r1.status).toBe(400);
        const t1 = await r1.text();
        expect(JSON.parse(t1).error.code).toBe('moderation_blocked');
        expect(t1).not.toMatch(/luckfill|submit failed/i);

        fetchMock.mockReset();
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    error: {
                        message: 'poll failed: 502 upstream gone (luckfill)',
                        type: 'api_error',
                        param: '',
                        code: 'api_error',
                    },
                }),
                { status: 500 },
            ),
        );
        const r2 = await gen({ quality: 'medium' });
        expect(r2.status).toBe(503);
        expect(await r2.text()).not.toMatch(/luckfill|poll failed/i);
    });
});

describe('llmway provider(Firefly 线只渲染 medium;全量 openAllTiers + low/high→medium 上游替换、回显/计费按请求档 + 透明拒)', () => {
    const URL_L = 'http://portal.test/image-adapter/llmway/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_L, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'llmway',
        );

    it('registry:llmway.ai、openAllTiers、upstreamQuality {low→medium, high→medium}、无 sizes/onlyQualities/transport、透明拒;brand 抹 llmway / 熔断文案 / poll failed / Firefly S3 / 前缀', () => {
        const p = IMAGE_PROVIDERS.llmway;
        expect(p.baseUrl).toBe('https://llmway.ai');
        expect(p.openAllTiers).toBe(true);
        expect(p.upstreamQuality).toEqual({ low: 'medium', high: 'medium' });
        expect(p.sizes).toBeUndefined();
        expect(p.onlyQualities).toBeUndefined();
        expect(p.transport).toBeUndefined();
        expect(p.noTransparentBackground).toBe(true);
        expect('llmway llm-way llm-gpt-2-medium Adobe firefly'.replace(p.brand, '*')).toBe('* * * * *');
        expect(
            'All 1 channels for model gpt-image-2 under group llm-gpt-2-medium are temporarily suspended by circuit breaker (last upstream error: status_429), auto-recovery probe in ~121s (request id: x)'.replace(
                p.brand,
                '*',
            ),
        ).toBe(
            'All 1 channels for model gpt-image-2 under group * are temporarily suspended by * (last upstream error: status_429), *(request id: x)',
        );
        expect('poll failed: 400 Bad request to openai: Transparent background'.replace(p.brand, '')).toBe(
            '400 Transparent background',
        );
        expect('https://pre-signed-firefly-prod.s3-accelerate.amazonaws.com/x'.replace(p.brand, '*')).toBe(
            'https://*/x',
        );
    });

    it('三档 × 任意尺寸全放行:上游 quality 恒发 medium(JSON 与 multipart),回显与计费按客户请求档', async () => {
        for (const [size, q] of [
            ['1024x1024', 'low'],
            ['1024x1024', 'medium'],
            ['1024x1024', 'high'],
            ['1024x1024', 'HIGH'],
            ['1344x1008', 'low'],
            ['3840x2160', 'high'],
        ] as const) {
            fetchMock.mockReset();
            okUpstream();
            const res = await gen({ size, quality: q });
            expect(res.status).toBe(200);
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe('https://llmway.ai/v1/images/generations');
            const sent = JSON.parse(init.body as string);
            expect(sent.model).toBe('gpt-image-2');
            expect(sent.quality).toBe('medium');
            const [w, h] = size.split('x').map(Number);
            const body = await res.json();
            expect(body.quality).toBe(q.toLowerCase());
            expect(body.size).toBe(size);
            expect(body.usage.output_tokens).toBe(
                officialOutputTokens(w, h, q.toLowerCase() as 'low' | 'medium' | 'high'),
            );
        }
        fetchMock.mockReset();
        okUpstream();
        const res = await handleAdapterImage(
            formReq(
                'http://portal.test/image-adapter/llmway/v1/images/edits',
                { model: 'gpt-image-2', prompt: 'watercolor', size: '1024x1024', quality: 'high' },
                [TINY_PNG],
            ),
            'edits',
            'llmway',
        );
        expect(res.status).toBe(200);
        const form = fetchMock.mock.calls[0][1].body as FormData;
        expect(form.get('quality')).toBe('medium');
        expect(((await res.json()) as { quality: string }).quality).toBe('high');
    });

    it('size=auto 原样透传(openAllTiers),按返回图实际尺寸计费 + 回显', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1402, 1122) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ size: 'auto', quality: 'low' });
        expect(res.status).toBe(200);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).size).toBe('auto');
        const body = await res.json();
        expect(body.size).toBe('1402x1122');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(1402, 1122, 'low'));
    });

    it('透明请求 → 503 让路不打上游;上游 503 熔断 / 500 poll failed / 429 → 503 中性体不泄品牌与熔断文案', async () => {
        okUpstream();
        const r0 = await gen({ quality: 'low', background: 'transparent' });
        expect(r0.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
        for (const [status, msg, code] of [
            [
                503,
                'All 1 channels for model gpt-image-2 under group llm-gpt-2-medium are temporarily suspended by circuit breaker (last upstream error: status_429: no active tokens available), auto-recovery probe in ~121s',
                'channel_circuit_open',
            ],
            [500, 'poll failed: 502 upstream gone (llmway)', 'new_api_error'],
            [429, 'no active tokens available', 'rate_limited'],
        ] as const) {
            fetchMock.mockReset();
            fetchMock.mockResolvedValue(
                new Response(JSON.stringify({ error: { message: msg, type: 'new_api_error', param: '', code } }), {
                    status,
                }),
            );
            const r = await gen({ quality: 'high' });
            expect(r.status).toBe(503);
            expect(await r.text()).not.toMatch(/llmway|llm-gpt-2|circuit breaker|poll failed/i);
        }
    });
});

describe('junzehigh provider(钧泽 gpt-image-high SKU,10k pool 网关,全量 openAllTiers + upstreamModel 映射 + 透明拒)', () => {
    const URL_J = 'http://portal.test/image-adapter/junzehigh/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_J, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'junzehigh',
        );

    it('registry:ai.junze.me、upstreamModel=gpt-image-high、openAllTiers、无 sizes/upstreamQuality/onlyQualities/transport、透明拒;brand 抹 junze / 10k pool / ERR 码 / Firefly S3 / 前缀', () => {
        const p = IMAGE_PROVIDERS.junzehigh;
        expect(p.baseUrl).toBe('https://ai.junze.me');
        expect(p.upstreamModel).toBe('gpt-image-high');
        expect(p.openAllTiers).toBe(true);
        expect(p.sizes).toBeUndefined();
        expect(p.upstreamQuality).toBeUndefined();
        expect(p.onlyQualities).toBeUndefined();
        expect(p.transport).toBeUndefined();
        expect(p.noTransparentBackground).toBe(true);
        expect('junze 钧泽 distributor 10k pool ERR-A3173747BB Adobe firefly'.replace(p.brand, '*')).toBe(
            '* 钧泽 * * * * *',
        );
        expect('https://pre-signed-firefly-prod.s3-accelerate.amazonaws.com/x'.replace(p.brand, '*')).toBe(
            'https://*/x',
        );
        expect('Bad request to openai: Transparent background'.replace(p.brand, '')).toBe('Transparent background');
    });

    it('三档 × 任意尺寸全放行:上游 model 恒发 gpt-image-high(JSON 与 multipart),quality 原样透传,回显 gpt-image-2 语义 + 官方账单', async () => {
        for (const [size, q] of [
            ['1024x1024', 'low'],
            ['1024x1024', 'medium'],
            ['1024x1024', 'high'],
            ['1344x1008', 'low'],
            ['3840x2160', 'high'],
        ] as const) {
            fetchMock.mockReset();
            okUpstream();
            const res = await gen({ size, quality: q });
            expect(res.status).toBe(200);
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe('https://ai.junze.me/v1/images/generations');
            const sent = JSON.parse(init.body as string);
            expect(sent.model).toBe('gpt-image-high');
            expect(sent.quality).toBe(q);
            const [w, h] = size.split('x').map(Number);
            const body = await res.json();
            expect(body.quality).toBe(q);
            expect(body.size).toBe(size);
            expect(body.usage.output_tokens).toBe(officialOutputTokens(w, h, q));
        }
        fetchMock.mockReset();
        okUpstream();
        const res = await handleAdapterImage(
            formReq(
                'http://portal.test/image-adapter/junzehigh/v1/images/edits',
                { model: 'gpt-image-2', prompt: 'watercolor', size: '1024x1024', quality: 'high' },
                [TINY_PNG],
            ),
            'edits',
            'junzehigh',
        );
        expect(res.status).toBe(200);
        const form = fetchMock.mock.calls[0][1].body as FormData;
        expect(form.get('model')).toBe('gpt-image-high');
        expect(form.get('quality')).toBe('high');
    });

    it('size=auto 原样透传(openAllTiers),按返回图实际尺寸计费 + 回显', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1024) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ size: 'auto', quality: 'high' });
        expect(res.status).toBe(200);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).size).toBe('auto');
        const body = await res.json();
        expect(body.size).toBe('1024x1024');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(1024, 1024, 'high'));
    });

    it('透明请求 → 503 让路不打上游;上游 503 10k pool / 429 并发上限 / 502 → 503 中性体不泄品牌与 ERR 码', async () => {
        okUpstream();
        const r0 = await gen({ quality: 'low', background: 'transparent' });
        expect(r0.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
        for (const [status, msg, type] of [
            [503, '10k pool upstream unavailable', 'pool_upstream_unavailable'],
            [429, 'generation concurrency limit reached; retry shortly', 'rate_limited'],
            [429, 'account selection is busy; retry shortly', 'rate_limited'],
            [502, '10k pool upstream unavailable', 'server_error'],
        ] as const) {
            fetchMock.mockReset();
            fetchMock.mockResolvedValue(
                new Response(JSON.stringify({ error: { message: msg, type, param: '', code: 'ERR-ECB7236D2D' } }), {
                    status,
                }),
            );
            const r = await gen({ quality: 'high' });
            expect(r.status).toBe(503);
            expect(await r.text()).not.toMatch(/junze|钧泽|10k pool|ERR-/i);
        }
    });
});

describe('junze / junzestable provider(钧泽 API,Firefly 转售,openAllTiers 紧急备用线)', () => {
    const URL_JUNZE = 'http://portal.test/image-adapter/junze/v1/images/generations';
    const URL_STABLE = 'http://portal.test/image-adapter/junzestable/v1/images/generations';

    it('路由到 ai.junze.me,key 透传,model 裸 gpt-image-2 + 显式 b64_json', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_JUNZE, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'high' }),
            'generations',
            'junze',
        );
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://ai.junze.me/v1/images/generations');
        expect(init.headers.authorization).toBe('Bearer sk-upstream-test');
        const sent = JSON.parse(init.body as string);
        expect(sent.model).toBe('gpt-image-2'); // 上游认裸名,无 upstreamModel 覆盖
        expect(sent.response_format).toBe('b64_json');
    });

    // 【备用线的核心契约】无 gateMinCt —— 主力全挂时什么都得接住,亏钱档也放行,
    // 绝不能因为守门把客户请求拒成 503(operator 2026-09-24 明确要求)。
    it.each([
        ['1024² low(196,亏)', { size: '1024x1024', quality: 'low' }],
        ['1024² medium(1,756,亏)', { size: '1024x1024', quality: 'medium' }],
        ['1536×1024 high(5,488,亏)', { size: '1536x1024', quality: 'high' }],
        ['1024² 缺省 quality(→low,亏)', { size: '1024x1024' }],
        ['size=auto(gateMinCt 线会拒,备用线必须接)', { size: 'auto' }],
        ['1024² high(7,024,赚)', { size: '1024x1024', quality: 'high' }],
        ['4K high(13,342,赚)', { size: '3840x2160', quality: 'high' }],
    ])('junze 全量放行(含亏钱档):%s', async (_label, extra) => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_JUNZE, { model: 'gpt-image-2', prompt: 'x', ...extra }),
            'generations',
            'junze',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('junzestable 同为全量线(贵 50%,只在 junze 也不行时启用),同上游同契约', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL_STABLE, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low' }),
            'generations',
            'junzestable',
        );
        expect(res.status).toBe(200);
        expect(fetchMock.mock.calls[0][0]).toBe('https://ai.junze.me/v1/images/generations');
    });

    it('计费按【客户请求的 quality】+ 返回图实际尺寸(1024² high = 7,024)', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1024) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_JUNZE, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'high' }),
            'generations',
            'junze',
        );
        expect((await res.json()).usage.output_tokens).toBe(officialOutputTokens(1024, 1024, 'high'));
    });

    it('方图静默降级(请求 3840² → 上游封顶 2880²)按【返回图实际尺寸】计费,不按请求值超收', async () => {
        // 2026-09-24 实测:3072²/3840² 都被上游降到 2880²。
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(2880, 2880) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL_JUNZE, { model: 'gpt-image-2', prompt: 'x', size: '3840x3840', quality: 'high' }),
            'generations',
            'junze',
        );
        expect(res.status).toBe(200);
        expect((await res.json()).usage.output_tokens).toBe(officialOutputTokens(2880, 2880, 'high'));
    });

    it('透明背景 fail-closed:openAllTiers 不豁免这条 → 仍 503 不打上游', async () => {
        const res = await handleAdapterImage(
            jsonReq(URL_JUNZE, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'high',
                background: 'transparent',
            }),
            'generations',
            'junze',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('brand 正则抹掉 junze / distributor / firefly / s3-accelerate', () => {
        const out = sanitizeAdapterError(
            'ai.junze.me: No available channel for model gpt-image-9 under group default (distributor); ' +
                'image from pre-signed-firefly-prod.s3-accelerate.amazonaws.com',
            /\bjun-?ze\b|\bdistributor\b|\bfirefly\b|\bs3-accelerate\.amazonaws\.com\b/gi,
        );
        const lc = out.toLowerCase();
        expect(lc).not.toContain('junze');
        expect(lc).not.toContain('distributor');
        expect(lc).not.toContain('firefly');
        expect(lc).not.toContain('s3-accelerate');
    });
});

describe('显式 size 按【客户请求尺寸】计费(2026-09-27 operator 拍板:对齐官方计算器,上游缩图只 warn)', () => {
    const URL_JUNZE = 'http://portal.test/image-adapter/junze/v1/images/generations';
    const URL_FULL = 'http://portal.test/image-adapter/ominiapifull/v1/images/generations';
    function upstreamPng(w: number, h: number) {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(w, h) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
    }

    it('1536x1024 high,上游静默缩到 1264x848(junze 实况)→ 仍记官方 5488、size 回显 1536x1024', async () => {
        upstreamPng(1264, 848);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const res = await handleAdapterImage(
            jsonReq(URL_JUNZE, { model: 'gpt-image-2', prompt: 'x', size: '1536x1024', quality: 'high' }),
            'generations',
            'junze',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.usage.output_tokens).toBe(5488);
        expect(body.size).toBe('1536x1024');
        // 官方按实际会是 4719 —— 这正是客户对不上账的数字,不能再出现
        expect(officialOutputTokens(1264, 848, 'high')).toBe(4719);
        expect(warn).toHaveBeenCalledWith(
            '[image-adapter] upstream coerced size, billing by requested',
            expect.objectContaining({ requested: '1536x1024', actual: '1264x848' }),
        );
        warn.mockRestore();
    });

    it('上游如实出图(1024x1024 → 1024x1024)→ 请求与实际一致,196,不打 warn', async () => {
        upstreamPng(1024, 1024);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const res = await handleAdapterImage(
            jsonReq(URL_FULL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low' }),
            'generations',
            'ominiapifull',
        );
        const body = await res.json();
        expect(body.usage.output_tokens).toBe(196);
        expect(body.size).toBe('1024x1024');
        expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('coerced'), expect.anything());
        warn.mockRestore();
    });

    it('约束外显式 size(7000x7000 绕过 proxy 校验)上游降级出 2048² → 退回按实际 2048² 计费,不按请求 38 倍超收', async () => {
        upstreamPng(2048, 2048);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const res = await handleAdapterImage(
            jsonReq(URL_FULL, { model: 'gpt-image-2', prompt: 'x', size: '7000x7000', quality: 'low' }),
            'generations',
            'ominiapifull',
        );
        const body = await res.json();
        expect(body.size).toBe('2048x2048');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(2048, 2048, 'low'));
        expect(warn).toHaveBeenCalledWith(
            '[image-adapter] upstream coerced size, billing by actual',
            expect.objectContaining({ actual: '2048x2048' }),
        );
        warn.mockRestore();
    });

    it('auto 路径不变:上游降级返 512² → 仍按实际 512²(降级守卫不放松)', async () => {
        upstreamPng(512, 512);
        const res = await handleAdapterImage(
            jsonReq(URL_FULL, { model: 'gpt-image-2', prompt: 'x', size: 'auto', quality: 'low' }),
            'generations',
            'ominiapifull',
        );
        const body = await res.json();
        expect(body.size).toBe('512x512');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(512, 512, 'low'));
    });

    it('isOfficialSize:官方约束(16 整除 / 长边 ≤3840 / 比例 ≤3 / 像素 65.5万~829.4万)', () => {
        expect(isOfficialSize(1024, 1024)).toBe(true);
        expect(isOfficialSize(1536, 1024)).toBe(true);
        expect(isOfficialSize(3840, 2160)).toBe(true);
        expect(isOfficialSize(2880, 2880)).toBe(true);
        expect(isOfficialSize(1264, 848)).toBe(true);
        expect(isOfficialSize(1000, 1000)).toBe(false); // 非 16 整除
        expect(isOfficialSize(7000, 7000)).toBe(false); // 超长边 + 超像素
        expect(isOfficialSize(512, 512)).toBe(false); // 像素不足
        expect(isOfficialSize(3840, 1024)).toBe(false); // 比例 3.75 > 3
        expect(isOfficialSize(3072, 3072)).toBe(false); // 943 万像素超上限
    });
});

describe('yuanshudian provider(元数点 API,Adobe Firefly 原生 C2PA,openAllTiers 全量线 $0.07/张)', () => {
    const URL = 'http://portal.test/image-adapter/yuanshudian/v1/images/generations';

    it('路由到 api.yuanshudian.com,key 透传,model 裸 gpt-image-2 + 显式 b64_json', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'high' }),
            'generations',
            'yuanshudian',
        );
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.yuanshudian.com/v1/images/generations');
        expect(init.headers.authorization).toBe('Bearer sk-upstream-test');
        const sent = JSON.parse(init.body as string);
        expect(sent.model).toBe('gpt-image-2'); // 上游只有裸名
        expect(sent.response_format).toBe('b64_json'); // 2026-09-28 实测上游认此参数返纯 b64
    });

    // 全量线核心契约:无 gateMinCt,亏钱档也放行(operator 2026-09-28 拍板)。
    it.each([
        ['1024² low(196,亏)', { size: '1024x1024', quality: 'low' }],
        ['1024² medium(1,756,亏)', { size: '1024x1024', quality: 'medium' }],
        ['1024² high(7,024,亏 —— 成本 ¥0.504 > 售价 ¥0.274)', { size: '1024x1024', quality: 'high' }],
        ['1536×1024 high(5,488,亏)', { size: '1536x1024', quality: 'high' }],
        ['size=auto(gateMinCt 线会拒,全量线必须接)', { size: 'auto' }],
        ['2048² high(14,272,赚)', { size: '2048x2048', quality: 'high' }],
        ['4K high(13,342,赚)', { size: '3840x2160', quality: 'high' }],
    ])('yuanshudian 全量放行(含亏钱档):%s', async (_label, extra) => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL, { model: 'gpt-image-2', prompt: 'x', ...extra }),
            'generations',
            'yuanshudian',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('上游缺省只返 url(r2.52image.xyz 图床)→ 适配器拉回转 b64,响应只含 b64_json 不外泄 url', async () => {
        const png = pngB64(1024, 1024);
        fetchMock.mockImplementation(async (url: string) => {
            if (String(url).includes('r2.52image.xyz')) {
                return new Response(Buffer.from(png, 'base64'), {
                    status: 200,
                    headers: { 'content-type': 'image/png' },
                });
            }
            return new Response(JSON.stringify({ created: 1, data: [{ url: 'https://r2.52image.xyz/gen/abc.png' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });
        const res = await handleAdapterImage(
            jsonReq(URL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low' }),
            'generations',
            'yuanshudian',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toHaveLength(1);
        expect(typeof body.data[0].b64_json).toBe('string');
        expect(body.data[0].url).toBeUndefined();
        expect(JSON.stringify(body)).not.toContain('52image');
    });

    it('计费按客户请求 quality + 尺寸合成官方账单(1024² high = 7,024),丢弃上游 usage', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(
                    JSON.stringify({
                        created: 1,
                        data: [{ b64_json: pngB64(1024, 1024) }],
                        usage: { input_tokens: 40, output_tokens: 7024, total_tokens: 7064 },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                ),
        );
        const res = await handleAdapterImage(
            jsonReq(URL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'high' }),
            'generations',
            'yuanshudian',
        );
        expect((await res.json()).usage.output_tokens).toBe(officialOutputTokens(1024, 1024, 'high'));
    });

    it('上游池抖动 502 "candidate upstream unavailable" → 5xx failover(503 让 new-api 换渠道/重试),不终态化', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(
                    JSON.stringify({
                        error: { message: 'candidate upstream unavailable', type: 'invalid_request_error' },
                    }),
                    { status: 502, headers: { 'content-type': 'application/json' } },
                ),
        );
        const res = await handleAdapterImage(
            jsonReq(URL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low' }),
            'generations',
            'yuanshudian',
        );
        expect(res.status).toBe(503);
        const text = (await res.text()).toLowerCase();
        expect(text).not.toContain('candidate upstream');
        expect(text).not.toContain('yuanshudian');
    });

    it('透明背景 fail-closed:openAllTiers 不豁免 → 503 不打上游', async () => {
        const res = await handleAdapterImage(
            jsonReq(URL, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'high',
                background: 'transparent',
            }),
            'generations',
            'yuanshudian',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('brand 正则抹掉 yuanshudian / 52image / candidate upstream / firefly(adobe 由 sanitize 通用兜)', () => {
        const out = sanitizeAdapterError(
            'api.yuanshudian.com: candidate upstream unavailable; image at r2.52image.xyz signed by Adobe Firefly',
            IMAGE_PROVIDERS.yuanshudian.brand,
        );
        const lc = out.toLowerCase();
        expect(lc).not.toContain('yuanshudian');
        expect(lc).not.toContain('52image');
        expect(lc).not.toContain('candidate upstream');
        expect(lc).not.toContain('firefly');
        expect(lc).not.toContain('adobe');
    });
});

describe('open302 provider(开放堆栈,非 new-api 三源混池,openAllTiers 全量线,high 上游只给 medium)', () => {
    const URL = 'http://portal.test/image-adapter/open302/v1/images/generations';

    it('路由到 open302.com,key 透传,model 裸 gpt-image-2 + 显式 b64_json', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'high' }),
            'generations',
            'open302',
        );
        expect(res.status).toBe(200);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://open302.com/v1/images/generations');
        expect(init.headers.authorization).toBe('Bearer sk-upstream-test');
        const sent = JSON.parse(init.body as string);
        expect(sent.model).toBe('gpt-image-2');
        expect(sent.response_format).toBe('b64_json'); // 2026-09-28 实测上游认此参数返纯 b64
    });

    // 全量线核心契约:无 gateMinCt,任何档位含 auto 都放行(operator 2026-09-28 拍板)。
    it.each([
        ['1024² low(196)', { size: '1024x1024', quality: 'low' }],
        ['1024² medium(1,756)', { size: '1024x1024', quality: 'medium' }],
        ['1024² high(7,024;上游实给 medium,按请求档计费 = 知情取舍)', { size: '1024x1024', quality: 'high' }],
        ['size=auto', { size: 'auto' }],
        ['2048² medium(3,568)', { size: '2048x2048', quality: 'medium' }],
        ['4K high(13,342;上游真 4K 但 medium 刻度)', { size: '3840x2160', quality: 'high' }],
    ])('open302 全量放行:%s', async (_label, extra) => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(URL, { model: 'gpt-image-2', prompt: 'x', ...extra }),
            'generations',
            'open302',
        );
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('上游回显 quality=medium + 自报 usage 一律丢弃,按客户请求 high 合成官方账单(1024² = 7,024)并回显 high', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(
                    JSON.stringify({
                        created: 1,
                        size: '1024x1024',
                        quality: 'medium',
                        data: [{ b64_json: pngB64(1024, 1024) }],
                        usage: { input_tokens: 34, output_tokens: 1756, total_tokens: 1790 },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                ),
        );
        const res = await handleAdapterImage(
            jsonReq(URL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'high' }),
            'generations',
            'open302',
        );
        const body = await res.json();
        expect(body.usage.output_tokens).toBe(officialOutputTokens(1024, 1024, 'high'));
        expect(body.quality).toBe('high');
    });

    it('上游缺省只返 url(r2.open302.com 图床)→ 拉回转 b64,响应不外泄 url / open302 字样', async () => {
        const png = pngB64(1024, 1024);
        fetchMock.mockImplementation(async (url: string) => {
            if (String(url).includes('r2.open302.com')) {
                return new Response(Buffer.from(png, 'base64'), {
                    status: 200,
                    headers: { 'content-type': 'image/png' },
                });
            }
            return new Response(JSON.stringify({ created: 1, data: [{ url: 'https://r2.open302.com/x/abc.png' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });
        const res = await handleAdapterImage(
            jsonReq(URL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low' }),
            'generations',
            'open302',
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(typeof body.data[0].b64_json).toBe('string');
        expect(body.data[0].url).toBeUndefined();
        expect(JSON.stringify(body)).not.toContain('open302');
    });

    it('透明背景 fail-closed(未验证)→ 503 不打上游', async () => {
        const res = await handleAdapterImage(
            jsonReq(URL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', background: 'transparent' }),
            'generations',
            'open302',
        );
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('上游 5xx(非 new-api,错误体形态未知)→ failover 503 且错误体脱敏', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ error: { message: 'open302 upstream busy, 开放堆栈 retry' } }), {
                    status: 502,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await handleAdapterImage(
            jsonReq(URL, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', quality: 'low' }),
            'generations',
            'open302',
        );
        expect(res.status).toBe(503);
        const text = (await res.text()).toLowerCase();
        expect(text).not.toContain('open302');
        expect(text).not.toContain('开放堆栈');
    });

    it('brand 正则抹掉 open302 / 词元 / 开放堆栈 / firefly(adobe 由 sanitize 通用兜)', () => {
        const out = sanitizeAdapterError(
            'open302.com (杭州词元智界 开放堆栈): image at r2.open302.com signed by Adobe Firefly',
            IMAGE_PROVIDERS.open302.brand,
        );
        const lc = out.toLowerCase();
        for (const w of ['open302', '词元', '开放堆栈', 'firefly', 'adobe']) expect(lc).not.toContain(w);
    });
});

describe('monkeycoding provider(Go 网关重编码剥 C2PA;2.0 高档非真 high 但 operator 全接;openAllTiers、透明放行)', () => {
    const URL_M = 'http://portal.test/image-adapter/monkeycoding/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_M, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'monkeycoding',
        );

    it('registry:47.251.171.153(原 api.monkeycoding.club 域名限速)、openAllTiers、无 sizes/upstreamQuality/onlyQualities/transport、透明不拒(实测真 RGBA);brand 抹 monkeycoding 变体 / adobe / firefly', () => {
        const p = IMAGE_PROVIDERS.monkeycoding;
        expect(p.baseUrl).toBe('http://47.251.171.153');
        expect(p.openAllTiers).toBe(true);
        expect(p.sizes).toBeUndefined();
        expect(p.upstreamQuality).toBeUndefined();
        expect(p.onlyQualities).toBeUndefined();
        expect(p.transport).toBeUndefined();
        expect(p.noTransparentBackground).toBeUndefined();
        expect('monkeycoding monkey coding monkey-coding Adobe firefly'.replace(p.brand, '*')).toBe('* * * * *');
        expect('https://api.monkeycoding.club/v1/images/generations'.replace(p.brand, '*')).toBe(
            'https://api.*.club/v1/images/generations',
        );
    });

    it('三档 × 任意尺寸全放行,quality 原样透传(不替换),按请求尺寸与档合成官方账单(上游 2.0 常数表 usage 丢弃)', async () => {
        for (const [size, q] of [
            ['1024x1024', 'low'],
            ['1024x1024', 'medium'],
            ['1024x1024', 'high'],
            ['1344x1008', 'low'],
            ['2880x2880', 'medium'],
            ['3840x2160', 'high'],
        ] as const) {
            fetchMock.mockReset();
            okUpstream();
            const res = await gen({ size, quality: q });
            expect(res.status).toBe(200);
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe('http://47.251.171.153/v1/images/generations');
            const sent = JSON.parse(init.body as string);
            expect(sent.model).toBe('gpt-image-2');
            expect(sent.quality).toBe(q);
            const [w, h] = size.split('x').map(Number);
            const body = await res.json();
            expect(body.quality).toBe(q);
            expect(body.size).toBe(size);
            expect(body.usage.output_tokens).toBe(officialOutputTokens(w, h, q));
        }
    });

    it('size=auto 原样透传,按返回图实际尺寸(上游 auto「竖屏」→ 1086×1448)计费 + 回显', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1086, 1448) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ size: 'auto', quality: 'low' });
        expect(res.status).toBe(200);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).size).toBe('auto');
        const body = await res.json();
        expect(body.size).toBe('1086x1448');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(1086, 1448, 'low'));
    });

    // ── fromurl 直链透传(2026-12-09;代理经 user 尾标记 `;sr-fromurl=1` 传来)──
    const urlUpstream = (u = 'https://oss.example.com/generated-images/1/a.png') =>
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ url: u, response_url: u }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );

    it('fromurl:上游发 fromurl:true、不发 response_format;外链原样回(url + response_url),不拉图,按请求尺寸计费,user 标记剥净', async () => {
        expect(IMAGE_PROVIDERS.monkeycoding.fromUrl).toBe(true);
        urlUpstream();
        const res = await gen({ quality: 'low', user: 'u1;sr-fromurl=1' });
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1); // 只有上游那一次,没有拉图
        const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(sent.fromurl).toBe(true);
        expect(sent.response_format).toBeUndefined();
        expect(sent.user).toBe('u1');
        const body = await res.json();
        expect(body.data).toHaveLength(1);
        expect(body.data[0].url).toBe('https://oss.example.com/generated-images/1/a.png');
        expect(body.data[0].response_url).toBe(body.data[0].url);
        expect(body.data[0].b64_json).toBeUndefined();
        expect(body.size).toBe('1024x1024');
        expect(body.output_format).toBe('png');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(1024, 1024, 'low'));
    });

    it('fromurl + size=auto:只为量尺寸拉一次首图,仍交付上游外链,按实际像素计费', async () => {
        const u = 'https://oss.example.com/generated-images/1/b.png';
        fetchMock.mockImplementation(async (url: string) =>
            url === u
                ? new Response(new Uint8Array(Buffer.from(pngB64(1024, 1536), 'base64')), { status: 200 })
                : new Response(JSON.stringify({ created: 1, data: [{ url: u, response_url: u }] }), {
                      status: 200,
                      headers: { 'content-type': 'application/json' },
                  }),
        );
        const res = await gen({ size: 'auto', quality: 'low', user: ';sr-fromurl=1' });
        expect(res.status).toBe(200);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).user).toBeUndefined();
        const body = await res.json();
        expect(body.data[0].url).toBe(u);
        expect(body.size).toBe('1024x1536');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(1024, 1536, 'low'));
    });

    it('fromurl + 透明 / 显式 opaque / jpeg:需要图字节 → 不走直链,照旧要 b64_json', async () => {
        for (const extra of [{ background: 'transparent' }, { background: 'opaque' }, { output_format: 'jpeg' }]) {
            fetchMock.mockReset();
            okUpstream();
            await gen({ quality: 'low', user: ';sr-fromurl=1', ...extra });
            const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string);
            expect(sent.fromurl).toBeUndefined();
            expect(sent.response_format).toBe('b64_json');
        }
    });

    it('无标记 → 行为不变(b64_json);上游在 fromurl 下回 b64 → 按 b64 交付', async () => {
        okUpstream();
        const plain = await gen({ quality: 'low' });
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).response_format).toBe('b64_json');
        expect((await plain.json()).data[0].b64_json).toBeTruthy();
        fetchMock.mockReset();
        okUpstream();
        const res = await gen({ quality: 'low', user: ';sr-fromurl=1' });
        const body = await res.json();
        expect(body.data[0].b64_json).toBeTruthy();
        expect(body.data[0].url).toBeUndefined();
    });

    it('未声明 fromUrl 的 provider:标记剥掉但不兑现(照旧 b64_json,user 不带标记)', async () => {
        const other = Object.keys(IMAGE_PROVIDERS).find((k) => {
            const p = IMAGE_PROVIDERS[k];
            return p.openAllTiers && !p.fromUrl && !p.transport && !p.upstreamUrlResponse && !p.sizes;
        }) as string;
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq(`http://portal.test/image-adapter/${other}/v1/images/generations`, {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
                quality: 'low',
                user: 'u1;sr-fromurl=1',
            }),
            'generations',
            other,
        );
        expect(res.status).toBe(200);
        const sent = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(sent.fromurl).toBeUndefined();
        expect(sent.response_format).toBe('b64_json');
        expect(sent.user).toBe('u1');
    });

    it('透明请求放行且 background=transparent 透传进上游 body(实测真 RGBA,靠交付前 alpha 校验兜底)', async () => {
        okUpstream();
        const res = await gen({ background: 'transparent', quality: 'low' });
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).background).toBe('transparent');
    });

    it('上游 429 rate_limit_error(「Service temporarily unavailable」)→ 503 中性体不泄品牌;上游 5xx → 503', async () => {
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    error: {
                        message: 'Service temporarily unavailable, please retry later (monkeycoding)',
                        type: 'rate_limit_error',
                    },
                }),
                { status: 429 },
            ),
        );
        const r1 = await gen({ quality: 'high' });
        expect(r1.status).toBe(503);
        expect(await r1.text()).not.toMatch(/monkey/i);

        fetchMock.mockResolvedValue(new Response('<html>cloudflare 524</html>', { status: 524 }));
        const r2 = await gen({ quality: 'medium' });
        expect(r2.status).toBe(503);
        expect(await r2.text()).not.toMatch(/monkey|cloudflare/i);
    });
});

describe('codexvipc provider(ChatGPT 网页逆向线;「image 逆向 大客户专属」组按 token 计费;档位不兑现但 operator 全接)', () => {
    const URL_C = 'http://portal.test/image-adapter/codexvipc/v1/images/generations';
    const gen = (body: Record<string, unknown>) =>
        handleAdapterImage(
            jsonReq(URL_C, { model: 'gpt-image-2', prompt: 'x', size: '1024x1024', ...body }),
            'generations',
            'codexvipc',
        );

    it('registry:subdirect.aicodexvip.top、openAllTiers、无 sizes/upstreamQuality/onlyQualities/upstreamModel、透明不拒;brand 抹上游名', () => {
        const p = IMAGE_PROVIDERS.codexvipc;
        expect(p.baseUrl).toBe('https://subdirect.aicodexvip.top');
        expect(p.openAllTiers).toBe(true);
        expect(p.sizes).toBeUndefined();
        expect(p.upstreamQuality).toBeUndefined();
        expect(p.onlyQualities).toBeUndefined();
        expect(p.upstreamModel).toBeUndefined();
        expect(p.noTransparentBackground).toBeUndefined();
        expect(p.autoBillQuality).toBe('medium');
        expect(p.noMask).toBe(true);
        expect('aicodexvip subdirect ChatGPT2API codexvip'.replace(p.brand, '*')).toBe('* * * *');
    });

    it('显式尺寸超过原生 ~1.57MP(2K / 4K 是放大件)→ 503 让路,不打上游;1.57MP 以内与 auto 照常', async () => {
        expect(IMAGE_PROVIDERS.codexvipc.maxNativePixels).toBe(1_600_000);
        for (const size of ['2048x2048', '3840x2160', '1536x1536']) {
            fetchMock.mockClear();
            const res = await gen({ model: 'gpt-image-2', prompt: 'x', size });
            expect(res.status).toBe(503);
            expect((await res.json()).error.code).toBe('upstream_unavailable');
            expect(fetchMock).not.toHaveBeenCalled();
        }
        for (const size of ['1024x1024', '1536x1024', '1024x1536', 'auto']) {
            okUpstream();
            expect((await gen({ model: 'gpt-image-2', prompt: 'x', size })).status).toBe(200);
        }
    });

    it('改图输入图总体积 > 20MB → 503 让路,不打上游;20MB 以内照常', async () => {
        expect(IMAGE_PROVIDERS.codexvipc.maxInputBytes).toBe(20 * 1024 * 1024);
        const edit = (sizes: number[]) => {
            const fd = new FormData();
            fd.append('model', 'gpt-image-2');
            fd.append('prompt', 'edit it');
            fd.append('size', '1024x1024');
            for (const [n, s] of sizes.entries()) {
                const buf = new Uint8Array(s);
                buf.set(TINY_PNG);
                fd.append('image[]', new Blob([buf], { type: 'image/png' }), `a${n}.png`);
            }
            return handleAdapterImage(
                new NextRequest('http://portal.test/image-adapter/codexvipc/v1/images/edits', {
                    method: 'POST',
                    headers: { authorization: 'Bearer k' },
                    body: fd,
                }),
                'edits',
                'codexvipc',
            );
        };
        fetchMock.mockClear();
        const res = await edit([11 * 1024 * 1024, 11 * 1024 * 1024]);
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
        okUpstream();
        expect((await edit([5 * 1024 * 1024, 5 * 1024 * 1024])).status).toBe(200);
    });

    it('带 mask 的 edits → 503 upstream_unavailable 让路(上游整图重绘),不打上游;不带 mask 的 edits 照常打上游', async () => {
        const edit = (withMask: boolean) => {
            const fd = new FormData();
            fd.append('model', 'gpt-image-2');
            fd.append('prompt', 'edit it');
            fd.append('size', '1024x1024');
            fd.append('image', new Blob([new Uint8Array(TINY_PNG)], { type: 'image/png' }), 'a.png');
            if (withMask) fd.append('mask', new Blob([new Uint8Array(TINY_PNG)], { type: 'image/png' }), 'm.png');
            return handleAdapterImage(
                new NextRequest('http://portal.test/image-adapter/codexvipc/v1/images/edits', {
                    method: 'POST',
                    headers: { authorization: 'Bearer k' },
                    body: fd,
                }),
                'edits',
                'codexvipc',
            );
        };
        fetchMock.mockClear();
        const res = await edit(true);
        expect(res.status).toBe(503);
        expect((await res.json()).error.code).toBe('upstream_unavailable');
        expect(fetchMock).not.toHaveBeenCalled();
        okUpstream();
        expect((await edit(false)).status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('显式档位(含 low)按所传档计费 + 回显;auto / 不传按 medium 计费 + 回显(autoBillQuality),发给上游的 quality 不变', async () => {
        for (const [size, q, billed] of [
            ['1024x1024', 'medium', 'medium'],
            ['1024x1024', 'high', 'high'],
            ['1024x1536', 'high', 'high'],
            ['1024x1024', 'low', 'low'],
            ['1024x1024', 'auto', 'medium'],
            ['1536x1024', undefined, 'medium'],
        ] as const) {
            fetchMock.mockReset();
            okUpstream();
            const res = await gen({ size, ...(q ? { quality: q } : {}) });
            expect(res.status).toBe(200);
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe('https://subdirect.aicodexvip.top/v1/images/generations');
            const sent = JSON.parse(init.body as string);
            expect(sent.model).toBe('gpt-image-2');
            if (q && q !== 'auto') expect(sent.quality).toBe(q);
            const [w, h] = size.split('x').map(Number);
            const body = await res.json();
            expect(body.quality).toBe(billed);
            expect(body.size).toBe(size);
            expect(body.usage.output_tokens).toBe(officialOutputTokens(w, h, billed));
        }
    });

    it('别的 provider 不受影响:monkeycoding 的 low / 缺省仍按 low 计费', async () => {
        okUpstream();
        const res = await handleAdapterImage(
            jsonReq('http://portal.test/image-adapter/monkeycoding/v1/images/generations', {
                model: 'gpt-image-2',
                prompt: 'x',
                size: '1024x1024',
            }),
            'generations',
            'monkeycoding',
        );
        const body = await res.json();
        expect(body.quality).toBe('low');
        expect(body.usage.output_tokens).toBe(196);
    });

    it('size 缺省 → auto 原样透传,按返回图实际尺寸(上游按 prompt 选 1024×1536)计费 + 回显', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: pngB64(1024, 1536) }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
        const res = await gen({ size: 'auto', quality: 'low' });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.size).toBe('1024x1536');
        expect(body.usage.output_tokens).toBe(officialOutputTokens(1024, 1536, 'low'));
    });

    it('透明请求放行并透传 background=transparent(实测真 RGBA)', async () => {
        okUpstream();
        const res = await gen({ background: 'transparent', quality: 'low' });
        expect(res.status).toBe(200);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).background).toBe('transparent');
    });
});
