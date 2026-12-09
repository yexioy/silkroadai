/**
 * gpt-image-2.5(flare / sunburst)按张计费上游 → 伪装官方 gpt-image-2.5 的适配器。
 *
 * 与 @/lib/image-adapter(gpt-image-2)【完全独立】:不 import 它的任何逻辑、不改它一行
 * (operator 2026-09-09 拍板)。只复用纯字节工具 stripAdobeImageMetadataB64(内容自定向 C2PA 剥离)。
 *
 * 2.5 与 2.0 的本质差异,全部在这里重新设计:
 *  1. quality 5 档:low/medium/high/xhigh/max(+auto→low)。官方 patch 公式不变,网格从 3 档扩成
 *     5 档 {16,24,48,64,96}。⚠️ 2.0 的 normQuality 会把 xhigh/max 归一成 low(35 倍少收),
 *     这正是不能混改 2.0 的原因之一。
 *  2. 一渠道承两模型:按客户请求的 model 透传(白名单),不写死。
 *  3. 输入图 token 对齐官方 2.5 口径:32px patch、上限 1536 patch、超限等比缩小取 floor
 *     (5 个尺寸实测逐点命中,含 3840×2160 超顶非方图 1508)—— 不再用 2.0 的 85+MP×1500 估算。
 *  4. n:按 provider 分两路 —— `nativeN: true` 的上游(we-token / llmway,实测一次真返 n 张)原生透传、
 *     一次拿 n 张;其余上游(yobox / yuanshudian / synoralink / qimg / omini 同后端族,n>1 只回 1 张)
 *     【并发扇出 n 次单图请求】凑 n(2026-10-11 起,此前全量原生透传 → 客户「n 最多 3」)。
 *     少给再补齐(≤2 轮,同样并发)。无论哪路都按【实际返回张数】计费。
 *  5. 不发 response_format:官方 gpt-image 默认返 b64 且【拒收】该参数(viper3 官 key 实测 400),
 *     上游若返 url 则拉回转 b64 兜底,绝不外泄上游 url。
 *  6. output_format 透传给上游(官方原生支持 png/jpeg/webp);交付前按字节 sniff,请求 jpeg 而
 *     上游未兑现时服务端转码兜底。
 *
 * 与 2.0 相同的守则(重新实现,不共享代码):守门/失败一律 503 中性体让 new-api failover
 * (4xx 会被当终态甩给客户);内容安全 / 请求本身错终态化为官方形;错误体品牌脱敏;计费按
 * 【返回图实际尺寸】合成官方 usage(防上游静默降级超收);透明请求校验真 alpha;C2PA 按内容剥
 * (OpenAI 原生签名原样保留 = 客户可验官方凭证);响应带官方枚举 echo(直连 :3000 绕过 portal
 * 的客户也拿合规响应)。
 */
import { NextRequest, NextResponse } from 'next/server';
import { countImagePromptTokens } from '@/lib/tokens/count-text-tokens';
import { officialImageInputTokens } from '@/lib/tokens/image-input-tokens';
import { stripAdobeImageMetadataB64 } from '@/lib/proxy/image-metadata';
import { encodeQuality, transcodeB64, transcodeTargetOf } from '@/lib/image/transcode';
import { newGenerationId } from '@/lib/image/generation-id';
import { jsonMaskShapeError, maskDimensionError, maskFormatError, multipartMaskShapeError } from '@/lib/image/mask';
import { resolveOutputBackground } from '@/lib/image/opacity';
import { addPartialUsage, takePartialFrames } from '@/lib/image/partial-billing';
import { fromUrlEligible, takeFromUrl } from '@/lib/image/fromurl';
import { alignTo16, isAutoSize, officialAutoDims } from '@/lib/image-adapter/auto-size';
import {
    FAILOVER_MESSAGES,
    UPSTREAM_BAD_IMAGE_RE,
    badImageMessage,
    badImageParam,
    classifyFailKind,
    dominantFailKind,
    extractBadImageDetail,
    failKindOfFetchError,
    upstreamFail,
    type FailKind,
    type UpstreamFail,
} from '@/lib/image-adapter/failover-kind';
import {
    EDITS_GIF_MAX_FRAME_COUNT,
    GIF_DEFAULT_DIMS,
    gifDeliveryProblem,
    gifDimensions,
    gifFrameCount,
    gifFrameCountOf,
    gifNativeProblem,
    gifNativeUnserved,
    gifSheetDims,
    gifSheetError,
    gifUpstreamDims,
    gpt26ParamError,
    GPT_IMAGE_26_EXTRAS,
    pruneGpt26Extras,
    requestedOutputFormat,
    resizeGifB64,
    retimeGifB64,
    takeEditsGifFrameParams,
    type GifRetime,
} from './gif';
import { GPT_IMAGE_26_MODELS, IMAGE_PROVIDERS_25, type AsyncTaskTransport, type ImageProvider25 } from './providers';

export type ImageMode = 'generations' | 'edits';

/** 缺省与链路其余各层对齐(Caddy 3010 response_header_timeout 600s、undici dispatcher 600s);
 *  provider 可用 `upstreamTimeoutMs` 单独覆盖(we-token 300s,见 providers.ts)。 */
const DEFAULT_UPSTREAM_TIMEOUT_MS = 600_000;
/** 对齐 OpenAI images 的 n≤10;超出只钳制不报错。 */
const MAX_N = 10;
/** n 补齐的最大补打轮数(见 handler 里的补齐段)。 */
const MAX_TOPUP_ROUNDS_25 = 2;
/** n 补齐的总耗时预算(从首次上游调用开始计),留在 Caddy :3010 的 600s 之下。 */
const TOPUP_BUDGET_MS_25 = 540_000;

// ============ 官方 token 公式(5 档网格)============
// 2026-09-09 用 viper3 官 key 交叉验证:1024² low 196 / medium 439 / high 1756 / xhigh 3122 / max 7024,
// 1536×1024 high 1372、2048² high 3568、2880² high 5930、3840×2160 high 3336 —— 与 gpt-image-2 的
// 官方计算器公式同源:长边固定 grid 个 patch,短边按长短比取整,token = ceil(patch 数 × (2e6 + w·h) / 4e6)。
export type Quality25 = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const QUALITY_GRID_25: Record<Quality25, number> = { low: 16, medium: 24, high: 48, xhigh: 64, max: 96 };
const QUALITY_25_SET = new Set<string>(['low', 'medium', 'high', 'xhigh', 'max']);

/** 单张输出 token 未取整分子(分母 4e6);n 张 = ceil(n × 分子 / 4e6),同 2.0(官方 n=2 → 391 非 392)。 */
export function officialOutputTokensNumerator25(w: number, h: number, quality: Quality25): number {
    const long = Math.max(w, h);
    const short = Math.min(w, h);
    const grid = QUALITY_GRID_25[quality];
    const patches = grid * Math.round((grid * short) / long);
    return patches * (2_000_000 + w * h);
}

export function officialOutputTokens25(w: number, h: number, quality: Quality25): number {
    return Math.ceil(officialOutputTokensNumerator25(w, h, quality) / 4_000_000);
}

// ============ gpt-image-2.6 官方 token 口径 ============
// 与官方计算器(developers.openai.com 的 GptImageTokenCalculator)同源,2026-11-07 用官 key ~150 个样本逐 token 验证:
// 网格同 2.5,短边 patch 数四舍六入五取偶;原始 token 按 n 张取整后,low ×4.2、medium ×3.3 再向上取整
// (计算器写 Math.round,真实响应是 ceil:196×4.2=823.2 → 824)。low 与 medium 比 2.5 贵,high 及以上同 2.5。
/** 倍率以十分之一为单位,全程整数运算,避开 4.2 这类浮点误差。 */
const GPT_IMAGE_26_MULTIPLIER_TENTHS: Record<Quality25, number> = { low: 42, medium: 33, high: 10, xhigh: 10, max: 10 };
/** 请求 GIF 时官方在 text_tokens 上固定多计 22(与帧数、质量无关,generations 和 edits 相同)。 */
export const GPT_IMAGE_26_GIF_TEXT_TOKENS = 22;

function roundHalfEven(num: number, den: number): number {
    const quotient = Math.floor(num / den);
    const twiceRemainder = 2 * (num % den);
    if (twiceRemainder === den) return quotient + (quotient % 2);
    return twiceRemainder > den ? quotient + 1 : quotient;
}

/** n 张输出 token:官方先对 n 张合计取整,再乘倍率(n=2 low → ceil(391×4.2)=1643,不是 824×2)。 */
export function officialOutputTokens26(w: number, h: number, quality: Quality25, n = 1): number {
    const grid = QUALITY_GRID_25[quality];
    const shortPatches = roundHalfEven(grid * Math.min(w, h), Math.max(w, h));
    const raw = Math.ceil((n * grid * shortPatches * (2_000_000 + w * h)) / 4_000_000);
    return Math.ceil((raw * GPT_IMAGE_26_MULTIPLIER_TENTHS[quality]) / 10);
}

/** 输入图 token(edits 输入侧)—— 走共享官方口径 `@/lib/tokens/image-input-tokens`。
 *  原 32px+1536 上限公式用 asian-acc 2.5 直通 usage 验过 1024²/1536×1024/1280×720/2048²/3840×2160
 *  五点,共享公式在这五点逐 token 相同;长边 <1024 的小图段按 2026-09-16 gpt-image-2 官方 key 实测
 *  规则(三段缩放 + 3:1 补边)推定,2.5 小图未单独验证。读不出尺寸 → 1024。 */
export function officialInputImageTokens25(dims: { w: number; h: number } | null): number {
    return officialImageInputTokens(dims);
}

/** 归一 quality:5 档原样;auto / 缺省 / 未知 → low(上游对 auto 实测按 low 刻度 196 计)。 */
export function normQuality25(q: string): Quality25 {
    const s = q.trim().toLowerCase();
    return QUALITY_25_SET.has(s) ? (s as Quality25) : 'low';
}

/** "3840x2160" → {w,h};非 WxH(auto/缺省/比例串)→ null(交由上游默认,按返回图实际尺寸计费)。 */
export function parseSize(size: string): { w: number; h: number } | null {
    const m = /^(\d{2,4})x(\d{2,4})$/.exec(size.trim());
    if (!m) return null;
    const w = Number(m[1]);
    const h = Number(m[2]);
    return w > 0 && h > 0 ? { w, h } : null;
}

/** prompt 文本 token —— images API 官方口径(o200k + 固定开销 6),同 2.0 适配器,见 `@/lib/tokens/count-text-tokens`。 */
export function estimateTextTokens(s: string): number {
    return countImagePromptTokens(s);
}

// ============ 字节工具(独立实现,不从 2.0 适配器 import)============

/** dep-free 尺寸解析(PNG IHDR / JPEG SOF / WebP VP8·VP8L·VP8X / GIF),读不出 → null。 */
export function imageDimensions(buf: Buffer): { w: number; h: number } | null {
    if (
        buf.length >= 24 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf.toString('latin1', 12, 16) === 'IHDR'
    ) {
        const w = buf.readUInt32BE(16);
        const h = buf.readUInt32BE(20);
        return w > 0 && h > 0 ? { w, h } : null;
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
        let i = 2;
        while (i + 9 <= buf.length) {
            if (buf[i] !== 0xff) return null;
            const marker = buf[i + 1];
            if (marker === 0xff) {
                i += 1;
                continue;
            }
            if ((marker >= 0xd0 && marker <= 0xd9) || marker === 0x01) {
                i += 2;
                continue;
            }
            if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                const h = buf.readUInt16BE(i + 5);
                const w = buf.readUInt16BE(i + 7);
                return w > 0 && h > 0 ? { w, h } : null;
            }
            i += 2 + buf.readUInt16BE(i + 2);
        }
    }
    // WebP(RIFF....WEBP):VP8 lossy / VP8L lossless / VP8X extended 三种头。auto 透传后模型选尺寸,
    // 客户要 webp 时上游可能直接给 webp,读不出尺寸就没法计费,所以补上。
    if (buf.length >= 25 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
        const chunk = buf.toString('latin1', 12, 16);
        if (chunk === 'VP8X' && buf.length >= 30) {
            const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
            const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
            return w > 0 && h > 0 ? { w, h } : null;
        }
        if (chunk === 'VP8L' && buf[20] === 0x2f) {
            const b0 = buf[21];
            const b1 = buf[22];
            const b2 = buf[23];
            const b3 = buf[24];
            const w = 1 + (b0 | ((b1 & 0x3f) << 8));
            const h = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
            return w > 0 && h > 0 ? { w, h } : null;
        }
        if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
            const w = buf.readUInt16LE(26) & 0x3fff;
            const h = buf.readUInt16LE(28) & 0x3fff;
            return w > 0 && h > 0 ? { w, h } : null;
        }
    }
    return gifDimensions(buf);
}

/** 返图是否带真 alpha 通道:PNG colortype 6/4 → true;PNG 其他 / JPEG → false;识别不出 → null(存疑放行)。 */
export function imageHasAlpha(buf: Buffer): boolean | null {
    if (buf.length >= 26 && buf[0] === 0x89 && buf[1] === 0x50 && buf.toString('latin1', 12, 16) === 'IHDR') {
        const ctype = buf[25];
        return ctype === 6 || ctype === 4;
    }
    if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) return false;
    return null;
}

/** 按首字节魔数判 output_format(png/jpeg/webp/gif);读不出 → ''。 */
export function sniffOutputFormat(buf: Buffer): string {
    if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
    if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP')
        return 'webp';
    if (buf.length >= 4 && buf.toString('latin1', 0, 4) === 'GIF8') return 'gif';
    return '';
}

// ============ usage 合成 ============

export interface SynthUsageInput25 {
    mode: ImageMode;
    w: number;
    h: number;
    quality: Quality25;
    prompt: string;
    /** edits 输入图尺寸(读不出的项传 null → 按 1024² 兜底)。 */
    inputImageDims: Array<{ w: number; h: number } | null>;
    /** 实际出图张数(按上游真实返回计)。 */
    imageCount: number;
    /** 仅 gpt-image-2.6:走 2.6 官方口径;GIF 请求带帧数,按整张拼图计 output token。 */
    gpt26?: { gifFrames: number | null };
}

/** 只发 OpenAI images 官方那套字段(input/output/total + *_details),不送 chat 形别名(2.0 教训:中继客户会加两遍)。 */
/** gpt-image-2.5 edits:官方 text_tokens = o200k + 6 + 10×输入图张数(官方 key 实测 'a cat' 1 图 18、2 图 28、n=2 ×2;
 *  generations 仍 +6;gpt-image-2 edits 无此项(实测 31+6=37)。 */
export const IMAGE25_TEXT_TOKENS_PER_INPUT_IMAGE = 10;

export function synthUsage25(inp: SynthUsageInput25): Record<string, unknown> {
    const count = Math.max(1, inp.imageCount);
    // 官方 n 张语义同 2.0(见 image-adapter synthUsage):output 先乘 n 再 ceil;input(文本+输入图)×n。
    const gifFrames = inp.gpt26?.gifFrames ?? null;
    const billed = gifFrames ? gifSheetDims(inp.w, inp.h, gifFrames) : inp;
    const ct = inp.gpt26
        ? officialOutputTokens26(billed.w, billed.h, inp.quality, count)
        : Math.ceil((count * officialOutputTokensNumerator25(inp.w, inp.h, inp.quality)) / 4_000_000);
    // 2.5 独有(2026-09-19 官方 key 实测):edits 每张输入图额外 +10 文字 token(1 图 18、2 图 28;2.0 无此项)。
    const perImageText = inp.mode === 'edits' ? IMAGE25_TEXT_TOKENS_PER_INPUT_IMAGE * inp.inputImageDims.length : 0;
    const gifText = gifFrames ? GPT_IMAGE_26_GIF_TEXT_TOKENS : 0;
    const textTokens = (estimateTextTokens(inp.prompt) + perImageText + gifText) * count;
    let imgTokens = 0;
    if (inp.mode === 'edits') for (const d of inp.inputImageDims) imgTokens += officialInputImageTokens25(d);
    imgTokens *= count;
    const pt = textTokens + imgTokens;
    return {
        input_tokens: pt,
        input_tokens_details: { text_tokens: textTokens, image_tokens: imgTokens },
        output_tokens: ct,
        output_tokens_details: { image_tokens: ct, text_tokens: 0 },
        total_tokens: pt + ct,
    };
}

// ============ 错误与让路响应 ============

/** 5xx 让 new-api 重试/failover。响应体中性,分类码与原因只进服务端日志(new-api 会把上游 body 原文
 *  嵌进自己的错误,全渠道挂时客户能读到 → 不能泄内部结构)。
 *  2026-11-26:message 按 `kind` 从 FAILOVER_MESSAGES 的【固定枚举】里取(此前恒为一句,对客统一成 503
 *  「engine overloaded」,上游断供 / 模型回文字全被读成"资源饱和")。status 恒 503(new-api 重试语义)、
 *  code 恒 upstream_unavailable(客户日志页靠它折叠内部重试行)—— 见 @/lib/image-adapter/failover-kind。 */
function failover(code: string, reason: string, kind: FailKind): NextResponse {
    console.warn('[image-adapter25] failover', { code, kind, reason });
    return NextResponse.json(
        {
            error: {
                message: FAILOVER_MESSAGES[kind],
                type: 'server_error',
                param: null,
                code: 'upstream_unavailable',
            },
        },
        { status: 503 },
    );
}

/** 客户可见错误体脱敏:抹上游品牌名 + 常见来源词。 */
export function sanitizeAdapterError25(text: string, brand: RegExp): string {
    return text.replace(brand, 'the provider').replace(/\badobe\b/gi, 'the provider');
}

// 2026-09-30:同 image-adapter —— 补 yuanshudian/zdchat 的 451 措辞(image_safety / content_safety /
// content_filter / safety policy),HTTP 451 本身也视为内容安全终态。
// 2026-10-20:补 monkeycoding25 的 400 `Content policy violation … rejected by the moderation system`
// (ChatGPT 网页池审核拒,换渠道几乎不挽回 → 终态 400 而非 503 failover)。
const UPSTREAM_SAFETY_RE =
    /image_unsafe|image_safety|content_safety|content_filter|content rejected|appear to be unsafe|safety system|moderation_blocked|safety policy|content safety|content policy violation|moderation system|violate our guardrails/i;
const UPSTREAM_BADREQ_RE =
    /prompt is required|invalid image|bad_request|validation_error|invalid image size|total pixels must|quality for .* must be|invalid value|mask must have the same dimensions|invalid mask|no supported sheet fits|for gif output/i;
const UPSTREAM_CHANNEL_RE = /no available channel|model_not_found|channel_circuit_open|no active tokens/i;

type TerminalReject =
    | { terminal: 'safety' }
    | { terminal: 'bad_request'; detail?: string; param?: string | null; code?: string };
/** 一次上游调用的结果:图片 b64 数组 / 终态拒绝(不 failover)/ 非终态失败(failover,带原因)。 */
type UpstreamResult = string[] | TerminalReject | UpstreamFail;
function isTerminalReject(x: UpstreamResult): x is TerminalReject {
    return !Array.isArray(x) && 'terminal' in x;
}

/** 从上游错误体提取【可直接展示的具体原因】(脱敏后)—— 客户报"非法 size 未拦截",其实是拦了但
 *  文案笼统看不出哪错。这里把上游 `error.message`(如 "invalid image size: edges must be
 *  multiples of 16 (got 1024x641)")透出来,让客户能定位。仅用于 bad_request 桶(参数校验类,
 *  本就不含品牌/内部结构);仍过 brand 脱敏防御。提不出干净原因 → 返 ''(退回笼统文案)。 */
function extractBadRequestDetail(text: string, brand: RegExp): { detail: string; param: string | null } {
    let msg = '';
    try {
        const j = JSON.parse(text) as { error?: { message?: unknown } };
        if (typeof j.error?.message === 'string') msg = j.error.message;
    } catch {
        msg = '';
    }
    if (!msg) return { detail: '', param: null };
    // 上游前缀先去掉再抹品牌,否则变成 "the providerNo supported…";拼图报错里的尺寸是我们放大后的,不回给客户
    const body = msg
        .replace(/^bad request to \w+:?\s*/i, '')
        .replace(/( GIF frames) at size .*/i, '$1 at the requested size.');
    const clean = sanitizeAdapterError25(body, brand).slice(0, 200);
    // 参数归属(官方 error.param 便于 SDK 定位):按关键词判
    const lc = clean.toLowerCase();
    const param = /\bmask\b/.test(lc)
        ? 'mask'
        : /image size|\bsize\b|edges|pixels|aspect ratio/.test(lc)
          ? 'size'
          : /\bquality\b/.test(lc)
            ? 'quality'
            : /\bprompt\b/.test(lc)
              ? 'prompt'
              : /\bimage\b/.test(lc)
                ? 'image'
                : null;
    return { detail: clean, param };
}

/** 上游错误 → 终态(不 failover)还是 failover + 原因;5xx / 渠道特定 / 不确定的 4xx → failover。 */
const UPSTREAM_NO_IMAGE_RE = /image (file )?is required/i;

function classifyUpstreamError(status: number, text: string, brand: RegExp): TerminalReject | UpstreamFail {
    // 上游说没收到输入图 = 请求本身缺图,换渠道也不会有(2026-09-20 事故:JSON edits 无图 → 三渠道空跑
    // 10k 次 503)。号池类上游(ominiapi / zdchat)对此回 500,所以放在 5xx 判定之前。
    if (UPSTREAM_NO_IMAGE_RE.test(text))
        return {
            terminal: 'bad_request',
            detail: "Missing required parameter: 'image'.",
            param: 'image',
            code: 'missing_required_parameter',
        };
    // 输入图 / 蒙版本身坏或格式不支持(avif、截断、解不开):同样字节换渠道也拒 → 终态 400 invalid_image。
    // 号池上游(ztyunjuan)对此回 502,所以同样放在 5xx 判定之前。
    if (UPSTREAM_BAD_IMAGE_RE.test(text)) {
        const detail = extractBadImageDetail(text, (s) => sanitizeAdapterError25(s, brand));
        return {
            terminal: 'bad_request',
            detail: badImageMessage(detail),
            param: badImageParam(detail),
            code: 'invalid_image',
        };
    }
    const fail = upstreamFail(classifyFailKind(status, text));
    if (status >= 500) return fail;
    if (UPSTREAM_CHANNEL_RE.test(text)) return fail;
    if (status === 451 || UPSTREAM_SAFETY_RE.test(text)) return { terminal: 'safety' }; // 451 = 内容安全
    if (UPSTREAM_BADREQ_RE.test(text)) {
        const { detail, param } = extractBadRequestDetail(text, brand);
        return { terminal: 'bad_request', detail, param };
    }
    return fail;
}

/** 终态错误(4xx,new-api 不 failover),直接发官方形 —— 直连 :3000 绕过 portal 的客户也拿官方形;
 *  官方 message 含 "safety system" 仍命中 portal 的 IMAGE_SAFETY_RE → portal 再归一幂等。 */
function terminalReject(reject: TerminalReject): NextResponse {
    console.warn('[image-adapter25] terminal reject (no failover)', reject);
    if (reject.terminal === 'safety') {
        return NextResponse.json(
            {
                error: {
                    message:
                        'Your request was rejected as a result of our safety system. Your request may contain content that is not allowed by our safety system.',
                    type: 'user_error',
                    param: null,
                    code: 'moderation_blocked',
                },
            },
            { status: 400 },
        );
    }
    return NextResponse.json(
        {
            error: {
                // 有上游具体原因就透出来(客户能定位到 size/quality),否则退回笼统文案
                message:
                    reject.detail ||
                    'Invalid request: the prompt, image, or parameters were rejected — please check your request.',
                type: 'invalid_request_error',
                param: reject.param ?? null,
                code: reject.code ?? 'invalid_request',
            },
        },
        { status: 400 },
    );
}

// ============ 入参解析 ============

interface ParsedRequest {
    model: string;
    prompt: string;
    size: string;
    quality: string;
    n: number;
    images: Array<{ buf: Buffer; type: string; name: string }>;
    /** 透传给上游的其余标量字段。 */
    extras: Record<string, string>;
    /** edits 蒙版(官方 `mask`):原样透传上游,不计费、不参与尺寸判定(2026-09-19 补齐,此前 2.5 适配器丢弃)。 */
    mask: { buf: Buffer; type: string; name: string } | null;
}

const FORWARD_EXTRAS = new Set([
    'output_format',
    'output_compression',
    'background',
    'user',
    ...GPT_IMAGE_26_EXTRAS, // 只有 2.6 留下,见 pruneGpt26Extras
]);
/** JSON 路径必须是整数的字段(客户常传字符串;multipart 无类型不受影响)。 */
const INT_EXTRAS = new Set(['output_compression', 'frame_count', 'frame_duration_ms']);
/** 透传给上游的 quality 合法值(含 auto,上游原生认;非法值不透传,由上游默认 = auto)。 */
const FORWARD_QUALITY_SET = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'auto']);

async function parseIncoming(req: NextRequest): Promise<ParsedRequest | null> {
    const ct = (req.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('multipart/form-data')) {
        const form = await req.formData().catch(() => null);
        if (!form) return null;
        const images: ParsedRequest['images'] = [];
        for (const key of ['image', 'image[]']) {
            for (const v of form.getAll(key)) {
                if (v instanceof File) {
                    images.push({
                        buf: Buffer.from(await v.arrayBuffer()),
                        type: v.type || 'image/png',
                        name: v.name || 'image.png',
                    });
                }
            }
        }
        const extras: Record<string, string> = {};
        for (const k of FORWARD_EXTRAS) {
            const v = form.get(k);
            if (typeof v === 'string' && v) extras[k] = v;
        }
        const maskFile = form.get('mask');
        const maskShapeErr = multipartMaskShapeError(maskFile);
        if (maskShapeErr) throw new MaskInputError(maskShapeErr.message);
        const mask =
            maskFile instanceof File && maskFile.size > 0
                ? {
                      buf: Buffer.from(await maskFile.arrayBuffer()),
                      type: maskFile.type || 'image/png',
                      name: maskFile.name || 'mask.png',
                  }
                : null;
        return {
            model: String(form.get('model') ?? ''),
            prompt: String(form.get('prompt') ?? ''),
            size: String(form.get('size') ?? ''),
            quality: String(form.get('quality') ?? ''),
            n: Math.max(1, Number(form.get('n')) || 1),
            images,
            extras,
            mask,
        };
    }
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return null;
    const extras: Record<string, string> = {};
    for (const k of FORWARD_EXTRAS) {
        const v = body[k];
        if (typeof v === 'string' && v) extras[k] = v;
        else if (typeof v === 'number') extras[k] = String(v);
    }
    // JSON 形态输入图:官方 images[{image_url|file_id}](developers.openai.com 2026-09 实读)+ 自家 image / image_url
    // (URL / data URL 字符串或数组)。此前 JSON 分支恒 images=[],直连 new-api 的 JSON 改图全部被上游
    // 「image is required」拒 → 503 空跑三渠道(2026-09-20 事故)。file_id 在适配器层无 portal user 上下文,
    // 不能查库 → 显式 400(经 portal 的请求由 portal 解成文件后以 multipart 到这里,不受影响)。
    const refs: JsonImageRef[] = [];
    for (const key of ['images', 'image', 'image_url']) collectJsonImageRefs(body[key], refs);
    const images: ParsedRequest['images'] = [];
    for (const ref of refs) {
        if ('fileId' in ref)
            throw new InputImageError('file_id references are not supported here; pass image_url instead');
        images.push(await fetchInputImage(ref.url, 'image'));
    }
    // mask 形态先校验:`{}` / 数字 file_id / 空串此前解不出引用 → 当没传 mask 静默整图重绘(2026-11-02 客户)
    const maskShapeErr = jsonMaskShapeError(body.mask);
    if (maskShapeErr) throw new MaskInputError(maskShapeErr.message);
    const maskRefs: JsonImageRef[] = [];
    collectJsonImageRefs(body.mask, maskRefs);
    let mask: ParsedRequest['mask'] = null;
    if (maskRefs.length > 0) {
        const ref = maskRefs[0];
        if ('fileId' in ref)
            throw new MaskInputError('mask: file_id references are not supported here; pass image_url instead');
        try {
            mask = await fetchInputImage(ref.url, 'mask');
        } catch (e) {
            if (e instanceof InputImageError) throw new MaskInputError(e.message);
            throw e;
        }
    }
    return {
        model: typeof body.model === 'string' ? body.model : '',
        prompt: typeof body.prompt === 'string' ? body.prompt : '',
        size: typeof body.size === 'string' ? body.size : '',
        quality: typeof body.quality === 'string' ? body.quality : '',
        n: Math.max(1, Number(body.n) || 1),
        images,
        extras,
        mask,
    };
}

// ---- JSON 输入图引用(与 portal proxy 同一套语义,适配器不依赖 portal user 上下文)----
type JsonImageRef = { url: string } | { fileId: string };

function collectJsonImageRefs(v: unknown, out: JsonImageRef[]): void {
    if (Array.isArray(v)) {
        for (const it of v) collectJsonImageRefs(it, out);
        return;
    }
    if (typeof v === 'string') {
        if (v.trim()) out.push({ url: v.trim() });
        return;
    }
    if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        const nested =
            o.image_url && typeof o.image_url === 'object' ? (o.image_url as Record<string, unknown>).url : undefined;
        const url = [o.image_url, nested, o.url].find((x) => typeof x === 'string' && x.trim());
        if (typeof url === 'string') out.push({ url: url.trim() });
        else if (typeof o.file_id === 'string' && o.file_id.trim()) out.push({ fileId: o.file_id.trim() });
    }
}

/** 客户给的输入图引用解不开(坏 data URL / 拉不到 / 私网地址 / 过大)→ 终态 400,不 failover。 */
export class InputImageError extends Error {}
/** 蒙版解不开 / 形态非法 → 400 param=mask。 */
export class MaskInputError extends InputImageError {}

/** 官方 image_url 上限(2.5 页面 maxLength 20971520 ≈ 20MB data URL);二进制按 25MB(官方每图 25MB)。 */
const INPUT_IMAGE_MAX_BYTES = 25 * 1024 * 1024;
const INPUT_IMAGE_FETCH_TIMEOUT_MS = 15_000;

/** 基础 SSRF 守门:只放 http(s),拒 localhost / 私网 / link-local 字面量(与 portal proxy 同口径)。 */
function isDisallowedInputUrl(raw: string): boolean {
    let u: URL;
    try {
        u = new URL(raw);
    } catch {
        return true;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0' || h === '::1' || h === '::') return true;
    const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (m) {
        const [a, b] = [Number(m[1]), Number(m[2])];
        if (a === 10 || a === 127 || a === 0) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 169 && b === 254) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
    }
    if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
    return false;
}

function sniffInputMime(buf: Buffer, fallback: string): string {
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (
        buf.length >= 12 &&
        buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
        buf.subarray(8, 12).toString('latin1') === 'WEBP'
    )
        return 'image/webp';
    if (buf.length >= 6 && buf.subarray(0, 6).toString('latin1').startsWith('GIF8')) return 'image/gif';
    return fallback;
}

/** 单个引用 → 图字节:data URL 直解;http(s) 拉取(15s 超时 + 25MB 上限)。失败抛 InputImageError。 */
async function fetchInputImage(
    url: string,
    field: 'image' | 'mask',
): Promise<{ buf: Buffer; type: string; name: string }> {
    const dataUrl = url.match(/^data:([^;,]+);base64,([\s\S]+)$/);
    if (dataUrl) {
        const buf = Buffer.from(dataUrl[2], 'base64');
        if (buf.byteLength === 0) throw new InputImageError(`${field}: data URL decodes to empty content`);
        if (buf.byteLength > INPUT_IMAGE_MAX_BYTES)
            throw new InputImageError(`${field}: too large (${buf.byteLength} bytes, max ${INPUT_IMAGE_MAX_BYTES})`);
        const type = sniffInputMime(buf, dataUrl[1]);
        return { buf, type, name: `${field}.${type.split('/')[1] || 'png'}` };
    }
    if (url.startsWith('data:')) throw new InputImageError(`${field}: data URL must be base64-encoded`);
    if (isDisallowedInputUrl(url)) throw new InputImageError(`${field}: url not allowed: ${url.slice(0, 200)}`);
    let resp: Response;
    try {
        resp = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(INPUT_IMAGE_FETCH_TIMEOUT_MS) });
    } catch {
        throw new InputImageError(`${field}: fetch failed: network error for ${url.slice(0, 200)}`);
    }
    if (!resp.ok) throw new InputImageError(`${field}: fetch failed: ${resp.status} for ${url.slice(0, 200)}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength === 0)
        throw new InputImageError(`${field}: fetch returned empty content for ${url.slice(0, 200)}`);
    if (buf.byteLength > INPUT_IMAGE_MAX_BYTES)
        throw new InputImageError(`${field}: too large (${buf.byteLength} bytes, max ${INPUT_IMAGE_MAX_BYTES})`);
    const header = resp.headers.get('content-type')?.split(';')[0].trim() || 'image/png';
    const type = sniffInputMime(buf, header);
    return { buf, type, name: `${field}.${type.split('/')[1] || 'png'}` };
}

/** url→b64 拉取的重试间隔(ms)。号池类上游(zdchat / ominiapi)响应里的 url 指向它们的 R2/图床缓存,
 *  响应刚返回时对象可能还没落盘 —— 2026-09-17 zdchat 实测立刻拉得 0 字节、数秒后重拉正常。
 *  非 2xx / 空体 / 网络错都重试;超 50MB 不重试(不是瞬时问题)。 */
export const URL_FETCH_RETRY_DELAYS_MS: ReadonlyArray<number> = [1_000, 3_000];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 单次拉取:成功返 b64;瞬时失败返 null(可重试);'too_large' 为终态。 */
async function fetchImageOnce(url: string, headers?: Record<string, string>): Promise<string | null | 'too_large'> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60_000);
    try {
        const r = await fetch(url, headers ? { signal: ctrl.signal, headers } : { signal: ctrl.signal });
        if (!r.ok) return null;
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 50 * 1024 * 1024) return 'too_large';
        if (buf.length === 0) return null;
        return buf.toString('base64');
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** 拉上游图 URL 转 b64(60s 超时 + 50MB 上限),最多 1 + URL_FETCH_RETRY_DELAYS_MS.length 次。失败返 null。 */
async function fetchImageAsB64(
    url: string,
    providerName?: string,
    headers?: Record<string, string>,
): Promise<string | null> {
    for (let attempt = 0; ; attempt++) {
        const r = await fetchImageOnce(url, headers);
        if (r === 'too_large') return null;
        if (r) return r;
        if (attempt >= URL_FETCH_RETRY_DELAYS_MS.length) return null;
        console.warn('[image-adapter25] url fetch retry', { provider: providerName, attempt: attempt + 1 });
        await sleep(URL_FETCH_RETRY_DELAYS_MS[attempt]);
    }
}

/** 发给上游的模型名:modelMapByQuality(按档位)> modelMap(别名)> 客户模型名。 */
/** fromurl 直链透传时 callUpstream 返回的是外链而非 b64(图片 b64 不会以 http 开头)。 */
function isHttpUrl(s: string): boolean {
    return /^https?:\/\//i.test(s);
}

function upstreamModel(provider: ImageProvider25, parsed: ParsedRequest): string {
    const q = normQuality25(parsed.quality);
    const byQuality = q === 'xhigh' || q === 'max' ? undefined : provider.modelMapByQuality?.[q];
    return byQuality?.[parsed.model] ?? provider.modelMap?.[parsed.model] ?? parsed.model;
}

/** 单次上游调用(n 原生透传,一次拿 n 张)→ b64 数组;终态错返 TerminalReject;其余失败返 UpstreamFail(failover,带原因)。 */
async function callUpstream(
    provider: ImageProvider25,
    providerName: string,
    mode: ImageMode,
    parsed: ParsedRequest,
    n: number,
    auth: string,
    wantUrl = false,
): Promise<UpstreamResult> {
    // 异步任务形上游(providers.ts transport)→ 独立分支;其余 provider 走下面的同步直转,路径不变。
    if (provider.transport?.kind === 'async-task')
        return callUpstreamAsyncTask(provider, provider.transport, providerName, mode, parsed, n, auth);
    const url = `${provider.baseUrl}/v1/images/${mode}`;
    const headers: Record<string, string> = { authorization: auth };
    const rawQ = parsed.quality.trim().toLowerCase();
    // explicitQuality:上游对 auto / 不传报错 → 恒发归一档(与计费档一致);其余上游 auto 原样、不传不发
    const sendQuality = provider.explicitQuality
        ? normQuality25(parsed.quality)
        : FORWARD_QUALITY_SET.has(rawQ)
          ? rawQ
          : null;
    let upstreamBody: BodyInit;
    if (mode === 'edits') {
        const f = new FormData();
        f.append('model', upstreamModel(provider, parsed));
        f.append('prompt', parsed.prompt);
        const sendSize = parsed.size.trim(); // auto 原样透传(模型按 prompt 自选画幅),缺省不发
        if (sendSize) f.append('size', sendSize);
        if (sendQuality) f.append('quality', sendQuality);
        if (n > 1) f.append('n', String(n));
        if (wantUrl) f.append('fromurl', 'true');
        else if (provider.upstreamResponseFormat) f.append('response_format', provider.upstreamResponseFormat);
        for (const [k, v] of Object.entries(parsed.extras)) f.append(k, v);
        for (const img of parsed.images)
            f.append('image', new Blob([new Uint8Array(img.buf)], { type: img.type }), img.name);
        if (parsed.mask)
            f.append('mask', new Blob([new Uint8Array(parsed.mask.buf)], { type: parsed.mask.type }), parsed.mask.name);
        upstreamBody = f; // fetch 自动生成 boundary(不能手写 content-type)
    } else {
        const j: Record<string, unknown> = {
            model: upstreamModel(provider, parsed),
            prompt: parsed.prompt,
        };
        const sendSize = parsed.size.trim(); // auto 原样透传(模型按 prompt 自选画幅),缺省不发
        if (sendSize) j.size = sendSize;
        if (sendQuality) j.quality = sendQuality;
        if (n > 1) j.n = n;
        for (const [k, v] of Object.entries(parsed.extras)) {
            j[k] = INT_EXTRAS.has(k) && /^\d+$/.test(v) ? Number(v) : v;
        }
        // 缺省不发 response_format:官方 gpt-image 默认返 b64 且拒收该参数(viper3 官 key 实测 400);
        // 只有声明了 upstreamResponseFormat 的上游才发(yobox26 默认返 url 且 GIF 的 url 形态恒失败)
        if (wantUrl) j.fromurl = true;
        else if (provider.upstreamResponseFormat) j.response_format = provider.upstreamResponseFormat;
        upstreamBody = JSON.stringify(j);
        headers['content-type'] = 'application/json';
    }

    const started = Date.now();
    const ctrl = new AbortController();
    const timeoutMs = provider.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let upstream: Response;
    try {
        upstream = await fetch(url, { method: 'POST', headers, body: upstreamBody, signal: ctrl.signal });
    } catch (e) {
        console.warn('[image-adapter25] upstream fetch failed', {
            provider: providerName,
            mode,
            ms: Date.now() - started,
            timeoutMs,
            err: e instanceof Error ? e.message : String(e),
        });
        return upstreamFail(failKindOfFetchError(e));
    } finally {
        clearTimeout(timer);
    }

    if (!upstream.ok) {
        const errText = await upstream.text().catch(() => '');
        console.warn('[image-adapter25] upstream error', {
            provider: providerName,
            mode,
            status: upstream.status,
            ms: Date.now() - started,
            body: sanitizeAdapterError25(errText.slice(0, 500), provider.brand),
        });
        return classifyUpstreamError(upstream.status, errText, provider.brand);
    }

    const data = (await upstream.json().catch(() => null)) as {
        data?: Array<{ b64_json?: string; url?: string }>;
    } | null;
    const rawItems = Array.isArray(data?.data) ? data.data.filter((it) => it && (it.b64_json || it.url)) : [];
    if (rawItems.length === 0) {
        console.warn('[image-adapter25] upstream returned no image', {
            provider: providerName,
            mode,
            ms: Date.now() - started,
        });
        return upstreamFail('error');
    }
    const out: string[] = [];
    for (const it of rawItems) {
        if (it.b64_json) {
            out.push(it.b64_json);
            continue;
        }
        // fromurl 直链透传:http(s) 外链原样带回(主流程按 isHttpUrl 区分);`data:` 内联等其它形态照旧转 b64
        if (wantUrl && isHttpUrl(it.url as string)) {
            out.push(it.url as string);
            continue;
        }
        // 上游 url 一律不外泄(指向上游自家 OSS = 伪装穿帮 + 会过期)→ 拉回转 b64;拉不动算失败
        const b64 = await fetchImageAsB64(it.url as string, providerName, provider.imageFetchHeaders);
        if (!b64) {
            console.warn('[image-adapter25] url→b64 fetch failed', { provider: providerName, mode });
            return upstreamFail('error');
        }
        out.push(b64);
    }
    return out;
}

// ============ 异步任务形上游(submit + poll)============
// 2026-10-15 为 suduma 引入:上游不是 OpenAI 同步形,POST 提交只回任务 id,要轮询取图。整个差异收在这个函数
// 里:提交 body 用 JSON(参考图 / 蒙版转 data URL 塞 `image` / `mask`),拿到图 url 后交回与同步分支相同的
// url→b64 拉回;后续 n 扇出 / 补齐、官方 usage 合成、C2PA 剥离、透明校验、failover 分类全部复用,不碰其他 provider。
const ASYNC_SUBMIT_TIMEOUT_MS = 60_000;
const ASYNC_POLL_TIMEOUT_MS = 30_000;
/** 轮询连续瞬时失败(网络 / 5xx)容忍次数,超过视为上游失败 → failover。 */
const ASYNC_POLL_MAX_CONSECUTIVE_FAILURES = 3;
const ASYNC_TASK_DONE = new Set(['succeeded', 'success', 'completed', 'done']);
const ASYNC_TASK_FAILED = new Set(['failed', 'error', 'cancelled', 'canceled', 'timeout']);

function toDataUrl(img: { buf: Buffer; type: string }): string {
    return `data:${img.type || 'image/png'};base64,${img.buf.toString('base64')}`;
}

async function callUpstreamAsyncTask(
    provider: ImageProvider25,
    transport: AsyncTaskTransport,
    providerName: string,
    mode: ImageMode,
    parsed: ParsedRequest,
    n: number,
    auth: string,
): Promise<UpstreamResult> {
    const started = Date.now();
    const headers: Record<string, string> = { authorization: auth, 'content-type': 'application/json' };
    const body: Record<string, unknown> = {
        model: upstreamModel(provider, parsed),
        prompt: parsed.prompt,
    };
    const sendSize = parsed.size.trim();
    if (sendSize) body.size = sendSize; // auto 原样透传
    // 异步形上游 quality 必填且只认价表里的 5 档(auto / 缺省 / 非法 → 400 没有匹配的价格)→ 恒发归一后的档位,
    // 与适配器的计费档一致(normQuality25:auto/缺省/非法 → low)。
    body.quality = normQuality25(parsed.quality);
    if (n > 1) body.n = n;
    for (const [k, v] of Object.entries(parsed.extras)) body[k] = INT_EXTRAS.has(k) && /^\d+$/.test(v) ? Number(v) : v;
    if (parsed.images.length > 0) body.image = parsed.images.map(toDataUrl);
    if (parsed.mask) body.mask = toDataUrl(parsed.mask);

    const submitUrl = `${provider.baseUrl}${transport.submitPath ?? '/v1/images/generations'}`;
    let submit: Response;
    try {
        submit = await fetch(submitUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(ASYNC_SUBMIT_TIMEOUT_MS),
        });
    } catch (e) {
        console.warn('[image-adapter25] async-task submit fetch failed', {
            provider: providerName,
            mode,
            ms: Date.now() - started,
            err: e instanceof Error ? e.message : String(e),
        });
        return upstreamFail(failKindOfFetchError(e));
    }
    if (!submit.ok) {
        const errText = await submit.text().catch(() => '');
        console.warn('[image-adapter25] upstream error', {
            provider: providerName,
            mode,
            phase: 'submit',
            status: submit.status,
            ms: Date.now() - started,
            body: sanitizeAdapterError25(errText.slice(0, 500), provider.brand),
        });
        return classifyUpstreamError(submit.status, errText, provider.brand);
    }
    const submitJson = (await submit.json().catch(() => null)) as Record<string, unknown> | null;
    const taskId = submitJson?.[transport.idField];
    if (typeof taskId !== 'string' || !taskId) {
        console.warn('[image-adapter25] async-task submit returned no task id', { provider: providerName, mode });
        return upstreamFail('error');
    }

    const pollUrl = `${provider.baseUrl}${transport.pollPath.replace('{id}', encodeURIComponent(taskId))}`;
    let consecutiveFailures = 0;
    let task: Record<string, unknown> | null = null;
    while (Date.now() - started < transport.maxWaitMs) {
        await sleep(transport.pollIntervalMs);
        let poll: Response;
        try {
            poll = await fetch(pollUrl, {
                headers: { authorization: auth },
                signal: AbortSignal.timeout(ASYNC_POLL_TIMEOUT_MS),
            });
        } catch {
            if (++consecutiveFailures > ASYNC_POLL_MAX_CONSECUTIVE_FAILURES) break;
            continue;
        }
        if (!poll.ok) {
            // 4xx(任务不存在 / 鉴权)不会自愈 → 直接放弃;5xx 容忍几次
            if (poll.status < 500 || ++consecutiveFailures > ASYNC_POLL_MAX_CONSECUTIVE_FAILURES) {
                const errText = await poll.text().catch(() => '');
                console.warn('[image-adapter25] async-task poll error', {
                    provider: providerName,
                    mode,
                    status: poll.status,
                    ms: Date.now() - started,
                    body: sanitizeAdapterError25(errText.slice(0, 300), provider.brand),
                });
                return upstreamFail(classifyFailKind(poll.status, errText));
            }
            continue;
        }
        consecutiveFailures = 0;
        const j = (await poll.json().catch(() => null)) as Record<string, unknown> | null;
        const status = typeof j?.status === 'string' ? j.status.toLowerCase() : '';
        if (ASYNC_TASK_DONE.has(status) || ASYNC_TASK_FAILED.has(status)) {
            task = j;
            break;
        }
    }
    if (!task) {
        console.warn('[image-adapter25] async-task timed out / unreachable', {
            provider: providerName,
            mode,
            ms: Date.now() - started,
            maxWaitMs: transport.maxWaitMs,
        });
        return upstreamFail('timeout');
    }
    const status = String(task.status).toLowerCase();
    if (ASYNC_TASK_FAILED.has(status)) {
        const errText = typeof task.error === 'string' ? task.error : JSON.stringify(task.error ?? '');
        console.warn('[image-adapter25] upstream error', {
            provider: providerName,
            mode,
            phase: 'task',
            status,
            ms: Date.now() - started,
            body: sanitizeAdapterError25(errText.slice(0, 500), provider.brand),
        });
        // 任务级失败没有 HTTP 状态:只认内容安全措辞为终态,其余(provider task failed / request invalid)保守 failover
        const cls = classifyUpstreamError(400, errText, provider.brand);
        return isTerminalReject(cls) && cls.terminal !== 'safety' ? upstreamFail(classifyFailKind(400, errText)) : cls;
    }
    const rawItems = Array.isArray(task.data)
        ? (task.data as Array<{ b64_json?: string; url?: string }>).filter((it) => it && (it.b64_json || it.url))
        : [];
    if (rawItems.length === 0) {
        console.warn('[image-adapter25] async-task succeeded without image', { provider: providerName, mode });
        return upstreamFail('error');
    }
    const out: string[] = [];
    for (const it of rawItems) {
        if (it.b64_json) {
            out.push(it.b64_json);
            continue;
        }
        const b64 = await fetchImageAsB64(it.url as string, providerName, transport.imageFetchHeaders);
        if (!b64) {
            console.warn('[image-adapter25] url→b64 fetch failed', { provider: providerName, mode });
            return upstreamFail('error');
        }
        out.push(b64);
    }
    console.log('[image-adapter25] async-task ok', {
        provider: providerName,
        mode,
        ms: Date.now() - started,
        n: out.length,
    });
    return out;
}

// ============ 主流程 ============

export async function handleAdapter25Image(
    req: NextRequest,
    mode: ImageMode,
    providerName: string,
): Promise<NextResponse> {
    const provider = IMAGE_PROVIDERS_25[providerName];
    if (!provider)
        return failover('unknown_provider', `image-adapter25 provider '${providerName}' not registered`, 'error');
    const auth = req.headers.get('authorization');
    if (!auth)
        return NextResponse.json(
            { error: { message: 'missing Authorization', type: 'invalid_request_error', param: null, code: null } },
            { status: 401 },
        );

    let parsed: ParsedRequest | null;
    try {
        parsed = await parseIncoming(req);
    } catch (e) {
        if (e instanceof InputImageError) {
            console.warn('[image-adapter25] input image rejected', { provider: providerName, reason: e.message });
            return terminalReject({
                terminal: 'bad_request',
                detail: e.message,
                param: e instanceof MaskInputError ? 'mask' : 'image',
                code: 'invalid_image',
            });
        }
        throw e;
    }
    if (!parsed) return failover('bad_request_body', 'unparseable request body', 'error');
    // edits 一张输入图都没有 → 官方 400 missing_required_parameter,不打上游(上游必拒,换渠道也没用)
    if (mode === 'edits' && parsed.images.length === 0) {
        console.warn('[image-adapter25] edits without input image rejected', { provider: providerName });
        return terminalReject({
            terminal: 'bad_request',
            detail: "Missing required parameter: 'image'.",
            param: 'image',
            code: 'missing_required_parameter',
        });
    }
    // 蒙版尺寸必须与第一张输入图一致(官方约束;上游也拒,但前置拦截省一次上游往返)
    if (parsed.mask) {
        const fmtErr = maskFormatError(parsed.mask.buf);
        if (fmtErr) {
            console.warn('[image-adapter25] non-PNG mask rejected', { provider: providerName });
            return terminalReject({ terminal: 'bad_request', detail: fmtErr, param: 'mask', code: 'invalid_image' });
        }
    }
    if (parsed.mask && parsed.images.length > 0) {
        const dimErr = maskDimensionError(imageDimensions(parsed.mask.buf), imageDimensions(parsed.images[0].buf));
        if (dimErr) {
            console.warn('[image-adapter25] mask dimension mismatch rejected', { provider: providerName, dimErr });
            return terminalReject({ terminal: 'bad_request', detail: dimErr, param: 'mask', code: 'invalid_image' });
        }
    }

    // ---- 模型白名单:一渠道承两模型,只透传我们认的 2.5 名;不认 = 渠道 models 配错 → 让路 ----
    if (!provider.models.includes(parsed.model)) {
        console.warn('[image-adapter25] model not in provider allowlist', {
            provider: providerName,
            model: parsed.model,
        });
        return failover(
            'model_not_served',
            `model '${parsed.model}' not served by provider '${providerName}'`,
            'unavailable',
        );
    }

    // ---- 2.6 专属字段(frame_count / frame_duration_ms / complexity):其余模型不发上游;校验失败终态 400 ----
    // 伪流式 partial 帧数(/v1 代理经 user 尾标记传来,见 @/lib/image/partial-billing):取出并还原 user,usage 合成后加收。
    const partialFrames = takePartialFrames(parsed.extras);
    // fromurl 直链透传标记(同样经 user 尾标记传来,见 @/lib/image/fromurl):所有 provider 都要剥,只有 fromUrl 的兑现。
    const fromUrlRequested = takeFromUrl(parsed.extras);
    const isGpt26 = (GPT_IMAGE_26_MODELS as ReadonlyArray<string>).includes(parsed.model);
    parsed = { ...parsed, extras: pruneGpt26Extras(parsed.extras, isGpt26) };
    // ---- SVG 让路(yieldSvg,官k组):本线出不了 SVG、组里也没有两步流程要的文本渠道 → 503 交给同组直连渠道原生出 ----
    if (isGpt26 && provider.yieldSvg && requestedOutputFormat(parsed.extras) === 'svg') {
        console.warn('[image-adapter25] svg not served by provider', { provider: providerName });
        return failover('svg_not_served', `svg output not served by provider '${providerName}'`, 'unsupported');
    }
    if (isGpt26) {
        const paramErr = gpt26ParamError(parsed.extras, parsed.mask !== null, mode === 'edits', provider.gif);
        if (paramErr) {
            console.warn('[image-adapter25] 2.6 param rejected', { provider: providerName, ...paramErr });
            return terminalReject({ terminal: 'bad_request', ...paramErr });
        }
    }

    // ---- 上游不支持蒙版改图(yobox26 带 mask 恒 503)→ 让路给别的渠道,不打上游 ----
    if (provider.noMask && parsed.mask) {
        console.warn('[image-adapter25] mask not served by provider', { provider: providerName });
        return failover('mask_not_served', `mask edits not served by provider '${providerName}'`, 'unsupported');
    }

    // ---- 输入图总体积超过该上游能及时处理的量(codexvipc:51MB 600s+ 无响应)→ 让路给同组兜底渠道,不打上游 ----
    if (provider.maxInputBytes) {
        const inputBytes = parsed.images.reduce((s, i) => s + i.buf.length, 0);
        if (inputBytes > provider.maxInputBytes) {
            console.warn('[image-adapter25] input too large for provider', { provider: providerName, inputBytes });
            return failover(
                'input_too_large',
                `input ${inputBytes} bytes not served by provider '${providerName}'`,
                'unsupported',
            );
        }
    }

    // ---- 显式尺寸超过该上游原生出图像素(codexvipc:~1.57MP 原图放大到 2K / 4K)→ 让路给同组兜底渠道,不打上游 ----
    if (provider.maxNativePixels && !isAutoSize(parsed.size)) {
        const reqDims = parseSize(parsed.size);
        if (reqDims && reqDims.w * reqDims.h > provider.maxNativePixels) {
            console.warn('[image-adapter25] size above provider native pixels', {
                provider: providerName,
                size: parsed.size,
            });
            return failover(
                'upscaled_size_not_served',
                `size ${parsed.size} not served natively by provider '${providerName}'`,
                'unsupported',
            );
        }
    }

    // ---- 非法 quality 入口拦截(客户反馈:传 ultra 我们静默按 low 出图 + 计费)----
    // normQuality25 把未知值归一 low 是给 auto/缺省用的;但客户【显式】传了一个非法档位(如 ultra),
    // 应像官方/上游一样明确 400 拒,而不是静默降成 low 出张图还收费。空/缺省不拦(走 auto→low)。
    const rawQ = parsed.quality.trim().toLowerCase();
    if (rawQ && !FORWARD_QUALITY_SET.has(rawQ)) {
        console.warn('[image-adapter25] invalid quality rejected', { provider: providerName, quality: parsed.quality });
        return terminalReject({
            terminal: 'bad_request',
            detail: 'Invalid value for quality. Supported values are: low, medium, high, xhigh, max, auto.',
            param: 'quality',
        });
    }

    // ---- size=auto / 缺省 → 【原样透传】,让模型按 prompt 自选画幅 ----
    // 官方机制(2026-09-30 OpenAI 官 key 直打 gpt-image-2.5-flare 实测):auto 不是固定尺寸,是模型读 prompt 自选
    // 画幅、面积 ≈1.5MP —— 「竖屏」→ 1024×1536、中性 → 1254×1254、「超宽横幅海报」→ 1918×820;官方回显 size
    // 就是实际像素(可以不是 16 倍数)。此前(#480)只用中性 prompt 校准出 1254² 就把 auto 折成固定 1:1 发上游,
    // 模型拿不到 auto → 客户 prompt 写「竖屏」仍恒出 1248²(2026-09-30 客户反馈)。现在 auto 原样交给上游,
    // 计费 + 回显按返回图实际像素(#500);号池上游对 auto 实测也按 prompt 选画幅(竖屏 768×1376 / 中性 1264×848,
    // 16 倍数、~1MP,与官方尺寸集不同但画幅语义一致)。auto 无法预估 ct,2.5 全量线本就不守门,不受影响。
    const autoSize = isAutoSize(parsed.size);
    const dims = autoSize ? null : parseSize(parsed.size);
    // ---- 2.6 GIF:低于最低像素的尺寸放大发上游、收图后缩回;auto 按官方示例 512×512(规则见 gif.ts)----
    const gifTarget = isGpt26 && requestedOutputFormat(parsed.extras) === 'gif' ? (dims ?? GIF_DEFAULT_DIMS) : null;
    // 计费帧数按客户请求;改图的帧参数不发上游,收图后本地抽帧 / 改时长(gif.ts takeEditsGifFrameParams)
    const gifFrames = gifTarget ? gifFrameCount(parsed.extras) : null;
    let gifRetime: GifRetime | null = null;
    if (gifTarget) {
        // 上游不校验拼图的(monkeycoding26 什么尺寸都收、交小图)→ 按官方规则先拦,不让客户为放大图付大尺寸的钱
        const sheetErr = provider.gif?.checkSheet ? gifSheetError(gifTarget, gifFrames ?? 0) : null;
        if (sheetErr) {
            console.warn('[image-adapter25] gif sheet rejected', {
                provider: providerName,
                size: parsed.size,
                gifFrames,
            });
            return terminalReject({ terminal: 'bad_request', ...sheetErr });
        }
        // 上游忽略帧参数(localFrames)时文生图只拿得到 9 帧:更多帧让路给原生支持的渠道,不拿抽帧冒充
        if (provider.gif?.localFrames && mode === 'generations' && (gifFrames ?? 0) > EDITS_GIF_MAX_FRAME_COUNT) {
            console.warn('[image-adapter25] gif frame_count not served by provider', {
                provider: providerName,
                gifFrames,
            });
            return failover(
                'gif_frames_not_served',
                `gif frame_count ${gifFrames} not served by '${providerName}'`,
                'unsupported',
            );
        }
        // nativeOnly(官k组):GIF 只交上游原件,要靠本地放大缩回 / 抽帧 / 改时长才给得出的 → 让路给同组直连渠道
        const unserved = provider.gif?.nativeOnly ? gifNativeUnserved(dims, mode === 'edits', parsed.extras) : null;
        if (unserved) {
            console.warn('[image-adapter25] gif not served natively by provider', {
                provider: providerName,
                mode,
                size: parsed.size,
                gifFrames,
                unserved,
            });
            return failover(
                'gif_not_native',
                `gif request (${unserved}) not served natively by '${providerName}'`,
                'unsupported',
            );
        }
        const up = provider.gif?.nativeSmallSizes ? gifTarget : gifUpstreamDims(gifTarget);
        parsed = { ...parsed, size: `${up.w}x${up.h}` };
        if (provider.gif?.localFrames || (mode === 'edits' && !provider.gif?.nativeEditsFrames)) {
            const taken = takeEditsGifFrameParams(parsed.extras);
            parsed = { ...parsed, extras: taken.upstreamExtras };
            gifRetime = taken.retime;
        }
    }
    // autoBillQuality:客户没指定档位(auto / 不传)时的计费 + 回显档;显式档位不受影响,发给上游的 quality 仍是客户原值
    const quality =
        provider.autoBillQuality && (rawQ === '' || rawQ === 'auto')
            ? provider.autoBillQuality
            : normQuality25(parsed.quality);
    // ---- 上游缺档:只把发给上游的档位换成最近的真档(2.6 xhigh/max → high);quality 留在请求档,回显与计费都按它 ----
    const substitutedQuality = provider.upstreamQuality?.[quality];
    if (substitutedQuality) {
        console.warn('[image-adapter25] quality substituted', {
            provider: providerName,
            requested: quality,
            used: substitutedQuality,
        });
        parsed = { ...parsed, quality: substitutedQuality };
    }
    // ---- 档位白名单:上游对名单外档位是【静默降级】而非拒绝(llmway xhigh/max → medium),直通会让
    // 客户按高档付费拿低档图;让路 503 给别的渠道,不打上游。归一后判(auto/缺省 = low 照常放行)。 ----
    if (provider.qualities && !provider.qualities.includes(quality)) {
        console.warn('[image-adapter25] quality not served by provider', { provider: providerName, quality });
        return failover(
            'quality_not_served',
            `quality '${quality}' not served by provider '${providerName}'`,
            'unsupported',
        );
    }
    // ---- 尺寸白名单(providers.ts sizes):上游对名单外尺寸是【静默改尺寸】而非拒绝(suduma -gzs 把 1536×1024 缩成
    // 1152×768),直通会让客户拿到不是他要的尺寸;让路 503 给别的渠道,不打上游。auto 原样放行(上游按 prompt 自选、
    // 按返回图实际像素计费,不存在「要 A 给 B」)。与 2.0 适配器的 sizes 语义一致,只是 auto 这里放行。 ----
    if (provider.sizes && !autoSize && !provider.sizes.includes(parsed.size.trim().toLowerCase())) {
        console.warn('[image-adapter25] size not served by provider', { provider: providerName, size: parsed.size });
        return failover('size_not_served', `size ${parsed.size} not in provider size list`, 'unsupported');
    }
    const wantsTransparent = (parsed.extras.background || '').trim().toLowerCase() === 'transparent';
    const wantFormat = transcodeTargetOf(parsed.extras.output_format);
    const n = Math.min(parsed.n, MAX_N);
    if (parsed.n > MAX_N)
        console.warn('[image-adapter25] n clamped', { provider: providerName, requested: parsed.n, used: MAX_N });

    // ---- 调上游:按 provider 选「原生 n」或「并发扇出」(2026-10-11)----
    // nativeN 上游一次调用带 n 拿 n 张;其余上游对 n>1 恒回 1 张(yobox25 等同后端族实测),此前原生透传 +
    // 串行补齐 2 轮 → 封顶 3 张(客户「n 最多 3」)。现在对它们并发发 count 次 n=1 的单图请求凑数:
    // 耗时 = 最慢一次而不是 count 次之和,也不再吃补齐轮数上限。补齐轮同样走这条路。
    const strategy: 'native' | 'fanout' = provider.nativeN ? 'native' : 'fanout';
    // GIF 交付校验(providers.ts gif.verifyRetries):上游偶发把 GIF 交成 PNG / 帧数给少 → 原地重打,仍不过当作没拿到图
    const gifVerifyRetries = gifTarget ? (provider.gif?.verifyRetries ?? 0) : 0;
    const gifExpect = { minFrames: gifRetime ? null : gifFrames, transparent: wantsTransparent };
    // fromurl 直链透传:只在不需要图字节的请求上兑现(GIF / SVG / 转码 / 透明 / 显式 opaque → 照旧走 b64)
    const wantUrl =
        fromUrlRequested &&
        provider.fromUrl === true &&
        gifTarget === null &&
        fromUrlEligible(parsed.extras.output_format, parsed.extras.background);
    const callOnce = async (count: number): Promise<UpstreamResult> => {
        for (let attempt = 0; ; attempt++) {
            const r = await callUpstream(provider, providerName, mode, parsed, count, auth, wantUrl);
            if (!gifVerifyRetries || !Array.isArray(r)) return r;
            const problems = await Promise.all(r.map((b64) => gifDeliveryProblem(b64, gifExpect)));
            const good = r.filter((_, i) => problems[i] === null);
            if (good.length > 0) return good;
            console.warn('[image-adapter25] gif verify failed', { provider: providerName, mode, attempt, problems });
            if (attempt >= gifVerifyRetries) return upstreamFail('error');
        }
    };
    const requestImages = (count: number): Promise<UpstreamResult[]> =>
        strategy === 'native'
            ? callOnce(count).then((r) => [r])
            : Promise.all(Array.from({ length: count }, () => callOnce(1)));
    const collect = (rs: UpstreamResult[]) =>
        rs
            .flatMap((r) => (Array.isArray(r) ? r : []))
            .map((b64_json) => ({ b64_json, generation_id: newGenerationId() }));

    const started = Date.now();
    const results = await requestImages(n);
    let roundMs = Date.now() - started;
    // 任一调用命中终态(内容安全 / 请求本身错)→ 整体终态化,不 failover:同一 prompt 换渠道也拒,别浪费重试位。
    const terminal = results.find(isTerminalReject);
    if (terminal) return terminalReject(terminal);
    let items = collect(results);
    // 一张没拿到 → failover(换渠道比原地重试更可能成);拿到一部分 → 补齐,见下。
    if (items.length === 0) {
        return failover('upstream_error', `all ${results.length} upstream call(s) failed`, dominantFailKind(results));
    }

    // ---- n 补齐(2026-09-23)----
    // 上游【原生 n】在号池型上游身上不可靠:zdchat 实测 n>1 请求约 1/3 少给(要 2 回 1、要 4 回 2),
    // 客户感知就是"n 参数不读了"。以前只 warn 不补。这里补打缺的张数,三重封顶:
    //  - 轮数 ≤ MAX_TOPUP_ROUNDS_25;
    //  - 某轮零产出立即停(上游整体不行,再打白打);
    //  - 只有【按上一轮实际耗时估计本轮结束仍在 TOPUP_BUDGET_MS_25 内】才开下一轮 ——
    //    2.5 max 档单次可达 130-200s,绝不把请求推过 Caddy :3010 的 600s(504 比少一张更糟)。
    // 补齐轮命中终态【不】推翻已拿到的图。计费不受影响:synthUsage25 恒按 items.length 算。
    for (let round = 1; round <= MAX_TOPUP_ROUNDS_25 && items.length < n; round++) {
        const elapsed = Date.now() - started;
        if (elapsed + roundMs > TOPUP_BUDGET_MS_25) {
            console.warn('[image-adapter25] top-up skipped (time budget)', {
                provider: providerName,
                mode,
                requested: n,
                got: items.length,
                elapsedMs: elapsed,
            });
            break;
        }
        const missing = n - items.length;
        const t0 = Date.now();
        const more = await requestImages(missing);
        roundMs = Date.now() - t0;
        const gained = collect(more);
        const hitTerminal = more.some(isTerminalReject);
        items = items.concat(gained);
        console.warn('[image-adapter25] top-up round', {
            provider: providerName,
            mode,
            strategy,
            round,
            missing,
            gained: gained.length,
            total: items.length,
            ms: roundMs,
        });
        if (gained.length === 0 || hitTerminal) break;
    }
    // 补齐轮里上游可能多给(我们要 1 它回 2)→ 只交付客户请求的 n 张:超发会跟着超收。
    if (items.length > n) items = items.slice(0, n);

    if (items.length < n) {
        console.warn('[image-adapter25] upstream returned fewer than n', {
            provider: providerName,
            mode,
            strategy,
            requested: n,
            got: items.length,
        });
    }

    // ---- fromurl 直链透传 ----
    // 全部拿到外链才按外链交付;上游个别张给了 b64 / data:(wantUrl 时混返)→ 把外链拉回,整单退回 b64 流程。
    const urlDelivery = wantUrl && items.every((it) => isHttpUrl(it.b64_json));
    if (wantUrl && !urlDelivery) {
        const converted: typeof items = [];
        for (const it of items) {
            if (!isHttpUrl(it.b64_json)) {
                converted.push(it);
                continue;
            }
            const b64 = await fetchImageAsB64(it.b64_json, providerName, provider.imageFetchHeaders);
            if (b64) converted.push({ ...it, b64_json: b64 });
        }
        if (converted.length === 0) return failover('upstream_error', 'url→b64 fetch failed', 'error');
        items = converted;
    }
    if (urlDelivery) {
        const urls = items.map((it) => it.b64_json);
        // 计费口径与 b64 流程一致(优先返回图实际像素)→ 只为量尺寸拉一次首图;外链照样原样交付,不走图床
        const probe = await fetchImageAsB64(urls[0], providerName, provider.imageFetchHeaders);
        const actual = probe ? imageDimensions(Buffer.from(probe, 'base64')) : null;
        const fb = actual ?? dims ?? alignTo16(officialAutoDims(1));
        if (!actual)
            console.warn('[image-adapter25] fromurl output dimensions unreadable, billing by fallback size', {
                provider: providerName,
                mode,
                fallback: `${fb.w}x${fb.h}`,
            });
        const usage = synthUsage25({
            mode,
            w: fb.w,
            h: fb.h,
            quality,
            prompt: parsed.prompt,
            inputImageDims: parsed.images.map((img) => imageDimensions(img.buf)),
            imageCount: urls.length,
            gpt26: isGpt26 ? { gifFrames } : undefined,
        });
        addPartialUsage(usage, partialFrames);
        const ext = /\.(png|jpe?g|webp)(?:$|[?#])/i.exec(urls[0])?.[1]?.toLowerCase();
        console.log('[image-adapter25] ok', {
            provider: providerName,
            model: parsed.model,
            mode,
            delivery: 'fromurl',
            size: `${parsed.size || 'auto'}→${fb.w}x${fb.h}`,
            quality,
            n,
            images: urls.length,
            pt: usage.input_tokens,
            ct: usage.output_tokens,
            ms: Date.now() - started,
        });
        return NextResponse.json({
            created: Math.floor(Date.now() / 1000),
            // response_url 与 url 同值:上游 fromurl 契约字段,也是 /v1 代理识别「适配器有意透传的外链」的凭据
            data: items.map((it) => ({ url: it.b64_json, response_url: it.b64_json, generation_id: it.generation_id })),
            usage,
            size: `${fb.w}x${fb.h}`,
            quality,
            background: 'opaque',
            output_format: ext === 'jpg' ? 'jpeg' : (ext ?? 'png'),
        });
    }

    // ---- 透明校验:只把真带 alpha 的图交给客户,全丢 → 让路换渠道 ----
    if (wantsTransparent) {
        const kept = items.filter((it) => imageHasAlpha(Buffer.from(it.b64_json, 'base64')) !== false);
        if (kept.length < items.length) {
            console.warn('[image-adapter25] transparent verify dropped opaque image(s)', {
                provider: providerName,
                mode,
                dropped: items.length - kept.length,
                kept: kept.length,
            });
        }
        // 上游这次没出真透明(号池随机)→ 可重试的生成失败,不是"参数不支持"
        if (kept.length === 0)
            return failover('transparent_not_delivered', 'upstream returned image(s) without alpha channel', 'error');
        items = kept;
    }

    const gifNativeOnly = gifTarget !== null && provider.gif?.nativeOnly === true;
    if (gifTarget && gifNativeOnly) {
        // 原件不动:尺寸 / 帧数 / 帧时长与请求不符的不交付,一张都不符 → 让路
        const expect = {
            ...gifTarget,
            frames: gifFrames ?? 0,
            durationMs: parsed.extras.frame_duration_ms ? Number(parsed.extras.frame_duration_ms) : null,
        };
        const problems = items.map((it) => gifNativeProblem(it.b64_json, expect));
        const kept = items.filter((_, i) => problems[i] === null);
        if (kept.length < items.length)
            console.warn('[image-adapter25] gif native verify dropped image(s)', {
                provider: providerName,
                mode,
                problems,
            });
        if (kept.length === 0)
            return failover(
                'gif_not_native',
                `upstream gif differs from request: ${problems.join(',')}`,
                'unsupported',
            );
        items = kept;
    } else if (gifTarget) {
        for (const it of items) it.b64_json = await resizeGifB64(it.b64_json, gifTarget);
        if (gifRetime) for (const it of items) it.b64_json = await retimeGifB64(it.b64_json, gifRetime);
        // 上游多给了帧 → 均匀抽回请求帧数,帧时长保持请求值。对所有上游生效(不看 verifyRetries):
        // 2026-11-19 客户实测 we-token 2.6 线(无 gif 能力声明,帧参数原样透传)忽略 frame_count 恒交 9 帧,
        // 而 usage 按请求帧数合成 → 交付与计费对不上。
        else if (gifFrames) {
            const durationMs = parsed.extras.frame_duration_ms ? Number(parsed.extras.frame_duration_ms) : null;
            for (const it of items)
                if (gifFrameCountOf(Buffer.from(it.b64_json, 'base64')) > gifFrames)
                    it.b64_json = await retimeGifB64(it.b64_json, { frames: gifFrames, durationMs });
        }
    }

    // ---- 计费尺寸 = 回显 size:优先【返回图实际像素】(防上游静默降级超收;auto 由模型选尺寸,只能按实际);
    //      读不出 → 显式 size 按请求值 / auto 无从计费 → 让路 ----
    const out0 = items[0]?.b64_json;
    const actualDims = out0 ? imageDimensions(Buffer.from(out0, 'base64')) : null;
    let billW: number;
    let billH: number;
    if (actualDims) {
        billW = actualDims.w;
        billH = actualDims.h;
        if (dims && (dims.w !== actualDims.w || dims.h !== actualDims.h)) {
            console.warn('[image-adapter25] upstream size differs from request, billing by actual', {
                provider: providerName,
                mode,
                requested: parsed.size,
                actual: `${actualDims.w}x${actualDims.h}`,
            });
        }
    } else if (dims) {
        billW = dims.w; // 读不出返回图尺寸:显式 size 按请求值
        billH = dims.h;
    } else if (autoSize) {
        // auto 且返回图尺寸读不出(非 PNG/JPEG/WebP):没法知道模型选了什么,按官方 auto 中性缺省(1254² 对齐 1248²)
        // 计费 + 回显,不让客户的图因为计不出费而失败;打 warn 便于追。
        const fb = alignTo16(officialAutoDims(1));
        billW = fb.w;
        billH = fb.h;
        console.warn('[image-adapter25] auto output dimensions unreadable, billing by default auto size', {
            provider: providerName,
            mode,
            fallback: `${fb.w}x${fb.h}`,
        });
    } else {
        return failover('unbillable_auto', 'size unparsable and output image dimensions unreadable', 'error');
    }

    // ---- 合成 usage(官方 5 档公式 + 官方输入图口径)----
    const usage = synthUsage25({
        mode,
        w: billW,
        h: billH,
        quality,
        prompt: parsed.prompt,
        inputImageDims: parsed.images.map((img) => imageDimensions(img.buf)),
        imageCount: items.length,
        gpt26: isGpt26 ? { gifFrames } : undefined,
    });
    addPartialUsage(usage, partialFrames);

    // ---- output_format=jpeg / webp:官方原生支持已透传;上游未兑现(sniff 非目标格式)才服务端转码兜底(第 5 批加 webp)----
    if (wantFormat) {
        const q = encodeQuality(parsed.extras.output_compression, 92);
        for (const it of items) it.b64_json = await transcodeB64(it.b64_json, wantFormat, q); // 已是目标格式 → 原样
    }

    // ---- C2PA 剥离(内容自定向:仅 adobe/firefly 才剥;OpenAI 原生签名原样保留 = 客户可验官方凭证)----
    for (const it of items) it.b64_json = stripAdobeImageMetadataB64(it.b64_json);

    // ---- 官方枚举 echo(直连 :3000 绕过 portal 的客户也拿合规响应)----
    const outFmt = sniffOutputFormat(Buffer.from(items[0]?.b64_json ?? '', 'base64')) || (wantFormat ?? 'png');
    // background 按交付图实际像素定(2026-11-02 客户:声明 opaque、PNG 却约 1/3 像素全透明)。请求显式 opaque
    // 而图带透明 → 白底压平兑现契约;auto / 缺省 → 如实回显 transparent;请求 transparent 上面已校验 alpha。
    let outBackground: 'opaque' | 'transparent' = wantsTransparent ? 'transparent' : 'opaque';
    if (!wantsTransparent && !gifNativeOnly) {
        for (const it of items) {
            const r = await resolveOutputBackground(it.b64_json, parsed.extras.background || '');
            it.b64_json = r.b64;
            if (r.background === 'transparent') outBackground = 'transparent';
        }
    }
    const respSize = `${billW}x${billH}`;
    console.log('[image-adapter25] ok', {
        provider: providerName,
        model: parsed.model,
        mode,
        size: autoSize
            ? `auto→${respSize}`
            : dims && dims.w === billW && dims.h === billH
              ? parsed.size
              : `${parsed.size || '?'}→${respSize}`,
        quality,
        n,
        images: items.length,
        pt: usage.input_tokens,
        ct: usage.output_tokens,
        ms: Date.now() - started,
    });
    return NextResponse.json({
        created: Math.floor(Date.now() / 1000),
        data: items,
        usage,
        size: respSize,
        quality,
        background: outBackground,
        output_format: outFmt,
    });
}
