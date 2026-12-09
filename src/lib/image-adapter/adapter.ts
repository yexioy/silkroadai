/**
 * 按张计费图片上游 → azure gpt-image-2 伪装适配器(W10,设计见 image2-per-image-adapter-brief.md)。
 *
 * new-api 把 gpt-image-2 的请求(OpenAI Images 形)按渠道路由到这里,适配器:
 *  1. 【守门】只接盈利档 —— 合成售价 ≥ 守门线(≈¥0.15,高于上游按张成本 ¥0.1;operator
 *     2026-08-11 拍板售价制,档位随官方公式自动划分:high 各尺寸都过线,low/auto/standard
 *     与小尺寸 medium 全在线下)。线下的 + size 不明的 → 503,new-api RetryTimes failover
 *     回 adobe 渠道,客户无感;调上游【之前】拒,不花钱。4xx 会被 new-api 当终态甩给客户,
 *     所以守门必须 5xx。2026-08-24 起 provider 可带 gateMinCt 自定义守门线(纯盈利档、
 *     无狭长放行,见 providers.ts 字段注释);计费尺寸:显式 size(官方约束内)按【客户请求尺寸】
 *     (2026-09-27 对齐官方计算器,上游缩图只 warn);auto / 约束外 size 按【返回图实际尺寸】
 *     (防上游对约束外尺寸静默降级导致按请求值超收,oaidist 实测中招)。
 *  2. 调真实上游拿图(Authorization 透传 = 渠道 key 就是上游 key)。
 *  3. 【合成 usage】丢弃上游的假 token(ominiapi 恒报 1120,按现口径计费必亏),按
 *     officialOutputTokens(官方计算器逐 token 精确公式)合成 —— 客户拿官方文档的
 *     计算器核对分毫不差(2026-08-11 之前是 4 档打平表,4K 恒 14000 被客户识破)。
 *     new-api 读 usage.input_tokens/output_tokens 计费。
 *  4. 上游任何失败(非 2xx / 无图 / 超时)→ 不合成 usage(不扣客户)+ 503 让 new-api 切渠道。
 *     上游是网关,按 memory failover-error-taxonomy:网关拒终态化零收益,一律让 azure 兜底。
 *
 * 图片存储 / C2PA 脱敏不在这层做 —— 客户代理回程(/v1 route reshape)已做,这层只返 b64+usage。
 */
import { NextRequest, NextResponse } from 'next/server';
import { stripAdobeImageMetadataB64 } from '@/lib/proxy/image-metadata';
import { encodeQuality, transcodeB64, transcodeTargetOf } from '@/lib/image/transcode';
import { newGenerationId } from '@/lib/image/generation-id';
import { addPartialUsage, takePartialFrames } from '@/lib/image/partial-billing';
import { fromUrlEligible, takeFromUrl } from '@/lib/image/fromurl';
import { type AsyncTaskTransport, IMAGE_PROVIDERS, type ImageProvider } from './providers';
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
} from './failover-kind';
import { countImagePromptTokens } from '@/lib/tokens/count-text-tokens';
import { officialImageInputTokens } from '@/lib/tokens/image-input-tokens';
import {
    OFFICIAL_AUTO_DEFAULT_ASPECT,
    alignTo16,
    aspectFromRatio,
    isAutoSize,
    officialAutoDims,
    promptAspectRatio,
} from './auto-size';

export type ImageMode = 'generations' | 'edits';

// 2026-08-23:300s → 600s。大客户(多图 n>1,completion_tokens 1 万+)的单次生成实测要
// 250-300+ 秒,擦着 300s 线被我们自己 abort,再 failover 换渠道又等 300s —— 一次请求叠出
// 6-12 分钟,而上游其实是正常的。实测证据:同批日志里 ok 记录 ms=287685(287s 成功)与
// fetch failed ms=300001 aborted 并存;95% 的失败是本超时掐的,不是上游拒绝。改后实测
// 一次成功率 70.6% → 92.7%,需重试的请求降约 78%。
// 600s 与链路其余各层对齐(Caddy 3010 response_header_timeout 600s、instrumentation.ts
// 的 undici dispatcher 600s),本常量原是整条链最短的一环。
// 2026-09-11:改为【缺省值】,provider 可用 `upstreamTimeoutMs` 单独覆盖(we-token 三线 300s,
// 见 providers.ts 注释)。缺省仍 600s,其他上游行为不变。
const DEFAULT_UPSTREAM_TIMEOUT_MS = 600_000;
/** n>1 扇出的上限(对齐 OpenAI images 的 n≤10)。超出只钳制不报错 —— 客户仍拿到 10 张,
 *  也挡住 n=100 这种把单请求内存推到 GB 级(4K 单张 b64 ~12-17MB)的用法。 */
const MAX_FANOUT = 10;
/** n 补齐的最大补打轮数(见 handler 里的补齐段)。 */
const MAX_TOPUP_ROUNDS = 2;
/** n 补齐的总耗时预算(从首轮扇出开始计)。留在 Caddy :3010 的 600s response_header_timeout
 *  之下:补齐是"锦上添花",把请求推成 504 比少交付一张更糟。 */
const TOPUP_BUDGET_MS = 540_000;

// ============ 官方 token 公式(核心计费杠杆)============
// 2026-08-11 从官方计算器组件源码提取(developers.openai.com 的
// GptImage2TokenCalculator.react.*.js),226 个采样点(含 16px 细步长扫描)逐 token 一致:
// 长边固定 16/48/96 个 patch(按 quality),短边按长短比取整,token = ceil(patch 数 ×
// (2e6 + w·h) / 4e6)。任意合法尺寸都适用(官方约束:16 整除、边 ≤3840、比例 ≤3:1、
// 总像素 65.5 万~829.4 万);约束外的尺寸上游本来就会拒,这里不重复校验。
// adobe 链路在 ≤1.5K 尺寸与此公式逐点相等,2K+ 才是它自己的刻度(4K-high 19,755 vs 官方 13,342)。
type Quality = 'low' | 'medium' | 'high';
const QUALITY_GRID: Record<Quality, number> = { low: 16, medium: 48, high: 96 };

/** 单张输出 token 的【未取整分子】:patches × (2e6 + w·h),分母恒 4e6。官方对 n 张是先乘 n 再一次 ceil
 *  (2026-09-17 官方 key 实测 1024² low:n=1→196、n=2→391、n=3→586,不是 392/588),所以 synthUsage 要拿
 *  分子自己算,不能拿单张 ceil 值乘 n。整数运算,4K·high 分子 ~5×10¹⁰ 远在 2⁵³ 内。 */
export function officialOutputTokensNumerator(w: number, h: number, quality: Quality): number {
    const long = Math.max(w, h);
    const short = Math.min(w, h);
    const grid = QUALITY_GRID[quality];
    const patches = grid * Math.round((grid * short) / long);
    return patches * (2_000_000 + w * h);
}

export function officialOutputTokens(w: number, h: number, quality: Quality): number {
    return Math.ceil(officialOutputTokensNumerator(w, h, quality) / 4_000_000);
}

/** "3840x2160" → {w,h};非 WxH(auto/缺省/比例串)→ null(守门按不明处理)。 */
export function parseSize(size: string): { w: number; h: number } | null {
    const m = /^(\d{2,4})x(\d{2,4})$/.exec(size.trim());
    if (!m) return null;
    const w = Number(m[1]);
    const h = Number(m[2]);
    return w > 0 && h > 0 ? { w, h } : null;
}

/** 官方 gpt-image-2 显式尺寸约束(与 proxy 层 validateGptImageSize 同口径):两边 16 整除、最长边 ≤3840、
 *  长/短 ≤3:1、总像素 ∈ [655,360, 8,294,400]。约束内的请求尺寸才允许"按请求尺寸计费"——约束外
 *  (直打适配器绕过 proxy 校验、7000² 之类)上游会静默降级,按请求值合成会几十倍超收,退回按实际。 */
export function isOfficialSize(w: number, h: number): boolean {
    if (w % 16 !== 0 || h % 16 !== 0) return false;
    const long = Math.max(w, h);
    const short = Math.min(w, h);
    if (long > 3840 || long / short > 3) return false;
    const px = w * h;
    return px >= 655_360 && px <= 8_294_400;
}

function normQuality(q: string): Quality {
    const s = q.trim().toLowerCase();
    // auto/standard/缺省/未知 → low:上游对 auto 实测按 low 刻度计费(2026-08-06 发现按 medium
    // 归档时同请求价差 6.9×)。low 必在守门线下 → 这类请求全部交 failover 渠道,适配器不再超收。
    return s === 'medium' || s === 'high' ? s : 'low';
}

/** 发给上游的 quality:provider.upstreamQuality 有替换则替换(只影响上游 body;计费与回显仍按客户请求档,
 *  见 providers.ts 字段注释),否则原样归一透传。 */
function upstreamQualityFor(provider: ImageProvider, q: string): Quality {
    const norm = normQuality(q);
    return provider.upstreamQuality?.[norm] ?? norm;
}

/** 守门线:合成售价必须显著高于上游按张成本(¥0.1/张)。
 *  售价 ≈ ct × CompletionRatio(6) × ModelRatio(2.5) × GroupRatio(≈1.3) / 500k(500k quota=¥1),
 *  ¥0.15 ⇒ 3,846 token。线下:low/auto/standard 全族(≤659)、小尺寸 medium(1K=1,756、
 *  4K=3,336);线上:high 常用尺寸全部(1024²=7,024 起)、大方图 medium(2560²=4,927 起)。
 *  调价只动这一个数,档位随官方公式自动跟着走。 */
const MIN_SYNTH_CT = 3_846;

export function isProfitable(perImageCt: number): boolean {
    return perImageCt >= MIN_SYNTH_CT;
}

/** 长图阈值:长/短边比 > 1.5 视为"狭长"(16:9=1.778 命中;3:2=1.5 及方图不命中)。
 *  依据:azure 按面积计费、官方按 patch 网格(长边罚 patch),两者在方图/3:2 逐点吻合,
 *  从比 3:2 更狭长起 azure 明显偏高(16:9 高 48~86%)。狭长图恰是"客户对不上官方账单"的重灾区。 */
const ELONGATED_RATIO = 1.5;

/** 狭长形(长/短 > 1.5)→ 该走适配器拿【官方合成账单】,不论盈利档。
 *  方图/3:2 与 azure 本就吻合,无账单收益 → 仍按盈利档守门(isProfitable)。 */
export function isElongated(w: number, h: number): boolean {
    return Math.max(w, h) / Math.min(w, h) > ELONGATED_RATIO;
}

// ============ usage 合成 ============

/** prompt 文本 token —— images API 官方口径:o200k 真计数 + 固定模板开销 6(官方 key 实测 6/6 组全中),
 *  见 `@/lib/tokens/count-text-tokens`。原为「CJK×1.5 + 其余/4」粗估(偏高 ~20%,#471 换真 tokenizer);
 *  #471 上线后客户反馈"文字比官方少一点" = 少了这个 +6 常数(2026-09-16)。 */
export function estimateTextTokens(s: string): number {
    return countImagePromptTokens(s);
}

/** 返图是否带真 alpha 通道:PNG colortype 6(RGBA)/ 4(灰+alpha)→ true;PNG 其他 colortype
 *  与 JPEG(无 alpha 概念)→ false;识别不出的格式(webp 等)→ null(存疑放行,不误杀)。
 *  用于 background=transparent 的出图校验 —— ominiapi 等号池型上游【同账号 50/50 随机】:
 *  一部分子账号真出 RGBA,另一部分 200 返回画进像素的假棋盘格(2026-08-26 实测 3 连发 2 真 1 假)。 */
function imageHasAlpha(buf: Buffer): boolean | null {
    if (buf.length >= 26 && buf[0] === 0x89 && buf[1] === 0x50 && buf.toString('latin1', 12, 16) === 'IHDR') {
        const ctype = buf[25];
        return ctype === 6 || ctype === 4;
    }
    if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) return false; // JPEG 恒无 alpha
    return null;
}

// ============ 响应合规(echo 官方枚举 + jpeg 转码)下沉到适配器层(2026-09-06)============
// 客户官方兼容测试要求响应回显 quality/background/output_format 官方枚举、output_format=jpeg 真出
// jpeg 字节。此前只在 portal /v1 reshape 层做,直连 :3000 绕过 portal 的客户(如 c-70fd7c5f)拿不到。
// 适配器是【所有 image2 渠道公共必经点】+ new-api 透传适配器顶层字段(created/usage 实测原样传出)
// → 在这里补 echo/transcode = portal 与直连客户都覆盖。portal reshape 同逻辑保留作双重(值相同,幂等)。

/** 按返回图首字节魔数判 output_format(PNG/JPEG/WebP);读不出 → ''(退回请求侧)。 */
function sniffOutputFormat(buf: Buffer): string {
    if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
    if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP')
        return 'webp';
    return '';
}

/** dep-free 尺寸解析(PNG IHDR / JPEG SOF / WebP VP8·VP8L·VP8X),读不出 → null(输入 token 按 1MP 兜底)。 */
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
    return null;
}

/** 单张输入图 token(edits 输入侧)—— 官方口径,见 `@/lib/tokens/image-input-tokens`(官方 key 15 尺寸逐点拟合)。
 *  历史:2026-08-04 起「85 + MP×1500 封顶 2」粗估(>1MP 一律 3085,客户对账差 3 倍);#471 改 32px patch
 *  (只在长边 ≥1024 时与官方相等);2026-09-16 官方 key 实测补齐小图三段缩放 + 3:1 补边规则。 */
export function officialInputImageTokens(dims: { w: number; h: number } | null): number {
    return officialImageInputTokens(dims);
}

export interface SynthUsageInput {
    mode: ImageMode;
    /** 请求的输出尺寸(已通过 parseSize 解析;守门保证到这里必有值)。 */
    w: number;
    h: number;
    quality: Quality;
    prompt: string;
    /** edits 输入图的尺寸(读不出的项传 null,按 1MP 兜底)。 */
    inputImageDims: Array<{ w: number; h: number } | null>;
    /** 实际出图张数(按上游真实返回计;input ×n、output 先乘 n 再 ceil,见 synthUsage)。 */
    imageCount: number;
}

/** 按请求参数合成 usage(彻底丢弃上游 token)。
 *
 *  【只发 OpenAI images 官方那套字段】—— `input_tokens` / `output_tokens` / `total_tokens` / `*_details`。
 *  曾经额外附送 chat 形别名 `prompt_tokens` / `completion_tokens`(照搬 /v1 route 的
 *  `buildEstimatedUsage` 先例),结果中继型客户把 images 家族【加】进 chat 家族做归一化 → 两套同值
 *  相加 → 客户账面 token 翻倍(2026-08-04 实测:input 709/output 14000 被报成 prompt 1418/
 *  completion 28000,而 total 仍是单份 14709 —— 正是"加了两遍"的签名)。我方计费不受影响
 *  (new-api 从 input/output 取值),但客户侧统计虚高。
 *
 *  别名也没有存在的必要:azure 渠道(ch83/ch153)上游自带 usage → `buildEstimatedUsage` 不触发 →
 *  它们本来就只返回官方字段。适配器多送一套反而让【同一个模型不同渠道 usage 形状不一致】。
 *  `buildEstimatedUsage` 那处保持不动 —— 它只在上游完全不回 usage 时兜底,是另一个场景(PR #134)。 */
export function synthUsage(inp: SynthUsageInput): Record<string, unknown> {
    const count = Math.max(1, inp.imageCount);
    // 官方 n 张语义(2026-09-17 官方 key 实测):output = ceil(n × 单张分子 / 4e6)(不是单张 ceil × n);
    // input(文本 + 输入图)每张都算一遍 = ×n(generations n=2:text 8→16;edits n=2:image 1024→2048)。
    // 这里的 n 用【实际交付张数】:扇出部分失败只按拿到的张数收,与官方"n 次生成"语义一致。
    const ct = Math.ceil((count * officialOutputTokensNumerator(inp.w, inp.h, inp.quality)) / 4_000_000);
    const textTokens = estimateTextTokens(inp.prompt) * count;
    let imgTokens = 0;
    if (inp.mode === 'edits') for (const d of inp.inputImageDims) imgTokens += officialInputImageTokens(d);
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

// ============ 错误与守门响应 ============

/** 5xx = 让 new-api 重试/failover 到其它 gpt-image-2 渠道(4xx 会被当终态甩给客户)。
 *
 *  【响应体恒定中性,分类码与原因串只进服务端日志】—— new-api 在自己的错误里会把上游 body 原文
 *  嵌进去(建渠道时测试按钮把整页 404 HTML 塞进 message 即实证),所以 gpt-image-2 全部渠道同时
 *  挂时,这里写进 body 的任何内容都可能被客户读到:`size_not_served` 这类分类码会泄漏"按尺寸分档
 *  路由"的内部结构,原因串还可能带出上游错误原文里 sanitizeAdapterError 正则没覆盖到的字眼。
 *
 *  2026-11-26:message 不再是恒定一句,而是按 `kind` 从 FAILOVER_MESSAGES 的【固定枚举】里取 ——
 *  此前所有原因都是同一句,对客统一成 503「engine overloaded」,客户把上游断供 / 模型回文字全读成
 *  "资源饱和"。枚举文案同样不含上游原文与分档结构,上面的约束不变。 */
function failover(code: string, reason: string, kind: FailKind): NextResponse {
    console.warn('[image-adapter] failover', { code, kind, reason });
    return NextResponse.json(
        {
            error: {
                // 原因细分只体现在 message 上(固定枚举,见 failover-kind.ts);status 恒 503、code 恒
                // upstream_unavailable —— 前者是 new-api 的重试语义,后者是客户日志页折叠内部重试行的依据。
                message: FAILOVER_MESSAGES[kind],
                type: 'server_error',
                code: 'upstream_unavailable',
            },
        },
        { status: 503 },
    );
}

/** 客户可见错误体脱敏:抹上游品牌名(provider brand + 常见来源词)。 */
export function sanitizeAdapterError(text: string, brand: RegExp): string {
    return text.replace(brand, 'the provider').replace(/\badobe\b/gi, 'the provider');
}

// ── 上游 4xx 分类:终态 vs failover ──
// 之前把上游一切 4xx/5xx 都 failover(当"网关错不终态化"),但【内容安全 / 请求本身的问题】换任何
// 渠道都会被同样拒 → 白重试全部渠道 + 客户最终拿到中性 503(而非明确原因)。改为:
//  - 内容安全(image_unsafe / content rejected)→ 终态 content_policy_violation(代理 IMAGE_SAFETY_RE
//    命中会进一步改写成统一友好文案);
//  - 请求本身错(prompt 缺失 / 输入图坏 / 参数非法)→ 终态 invalid_request(身份中性,不透上游原文);
//  - 渠道特定(无可用渠道 / model_not_found)+ 5xx / 连接失败 → 仍 failover 换渠道。
// 2026-09-30:yuanshudian(Firefly)451 文案是 `filtered by the safety policy` / `blocked by the content safety
// policy`(code image_safety / content_safety),zdchat 一部分是 type content_filter —— 旧正则全漏,451 落到
// 「其余 4xx 保守 failover」→ 单渠道分组下客户拿 503「engine overloaded」并无限重试(24h 内 8k+/15min)。
// 补全措辞,并把 HTTP 451 本身视为内容安全终态(这些上游只用 451 表示安全过滤)。
// 2026-10-20:monkeycoding(ChatGPT 网页池)审核拒是 HTTP 400 + `Content policy violation: the prompt or
// generated image was rejected by the moderation system` —— 旧正则全漏 → 当瞬时错 failover → 客户拿 503
// 「temporarily unable」并重试放大(部署后 10 分钟内占 503 真因 83%;近 1h 6,476 次 failover 仅 9.8% 挽回)。
const UPSTREAM_SAFETY_RE =
    /image_unsafe|image_safety|content_safety|content_filter|content rejected|appear to be unsafe|safety policy|content safety|content policy violation|moderation system|violate our guardrails/i;
// 蒙版类(尺寸不一致 / 缺 alpha)是确定性入参错,换渠道也拒 → 终态 400,不再 failover 成 503「overloaded」
const UPSTREAM_BADREQ_RE =
    /prompt is required|invalid image|bad_request|validation_error|undefined mention|mask must have the same dimensions|invalid mask/i;
const UPSTREAM_CHANNEL_RE = /no available channel|model_not_found/i;

type TerminalReject =
    | { terminal: 'safety' | 'bad_request' }
    /** 输入图 / 蒙版本身坏或格式不支持(确定性,换渠道也拒);detail = 可展示的具体原因(已脱敏)。 */
    | { terminal: 'bad_image'; detail: string };
/** 一次上游调用的结果:图片 b64 数组 / 终态拒绝(不 failover)/ 非终态失败(failover,带原因)。 */
type UpstreamResult = string[] | TerminalReject | UpstreamFail;
function isTerminalReject(x: UpstreamResult): x is TerminalReject {
    return !Array.isArray(x) && 'terminal' in x;
}

/** 上游错误 → 终态(不 failover)还是 failover + 原因。5xx / 渠道特定 / 不确定的 4xx → failover。 */
function classifyUpstreamError(status: number, text: string, brand: RegExp): TerminalReject | UpstreamFail {
    // 输入图本身坏 / 格式不支持:同样字节换渠道也拒 → 终态 400。号池上游对此会回 502,所以放在 5xx 判定之前。
    if (UPSTREAM_BAD_IMAGE_RE.test(text)) {
        return { terminal: 'bad_image', detail: extractBadImageDetail(text, (s) => sanitizeAdapterError(s, brand)) };
    }
    const fail = upstreamFail(classifyFailKind(status, text));
    if (status >= 500) return fail; // 5xx → failover
    if (UPSTREAM_CHANNEL_RE.test(text)) return fail; // 渠道特定(换渠道有意义)→ failover
    if (status === 451 || UPSTREAM_SAFETY_RE.test(text)) return { terminal: 'safety' }; // 451 = 内容安全
    if (UPSTREAM_BADREQ_RE.test(text)) return { terminal: 'bad_request' };
    return fail; // 其余 4xx 保守 failover(不确定是否终态)
}

/** 终态错误响应(4xx,new-api 不 failover):内容安全 / 请求本身错。body 身份中性。 */
function terminalReject(reject: TerminalReject): NextResponse {
    const kind = reject.terminal;
    console.warn('[image-adapter] terminal reject (no failover)', reject);
    if (reject.terminal === 'bad_image') {
        return NextResponse.json(
            {
                error: {
                    message: badImageMessage(reject.detail),
                    type: 'invalid_request_error',
                    param: badImageParam(reject.detail),
                    code: 'invalid_image',
                },
            },
            { status: 400 },
        );
    }
    if (kind === 'safety') {
        // 直接发【官方 gpt-image 现行审核形】moderation_blocked / user_error(2026-09-06 从旧
        // content_policy_violation 对齐)—— 直连 :3000 绕过 portal 的客户也拿官方形。官方 message
        // 含 "rejected as a result of our safety system" 仍命中 portal 的 IMAGE_SAFETY_RE → portal
        // 再归一幂等(输出同一 moderation_blocked),portal 客户不受影响。
        return NextResponse.json(
            {
                error: {
                    message:
                        'Your request was rejected as a result of our safety system. Your request may contain content that is not allowed by our safety system.',
                    type: 'user_error',
                    code: 'moderation_blocked',
                },
            },
            { status: 400 },
        );
    }
    return NextResponse.json(
        {
            error: {
                message: 'invalid request: the prompt, image, or parameters were rejected — please check your request',
                type: 'invalid_request_error',
                code: 'invalid_request',
            },
        },
        { status: 400 },
    );
}

// ============ 入参解析 ============

interface ParsedRequest {
    prompt: string;
    size: string;
    quality: string;
    n: number;
    /** edits 的输入图(原始文件,透传给上游 + 量尺寸)。 */
    images: Array<{ buf: Buffer; type: string; name: string }>;
    /** 透传给上游的其余标量字段(model 强制 gpt-image-2,见 buildUpstreamBody)。 */
    extras: Record<string, string>;
    /** edits 的蒙版(官方 `mask`,与 image 同尺寸的 RGBA png):原样透传上游,不计费、不参与尺寸判定。
     *  2026-09-17 官方对齐审计发现此前被丢弃 → 客户局部重绘变成整图重画。 */
    mask: { buf: Buffer; type: string; name: string } | null;
    /** size=auto 时发给上游的 16 对齐尺寸(handleAdapterImage 解析后填入);未设 = 原样发 parsed.size。 */
    upstreamSize?: string;
}

const FORWARD_EXTRAS = new Set(['output_format', 'output_compression', 'background', 'user']);
/** 透传给 JSON body 时必须是【整数】的字段(客户常传数字,extras 存成字符串,JSON 路径要转回 number;
 *  否则上游报 "invalid output_compression field type",纯字符串会被拒)。multipart 无类型不受影响。 */
const INT_EXTRAS = new Set(['output_compression']);

async function parseIncoming(req: NextRequest, mode: ImageMode): Promise<ParsedRequest | null> {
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
        const mask =
            maskFile instanceof File && maskFile.size > 0
                ? {
                      buf: Buffer.from(await maskFile.arrayBuffer()),
                      type: maskFile.type || 'image/png',
                      name: maskFile.name || 'mask.png',
                  }
                : null;
        return {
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
    void mode;
    return {
        prompt: typeof body.prompt === 'string' ? body.prompt : '',
        size: typeof body.size === 'string' ? body.size : '',
        quality: typeof body.quality === 'string' ? body.quality : '',
        n: Math.max(1, Number(body.n) || 1),
        images: [],
        extras,
        mask: null,
    };
}

/** fromurl 直链透传时 callUpstreamOnce 返回的是外链而非 b64(图片 b64 不会以 http 开头)。 */
function isHttpUrl(s: string): boolean {
    return /^https?:\/\//i.test(s);
}

/** 拉上游图 URL 转 b64(60s 超时 + 50MB 上限;4K PNG 实测 8-14MB)。失败返 null。 */
async function fetchImageAsB64(url: string, headers?: Record<string, string>): Promise<string | null> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60_000);
    try {
        const r = await fetch(url, headers ? { signal: ctrl.signal, headers } : { signal: ctrl.signal });
        if (!r.ok) return null;
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length === 0 || buf.length > 50 * 1024 * 1024) return null;
        return buf.toString('base64');
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 单次上游调用 → 返回该次拿到的图片 b64 数组;终态错返 TerminalReject;其余失败返 UpstreamFail
 * (原因已记日志,调用方决定是否 failover,并按原因选 failover 文案)。
 *
 * 【为什么每次只要 1 张】ominiapi 实测**完全忽略 `n`**(传 n=2 仍只回 1 张,2026-08-04 直连验证),
 * 而 azure 渠道是支持 n 的 —— 适配器 prio 25 截走 4K/2K-high 后,客户的多图请求只能拿到 1 张
 * (今天 71 条请求 / 4 个客户中招)。所以 n>1 由适配器【并发扇出 n 次单图请求】自己实现。
 * 同 prompt 重复调用返回的图确实不同(实测两次字节与 hash 均不同),扇出有意义。
 * 计费天然正确:synthUsage 按【实际拿到的张数】算,部分失败就按少的张数收。
 */
async function callUpstreamOnce(
    provider: ImageProvider,
    providerName: string,
    mode: ImageMode,
    parsed: ParsedRequest,
    auth: string,
    wantUrl = false,
): Promise<UpstreamResult> {
    // 异步任务形上游(providers.ts transport)→ 独立分支;其余 provider 走下面的同步直转,路径不变。
    if (provider.transport?.kind === 'async-task')
        return callUpstreamAsyncTask(provider, provider.transport, providerName, mode, parsed, auth);
    const url = `${provider.baseUrl}/v1/images/${mode}`;
    // body 每次重建(FormData 一次性语义),且【不传 n】—— 每次调用只取 1 张
    let upstreamBody: BodyInit;
    const headers: Record<string, string> = { authorization: auth };
    if (mode === 'edits') {
        const f = new FormData();
        f.append('model', provider.upstreamModel ?? 'gpt-image-2');
        f.append('prompt', parsed.prompt);
        const sendSize = parsed.upstreamSize ?? parsed.size.trim(); // auto 原样透传;缺省不发(官方缺省即 auto)
        if (sendSize) f.append('size', sendSize);
        // 不带时 ominiapi 返自家 OSS url(上游身份泄漏),显式要 b64;upstreamUrlResponse 的上游反之要 url 自己拉(下方转 b64)
        if (wantUrl) f.append('fromurl', 'true');
        else if (!provider.upstreamUrlResponse) f.append('response_format', 'b64_json');
        if (parsed.quality) f.append('quality', upstreamQualityFor(provider, parsed.quality));
        for (const [k, v] of Object.entries(parsed.extras)) f.append(k, v);
        for (const img of parsed.images)
            f.append('image', new Blob([new Uint8Array(img.buf)], { type: img.type }), img.name);
        if (parsed.mask)
            f.append('mask', new Blob([new Uint8Array(parsed.mask.buf)], { type: parsed.mask.type }), parsed.mask.name);
        upstreamBody = f; // fetch 自动生成 multipart boundary(不能手写 content-type,gotcha #21)
    } else {
        const j: Record<string, unknown> = {
            model: provider.upstreamModel ?? 'gpt-image-2',
            prompt: parsed.prompt,
        };
        if (wantUrl) j.fromurl = true;
        else if (!provider.upstreamUrlResponse) j.response_format = 'b64_json'; // 同上:2026-08-04 smoke 实测缺省返 url
        const sendSize = parsed.upstreamSize ?? parsed.size.trim(); // auto 原样透传;缺省不发(官方缺省即 auto)
        if (sendSize) j.size = sendSize;
        if (parsed.quality) j.quality = upstreamQualityFor(provider, parsed.quality);
        // extras 存成字符串;JSON body 里整型字段(output_compression)要转回 number,否则上游拒
        for (const [k, v] of Object.entries(parsed.extras)) {
            j[k] = INT_EXTRAS.has(k) && /^\d+$/.test(v) ? Number(v) : v;
        }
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
        console.warn('[image-adapter] upstream fetch failed', {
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
        console.warn('[image-adapter] upstream error', {
            provider: providerName,
            mode,
            status: upstream.status,
            ms: Date.now() - started,
            body: sanitizeAdapterError(errText.slice(0, 500), provider.brand),
        });
        // 内容安全 / 请求本身错 → 终态化(换渠道也拒);渠道特定 / 5xx → UpstreamFail 让调用方 failover。
        return classifyUpstreamError(upstream.status, errText, provider.brand);
    }

    const data = (await upstream.json().catch(() => null)) as {
        data?: Array<{ b64_json?: string; url?: string }>;
    } | null;
    const rawItems = Array.isArray(data?.data) ? data.data.filter((it) => it && (it.b64_json || it.url)) : [];
    if (rawItems.length === 0) {
        console.warn('[image-adapter] upstream returned no image', {
            provider: providerName,
            mode,
            ms: Date.now() - started,
        });
        return upstreamFail('error');
    }

    // 上游 URL 一律不外泄(response_format 被无视时仍可能返 url —— 它指向上游自家 OSS,
    // 直接透传 = azure 伪装穿帮 + cache 链接会过期)→ 这里拉下来转 b64;拉不动 → 本次算失败。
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
        const b64 = await fetchImageAsB64(it.url as string, provider.imageFetchHeaders);
        if (!b64) {
            console.warn('[image-adapter] url→b64 fetch failed', { provider: providerName, mode });
            return upstreamFail('error');
        }
        out.push(b64);
    }
    return out;
}

// ============ 异步任务形上游(submit + poll)============
// 2026-10-15 为 suduma 引入(镜像 @/lib/image-adapter25 的同名分支):上游 POST 只回任务 id,要轮询取图。差异全收在
// 这个函数里:JSON 提交(参考图 / 蒙版转 data URL 塞 `image` / `mask`,quality 经 upstreamQualityFor 映射),拿到图 url 后
// 交回与同步分支相同的 url→b64 拉回;后续 n 扇出 / 补齐、官方 usage 合成、C2PA 剥离、透明校验、failover 分类全部复用。
const ASYNC_SUBMIT_TIMEOUT_MS = 60_000;
const ASYNC_POLL_TIMEOUT_MS = 30_000;
const ASYNC_POLL_MAX_CONSECUTIVE_FAILURES = 3;
const ASYNC_TASK_DONE = new Set(['succeeded', 'success', 'completed', 'done']);
const ASYNC_TASK_FAILED = new Set(['failed', 'error', 'cancelled', 'canceled', 'timeout']);

function toDataUrl(img: { buf: Buffer; type: string }): string {
    return `data:${img.type || 'image/png'};base64,${img.buf.toString('base64')}`;
}

async function callUpstreamAsyncTask(
    provider: ImageProvider,
    transport: AsyncTaskTransport,
    providerName: string,
    mode: ImageMode,
    parsed: ParsedRequest,
    auth: string,
): Promise<UpstreamResult> {
    const started = Date.now();
    const headers: Record<string, string> = { authorization: auth, 'content-type': 'application/json' };
    const body: Record<string, unknown> = { model: provider.upstreamModel ?? 'gpt-image-2', prompt: parsed.prompt };
    const sendSize = parsed.upstreamSize ?? parsed.size.trim();
    if (sendSize) body.size = sendSize;
    // 异步形上游 quality 必填且只认价表档位(缺省 → 400 没有匹配的价格)→ 恒发归一 + 映射后的档位(缺省归 low → 可再映射)
    body.quality = upstreamQualityFor(provider, parsed.quality);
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
        console.warn('[image-adapter] async-task submit fetch failed', {
            provider: providerName,
            mode,
            ms: Date.now() - started,
            err: e instanceof Error ? e.message : String(e),
        });
        return upstreamFail(failKindOfFetchError(e));
    }
    if (!submit.ok) {
        const errText = await submit.text().catch(() => '');
        console.warn('[image-adapter] upstream error', {
            provider: providerName,
            mode,
            phase: 'submit',
            status: submit.status,
            ms: Date.now() - started,
            body: sanitizeAdapterError(errText.slice(0, 500), provider.brand),
        });
        return classifyUpstreamError(submit.status, errText, provider.brand);
    }
    const submitJson = (await submit.json().catch(() => null)) as Record<string, unknown> | null;
    const taskId = submitJson?.[transport.idField];
    if (typeof taskId !== 'string' || !taskId) {
        console.warn('[image-adapter] async-task submit returned no task id', { provider: providerName, mode });
        return upstreamFail('error');
    }

    const pollUrl = `${provider.baseUrl}${transport.pollPath.replace('{id}', encodeURIComponent(taskId))}`;
    let consecutiveFailures = 0;
    let task: Record<string, unknown> | null = null;
    while (Date.now() - started < transport.maxWaitMs) {
        await new Promise<void>((r) => setTimeout(r, transport.pollIntervalMs));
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
                console.warn('[image-adapter] async-task poll error', {
                    provider: providerName,
                    mode,
                    status: poll.status,
                    ms: Date.now() - started,
                    body: sanitizeAdapterError(errText.slice(0, 300), provider.brand),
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
        console.warn('[image-adapter] async-task timed out / unreachable', {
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
        console.warn('[image-adapter] upstream error', {
            provider: providerName,
            mode,
            phase: 'task',
            status,
            ms: Date.now() - started,
            body: sanitizeAdapterError(errText.slice(0, 500), provider.brand),
        });
        // 任务级失败没有 HTTP 状态:只认内容安全措辞为终态,其余(provider task failed / request invalid)保守 failover
        const cls = classifyUpstreamError(400, errText, provider.brand);
        return isTerminalReject(cls) && cls.terminal !== 'safety' ? upstreamFail(classifyFailKind(400, errText)) : cls;
    }
    const rawItems = Array.isArray(task.data)
        ? (task.data as Array<{ b64_json?: string; url?: string }>).filter((it) => it && (it.b64_json || it.url))
        : [];
    if (rawItems.length === 0) {
        console.warn('[image-adapter] async-task succeeded without image', { provider: providerName, mode });
        return upstreamFail('error');
    }
    const out: string[] = [];
    for (const it of rawItems) {
        if (it.b64_json) {
            out.push(it.b64_json);
            continue;
        }
        const b64 = await fetchImageAsB64(it.url as string, transport.imageFetchHeaders);
        if (!b64) {
            console.warn('[image-adapter] url→b64 fetch failed', { provider: providerName, mode });
            return upstreamFail('error');
        }
        out.push(b64);
    }
    console.log('[image-adapter] async-task ok', {
        provider: providerName,
        mode,
        ms: Date.now() - started,
        n: out.length,
    });
    return out;
}

// ============ 主流程 ============

export async function handleAdapterImage(
    req: NextRequest,
    mode: ImageMode,
    providerName: string,
): Promise<NextResponse> {
    const provider = IMAGE_PROVIDERS[providerName];
    if (!provider)
        return failover('unknown_provider', `image-adapter provider '${providerName}' not registered`, 'error');
    const auth = req.headers.get('authorization');
    if (!auth)
        return NextResponse.json(
            { error: { message: 'missing Authorization', type: 'invalid_request_error' } },
            { status: 401 },
        );

    const parsed = await parseIncoming(req, mode);
    if (!parsed) return failover('bad_request_body', 'unparseable request body', 'error');
    // 伪流式 partial 帧数(/v1 代理经 user 尾标记传来,见 @/lib/image/partial-billing):取出并还原 user,usage 合成后加收。
    const partialFrames = takePartialFrames(parsed.extras);
    // fromurl 直链透传标记(同样经 user 尾标记传来,见 @/lib/image/fromurl):所有 provider 都要剥,只有 fromUrl 的兑现。
    const fromUrlRequested = takeFromUrl(parsed.extras);

    // ---- 透明背景路由(调上游之前,不花钱)----
    // `background:"transparent"` 只能交给验证过真出 alpha 的上游:不支持的上游会 200 返回
    // 【画进像素的假棋盘格】(rgb24 无 alpha)—— 客户拿废图还被计费,比失败更糟。未验证的
    // provider(providers.ts noTransparentBackground)对这类请求 503 让 new-api 换渠道。
    // 参数本身在 FORWARD_EXTRAS 里,支持透明的上游正常透传。
    const wantsTransparent = (parsed.extras.background || '').trim().toLowerCase() === 'transparent';
    if (provider.noTransparentBackground && wantsTransparent) {
        console.log('[image-adapter] transparent not served', { provider: providerName, mode });
        return failover('transparent_not_served', 'provider not verified for background=transparent', 'unsupported');
    }

    // ---- 上游不按蒙版改图(codexvipc:带 mask 也 200 但整图重绘)→ 让路给同组能做局部重绘的渠道,不打上游 ----
    if (provider.noMask && parsed.mask) {
        console.warn('[image-adapter] mask not served by provider', { provider: providerName });
        return failover('mask_not_served', `mask edits not served by provider '${providerName}'`, 'unsupported');
    }

    // ---- 输入图总体积超过该上游能及时处理的量(codexvipc:51MB 600s+ 无响应)→ 让路给同组兜底渠道,不打上游 ----
    if (provider.maxInputBytes) {
        const inputBytes = parsed.images.reduce((s, i) => s + i.buf.length, 0);
        if (inputBytes > provider.maxInputBytes) {
            console.warn('[image-adapter] input too large for provider', { provider: providerName, inputBytes });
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
            console.warn('[image-adapter] size above provider native pixels', {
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

    // ---- 尺寸白名单(调上游之前,不花钱)----
    // 只支持固定尺寸表的上游(providers.ts sizes):表外显式尺寸 / auto / 缺省一律让路,否则上游会静默改尺寸交付
    // (pixellelabs 实测 1536×1024 → 2304×1536),客户拿到的像素与请求对不上。
    if (provider.sizes) {
        const requested = parsed.size.trim().toLowerCase();
        if (!requested || isAutoSize(parsed.size) || !provider.sizes.includes(requested)) {
            console.log('[image-adapter] size not served', {
                provider: providerName,
                mode,
                size: parsed.size || 'auto',
            });
            return failover(
                'size_not_served',
                `size ${parsed.size || 'auto'} not in provider size list`,
                'unsupported',
            );
        }
    }

    // ---- 守门(调上游之前,不花钱)----
    // 放行规则:
    //  - provider.openAllTiers(pandatk / frimodel / ominiapifull / oaidistfull 等官方账单上游;we-token 两线
    //    2026-09-13 起改 onlyQualities=[low,medium])→ 放行所有请求,含 size=auto/不可解析
    //    (OpenAI 默认 size 就是 auto;这类无法预先算 token,透传上游后按【返回图实际尺寸】合成官方账单);
    //  - provider.gateMinCt(oaidist 等新守门上游)→ 要求 size 可解析,纯盈利档:合成 ct ≥ 该线放行,
    //    【无】狭长放行条款(兜底线全是 openAllTiers 官方账单,狭长图落下去照样对得上账);
    //  - 否则(存量 gated provider)要求 size 可解析,且:狭长形(长/短 > 1.5)不论盈利档放行,
    //    其余走盈利档守门(行为不变)。
    // ---- size=auto / 缺省 ----
    // 官方机制(2026-09-30 OpenAI 官 key 实测):auto = 模型读 prompt 自选画幅(「竖屏」→ gpt-image-2 941×1672),
    // 不是固定尺寸。所以:
    //  - openAllTiers / onlyQualities 上游(不按尺寸守门)→ auto【原样透传】,模型自选画幅,计费/回显按返回图
    //    实际像素。#477 曾为了"与官方 1122×1402 对得上"把 auto 折成固定 4:5 发上游,结果客户 prompt 写的方向
    //    全被无视(2026-09-30 客户反馈),现撤回。
    //  - 按尺寸守门的上游(gateMinCt / 存量 gated)必须先算 ct 才能决定放不放行,auto 算不出 → 仍按官方 1.5MP
    //    缺省画幅折成 16 对齐尺寸发上游(#477 逻辑保留),计费/回显同样按交付图实际像素(#500)。
    const passAutoThrough = provider.openAllTiers === true || provider.onlyQualities !== undefined;
    let officialDims: { w: number; h: number } | null = null;
    let autoDims: { w: number; h: number } | null = null; // auto 且需守门时发给上游的 16 对齐尺寸
    const autoSize = isAutoSize(parsed.size);
    if (autoSize && !passAutoThrough) {
        let aspect = OFFICIAL_AUTO_DEFAULT_ASPECT;
        let source = 'default-4:5';
        if (mode === 'edits') {
            const pr = promptAspectRatio(parsed.prompt); // portal 扩展:prompt 写明画幅优先(官方不看 prompt)
            const inputDims = parsed.images.length ? imageDimensions(parsed.images[0].buf) : null;
            if (pr) {
                aspect = aspectFromRatio(pr);
                source = `prompt:${pr}`;
            } else if (inputDims) {
                aspect = inputDims.w / inputDims.h;
                source = `input:${inputDims.w}x${inputDims.h}`;
            } else {
                aspect = 1;
                source = 'input-unreadable→1:1';
            }
        }
        officialDims = officialAutoDims(aspect);
        autoDims = alignTo16(officialDims);
        parsed.upstreamSize = `${autoDims.w}x${autoDims.h}`;
        console.log('[image-adapter] auto size', {
            provider: providerName,
            mode,
            source,
            official: `${officialDims.w}x${officialDims.h}`,
            upstream: parsed.upstreamSize,
        });
    }
    const dims = autoDims ?? (autoSize ? null : parseSize(parsed.size));
    // autoBillQuality:客户没指定档位(auto / 不传)时的计费 + 回显档;显式档位不受影响,发给上游的 quality 仍是客户原值
    const rawQuality = parsed.quality.trim().toLowerCase();
    const quality =
        provider.autoBillQuality && (rawQuality === '' || rawQuality === 'auto')
            ? provider.autoBillQuality
            : normQuality(parsed.quality);
    const perImageCt = dims ? officialOutputTokens(dims.w, dims.h, quality) : 0;
    const elongated = dims ? isElongated(dims.w, dims.h) : false;
    //  - provider.onlyQualities(frimodelmedium 等按档收的上游)→ 只看归一后 quality,不看尺寸
    //    (任意尺寸含 auto 都收,计费:显式 size 按请求尺寸 / auto 按返回图实际尺寸);其余档 503 让路。
    const gatePass = provider.onlyQualities
        ? (provider.onlyQualities as readonly string[]).includes(quality)
        : dims
          ? provider.gateMinCt !== undefined
              ? perImageCt >= provider.gateMinCt
              : elongated || isProfitable(perImageCt)
          : false;
    if (!provider.openAllTiers && !gatePass) {
        console.log('[image-adapter] gate reject', {
            provider: providerName,
            mode,
            size: parsed.size,
            quality,
            perImageCt,
        });
        return failover(
            'below_gate',
            `size ${parsed.size || 'unknown'} / quality ${quality} (ct ${perImageCt}) below sell-price gate`,
            'unsupported',
        );
    }

    // ---- 调真实上游(n>1 时并发扇出,见 callUpstreamOnce 头部注释)----
    const started = Date.now();
    const fanout = Math.min(parsed.n, MAX_FANOUT);
    if (parsed.n > MAX_FANOUT) {
        console.warn('[image-adapter] n clamped', { provider: providerName, requested: parsed.n, used: MAX_FANOUT });
    }
    // fromurl 直链透传:只在不需要图字节的请求上兑现(透明要校验 alpha、jpeg/webp 要转码 → 照旧走 b64)
    const wantUrl =
        fromUrlRequested &&
        provider.fromUrl === true &&
        fromUrlEligible(parsed.extras.output_format, parsed.extras.background);
    const fanoutRound = (count: number) =>
        Promise.all(
            Array.from({ length: count }, () => callUpstreamOnce(provider, providerName, mode, parsed, auth, wantUrl)),
        );
    const collect = (rs: UpstreamResult[]) =>
        rs.flatMap((r) =>
            (Array.isArray(r) ? r : []).map((b64_json) => ({ b64_json, generation_id: newGenerationId() })),
        );

    const results = await fanoutRound(fanout);
    let roundMs = Date.now() - started;
    // 任一扇出返回【终态】(内容安全 / 请求本身错)→ 立即终态化,不 failover(换渠道也拒,别浪费重试位)。
    const terminal = results.find(isTerminalReject);
    if (terminal) return terminalReject(terminal);
    let items = collect(results);
    if (items.length === 0) {
        // 全军覆没才 failover(部分成功 → 先补齐,见下)。这里【不】补打:换渠道比原地重试更可能成。
        return failover('upstream_error', `all ${fanout} upstream call(s) failed`, dominantFailKind(results));
    }

    // ---- n 补齐(2026-09-23)----
    // 部分扇出【非终态】失败(上游 503 / 余额不足 403 / 429 / 超时)时,以前直接把少的那几张咽下去,
    // 客户看到的就是"n 参数不生效"(当天 we-token 按档三条线阵发性只回 1/4 张,单客户 880 要 770 给)。
    // 这里补打缺的张数,三重封顶:
    //  - 轮数 ≤ MAX_TOPUP_ROUNDS;
    //  - 某轮零产出立即停(上游在整体故障,再打也是白打);
    //  - 只有【按上一轮实际耗时估计本轮结束仍在 TOPUP_BUDGET_MS 内】才开下一轮 —— 慢上游
    //    (单次 250s+)最多补一轮且绝不把请求推过 Caddy 的 600s。
    // 补齐轮里命中终态【不】把整个请求推翻成 400:已经有图了,交付已有的比全丢好。
    // 计费不受影响:synthUsage 恒按实际交付张数算,补不齐就按少的收。
    for (let round = 1; round <= MAX_TOPUP_ROUNDS && items.length < fanout; round++) {
        const elapsed = Date.now() - started;
        if (elapsed + roundMs > TOPUP_BUDGET_MS) {
            console.warn('[image-adapter] top-up skipped (time budget)', {
                provider: providerName,
                mode,
                requested: fanout,
                got: items.length,
                elapsedMs: elapsed,
            });
            break;
        }
        const missing = fanout - items.length;
        const t0 = Date.now();
        const more = await fanoutRound(missing);
        roundMs = Date.now() - t0;
        const gained = collect(more);
        items = items.concat(gained);
        console.warn('[image-adapter] top-up round', {
            provider: providerName,
            mode,
            round,
            missing,
            gained: gained.length,
            total: items.length,
            ms: roundMs,
        });
        if (gained.length === 0 || more.some(isTerminalReject)) break;
    }
    // 上游单次多给(每次调用按约定只要 1 张)→ 只交付客户请求的 n 张:超发会跟着超收。
    if (items.length > fanout) items = items.slice(0, fanout);

    if (items.length < fanout) {
        console.warn('[image-adapter] partial fanout', {
            provider: providerName,
            mode,
            requested: fanout,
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
            const b64 = await fetchImageAsB64(it.b64_json, provider.imageFetchHeaders);
            if (b64) converted.push({ ...it, b64_json: b64 });
        }
        if (converted.length === 0) return failover('upstream_error', 'url→b64 fetch failed', 'error');
        items = converted;
    }
    if (urlDelivery) {
        const urls = items.map((it) => it.b64_json);
        const reqDims = autoSize ? null : dims;
        let w: number;
        let h: number;
        if (reqDims && isOfficialSize(reqDims.w, reqDims.h)) {
            // 显式官方尺寸:按请求尺寸计费(与 b64 流程同口径),不用碰图字节
            w = reqDims.w;
            h = reqDims.h;
        } else {
            // auto / 约束外尺寸:计费要按交付图实际像素 → 只为量尺寸拉一次首图(外链照样原样交付)
            const probe = await fetchImageAsB64(urls[0], provider.imageFetchHeaders);
            const actual = probe ? imageDimensions(Buffer.from(probe, 'base64')) : null;
            const fb = actual ?? dims ?? alignTo16(officialAutoDims(OFFICIAL_AUTO_DEFAULT_ASPECT));
            w = fb.w;
            h = fb.h;
            if (!actual)
                console.warn('[image-adapter] fromurl output dimensions unreadable, billing by fallback size', {
                    provider: providerName,
                    mode,
                    fallback: `${w}x${h}`,
                });
        }
        const usage = synthUsage({
            mode,
            w,
            h,
            quality,
            prompt: parsed.prompt,
            inputImageDims: parsed.images.map((img) => imageDimensions(img.buf)),
            imageCount: urls.length,
        });
        addPartialUsage(usage, partialFrames);
        const ext = /\.(png|jpe?g|webp)(?:$|[?#])/i.exec(urls[0])?.[1]?.toLowerCase();
        console.log('[image-adapter] ok', {
            provider: providerName,
            mode,
            delivery: 'fromurl',
            size: `${parsed.size || 'auto'}→${w}x${h}`,
            quality,
            nRequested: parsed.n,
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
            size: `${w}x${h}`,
            quality,
            background: 'opaque',
            output_format: ext === 'jpg' ? 'jpeg' : (ext ?? 'png'),
        });
    }

    // ---- 计费尺寸 ----
    // 显式 size(官方约束内)→ 【按客户请求尺寸】计费 + 回显(2026-09-27 operator 拍板):客户拿官方计算器
    //   核对只认请求尺寸(1536×1024 high = 5488);此前按返回图实际尺寸合成,junze 线 ~1/3 请求静默缩到
    //   1264×848 → 记 4719,客户对不上账。上游缩图仍打 warn(运维信号),但账单跟请求走。
    //   约束外的显式 size(直打适配器绕过 proxy 校验,如 7000²)仍按实际:oaidist 实测不拒、200 静默降级出
    //   2048²,按请求值合成会 38 倍超收(2026-08 教训)。
    // auto → 一律按【返回图实际像素】计费 + 回显(2026-09-30:回显必须等于交付图像素);透传上游的 auto 由模型
    //   选尺寸,只能按实际;守门上游按我们发的对齐尺寸没出图只打 warn,降级守卫不放松。
    // 实际尺寸读不出(webp 等非 PNG/JPEG)→ 显式 size 退回请求值,守门上游的 auto 退回发给上游的对齐尺寸,
    //   透传的 auto 无从计费 → 让路。
    // ---- 透明出图校验:transparent 请求只把【真带 alpha 通道】的图交给客户 ----
    // 支持名单内的上游也可能是号池(ominiapi 同账号 50/50 随机),假棋盘格按上游失败处理:
    // 丢弃无 alpha 的张,全军覆没则 503 让 new-api 重试/换渠道把骰子摇到真透明。
    if (wantsTransparent) {
        const kept = items.filter((it) => imageHasAlpha(Buffer.from(it.b64_json, 'base64')) !== false);
        if (kept.length < items.length) {
            console.warn('[image-adapter] transparent verify dropped opaque image(s)', {
                provider: providerName,
                mode,
                dropped: items.length - kept.length,
                kept: kept.length,
            });
        }
        if (kept.length === 0) {
            // 上游这次没出真透明(号池随机)→ 可重试的生成失败,不是"参数不支持"
            return failover('transparent_not_delivered', 'upstream returned image(s) without alpha channel', 'error');
        }
        items = kept;
    }

    const out0 = items[0]?.b64_json;
    const actualDims = out0 ? imageDimensions(Buffer.from(out0, 'base64')) : null;
    let billW: number;
    let billH: number;
    const requestedDims = autoSize ? null : dims; // 显式 WxH 才有;auto 走 autoDims(守门上游)或 null(透传)
    if (requestedDims && isOfficialSize(requestedDims.w, requestedDims.h)) {
        // 显式 size:按客户请求尺寸计费 + 回显,上游缩/放图只记 warn
        billW = requestedDims.w;
        billH = requestedDims.h;
        if (actualDims && (actualDims.w !== requestedDims.w || actualDims.h !== requestedDims.h)) {
            console.warn('[image-adapter] upstream coerced size, billing by requested', {
                provider: providerName,
                mode,
                requested: `${requestedDims.w}x${requestedDims.h}`,
                actual: `${actualDims.w}x${actualDims.h}`,
            });
        }
    } else if (actualDims) {
        billW = actualDims.w;
        billH = actualDims.h;
        if (dims && (dims.w !== actualDims.w || dims.h !== actualDims.h)) {
            console.warn('[image-adapter] upstream coerced size, billing by actual', {
                provider: providerName,
                mode,
                requested: parsed.upstreamSize ?? parsed.size,
                actual: `${actualDims.w}x${actualDims.h}`,
            });
        }
    } else if (dims) {
        // 读不出返回图尺寸(webp 等):显式 size 按请求值;守门上游的 auto 按发给上游的对齐尺寸
        billW = dims.w;
        billH = dims.h;
    } else if (autoSize) {
        // 透传的 auto 且返回图尺寸读不出(非 PNG/JPEG/WebP):按官方 auto 缺省画幅(1122×1402 对齐 1120×1408)
        // 计费 + 回显,不让客户的图因为计不出费而失败;打 warn 便于追。
        const fb = alignTo16(officialAutoDims(OFFICIAL_AUTO_DEFAULT_ASPECT));
        billW = fb.w;
        billH = fb.h;
        console.warn('[image-adapter] auto output dimensions unreadable, billing by default auto size', {
            provider: providerName,
            mode,
            fallback: `${fb.w}x${fb.h}`,
        });
    } else {
        return failover('unbillable_auto', 'size unparsable and output image dimensions unreadable', 'error');
    }

    // ---- 合成 usage(丢弃上游假 token,按官方公式)----
    const usage = synthUsage({
        mode,
        w: billW,
        h: billH,
        quality,
        prompt: parsed.prompt,
        inputImageDims: parsed.images.map((img) => imageDimensions(img.buf)),
        imageCount: items.length,
    });
    addPartialUsage(usage, partialFrames);
    // ---- output_format=jpeg / webp:服务端转码成真字节(客户 #9;第 5 批加 webp;dims/usage 已按原图算完)----
    const wantFormat = transcodeTargetOf(parsed.extras.output_format);
    if (wantFormat) {
        const q = encodeQuality(parsed.extras.output_compression, 92);
        for (const it of items) it.b64_json = await transcodeB64(it.b64_json, wantFormat, q);
    }

    // ---- C2PA 剥离下沉到适配器层(2026-09-06)----
    // 候补 adobe(Firefly)出图内嵌 Adobe 私钥签名的 C2PA 会暴露真实上游。此前只在 portal /v1 reshape
    // 层剥,但 new-api :3000 公网可直连、客户绕过 portal 就拿到带 Adobe C2PA 的图(见 memory
    // ch83-adobe-c2pa-image-leak)。适配器是【所有 adobe 图片渠道的公共必经点】,在这里剥 = portal 与
    // 直连客户都覆盖,也不用追每家上游的身份变化(oaidist 曾 OpenAI 签名、2026-09-06 静默变 Adobe)。
    // 内容自定向:仅命中 adobe/firefly 标识的图才剥,OpenAI 原生/azure/gemini 出图字节原样(同一引用)。
    // 放在 dims/alpha 读取与 usage 合成【之后】、jpeg 转码之后(转码 Jimp 重编码已丢元数据,strip 再兜底 png 路径)。
    for (const it of items) {
        it.b64_json = stripAdobeImageMetadataB64(it.b64_json);
    }

    // ---- 响应回显官方枚举(客户 #13:quality/background/output_format;下沉覆盖直连客户)----
    // quality:normQuality 已归一 low/medium/high(auto/standard→low)。output_format:按最终字节 sniff
    // (交付真形态,消解"请求 jpeg 出 png 却回显 jpeg")。background:透明校验通过则 transparent,否则 opaque。
    // size:计费尺寸(显式 size = 请求尺寸;auto = 返回图实际像素)。上游没这些字段,new-api 透传适配器顶层字段 → 直连客户也收到。
    const outFmt = sniffOutputFormat(Buffer.from(items[0]?.b64_json ?? '', 'base64')) || (wantFormat ?? 'png');
    const outBackground = wantsTransparent ? 'transparent' : 'opaque';
    const respSize = `${billW}x${billH}`;
    console.log('[image-adapter] ok', {
        provider: providerName,
        mode,
        size: autoSize
            ? `auto→${billW}x${billH}(upstream ${parsed.upstreamSize ?? 'auto'})`
            : dims && dims.w === billW && dims.h === billH
              ? parsed.size
              : `${parsed.size || '?'}→${billW}x${billH}`,
        quality,
        nRequested: parsed.n,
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
