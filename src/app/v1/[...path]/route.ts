/**
 * Portal /v1/* catch-all proxy (W9 D1, PR-A — task #33 Phase 1)
 *
 * 拦截所有 ai.silkroadai.io/v1/* 请求(Caddy 切流量到 portal :3002 后生效):
 *
 * 1. POST /v1/chat/completions + Gemini image 模型
 *    → 翻译到 new-api native `/v1beta/models/<model>:generateContent`
 *      并注入 `generationConfig.imageConfig.imageSize`(1K/2K/4K)。
 *      OpenAI SDK 客户端因此能拿到真 2K/4K(chat/completions 兼容层只出 1K,
 *      见 docs/W8-D8-DEPLOY-2026-06-04.md + Channel 17 fix PR #71)。
 *      响应转回 OpenAI chat.completion 格式。
 *      Phase 2(W9 D2,本版):
 *      - 入参支持 OpenAI 多模态 content array:`image_url` 项接受 data URL
 *        (直接解 base64)和外部 http(s) URL(portal fetch 后转 base64),
 *        翻译成 Gemini `inlineData`。外部 URL 有 SSRF 基础守门(协议白名单 +
 *        localhost/私网 IP 字面量拒绝;DNS rebinding 级别的防护留 Phase 3)
 *        + 20MB 大小上限。fetch 失败 → 400(OpenAI invalid_request_error 形)。
 *      - 出图改传 R2(复用 PR-T1 的 `src/lib/r2/client.ts` uploadImage,
 *        key = `gen/{YYYY-MM-DD}/{uuid}.{ext}`,日期取北京时间,方便客户
 *        按日期目录整删过期图),content 返 markdown 公网 URL。
 *        R2 不可用时降级回 data URL 内联 + `X-Silkroadai-R2-Fallback: yes`
 *        (客户请求不应因我们的存储故障而失败)。
 *      ⚠️ `gen/` 前缀不在 image-cleanup cron 的管辖内(那个按 ImageGeneration
 *        DB 行删 `image-gen/`),会累积 — operator 可在 R2 配 lifecycle rule。
 *
 * 2. POST /v1/chat/completions + claude-* 且 max_tokens > 4096
 *    → 钳到 4096 + 响应头 `X-Silkroadai-Clamped`(上游号池对超大
 *      max_tokens 限制,超了直接 4xx,钳掉对客户更友好)。
 *
 * 3. POST /v1/images/{edits,generations}(DALL·E 兼容层,W9 D4)
 *    + Gemini 生图模型 → 翻译到 native generateContent(注入 imageSize +
 *      aspect_ratio),响应包成 DALL·E 形 `{ created, data:[{url|b64_json}] }`。
 *      multipart/form-data(对标 gpt-best「Nano-banana」)与 JSON 两种 body 都收。
 *      非 Gemini model(gpt-image-2 等)→ 透传 new-api,成功时补顶层 size + 估算 usage,
 *      上游报错原样透传(详见 handleImagesDalle / reshapeOpenAiImageResponse)。
 *
 * 4. 其余一切(/messages、/embeddings、其他模型的 /chat/completions…)
 *    → 原样透传 new-api,streaming SSE 不缓冲(forward upstream ReadableStream,外面
 *    包一层 stream-guard:静默期 keep-alive 注释 + 流中断错误尾帧,见 @/lib/sse/stream-guard)。
 *    例外:GET /models 透传之上逐条附加 `silkroadai` 元数据(机器可读目录,
 *    见 @/lib/models/machine-catalog;best-effort,失败原样透传)。
 *
 * 边界:
 * - 本文件不做鉴权 — Authorization 头原样透传,new-api 自己校验 sk-xxx。
 * - DB 访问仅限 Phase 3 的客户 OSS 查询(read-only,且任何 DB 故障都
 *   静默回退平台 R2,绝不阻断客户请求);其余路径不触 DB。
 * - 回滚 = Caddy reverse_proxy 切回 new-api :3000(见 handoff 1.3)。
 *
 * Phase 3(W9 D3):出图存储按优先级:
 *   1. 客户自定义 OSS(/settings/storage 配置,status='active')
 *   2. 失败 → 平台 R2 + `X-Silkroadai-Oss-Fallback: yes`
 *   3. R2 也失败 → data URL 内联 + `X-Silkroadai-R2-Fallback: yes`
 */
import { NextRequest, NextResponse } from 'next/server';
import { transcodeB64, transcodeTargetOf, type ImageFormat, type TranscodeTarget } from '@/lib/image/transcode';
import {
    getStreamPlaceholderB64,
    placeholderSpecFromRequest,
    warmStreamPlaceholders,
    type PlaceholderSpec,
} from '@/lib/image/stream-placeholder';
import { stripPartialTag, tagPartialFrames } from '@/lib/image/partial-billing';
import { fromUrlEligible, isFromUrlFlag, stripFromUrlTag, tagFromUrl } from '@/lib/image/fromurl';
import {
    collapseImageSse,
    createNativePartialSink,
    isNativeStreamKey,
    resolveKeyGroup,
    type NativePartialSink,
} from '@/lib/image/native-stream';
import { newGenerationId } from '@/lib/image/generation-id';
import { jsonMaskShapeError, maskDimensionError, maskFormatError, multipartMaskShapeError } from '@/lib/image/mask';
import { resolveOutputBackground } from '@/lib/image/opacity';
import { isSvgBytes } from '@/lib/image/transcode';
import {
    buildSvgAuthorBody,
    extractSvg,
    isNativeSvgUnsupported,
    normalizeSvgBackground,
    readSvgAuthorParams,
    svgEffortError,
    svgPaintsCanvas,
    svgRenders,
    svgSafetyError,
    toSvgUsage,
} from '@/lib/image/svg-author';
import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/db';
import { getCustomerBalance, type CustomerBalance } from '@/lib/billing/customer-balance';
import { REAL_USD_TO_CNY, quotaToCny } from '@/lib/newapi/quota-units';
import { listEnabledChannelGroups } from '@/lib/channel-group';
import { getTokenUsageWithCache } from '@/lib/newapi/token-usage';
import { uploadImage } from '@/lib/r2/client';
import { objectExistsInOss, ossPublicUrl, uploadToCustomerOss } from '@/lib/oss/client';
import { getOssConfig, resolveUserIdFromAuthHeader } from '@/lib/oss/store';
import { getFile } from '@/lib/batch/store';
import {
    type CaptureCtx,
    beginCapture,
    isMediaCaptureSkipped,
    captureJsonResponse,
    captureResponse,
    parseModelAndStream,
    recordRequestBody,
} from '@/lib/reqlog/capture';
import {
    isCacheableClaudeChat,
    buildAnthropicRequest,
    anthropicToOpenAiChat,
    translateAnthropicSseToOpenAi,
} from './claude-chat-cache';
import { withKeepalive } from './keepalive';
import { IMAGE_SAFETY_RE, IMAGE_SAFETY_BODY, normalizeImageError } from './error-normalize';
import { handleAnthropicMessages } from './messages-stream-hold';
import { handleUsageQuery } from './usage';
import { handleBatchApi } from './batches';
import {
    isSeedanceCnModel,
    isSeedanceCnTask,
    handleSeedanceVideoSubmit,
    handleSeedanceVideoPoll,
} from '@/lib/seedance/cn-proxy';
import { isKlingVideoModel, isKlingVideoTask, handleKlingVideoSubmit, handleKlingVideoPoll } from '@/lib/kling/proxy';
import { isSeedreamModel } from '@/lib/seedream/adapter';
import { isEnterpriseFlavor, handleEnterpriseV1 } from '@/lib/enterprise/proxy';
import { guardSseResponse, guardSseStream, type SseErrorShape } from '@/lib/sse/stream-guard';
import { forwardHeaders, passthroughResponse, STRIP_RESPONSE_HEADERS } from '@/lib/proxy/forward';
import {
    CHAT_SPEC,
    RESPONSES_SPEC,
    coerceAndValidate,
    guardRawBody,
    validateRequired,
    violationBody,
} from '@/lib/proxy/body-guard';
import { remapModelNotFound } from '@/lib/proxy/model-not-found';
import { stripAdobeImageMetadata, stripAdobeImageMetadataB64 } from '@/lib/proxy/image-metadata';
import { normalizeOpenAiResponse, normalizeChoices } from '@/lib/proxy/finish-reason';
import { loadCatalogMeta, resolveTierFromAuthHeader, enrichModelList } from '@/lib/models/machine-catalog';
import {
    newImageTaskId,
    createImageTask,
    markImageTaskStarted,
    saveImageTaskSuccess,
    saveImageTaskFailure,
    getImageTask,
    buildSubmitEnvelope,
    buildQueryEnvelope,
    notFoundEnvelope,
    buildWebhookForTask,
    type ImageTaskEndpoint,
} from './async-image';

// Next.js: 强制动态 + Node runtime(需要流式 fetch duplex)
export const dynamic = 'force-dynamic';

const NEWAPI_BASE_URL = process.env.NEWAPI_BASE_URL || 'http://localhost:3000';

/** 多图 img2img(≥2 输入图)时 Gemini 会忽略 `imageConfig.aspectRatio`、自行决定输出比例与
 *  构图(实测常出方图或跟随非首图,导致"出图尺寸跟原图不符")。追加这句文字强指令能压住它,
 *  锁定输出 = 第一张参考图的画幅比例与构图(实测 2026-06-24:imageConfig 无效、文字指令有效)。 */
const MULTI_IMAGE_ASPECT_INSTRUCTION =
    '[IMPORTANT] The generated image MUST have the exact same aspect ratio and framing as the FIRST reference image. Do not change the aspect ratio, do not output a square image, do not crop or zoom in. 输出图必须与第一张参考图保持完全相同的画幅比例和构图,不要改变比例、不要输出方图、不要裁剪放大。';

/** 多图 + 客户【显式选了比例】时:Gemini 同样忽略 imageConfig.aspectRatio,改用文字强指令锁定
 *  【客户选的】比例(而非跟随第一张图)—— 否则客户"可选输出比例"的场景会被首图指令误覆盖。
 *  ratio 已过 GEMINI_ASPECT_RATIOS 白名单校验(实测 2026-06-24:文字"必须 16:9"能逼出 16:9)。 */
const explicitAspectInstruction = (ratio: string) =>
    `[IMPORTANT] The generated image MUST have exactly a ${ratio} aspect ratio (width:height = ${ratio}). Do NOT output a square image unless ${ratio} is 1:1, and do NOT follow the reference images' aspect ratio. 输出图必须严格为 ${ratio} 的画幅比例,不要跟随参考图的比例,不要输出方图(除非比例本身就是 1:1)。`;

/** 逆向上游报错(非 2xx)→ 自动转这些非逆向备用 SKU 重试一次。
 *  ch45 逆向源故障形态杂(400 / 429 / 500 do_request_failed / 502 空响应 / 503 memory overloaded),
 *  且其 4xx 多为上游抽风而非真客户端错,故 operator 要求一律兜底 —— 唯一例外是
 *  isTerminalUpstreamError 判定的「重试注定无效」终态错(坏输入图),直接透传。备用 SKU 是独立模型名
 *  (专属非逆向渠道、单独计费)。gemini-3.1-flash-image-preview(ch45 逆向 ¥0.09)→ -hq(ch42 非逆向 ¥0.26)。 */
const FAILOVER_MODELS: Record<string, string> = {
    'gemini-3.1-flash-image-preview': 'gemini-3.1-flash-image-preview-hq',
};

/** flash 主请求超时(ms):逆向 flash 渠道(ch46 xyaigc / ch53 等)尾延迟可达数十分钟
 *  (实测 357413195 客户多条 41-43min 出图)。new-api 自身无 relay 超时,只能在 proxy 这层兜。
 *  到点 abort 当作失败 → 切候补 -hq/ch42(快且稳),客户最多等 ~80s + 候补一次。
 *  仅对有候补的 flash 生效;pro(4K 合法耗时长、无候补)不设超时。operator:80s 自动切。 */
const FLASH_TIMEOUT_MS = 80_000;
// portal → new-api 图片上游 fetch 的超时,与 Caddy `ai.silkroadai.io` 的 response_header_timeout 600s 对齐。
// 不显式设的话吃 undici 默认 headersTimeout 300s:new-api 对图片 relay 无超时,会等满上游(慢渠道
// 300-600s)出图【并计费】,但 portal 的 fetch 300s 就 abort → 客户「扣了费却拿到 fetch failed 没有图」
// (见 2026-07-12 lkl1131888403 案例:ch83 大图 377/423s,new-api 计费、portal 300s 掐断)。
const UPSTREAM_IMAGE_TIMEOUT_MS = 600_000;

/** 主请求非 2xx 后读错误 body(做终态分类)的超时:逆向渠道可能 headers 到了、body 滴流不完,
 *  不设钟会把本该立即切候补的兜底卡死。到点 abort → 当读不出 → 照旧兜底。 */
const ERROR_BODY_TIMEOUT_MS = 5_000;

/** Gemini image 模型 → 注入的 native imageSize(客户没选 size 时的固定档) */
const GEMINI_IMAGE_MODELS: Record<string, '1K' | '2K' | '4K'> = {
    'gemini-2.5-flash-image': '1K',
    'gemini-3.1-flash-image-preview': '2K',
    // -hq 原是 flash 的候补 SKU(FAILOVER_MODELS 目标,走 premium 渠道 ch42/ch67);也让客户直接点名调用。
    // 与 flash 同底模同档(2K)。不在此表时 → passthrough → 返回内联 base64、无 imageSize,客户 pipeline 走不通;
    // 加进来后 proxy 同样翻译到 native + 注入 imageSize + 落图床返托管 URL。它自身无候补(FAILOVER_MODELS 无此 key)。
    'gemini-3.1-flash-image-preview-hq': '2K',
    'gemini-3-pro-image-preview': '4K',
    // 折扣 SKU:= pro 锁 2K(size 参数对它无效),new-api 单独计 ¥0.30(4K 原名仍 ¥0.50)。
    // model_mapping(ch#24/#17)把它翻回 gemini-3-pro-image-preview 给上游。见 configure-pro-2k-sku.mjs。
    'gemini-3-pro-image-preview-2k': '2K',
    // ch96(adobe 逆向 we-token.cc)上新的两款,客户走 /v1/images/edits。不在此表时 → passthrough →
    // new-api 把 images/edits 当 Imagen 形态请求发上游 → 上游报 "only imagen models supported" 500。
    // 加进来后 proxy 翻译到 native generateContent(输入图转 inlineData + 注入 imageSize)→ 上游正常出图 + 落图床。
    'gemini-3.1-flash-image-adobe': '2K',
    'gemini-3-pro-image-adobe': '4K',
    // 4K SKU(2026-07-27):ch67(amutes)上游支持 flash/pro 真 4K 出图。锁 4K(size 参数对它们无效),
    // new-api 按别名单独计价(flash-4k ¥0.35 / pro-4k ¥0.55);ch67 model_mapping 翻回真名给上游。
    // 见 configure-gemini-4k-skus.mjs。两者自身无候补(FAILOVER_MODELS 无此 key)。
    'gemini-3.1-flash-image-preview-4k': '4K',
    'gemini-3-pro-image-preview-4k': '4K',
    // Nano Banana 2.1(Google 2026-10-06 GA,ch198 we-token asian-acc 按 token 计费):对齐官方 —— 官方文档
    // 「1K, 2K, and 4K output resolutions (default 1K)」,故默认档 1K、size 可选(SIZE_SELECTABLE_MODELS)。
    // 按 token 计费(1K=1120 / 2K=1680 / 4K=2520 image tokens)→ 客户选高档自然多扣,无需别名 SKU。
    'gemini-nano-banana-2.1': '1K',
    // 裸名按量 SKU(2026-10-22 核查):同组 ch198 / ch306 按 token 计费的 pro / flash。不在此表时 chat 落
    // new-api 兼容层(内联 base64、无 size、usage 泄露内部字段),/v1/images/* 恒 500。对齐官方
    // 「Gemini 3 image models generate 1K images by default」→ 默认 1K、size 可选(SIZE_SELECTABLE_MODELS)。
    'gemini-3-pro-image': '1K',
    'gemini-3.1-flash-image': '1K',
    // 「Gemini香蕉生图按张」组(ch352 yobox 直连,不经 gemini-adapter):new-api 按 billing_expr fixed() 一口价
    // 按张计费,model_mapping 把 -c 翻回底模给上游。不在此表时 /v1/images/* 透传 → new-api 本地拒
    // "only imagen models are supported" 500(2026-11-30 c-d4afc740 实撞)。一口价 → 档位锁死、size 被忽略
    // (不进 SIZE_SELECTABLE_MODELS),否则客户同价可点 4K。
    'gemini-2.5-flash-image-c': '1K',
    'gemini-3.1-flash-image-c': '2K',
    'gemini-3.1-flash-lite-image-c': '2K',
    'gemini-nano-banana-2.1-c': '2K',
    'gemini-3-pro-image-c': '4K',
};

/** 仅这些模型允许客户用 `size` 选 imageSize(其余按 GEMINI_IMAGE_MODELS 固定档,size 被忽略)。
 *  pro 上限 4K → 1K/2K/4K 都合法。 */
const SIZE_SELECTABLE_MODELS = new Set<string>([
    'gemini-3-pro-image-preview',
    'gemini-nano-banana-2.1',
    'gemini-3-pro-image',
    'gemini-3.1-flash-image',
]);

/** "2K"/"4K"/"2048x2048" 等 → 规范 imageSize;无法识别返 null(调用方据此 400)。 */
function normalizeImageSize(raw: string): '1K' | '2K' | '4K' | null {
    const s = raw.trim().toLowerCase();
    if (s === '1k' || s === '1024x1024') return '1K';
    if (s === '2k' || s === '2048x2048') return '2K';
    if (s === '4k' || s === '4096x4096') return '4K';
    return null;
}

/** 客户传的 size 非法时抛此错,调用方转 400 invalid_request_error。 */
class ImageSizeError extends Error {}

/** model + 客户传的 size 原始值 → 最终 imageSize。
 *  非 size-selectable 模型(或客户没传 size):忽略 size,返回该模型固定档。
 *  size-selectable 且传了无法识别的值:抛 ImageSizeError(调用方转 400)。 */
function resolveImageSize(model: string, sizeRaw: string): '1K' | '2K' | '4K' {
    const fixed = GEMINI_IMAGE_MODELS[model];
    if (!SIZE_SELECTABLE_MODELS.has(model) || !sizeRaw) return fixed;
    const norm = normalizeImageSize(sizeRaw);
    if (!norm) {
        throw new ImageSizeError(
            `unsupported size "${sizeRaw}". Use 1K / 2K / 4K (or 1024x1024 / 2048x2048 / 4096x4096).`,
        );
    }
    return norm;
}

/** Gemini 官方支持的 aspect_ratio 白名单(按模型分档,key 与 GEMINI_IMAGE_MODELS 对齐)。
 *  来源:ai.google.dev image-generation 文档 + Vertex 3-pro-image 文档(2026-06 查证)。
 *  pro 档比 flash 多 1:4 / 1:8 / 8:1 三个极端比例。 */
const GEMINI_ASPECT_RATIOS: Record<string, ReadonlySet<string>> = {
    'gemini-2.5-flash-image': new Set(['21:9', '16:9', '4:3', '3:2', '1:1', '9:16', '3:4', '2:3', '5:4', '4:5']),
    'gemini-3.1-flash-image-preview': new Set([
        '21:9',
        '16:9',
        '4:3',
        '3:2',
        '1:1',
        '9:16',
        '3:4',
        '2:3',
        '5:4',
        '4:5',
    ]),
    // -hq 与 flash 同底模,共用 flash 的比例白名单。
    'gemini-3.1-flash-image-preview-hq': new Set([
        '21:9',
        '16:9',
        '4:3',
        '3:2',
        '1:1',
        '9:16',
        '3:4',
        '2:3',
        '5:4',
        '4:5',
    ]),
    'gemini-3-pro-image-preview': new Set([
        '1:1',
        '2:3',
        '3:2',
        '3:4',
        '4:3',
        '4:5',
        '5:4',
        '9:16',
        '16:9',
        '21:9',
        '1:4',
        '1:8',
        '8:1',
    ]),
};
// 折扣 SKU 与 pro 同源 → 复用 pro 档的 aspect_ratio 白名单(否则 allowed.has 会在 undefined 上抛)
GEMINI_ASPECT_RATIOS['gemini-3-pro-image-preview-2k'] = GEMINI_ASPECT_RATIOS['gemini-3-pro-image-preview'];
// ch96 adobe 逆向两款与 flash/pro 同底模 → 复用对应档白名单。
GEMINI_ASPECT_RATIOS['gemini-3.1-flash-image-adobe'] = GEMINI_ASPECT_RATIOS['gemini-3.1-flash-image-preview'];
GEMINI_ASPECT_RATIOS['gemini-3-pro-image-adobe'] = GEMINI_ASPECT_RATIOS['gemini-3-pro-image-preview'];
// 4K SKU 与 flash/pro 同底模 → 复用对应档白名单。
GEMINI_ASPECT_RATIOS['gemini-3.1-flash-image-preview-4k'] = GEMINI_ASPECT_RATIOS['gemini-3.1-flash-image-preview'];
GEMINI_ASPECT_RATIOS['gemini-3-pro-image-preview-4k'] = GEMINI_ASPECT_RATIOS['gemini-3-pro-image-preview'];
// Nano Banana 2.1:官方 image-generation 文档「Nano Banana 2.1」分辨率表的全部 14 个比例(2026-10-07 实读),
// 比 pro 档多 4:1(官方 2.1 修了 1:4 / 4:1 / 1:8 / 8:1 宽幅在 2K/4K 的拼接伪影)。
GEMINI_ASPECT_RATIOS['gemini-nano-banana-2.1'] = new Set([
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
]);
// 裸名按量 SKU(2026-10-22 官方 image-generation 分辨率表实读):3.1 Flash Image 与 Nano Banana 2.1 同 14 比例;
// 3 Pro Image 表只有 10 个(无 1:4 / 1:8 / 4:1 / 8:1)。
GEMINI_ASPECT_RATIOS['gemini-3.1-flash-image'] = GEMINI_ASPECT_RATIOS['gemini-nano-banana-2.1'];
GEMINI_ASPECT_RATIOS['gemini-3-pro-image'] = new Set([
    '1:1',
    '2:3',
    '3:2',
    '3:4',
    '4:3',
    '4:5',
    '5:4',
    '9:16',
    '16:9',
    '21:9',
]);
// 按张组 -c SKU 与底模同源 → 复用底模白名单(lite 底模不在表内,与 3.1 flash 同族,共用其 14 比例)。
GEMINI_ASPECT_RATIOS['gemini-2.5-flash-image-c'] = GEMINI_ASPECT_RATIOS['gemini-2.5-flash-image'];
GEMINI_ASPECT_RATIOS['gemini-3.1-flash-image-c'] = GEMINI_ASPECT_RATIOS['gemini-3.1-flash-image'];
GEMINI_ASPECT_RATIOS['gemini-3.1-flash-lite-image-c'] = GEMINI_ASPECT_RATIOS['gemini-3.1-flash-image'];
GEMINI_ASPECT_RATIOS['gemini-nano-banana-2.1-c'] = GEMINI_ASPECT_RATIOS['gemini-nano-banana-2.1'];
GEMINI_ASPECT_RATIOS['gemini-3-pro-image-c'] = GEMINI_ASPECT_RATIOS['gemini-3-pro-image'];

const CLAUDE_MAX_TOKENS_CAP = 4096;

/** 外部 image_url fetch 的大小上限(Gemini inline 也有自己的上限,先在我们这层挡) */
const IMAGE_FETCH_MAX_BYTES = 20 * 1024 * 1024;

/** 不往上游转发的请求头(host/content-length 由 fetch 重算) */
// 转发助手(forwardHeaders / passthroughResponse / 头剥离集)抽到 @/lib/proxy/forward
// 与 /v1beta 原生透传路由共用,行为零改动。
type JsonRecord = Record<string, unknown>;

/** 翻译到 native generateContent 时用:复用鉴权头但强制 JSON Content-Type。
 *  原请求可能是 multipart/form-data,若把那个 Content-Type 带给 JSON body,
 *  new-api 会把 JSON 当 multipart 解析 → `bufio: buffer full` / `NextPart: EOF`。 */
function jsonForwardHeaders(req: NextRequest): Headers {
    const h = forwardHeaders(req);
    h.set('content-type', 'application/json');
    return h;
}

/** 错误分类:候补重试【注定无效】的「终态错误」→ 不烧候补调用,原样(且更快)透传给客户。
 *  当前只收一类高置信模式,其余一律维持 operator 决定「任何非 2xx 都兜底」(ch45 逆向源 4xx 多为上游抽风):
 *  —— Gemini 对输入图字节的确定性拒绝(Unable to process input image):候补同为 Gemini,
 *     同一份 inlineData 发过去必然同拒;终态化省一次真实候补上游调用,客户更快拿到同样的 400。
 *     实测已知案例均为客户字节真坏(坏 base64 / 不支持的格式);残余风险是逆向 relay 自己
 *     压/裁图导致同文案(此时候补本可救),靠下方 warn 日志观察反例,有了再收窄。
 *  【特意不收】三类同样"看起来终态"的错 —— 共同原因:若是我方 new-api 网关拒的(鉴权/额度在
 *  relay 之前检查),候补重试只是一次本地空转、连上游都不触,客户结局不变;而同样的文案若来自
 *  上游经销商转发(上游多半也是 new-api 实例,错误文案一模一样),换渠道【能】救 —— 终态化
 *  几乎无收益,误判却会杀掉救援:
 *  - 401 无效令牌(另:新建 key 有 1-2 分钟 token-cache 延迟会误 401,见 memory);
 *  - 403 无权访问 X 分组(我方网关授权拒跟 token.group 走、与模型无关,候补同 token 必同拒);
 *  - insufficient_user_quota(客户真没钱时,候补在网关同样被拒)。 */
function isTerminalUpstreamError(bodyText: string): boolean {
    return /unable to process input image/i.test(bodyText);
}

/** Gemini 生图 native 转发:主模型上游报错(非 2xx)【或超时】时,自动用同一个已翻译好的 body
 *  (contents + imageConfig)转到非逆向备用 SKU 重试一次,仅换 URL 里的模型名(故计费切到备用 SKU)。
 *  flash 非 2xx 视作主渠道挂了 → 兜底转 -hq/ch42(operator:45 所有报错都转 42),
 *  【唯一例外】isTerminalUpstreamError 判定的终态错(坏输入图,重试注定同拒)直接透传不重试。
 *  另:逆向 flash 渠道会出现数十分钟才出图的慢尾(见 FLASH_TIMEOUT_MS),new-api 无 relay 超时,
 *  故主请求挂 80s AbortController,到点 abort 当失败一样切候补 → 客户不会再被卡几十分钟。
 *  只重试一次:备用也报错则原样透传其错,不无限重试。成功(2xx)不转,省一次 ch42 调用。见 FAILOVER_MODELS。 */
async function geminiGenerateWithFailover(req: NextRequest, model: string, requestBody: string): Promise<Response> {
    const url = (m: string) => `${NEWAPI_BASE_URL}/v1beta/models/${m}:generateContent`;
    const send = (m: string, signal?: AbortSignal) =>
        fetch(url(m), { method: 'POST', headers: jsonForwardHeaders(req), body: requestBody, signal });
    const backup = FAILOVER_MODELS[model];
    if (!backup) return send(model); // 无候补(pro 4K 等合法耗时长)→ 不设超时,原样透传
    // flash:主请求 80s 超时,慢渠道到点 abort 当失败、连同非 2xx 一并切候补 -hq/ch42
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FLASH_TIMEOUT_MS);
    let upstream: Response;
    try {
        upstream = await send(model, ctrl.signal);
    } catch {
        console.warn('[proxy/failover] primary timed out or network error, retrying backup', { model, backup });
        return send(backup); // 超时(AbortError)/网络错 → 切候补
    } finally {
        clearTimeout(timer);
    }
    if (upstream.ok) return upstream;
    // 分类需要读错误 body,但必须带钟:ch45 类渠道存在「headers 到了、body 滴流不完」的形态
    // (此时 80s 主钟已在 finally 清掉),无界 text() 会把本该立即触发的兜底卡死。
    // 到点用同一个 ctrl abort 掉 body 流 → errText 留空 → 必然判非终态 → 照旧兜底。
    const readTimer = setTimeout(() => ctrl.abort(), ERROR_BODY_TIMEOUT_MS);
    let errText = '';
    try {
        errText = await upstream.text();
    } catch {
        // body 读挂 / 被 abort → 当读不出,走兜底
    } finally {
        clearTimeout(readTimer);
    }
    // 消费 body 后按原 status/headers 重建响应(content-length/encoding 已随重建失真,
    // 剥掉让下游按新 body 重算;passthroughResponse 本来也剥,这里防走到别的出口)。
    if (isTerminalUpstreamError(errText)) {
        console.warn('[proxy/failover] terminal error, skip backup', {
            model,
            status: upstream.status,
            snippet: errText.slice(0, 200),
        });
        const headers = new Headers(upstream.headers);
        headers.delete('content-length');
        headers.delete('content-encoding');
        headers.set('X-Silkroadai-Failover', 'skipped-terminal');
        return new Response(errText, { status: upstream.status, statusText: upstream.statusText, headers });
    }
    console.warn('[proxy/failover] primary failed, retrying backup', {
        model,
        backup,
        status: upstream.status,
        snippet: errText.slice(0, 200),
    });
    return send(backup); // 其余非 2xx → 切候补
}

/** SSE 流中断时该注入哪种格式的错误事件(见 stream-guard.ts):
 *  /chat/completions = OpenAI chunk 形;/messages = Anthropic 原生形;其余 SSE 路径
 *  (legacy /completions 是 choices[].text 形、/responses 是 Responses 事件流)格式
 *  各异 → null,只做 keep-alive、错误照旧传播(不注入不一定能解析的事件)。 */
function sseShapeForPath(path: string): SseErrorShape {
    if (path === '/chat/completions') return 'openai';
    if (path === '/messages') return 'anthropic';
    return null;
}

async function forwardToNewApi(
    req: NextRequest,
    bodyOverride: JsonRecord | null,
    path: string,
    search: string,
    cap: CaptureCtx | null = null,
    /** 出口 C:调用方已读过体(如 /responses 守门),直接给出口串 —— 不再读 req,也不重复记 capture。 */
    rawOverride?: string,
    /** 同组 failover:上游 ≥500 时重 POST 一次(new-api 重新走渠道选择)。仅在出口体
     *  是字符串(可重发)时生效;目前只有 /responses 打开。 */
    failoverOn5xx = false,
): Promise<NextResponse> {
    const url = `${NEWAPI_BASE_URL}/v1${path}${search}`;
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';

    // 出口体决定:
    // - bodyOverride 在手(A:chat clamp/透传、D 的 JSON 透传)→ 序列化它;
    //   请求体捕获由 call site 用【原始】body 记(clamp 分支要存未钳的),这里不记。
    // - bodyOverride null(出口 B:messages/responses/embeddings…)→ 默认 req.body
    //   stream 直传(**开关 off 字节级不变**);仅捕获激活时才 buffer 出来记 + 转发该串。
    // 兼容:部分客户端(图片生成 SDK 等)把 `n`(生成数量)发成字符串 "1" 而非数字。
    // new-api 的图片/chat 请求结构体要 uint,会报 400/500
    // `json: cannot unmarshal string into Go struct field Alias.n of type uint`。
    // 这里把纯数字字符串的 n 转成数字再转发(只在已解析出 body 的 JSON 透传路径生效)。
    if (bodyOverride && typeof bodyOverride.n === 'string' && /^\d+$/.test(bodyOverride.n.trim())) {
        bodyOverride = { ...bodyOverride, n: parseInt(bodyOverride.n.trim(), 10) };
    }

    let outgoingBody: BodyInit | undefined;
    if (rawOverride !== undefined) {
        outgoingBody = rawOverride;
    } else if (bodyOverride) {
        outgoingBody = JSON.stringify(bodyOverride);
    } else if (hasBody) {
        if (cap) {
            const raw = await req.text();
            const pm = parseModelAndStream(raw);
            recordRequestBody(cap, raw, pm.model, pm.streamed);
            outgoingBody = raw;
        } else {
            outgoingBody = req.body as unknown as BodyInit;
        }
    }

    const init: RequestInit & { duplex?: 'half' } = {
        method: req.method,
        headers: forwardHeaders(req),
        body: outgoingBody,
        duplex: 'half',
    };
    let upstream = await fetch(url, init);
    // /responses 同组 failover(2026-08-06 luwei Codex 502 诊断):new-api 收到上游
    // 5xx 不重试不换渠道(亲和钉渠道),号池网关瞬断(502 HTML 页 / 524 CF 超时)直接
    // 透传给客户。这里在体可重发(字符串)时重 POST 一次让 new-api 重新选渠道,仍败
    // 透传第二次的真实错误码。429 不重试(限流下立刻重发只会加剧);非 2xx new-api
    // 不记消费日志,重试无重复计费风险。SSE 假 200 后死流不在本层(/messages 有持头
    // 转发覆盖,Responses 面观测到的失败全是干净 5xx)。
    if (failoverOn5xx && typeof outgoingBody === 'string' && upstream.status >= 500) {
        console.warn(`[proxy${path}] upstream 5xx, same-group failover retry`, {
            status: upstream.status,
            requestId: upstream.headers.get('x-oneapi-request-id'),
        });
        void upstream.body?.cancel().catch(() => {});
        upstream = await fetch(url, init);
        const h = new Headers(upstream.headers);
        h.set('X-Silkroadai-Failover', upstream.status < 500 ? 'attempt=2' : 'exhausted=2');
        upstream = new Response(upstream.body, { status: upstream.status, headers: h });
    }
    // 临时诊断(HDR_CAPTURE=1):记上游错误响应,与 [HDRCAP] 请求头按 tokFp+时间对应,
    // 用于坐实客户报的 profileArn 到底哪些请求触发。查完撤。
    if (process.env.HDR_CAPTURE === '1' && upstream.status >= 400) {
        try {
            const tokFp = (req.headers.get('authorization') || req.headers.get('x-api-key') || '')
                .replace(/^Bearer\s+/i, '')
                .slice(-4);
            const errBody = (await upstream.clone().text()).slice(0, 400);
            console.log('[HDRCAP-RESP]', JSON.stringify({ tokFp, status: upstream.status, body: errBody }));
        } catch {
            /* diagnostic only */
        }
    }
    // 未知模型:new-api 503 model_not_found → 404 OpenAI model_not_found(官方语义;已知模型
    // 容量耗尽仍 503,见 @/lib/proxy/model-not-found)。/images/* 有自己的 normalizeImageError
    // 分桶(未知图片模型按官方 400),不在这里动。
    if (upstream.status === 503 && !path.startsWith('/images')) {
        upstream = await remapModelNotFound(
            upstream,
            req,
            'openai',
            typeof bodyOverride?.model === 'string' ? bodyOverride.model : null,
        );
    }
    // finish_reason 归一(只对 OpenAI 兼容面):逆向/经销商渠道漏出的非标 stop reason
    // (end_turn / STOP / MAX_TOKENS / SAFETY…)映射成 OpenAI 标准集;/messages、
    // /v1beta 等 native 面不动。放在 guard 之前:guard 的 error 尾帧本就是标准值。
    if (path === '/chat/completions') upstream = await normalizeOpenAiResponse(upstream);

    // SSE 流式两件套:静默期 keep-alive 注释 + 流中断错误事件(guard 在 capture 之前,
    // 请求日志记到的 = 客户实际收到的字节,含错误尾帧)。非 SSE / 非 2xx 原样返回。
    // onInterrupted:守卫把上游死转成尾帧 + 干净收流后,tee 只看到正常 done —— 不回填
    // 的话中断流在请求日志的结构化字段(incomplete/errorParts)里会隐身。
    const guarded = guardSseResponse(upstream, {
        shape: sseShapeForPath(path),
        label: `proxy${path}`,
        model: typeof bodyOverride?.model === 'string' ? bodyOverride.model : undefined,
        onInterrupted: cap
            ? (err) => {
                  cap.incomplete = true;
                  cap.errorParts.push('upstream-read:' + (err instanceof Error ? err.message : String(err)));
              }
            : undefined,
    });
    return cap ? captureResponse(cap, guarded) : passthroughResponse(guarded);
}

/** image_url 解析失败 → 客户侧 400(OpenAI invalid_request_error 形) */
class ImageUrlError extends Error {}
/** 蒙版(`mask`)解析 / 尺寸校验失败 → 400 param=mask(其余 ImageUrlError 归 param=image)。 */
class MaskImageError extends ImageUrlError {}
/** SVG 两步生成自己判定的错误:直接按这里的状态码和文案回客户,不过图片错误归一。 */
class SvgAuthorError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly param: string | null,
        readonly code: string | null,
        readonly type = 'invalid_request_error',
    ) {
        super(message);
    }
}

/** SSRF 基础守门:只放 http(s) + 拒 localhost / 私网 IPv4 字面量 / IPv6 字面量。
 *  DNS 解析到私网的域名(rebinding)不在本层防护范围 — Phase 3 hardening。 */
function isDisallowedImageUrl(raw: string): boolean {
    let u: URL;
    try {
        u = new URL(raw);
    } catch {
        return true;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
    if (h.includes(':') || h.startsWith('[')) return true; // IPv6 literal
    const ipv4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (ipv4) {
        const a = Number(ipv4[1]);
        const b = Number(ipv4[2]);
        if (
            a === 0 ||
            a === 10 ||
            a === 127 ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168)
        )
            return true;
    }
    return false;
}

type GeminiInputPart = { text: string } | { inlineData: { mimeType: string; data: string } };

/** 单个 OpenAI image_url → Gemini inlineData(data URL 直解;外部 URL fetch)。 */
async function imageUrlToInlinePart(url: string): Promise<GeminiInputPart> {
    // 注:JSON string 里不会有裸换行,无需 dotAll(tsconfig target 限制 /s flag)
    const dataUrl = url.match(/^data:([^;,]+);base64,([\s\S]+)$/);
    if (dataUrl) {
        return { inlineData: { mimeType: dataUrl[1], data: dataUrl[2] } };
    }
    if (url.startsWith('data:')) {
        throw new ImageUrlError('image_url data URL must be base64-encoded');
    }
    if (isDisallowedImageUrl(url)) {
        throw new ImageUrlError(`image_url not allowed: ${url.slice(0, 200)}`);
    }
    let resp: Response;
    try {
        resp = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15_000) });
    } catch {
        throw new ImageUrlError(`image_url fetch failed: network error for ${url.slice(0, 200)}`);
    }
    if (!resp.ok) {
        throw new ImageUrlError(`image_url fetch failed: ${resp.status}`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength > IMAGE_FETCH_MAX_BYTES) {
        throw new ImageUrlError(`image_url too large: ${buf.byteLength} bytes (max ${IMAGE_FETCH_MAX_BYTES})`);
    }
    const mimeType = resp.headers.get('content-type')?.split(';')[0] || 'image/jpeg';
    return { inlineData: { mimeType, data: buf.toString('base64') } };
}

/** OpenAI message content(string 或 multimodal array)→ Gemini parts。
 *  Phase 2:支持 image_url(data URL / 外部 URL)。解析失败抛 ImageUrlError → 400。 */
async function toGeminiContents(messages: unknown): Promise<Array<{ role: string; parts: GeminiInputPart[] }>> {
    if (!Array.isArray(messages)) return [];
    return Promise.all(
        messages.map(async (m) => {
            const msg = (m ?? {}) as JsonRecord;
            const content = msg.content;
            const parts: GeminiInputPart[] = [];
            if (typeof content === 'string') {
                parts.push({ text: content });
            } else if (Array.isArray(content)) {
                for (const item of content) {
                    const it = (item ?? {}) as JsonRecord;
                    if (it.type === 'text' && typeof it.text === 'string') {
                        parts.push({ text: it.text });
                    } else if (it.type === 'image_url') {
                        const imageUrl = (it.image_url ?? {}) as JsonRecord;
                        if (typeof imageUrl.url !== 'string') {
                            throw new ImageUrlError('image_url.url must be a string');
                        }
                        parts.push(await imageUrlToInlinePart(imageUrl.url));
                    }
                }
            }
            if (parts.length === 0) parts.push({ text: '' });
            return {
                role: msg.role === 'assistant' ? 'model' : 'user',
                parts,
            };
        }),
    );
}

/** 读 JPEG 的 EXIF Orientation(1-8;无 / 读不出 → 1),dep-free 字节解析。
 *  5-8 = 旋转 90°/270°,显示时宽高对调 —— 手机竖拍照片几乎都是 6 或 8
 *  (横像素 + EXIF 转正)。不处理它会把 aspectRatio 注反 → 出图尺寸不符。 */
function jpegExifOrientation(buf: Buffer): number {
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return 1;
    let i = 2;
    while (i + 4 <= buf.length) {
        if (buf[i] !== 0xff) return 1;
        const marker = buf[i + 1];
        if (marker === 0xff) {
            i += 1; // padding fill byte
            continue;
        }
        if ((marker >= 0xd0 && marker <= 0xd9) || marker === 0x01) {
            i += 2; // standalone marker
            continue;
        }
        if (marker === 0xda) return 1; // SOS:图像数据开始,EXIF 必在此前
        const len = buf.readUInt16BE(i + 2);
        if (marker === 0xe1 && i + 10 <= buf.length && buf.toString('latin1', i + 4, i + 10) === 'Exif\x00\x00') {
            const tiff = i + 10; // TIFF header 起点
            if (tiff + 8 > buf.length) return 1;
            const le = buf.toString('latin1', tiff, tiff + 2) === 'II';
            const u16 = (o: number) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
            const u32 = (o: number) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
            const ifd0 = tiff + u32(tiff + 4);
            if (ifd0 + 2 > buf.length) return 1;
            const n = u16(ifd0);
            for (let e = 0; e < n; e++) {
                const entry = ifd0 + 2 + e * 12;
                if (entry + 12 > buf.length) break;
                if (u16(entry) === 0x0112) {
                    const v = u16(entry + 8); // Orientation: SHORT,值内联在 value 字段
                    return v >= 1 && v <= 8 ? v : 1;
                }
            }
            return 1;
        }
        i += 2 + len;
    }
    return 1;
}

/** 从图片字节头读宽高(dep-free,只认 PNG / JPEG / WebP 三种主流格式)。
 *  JPEG 额外读 EXIF Orientation,旋转 90°/270° 时返回【显示】宽高(对调)。
 *  读不出(其他格式 / 截断 / 坏数据)→ null,调用方按"不注入 aspectRatio"降级。 */
function imageDimensions(buf: Buffer): { w: number; h: number } | null {
    // PNG:8 字节签名 + IHDR chunk,width / height 大端在 offset 16 / 20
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
    // JPEG:FF D8 起,顺序扫 segment 找 SOF(C0-CF 除 DHT C4 / JPG C8 / DAC CC),
    // SOF payload = [precision(1)][height(2)][width(2)],大端
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
        let i = 2;
        while (i + 9 <= buf.length) {
            if (buf[i] !== 0xff) return null;
            const marker = buf[i + 1];
            if (marker === 0xff) {
                i += 1; // padding fill byte
                continue;
            }
            if ((marker >= 0xd0 && marker <= 0xd9) || marker === 0x01) {
                i += 2; // standalone marker(RST/SOI/EOI/TEM)无 length 段
                continue;
            }
            if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                const h = buf.readUInt16BE(i + 5);
                const w = buf.readUInt16BE(i + 7);
                if (!(w > 0 && h > 0)) return null;
                // EXIF 旋转 90°/270°(orient 5-8)→ 返回显示宽高(对调),否则手机竖拍图被注反比例。
                const o = jpegExifOrientation(buf);
                return o >= 5 && o <= 8 ? { w: h, h: w } : { w, h };
            }
            i += 2 + buf.readUInt16BE(i + 2);
        }
        return null;
    }
    // WebP:RIFF container,VP8(lossy)/ VP8L(lossless)/ VP8X(extended)三种 chunk
    if (buf.length >= 30 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
        const chunk = buf.toString('latin1', 12, 16);
        if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
            // payload = 3 字节 frame tag + sync code 9D 01 2A + 14-bit 宽 / 高(小端)
            const w = buf.readUInt16LE(26) & 0x3fff;
            const h = buf.readUInt16LE(28) & 0x3fff;
            return w > 0 && h > 0 ? { w, h } : null;
        }
        if (chunk === 'VP8L' && buf[20] === 0x2f) {
            // 签名 0x2F 后 28 bit 打包:14-bit (width-1) + 14-bit (height-1),LSB-first
            const w = 1 + (((buf[22] & 0x3f) << 8) | buf[21]);
            const h = 1 + (((buf[24] & 0x0f) << 10) | (buf[23] << 2) | (buf[22] >> 6));
            return { w, h };
        }
        if (chunk === 'VP8X') {
            // flags(1) + reserved(3) 后 24-bit (canvasWidth-1) / (canvasHeight-1),小端
            const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
            const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
            return { w, h };
        }
        return null;
    }
    return null;
}

/** 在该 model 的官方白名单里找与 w/h 线性距离最近的 aspectRatio(精确比例必命中;
 *  并列时取白名单先出现者)。 */
function closestAspectRatio(w: number, h: number, model: string): string | null {
    const allowed = GEMINI_ASPECT_RATIOS[model];
    if (!allowed) return null;
    const target = w / h;
    let best: string | null = null;
    let bestDiff = Infinity;
    for (const candidate of allowed) {
        const [cw, ch] = candidate.split(':');
        const diff = Math.abs(Number(cw) / Number(ch) - target);
        if (diff < bestDiff) {
            bestDiff = diff;
            best = candidate;
        }
    }
    return best;
}

/** 图生图 auto 语义:Gemini 不给 aspectRatio 时默认 1:1,【不会】自动跟随输入图
 *  (实测纠正 D4-hotfix 的"跟随输入图"假设 — 16:9 输入曾被出成方图)。
 *  所以从第一张输入图(主图;多参考图时取第一张)的字节头读宽高,
 *  映射到该 model 白名单里最接近的比例,由调用方注入。
 *  读不出尺寸 → null,调用方维持"不注入"现状 — 出图绝不因读比例失败而失败。 */
function aspectRatioFromInput(parts: GeminiInputPart[], model: string): string | null {
    const image = parts.find((p): p is { inlineData: { mimeType: string; data: string } } => 'inlineData' in p);
    if (!image) return null;
    const dims = imageDimensions(Buffer.from(image.inlineData.data, 'base64'));
    return dims ? closestAspectRatio(dims.w, dims.h, model) : null;
}

interface GeminiPart {
    text?: string;
    inlineData?: { mimeType: string; data: string };
}

interface StoredImage {
    /** url 模式用:公网 URL(客户 OSS / 平台 R2)或降级时的 data URL */
    url: string;
    ossFallback: boolean;
    r2Fallback: boolean;
}

/** 生成的 base64 图 → 客户 OSS / 平台 R2 / data URL 内联,三级降级。
 *  任何故障(DB / OSS / R2)都不抛 — 客户请求绝不因我们的存储故障而失败。
 *  chat(handleGeminiImage)与 images(handleImagesDalle)两条路复用此函数。 */
async function storeGeneratedImage(
    req: NextRequest,
    buffer: Buffer,
    mimeType: string,
    base64: string,
): Promise<StoredImage> {
    // 上游 mimeType 不可信(Gemini 3.1 image 约 1/3 把 JPEG 字节标成 image/png → 存成 .png 后
    // Photoshop 按扩展名/CT 用 PNG 解码器解 JPEG 失败)→ 嗅探真实字节定扩展名 + Content-Type + data URL。
    const realMime = sniffImageMime(buffer);
    const ext = realMime.includes('jpeg')
        ? 'jpg'
        : realMime.includes('webp')
          ? 'webp'
          : realMime.includes('gif')
            ? 'gif'
            : realMime.includes('svg')
              ? 'svg'
              : 'png';
    // 按日期分子目录(客户诉求 2026-07-21):客户清理 OSS 时可整删过期日期目录。
    // 日期取北京时间(gotcha #20:容器 TZ=UTC,不显式指定会差 8h);en-CA locale = YYYY-MM-DD。
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
    const key = `gen/${day}/${randomUUID()}.${ext}`;
    let ossFallback = false;

    // Phase 3:sk-xxx 反查 portal user → 客户 OSS 配置(查询失败一律回平台 R2)
    let customerUrl: string | null = null;
    try {
        const userId = await resolveUserIdFromAuthHeader(req.headers.get('authorization'));
        const ossConfig = userId ? await getOssConfig(userId) : null;
        if (ossConfig && ossConfig.status === 'active') {
            try {
                customerUrl = await uploadToCustomerOss(ossConfig, buffer, key, realMime);
            } catch (e) {
                console.warn('[v1-proxy] customer OSS upload failed, falling back to platform R2', e);
                ossFallback = true;
            }
        }
    } catch (e) {
        // DB 故障等(resolve 重试一次后仍失败才会到这)— 走平台 R2 不阻断请求,
        // 但要打日志 + 带 X-Silkroadai-Oss-Fallback 头,让配了 OSS 的客户可检测
        // (2026-06-12 教训:此前 resolve 内部静默吞错,客户图无声落平台 R2 零痕迹)
        console.warn('[v1-proxy] customer OSS lookup failed, using platform R2', e);
        ossFallback = true;
    }

    if (customerUrl) return { url: customerUrl, ossFallback, r2Fallback: false };

    try {
        const url = await uploadImage(key, buffer, realMime);
        return { url, ossFallback, r2Fallback: false };
    } catch (e) {
        console.warn('[v1-proxy] R2 upload failed, falling back to inline data URL', e);
        return { url: `data:${realMime};base64,${base64}`, ossFallback, r2Fallback: true };
    }
}

/** gpt-image-2 上游返回【图片 URL】(而非 b64)时:拉下来 → 剥 adobe C2PA → 转存我们的图床,
 *  返回我们的稳定 url。绝不把上游 url 原样透传给客户 —— 它既暴露上游域名,又携带 adobe C2PA
 *  凭证(2026-08-29 客户 contentcredentials 读到 "Adobe Inc." 的泄漏路径:直连 adobe 渠道返 url
 *  时,handleGptImageChat / reshape 的 url 分支原样透传,绕过了只作用于 b64 的剥离)。
 *  拉取失败 → 返 null,调用方决定兜底(极少见;失败时宁可让请求走原逻辑也不静默丢图)。 */
async function rehostStrippedImageUrl(req: NextRequest, url: string): Promise<StoredImage | null> {
    const stripped = await fetchStrippedImage(url);
    if (!stripped) return null;
    try {
        const b64 = stripped.toString('base64');
        return await storeGeneratedImage(req, stripped, sniffImageMime(stripped), b64);
    } catch (e) {
        console.warn('[v1-proxy] rehostStrippedImageUrl failed', e instanceof Error ? e.message : e);
        return null;
    }
}

/** 拉上游图片 url 的字节并剥 adobe C2PA。拉取失败 / 空 / 超 50MB → null(永不抛)。 */
async function fetchStrippedImage(url: string): Promise<Buffer | null> {
    try {
        const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
        if (!r.ok) return null;
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length === 0 || buf.length > 50 * 1024 * 1024) return null;
        return stripAdobeImageMetadata(buf);
    } catch (e) {
        console.warn('[v1-proxy] fetchStrippedImage failed', e instanceof Error ? e.message : e);
        return null;
    }
}

async function handleGeminiImage(
    req: NextRequest,
    body: JsonRecord,
    model: string,
    cap: CaptureCtx | null = null,
): Promise<NextResponse> {
    // size:仅 pro 可选 1K/2K/4K(默认 4K),其余模型忽略;非法值 → 400。
    let imageSize: '1K' | '2K' | '4K';
    try {
        imageSize = resolveImageSize(model, String(body.size ?? ''));
    } catch (e) {
        if (e instanceof ImageSizeError)
            return imageError(e.message, 400, cap, { code: 'invalid_value', param: 'size' });
        throw e;
    }
    let contents: Array<{ role: string; parts: GeminiInputPart[] }>;
    try {
        contents = await toGeminiContents(body.messages);
    } catch (e) {
        if (e instanceof ImageUrlError) {
            const err = { error: { message: e.message, type: 'invalid_request_error' } };
            if (cap) captureJsonResponse(cap, 400, err);
            return NextResponse.json(err, { status: 400 });
        }
        throw e;
    }

    // chat 形态没有 aspect_ratio 参数,等同 auto:文生图不注入(走 Gemini 默认);
    // 图生图(image_url 入参)读输入图尺寸注入最近的合法比例 — Gemini 默认 1:1
    // 不跟随输入图(见 aspectRatioFromInput)。与 /v1/images/* 的 auto 行为一致。
    const imageConfig: Record<string, string> = { imageSize };
    const inputAspect = aspectRatioFromInput(
        contents.flatMap((c) => c.parts),
        model,
    );
    if (inputAspect) imageConfig.aspectRatio = inputAspect;

    // 多图(≥2 输入图)时 Gemini 忽略 imageConfig.aspectRatio,改用文字强指令锁定首图画幅。
    if (contents.flatMap((c) => c.parts).filter((p) => 'inlineData' in p).length >= 2) {
        contents[contents.length - 1].parts.push({ text: MULTI_IMAGE_ASPECT_INSTRUCTION });
    }

    const upstream = await geminiGenerateWithFailover(
        req,
        model,
        JSON.stringify({ contents, generationConfig: { imageConfig } }),
    );

    if (!upstream.ok) {
        // 上游错误(401 / 429 / 5xx)原样透传 status + body,客户端能看到 new-api 的错误信息
        return cap ? captureResponse(cap, upstream) : passthroughResponse(upstream);
    }

    const upstreamData = (await upstream.json()) as {
        candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
    };
    const parts: GeminiPart[] = upstreamData.candidates?.[0]?.content?.parts ?? [];
    const imagePart = parts.find((p) => p.inlineData);

    let content: string;
    let stored: StoredImage | null = null;
    if (imagePart?.inlineData) {
        // Phase 2/3:客户 OSS → 平台 R2 → data URL 内联,三级降级(请求不失败)
        const { mimeType, data } = imagePart.inlineData;
        stored = await storeGeneratedImage(req, Buffer.from(data, 'base64'), mimeType, data);
        content = `![image](${stored.url})`;
    } else {
        content = parts.find((p) => typeof p.text === 'string')?.text ?? 'No image generated';
    }

    const openaiResp = {
        id: `chatcmpl-${Date.now()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: {
            prompt_tokens: upstreamData.usageMetadata?.promptTokenCount ?? 0,
            completion_tokens: upstreamData.usageMetadata?.candidatesTokenCount ?? 0,
            total_tokens: upstreamData.usageMetadata?.totalTokenCount ?? 0,
        },
    };

    const respHeaders: Record<string, string> = { 'X-Silkroadai-Translated': 'gemini-native' };
    if (stored?.ossFallback) respHeaders['X-Silkroadai-Oss-Fallback'] = 'yes';
    if (stored?.r2Fallback) respHeaders['X-Silkroadai-R2-Fallback'] = 'yes';
    // 出图引用:仅记真实公网 URL(data URL 降级时是内联 base64,不当 ref 存)
    if (cap) captureJsonResponse(cap, 200, openaiResp, hostedRefs(stored));
    // stream:true → 按 OpenAI chunk 形回 SSE(2026-10-22 前被忽略、回 JSON,OpenAI SDK 开流式会解析失败)。
    // Gemini 生图没有真·增量,整条 content 一个 chunk + 收尾 chunk(finish_reason + usage)+ [DONE],
    // 与 gpt-4o-image 分支同一写法;计费不变(new-api 按非流式 generateContent 扣)。
    if (body.stream === true) {
        const base = { id: openaiResp.id, object: 'chat.completion.chunk', created: openaiResp.created, model };
        const first = { ...base, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] };
        const last = { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: openaiResp.usage };
        respHeaders['content-type'] = 'text/event-stream';
        respHeaders['cache-control'] = 'no-cache';
        return new NextResponse(`data: ${JSON.stringify(first)}\n\ndata: ${JSON.stringify(last)}\n\ndata: [DONE]\n\n`, {
            status: 200,
            headers: respHeaders,
        });
    }
    return NextResponse.json(openaiResp, { status: 200, headers: respHeaders });
}

/** stored 是真实公网 URL(非 data URL 降级)→ [url],否则 []。供 output_image_refs。 */
function hostedRefs(stored: StoredImage | null): string[] {
    return stored && /^https?:\/\//.test(stored.url) ? [stored.url] : [];
}

/** imageError 的细分定位(对齐官方错误体的 code/param;缺省 type=invalid_request_error)。 */
interface ImageErrorOpts {
    type?: string;
    code?: string | null;
    param?: string | null;
}

/** DALL·E 形错误(默认 400 invalid_request_error)。体恒为官方四字段形
 *  `{message,type,param,code}`(param/code 没有就是 null)。cap 在手时一并捕获。 */
function imageError(
    message: string,
    status = 400,
    cap: CaptureCtx | null = null,
    opts: ImageErrorOpts = {},
): NextResponse {
    const obj = {
        error: {
            message,
            type: opts.type ?? 'invalid_request_error',
            param: opts.param ?? null,
            code: opts.code ?? null,
        },
    };
    if (cap) captureJsonResponse(cap, status, obj);
    return NextResponse.json(obj, { status });
}

/** gpt-image-2 是图片模型,zhiyunai/Azure 只支持 Images 接口 —— 客户用 /v1/chat/completions
 *  调它会被上游 400「The requested operation is unsupported」。这里把 chat 请求翻成
 *  /v1/images/{generations,edits}(messages 带 image_url → edits,否则 generations),出图存图床
 *  后包成 chat.completion 回复(content = markdown 图 url),与 Gemini 生图(handleGeminiImage)一致。
 *  计费照常由 new-api 按该 images 调用扣(token 计费)。stream:true 同 Gemini 返回非流 JSON。 */
async function handleGptImageChat(
    req: NextRequest,
    body: JsonRecord,
    model: string,
    cap: CaptureCtx | null = null,
): Promise<NextResponse> {
    let contents: Array<{ role: string; parts: GeminiInputPart[] }>;
    try {
        contents = await toGeminiContents(body.messages);
    } catch (e) {
        if (e instanceof ImageUrlError)
            return imageError(e.message, 400, cap, { code: 'invalid_image', param: 'image' });
        throw e;
    }
    const parts = contents.flatMap((c) => c.parts);
    const prompt = parts
        .map((p) => ('text' in p ? p.text : ''))
        .filter(Boolean)
        .join(' ')
        .trim();
    const inputImages = parts.flatMap((p) => ('inlineData' in p ? [p.inlineData] : []));
    if (!prompt && inputImages.length === 0) {
        return imageError('messages 里需要文字 prompt 或图片', 400, cap, { param: 'prompt' });
    }

    // 旧变体名(gpt-image-2-4k 等)→ gpt-image-2 + 对应像素 size(未显式给 size 时)
    const variant = gptImageVariant(model);
    const effModel = variant ? variant.base : model;
    // chat 形态一般不带 size;带了就认像素 size,或把比例("16:9")翻成像素,其余走变体 / 上游默认。
    const sizeRaw = (typeof body.size === 'string' ? body.size : '').trim();
    let size: string | undefined;
    if (/^\d{2,4}x\d{2,4}$/.test(sizeRaw)) size = sizeRaw;
    else if (ASPECT_RATIO_RE.test(sizeRaw)) size = aspectToPixelSize(sizeRaw) ?? undefined;
    if (!size && variant) size = variant.size;
    const quality = typeof body.quality === 'string' ? body.quality : undefined;

    let upstream: Response;
    if (inputImages.length > 0) {
        // messages 带 image_url → 图生图 edits(multipart)
        const form = new FormData();
        form.append('model', effModel);
        form.append('prompt', prompt || 'edit the image');
        if (size) form.append('size', size);
        if (quality) form.append('quality', quality);
        for (const img of inputImages) {
            form.append(
                'image',
                new Blob([Buffer.from(img.data, 'base64')], { type: img.mimeType || 'image/png' }),
                'image.png',
            );
        }
        upstream = await gptImageUpstreamWithSizeRetry(req, form, null, '');
    } else {
        // 纯文字 → 文生图 generations(JSON)
        const genBody: JsonRecord = { model: effModel, prompt };
        if (size) genBody.size = size;
        if (quality) genBody.quality = quality;
        upstream = await gptImageUpstreamWithSizeRetry(req, null, genBody, '');
    }

    if (!upstream.ok) {
        // 上游错误:脱敏(隐藏 adobe 等来源)后透传 status(审核类恒 400);内部 reqlog 记原文
        const errText = await upstream.text();
        let errJson: JsonRecord | null = null;
        try {
            errJson = JSON.parse(errText) as JsonRecord;
        } catch {
            errJson = null;
        }
        if (cap) captureJsonResponse(cap, upstream.status, errJson ?? { _raw: errText.slice(0, 500) });
        const sanitized = normalizeImageError(errText, upstream.status);
        const errHeaders: Record<string, string> = { 'content-type': 'application/json' };
        if (sanitized.retryAfter) errHeaders['retry-after'] = String(sanitized.retryAfter);
        return new NextResponse(sanitized.body, { status: sanitized.status, headers: errHeaders });
    }
    const data = (await upstream.json().catch(() => null)) as {
        data?: Array<{ b64_json?: string; url?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
    } | null;
    const item = data?.data?.[0];

    let content: string;
    let stored: StoredImage | null = null;
    if (item?.b64_json) {
        // 先剥 adobe(Firefly)C2PA 元数据(azure/gemini 不含标识 → 字节原样),再走
        // 客户 OSS → 平台 R2 → data URL 三级降级(同 handleGeminiImage)
        const rawB64 = stripAdobeImageMetadataB64(item.b64_json);
        stored = await storeGeneratedImage(req, Buffer.from(rawB64, 'base64'), 'image/png', rawB64);
        content = `![image](${stored.url})`;
    } else if (item?.url) {
        // 上游返 url(直连 adobe 渠道等):拉下来剥 C2PA + 转存,绝不透传上游 url(带 adobe 凭证)。
        // 拉取失败(极少)才退回上游 url —— 不静默丢图。
        stored = await rehostStrippedImageUrl(req, item.url);
        content = `![image](${stored?.url ?? item.url})`;
    } else {
        return imageError('upstream returned no image', 500, cap, { type: 'server_error' });
    }

    const usage = data?.usage ?? {};
    const openaiResp = {
        id: `chatcmpl-${Date.now()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: {
            prompt_tokens: usage.input_tokens ?? 0,
            completion_tokens: usage.output_tokens ?? 0,
            total_tokens: usage.total_tokens ?? 0,
        },
    };
    const respHeaders: Record<string, string> = { 'X-Silkroadai-Translated': 'gpt-image-chat' };
    if (stored?.ossFallback) respHeaders['X-Silkroadai-Oss-Fallback'] = 'yes';
    if (stored?.r2Fallback) respHeaders['X-Silkroadai-R2-Fallback'] = 'yes';
    if (cap) captureJsonResponse(cap, 200, openaiResp, hostedRefs(stored));
    return NextResponse.json(openaiResp, { status: 200, headers: respHeaders });
}

/** gpt-4o-image(zhiyunai chat 生图)返回 markdown 里的 `pro.filesystem.site` CDN 链接(会过期)。
 *  这里强制非流拿到完整响应 → 把图转存到客户 OSS / 平台 R2(复用 storeGeneratedImage)→ 把内容里所有
 *  CDN 链接换成我们的稳定 url。取图失败则保留原链接(客户仍拿得到图,不阻断)。计费不变(new-api 按
 *  chat token 扣)。stream:true 合成单 chunk SSE 返回。 */
async function handleGpt4oImageChat(
    req: NextRequest,
    body: JsonRecord,
    model: string,
    cap: CaptureCtx | null = null,
): Promise<NextResponse> {
    const wantStream = body.stream === true;
    let upstream: Response;
    try {
        upstream = await fetch(`${NEWAPI_BASE_URL}/v1/chat/completions`, {
            method: 'POST',
            headers: jsonForwardHeaders(req),
            body: JSON.stringify({ ...body, stream: false }), // 非流才能取出 url 转存
        });
    } catch (e) {
        return imageError(`upstream request failed: ${e instanceof Error ? e.message : String(e)}`, 500, cap, {
            type: 'server_error',
        });
    }
    if (!upstream.ok) return cap ? captureResponse(cap, upstream) : passthroughResponse(upstream);

    const data = (await upstream.json().catch(() => null)) as JsonRecord | null;
    const msg = (data?.choices as Array<{ message?: { content?: unknown } }> | undefined)?.[0]?.message;
    const content = typeof msg?.content === 'string' ? msg.content : '';

    const urls = [...content.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => m[1]);
    let newContent = content;
    let refs: string[] = [];
    const respHeaders: Record<string, string> = { 'X-Silkroadai-Translated': 'gpt-4o-image-rehost' };
    if (urls.length > 0) {
        try {
            const imgResp = await fetch(urls[0], { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
            if (imgResp.ok) {
                const buf = Buffer.from(await imgResp.arrayBuffer());
                const mime = imgResp.headers.get('content-type')?.split(';')[0] || 'image/png';
                const stored = await storeGeneratedImage(req, buf, mime, buf.toString('base64'));
                // 内容里所有 pro.filesystem.site 链接(图片 + 下载)统一换成我们的稳定 url
                newContent = content.replace(/https?:\/\/pro\.filesystem\.site\/[^)\s"'\]]+/g, stored.url);
                refs = hostedRefs(stored);
                if (stored.ossFallback) respHeaders['X-Silkroadai-Oss-Fallback'] = 'yes';
                if (stored.r2Fallback) respHeaders['X-Silkroadai-R2-Fallback'] = 'yes';
            } else {
                respHeaders['X-Silkroadai-Rehost'] = `skipped-${imgResp.status}`; // 保留原链接
            }
        } catch {
            respHeaders['X-Silkroadai-Rehost'] = 'failed'; // 取图失败 → 保留原链接,不阻断
        }
    }
    if (msg) msg.content = newContent;

    if (cap) captureJsonResponse(cap, 200, (data ?? {}) as JsonRecord, refs);
    if (wantStream) {
        const chunk = {
            id: (data?.id as string) ?? `chatcmpl-${Date.now()}`,
            object: 'chat.completion.chunk',
            created: (data?.created as number) ?? Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, delta: { role: 'assistant', content: newContent }, finish_reason: 'stop' }],
        };
        respHeaders['content-type'] = 'text/event-stream';
        return new NextResponse(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
            status: 200,
            headers: respHeaders,
        });
    }
    // 非流式:zhiyunai 逆向上游的 finish_reason 可能漏非标值,归一后再返
    // (本分支不走 forwardToNewApi,归一入口覆盖不到,这里自己补)
    if (data) normalizeChoices(data);
    return NextResponse.json(data ?? {}, { status: 200, headers: respHeaders });
}

/** 上游 images URL 的 query:剥掉 portal 自有参数(strict;async/webhook 在异步分支已剥,
 *  这里兜底再剥一次),其余原样保留 —— 别把我们的开关漏给上游当未知参数。 */
function upstreamImageSearch(search: string): string {
    if (!search) return '';
    const sp = new URLSearchParams(search);
    sp.delete('strict');
    sp.delete('async');
    sp.delete('webhook');
    const s = sp.toString();
    return s ? `?${s}` : '';
}

/** 非 Gemini 图片(gpt-image-2 等)multipart 转发 → 返回【原始】响应供 reshape。
 *  req.body 已被 formData() 消费,转发已解析的 FormData;删原 content-type 让 fetch
 *  按重建 FormData 重生 boundary。 */
function fetchUpstreamMultipart(req: NextRequest, form: FormData, path: string, search: string): Promise<Response> {
    const headers = forwardHeaders(req);
    headers.delete('content-type');
    return fetch(`${NEWAPI_BASE_URL}/v1${path}${upstreamImageSearch(search)}`, {
        method: 'POST',
        headers,
        body: form,
        signal: AbortSignal.timeout(UPSTREAM_IMAGE_TIMEOUT_MS), // 600s,对齐 Caddy(否则 undici 默认 300s → 扣费无图)
    });
}

/** 非 Gemini 图片 JSON 转发 → 返回【原始】响应供 reshape(CT 强制 json)。 */
function fetchUpstreamJson(req: NextRequest, body: JsonRecord, path: string, search: string): Promise<Response> {
    return fetch(`${NEWAPI_BASE_URL}/v1${path}${upstreamImageSearch(search)}`, {
        method: 'POST',
        headers: jsonForwardHeaders(req),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(UPSTREAM_IMAGE_TIMEOUT_MS), // 600s,对齐 Caddy(否则 undici 默认 300s → 扣费无图)
    });
}

/** JSON 形态的输入图引用。官方 /images/edits 的 JSON schema(2026-02 起,developers.openai.com 2026-09 实读):
 *  `images: [{ image_url | file_id }]`、`mask: { image_url | file_id }`,"Provide exactly one of image_url or file_id";
 *  `image_url` = 完整 URL 或 base64 data URL。我们早先的自家扩展 `image` / `image_url`(URL / data URL 字符串
 *  或数组)继续兼容。客户按官方形态发 `images[]` 曾被 #475 的缺图校验 400、适配器直连时 503(2026-09-20 事故)。 */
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
        const o = v as JsonRecord;
        // 官方 { image_url: "..." } / { file_id: "..." };兼容 chat 多模态风格 { image_url: { url } } / { url }
        const nested = o.image_url && typeof o.image_url === 'object' ? (o.image_url as JsonRecord).url : undefined;
        const url = [o.image_url, nested, o.url].find((x) => typeof x === 'string' && x.trim());
        if (typeof url === 'string') out.push({ url: url.trim() });
        else if (typeof o.file_id === 'string' && o.file_id.trim()) out.push({ fileId: o.file_id.trim() });
    }
}

/** body 里所有输入图引用(官方 `images` 优先,再自家 `image` / `image_url`),按出现顺序。 */
function jsonImageRefs(body: JsonRecord): JsonImageRef[] {
    const out: JsonImageRef[] = [];
    for (const key of ['images', 'image', 'image_url']) collectJsonImageRefs(body[key], out);
    return out;
}

/** 官方 `file_id`:客户经 /v1/files 上传的文件(同 Batch 线,`resolveUserIdFromAuthHeader` 反查 user 守 IDOR)。 */
async function fileIdToInlinePart(fileId: string, req: NextRequest): Promise<{ mimeType: string; data: string }> {
    const userId = await resolveUserIdFromAuthHeader(req.headers.get('authorization'));
    const row = userId ? await getFile(fileId, userId) : null;
    if (!row) throw new ImageUrlError(`file_id not found: ${fileId.slice(0, 100)}`);
    const buf = Buffer.from(row.content);
    if (buf.byteLength > IMAGE_FETCH_MAX_BYTES)
        throw new ImageUrlError(`file_id too large: ${buf.byteLength} bytes (max ${IMAGE_FETCH_MAX_BYTES})`);
    return { mimeType: sniffImageMime(buf), data: buf.toString('base64') };
}

async function resolveJsonImageRef(
    ref: JsonImageRef,
    req: NextRequest,
): Promise<{ mimeType: string; data: string } | null> {
    if ('fileId' in ref) return fileIdToInlinePart(ref.fileId, req);
    const part = await imageUrlToInlinePart(ref.url);
    return 'inlineData' in part ? part.inlineData : null;
}

/** 从 JSON body 解出输入图字节(URL / data URL 经 imageUrlToInlinePart:SSRF 守门 + 大小上限;file_id 查库)。 */
async function extractJsonInputImages(
    body: JsonRecord,
    req: NextRequest,
): Promise<Array<{ mimeType: string; data: string }>> {
    const out: Array<{ mimeType: string; data: string }> = [];
    for (const ref of jsonImageRefs(body)) {
        const img = await resolveJsonImageRef(ref, req);
        if (img) out.push(img);
    }
    return out;
}

/** 收集 multipart 里的所有输入图文件 —— 按【是不是文件】而不是【字段名】判定。
 *  历史上只认 `image`,后来加了 `image[]`/`image[N]`(#192→#198,客户各种 SDK 的多图约定各不相同,
 *  漏一个就把参考图当文生图重画、客户报「不识图」)。字段名黑名单永远追不完,直接收所有文件部件:
 *  images 接口里带文件 = 必然是要改图(edits),不存在「传了文件却当文生图忽略」的合法场景。
 *  这里只判断是否有参考图。官 K 多图的字段名在发往 /images/edits 前统一处理。 */
function formImageFiles(form: FormData): File[] {
    const files: File[] = [];
    for (const [k, v] of form.entries()) {
        // 官方 edits 的 `mask` 是蒙版不是输入图:不参与 edits/generations 分流判定、
        // 也不做尺寸重试的基准(之前 mask 排在 image 前会按蒙版尺寸重试)。仍随 form 原样转发上游。
        if (k === 'mask') continue;
        if (v instanceof File && v.size > 0) files.push(v);
    }
    return files;
}

/** Seedream multipart(OpenAI SDK `images.edit` 形)→ JSON:文本字段原样(n / seed / guidance_scale 转数,
 *  watermark / layer_decomposition / web_search 'true'/'false' 转布尔),文件(image / image[] / image[N],
 *  mask 忽略)→ data URL 按序进 `image[]`;字符串形的 image / image_url(s) 视作 URL 一并收。
 *  适配器只收 JSON /images/generations,图生图靠 image 字段(URL / base64 都吃)。 */
async function seedreamFormToJson(form: FormData): Promise<JsonRecord> {
    const body: JsonRecord = {};
    const images: string[] = [];
    const NUM = new Set(['n', 'seed', 'guidance_scale']);
    const BOOL = new Set(['watermark', 'layer_decomposition', 'web_search']);
    const IMG = new Set(['image', 'image[]', 'images', 'image_url', 'image_urls']);
    for (const [k, v] of form.entries()) {
        if (v instanceof File) {
            if (k === 'mask' || v.size === 0) continue;
            const buf = Buffer.from(await v.arrayBuffer());
            if (buf.byteLength > IMAGE_FETCH_MAX_BYTES)
                throw new ImageUrlError(`image too large: ${buf.byteLength} bytes (max ${IMAGE_FETCH_MAX_BYTES})`);
            images.push(`data:${v.type || 'image/png'};base64,${buf.toString('base64')}`);
            continue;
        }
        const s = String(v);
        if (IMG.has(k) || /^image\[\d+\]$/.test(k)) {
            if (s.trim()) images.push(s.trim());
        } else if (NUM.has(k)) {
            body[k] = Number(s);
        } else if (BOOL.has(k)) {
            body[k] = s.toLowerCase() === 'true';
        } else {
            body[k] = s;
        }
    }
    if (images.length > 0) body.image = images;
    return body;
}

/** 官 K 直连不接受重复的 image。JSON、chat 和 multipart 共用此出口。
 *  只对需要修正的多图请求查分组，不依赖原生流式开关。按原顺序转存 File 引用，保留 mask 和其他字段。 */
async function forwardGptImageEdits(req: NextRequest, form: FormData, search: string): Promise<Response> {
    const bare = form.getAll('image').filter((v) => v instanceof File).length;
    if (bare > 0 && (bare > 1 || form.getAll('image[]').some((v) => v instanceof File))) {
        const group = await resolveKeyGroup(req.headers.get('authorization'));
        if (group === 'oai高价官k渠道') {
            const normalized = new FormData();
            for (const [key, value] of form) {
                normalized.append(key === 'image' && value instanceof File ? 'image[]' : key, value);
            }
            return fetchUpstreamMultipart(req, normalized, '/images/edits', search);
        }
    }
    return fetchUpstreamMultipart(req, form, '/images/edits', search);
}

/** gpt-image 统一分流:按【有无输入图】把请求路由到上游 /images/edits(有图,multipart)或
 *  /images/generations(无图,JSON),与客户调用的 path 无关 —— 文生图 / 图生图可发同一路径,
 *  代理据输入图分流,并按需在 JSON↔multipart 间转换(保留 n / quality / output_format 等透传字段)。
 *  两条入口:multipart 传 form、JSON 传 body(另一个传 null)。现有单独接口不受影响:
 *  文生图(JSON 无图)→ generations、图生图(multipart 有图)→ edits,与今天行为一致。 */
async function gptImageUpstream(
    req: NextRequest,
    form: FormData | null,
    body: JsonRecord | null,
    search: string,
): Promise<Response> {
    if (form) {
        const imageFiles = formImageFiles(form);
        if (imageFiles.length > 0) {
            // 蒙版尺寸必须与第一张输入图一致:上游会拒,但文案不在适配器终态白名单 → failover → 客户 503
            const maskFile = form.get('mask');
            if (maskFile instanceof Blob && maskFile.size > 0) {
                const maskBytes = Buffer.from(await maskFile.arrayBuffer());
                const fmtErr = maskFormatError(maskBytes);
                if (fmtErr) throw new MaskImageError(fmtErr);
                const dimErr = maskDimensionError(
                    imageDimensions(maskBytes),
                    imageDimensions(Buffer.from(await imageFiles[0].arrayBuffer())),
                );
                if (dimErr) throw new MaskImageError(dimErr);
            }
            // auto 一律交给适配器按官方语义定尺寸并计费(2.0 第 4 批 #477;2.5 官方实测后 2026-09-19 同样下沉:
            // generations 缺省 1254²、edits 跟输入图)。代理层不再改写 size。
            return forwardGptImageEdits(req, form, search);
        }
        // 无图 → 文生图 generations(上游要 JSON):把 form 文本字段搬进 JSON
        const j: JsonRecord = {};
        for (const [k, v] of form.entries()) if (typeof v === 'string') j[k] = v;
        foldSvgFormFields(j);
        coerceImageIntFields(j);
        if (j.stream === 'true') j.stream = true; // 原生流式分组才会带(其余分组 normalize 已剥);JSON 里必须是布尔
        return fetchUpstreamJson(req, j, '/images/generations', search);
    }
    const b = body ?? {};
    const imgs = await extractJsonInputImages(b, req);
    if (imgs.length === 0) return fetchUpstreamJson(req, b, '/images/generations', search);
    // 有图 → 图生图 edits(上游要 multipart):JSON 标量字段搬进 form + 图片作为文件部件
    const f = new FormData();
    for (const [k, v] of Object.entries(b)) {
        if (k === 'image' || k === 'image_url' || k === 'images' || k === 'mask') continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') f.append(k, String(v));
    }
    // svg 是对象,multipart 里官方要 svg[model] 形态(ch325 实测;整段 JSON 串会 400 invalid_type)
    if (b.svg && typeof b.svg === 'object' && !Array.isArray(b.svg)) {
        for (const [k, v] of Object.entries(b.svg as JsonRecord)) {
            if (typeof v === 'string' || typeof v === 'number') f.append(`svg[${k}]`, String(v));
            else if (v && typeof v === 'object' && !Array.isArray(v))
                for (const [kk, vv] of Object.entries(v as JsonRecord))
                    if (typeof vv === 'string' || typeof vv === 'number') f.append(`svg[${k}][${kk}]`, String(vv));
        }
    }
    for (const img of imgs) {
        f.append(
            'image',
            new Blob([Buffer.from(img.data, 'base64')], { type: img.mimeType || 'image/png' }),
            'image.png',
        );
    }
    // 官方 edits 的 mask:JSON 形是 { image_url | file_id } 对象(自家扩展也收 data URL / http(s) URL 字符串)
    // → 转成文件部件。(此前被当标量文本 append 进 form,上游实际收不到蒙版、静默整图重绘。)
    const maskRefs: JsonImageRef[] = [];
    collectJsonImageRefs(b.mask, maskRefs);
    if (maskRefs.length > 0) {
        let mask: { mimeType: string; data: string } | null;
        try {
            mask = await resolveJsonImageRef(maskRefs[0], req);
        } catch (e) {
            if (e instanceof ImageUrlError) throw new MaskImageError(`mask: ${e.message}`);
            throw e;
        }
        if (!mask) throw new MaskImageError('mask: could not be resolved to an image');
        const maskBuf = Buffer.from(mask.data, 'base64');
        const fmtErr = maskFormatError(maskBuf);
        if (fmtErr) throw new MaskImageError(fmtErr);
        const dimErr = maskDimensionError(
            imageDimensions(maskBuf),
            imageDimensions(Buffer.from(imgs[0].data, 'base64')),
        );
        if (dimErr) throw new MaskImageError(dimErr);
        f.append('mask', new Blob([maskBuf], { type: mask.mimeType || 'image/png' }), 'mask.png');
    }
    return forwardGptImageEdits(req, f, search);
}

/** 输入图尺寸 → 最近的合法 gpt-image 像素 size(从 GPT_IMAGE_ASPECT_SIZE 表按宽高比挑最近的)。 */
function gptImageSizeFromInput(w: number, h: number): string {
    if (!(w > 0 && h > 0)) return DEFAULT_GPT_IMAGE_SIZE;
    const target = w / h;
    let best = DEFAULT_GPT_IMAGE_SIZE;
    let bestDiff = Infinity;
    for (const px of Object.values(GPT_IMAGE_ASPECT_SIZE)) {
        const m = /^(\d+)x(\d+)$/.exec(px);
        if (!m) continue;
        const diff = Math.abs(Number(m[1]) / Number(m[2]) - target);
        if (diff < bestDiff) {
            bestDiff = diff;
            best = px;
        }
    }
    return best;
}

/** 尺寸重试用的明确 size:有输入图(图生图)→ 读第一张输入图尺寸选最近合法 WxH(改竖图出竖图,
 *  不强行方图);无输入图(文生图)/ 读不出尺寸 → 1024²。 */
async function gptImageFallbackSize(req: NextRequest, form: FormData | null, body: JsonRecord | null): Promise<string> {
    let dims: { w: number; h: number } | null = null;
    if (form) {
        const files = formImageFiles(form);
        if (files.length) dims = imageDimensions(Buffer.from(await files[0].arrayBuffer()));
    } else if (body) {
        const imgs = await extractJsonInputImages(body, req);
        if (imgs.length) dims = imageDimensions(Buffer.from(imgs[0].data, 'base64'));
    }
    return dims ? gptImageSizeFromInput(dims.w, dims.h) : DEFAULT_GPT_IMAGE_SIZE;
}

/** gpt-image 上游调用 + 尺寸重试:先按客户【原始】size(可能是 auto / 缺省)发上游 —— 直签渠道
 *  (zhiyunai/ch44)收 auto 照旧,体验完全不变。仅当上游回 "size must use <width>x<height>"
 *  (只有候补 Adobe/ch83 这样)→ 补一个明确 size 重试一次(edits 跟随输入图、文生图 1024²)。
 *  内容安全 / 上游饱和等其它错误不重试 —— 归一化只在 adobe 那条路发生。 */
async function gptImageUpstreamWithSizeRetry(
    req: NextRequest,
    form: FormData | null,
    body: JsonRecord | null,
    search: string,
): Promise<Response> {
    const first = await gptImageUpstream(req, form, body, search);
    if (first.ok) return first;
    const errText = await first.text();
    if (!/size must use/i.test(errText)) {
        // 非尺寸格式错(含内容安全 / 上游饱和)→ 不重试,重建 Response 供上层 reshape/脱敏读取。
        // 保留原响应头(x-new-api-version 等),仅剥 content-encoding/length —— text() 已解压,原值会失配。
        const h = new Headers(first.headers);
        h.delete('content-encoding');
        h.delete('content-length');
        return new Response(errText, { status: first.status, headers: h });
    }
    const explicit = await gptImageFallbackSize(req, form, body);
    if (form) form.set('size', explicit);
    else if (body) body.size = explicit;
    return gptImageUpstream(req, form, body, search);
}

/** 客户 key 所在分组能不能调到作者模型。/v1/models 拿不到(网络 / 非 2xx)→ null,不拦。 */
async function svgAuthorModelAvailable(req: NextRequest, model: string): Promise<boolean | null> {
    try {
        const headers = forwardHeaders(req);
        headers.delete('content-type');
        const r = await fetch(`${NEWAPI_BASE_URL}/v1/models`, { headers, signal: AbortSignal.timeout(10_000) });
        if (!r.ok) return null;
        const j = (await r.json()) as { data?: Array<{ id?: unknown }> };
        if (!Array.isArray(j.data)) return null;
        return j.data.some((m) => m.id === model);
    } catch {
        return null;
    }
}

/** 参考图请求:去掉 SVG 专有字段,改出 png;透明背景交给作者模型处理(适配器线不一定出得了透明 png)。 */
function svgReferenceRequest(
    form: FormData | null,
    body: JsonRecord | null,
    dropBackground: boolean,
): { form: FormData | null; body: JsonRecord | null } {
    const skip = (k: string) =>
        k === 'output_format' ||
        k === 'output_compression' ||
        k.startsWith('svg[') ||
        k === 'svg' ||
        (dropBackground && k === 'background');
    if (form) {
        const f = new FormData();
        for (const [k, v] of form.entries()) if (!skip(k)) f.append(k, v);
        f.set('output_format', 'png');
        return { form: f, body: null };
    }
    const b: JsonRecord = {};
    for (const [k, v] of Object.entries(body ?? {})) if (!skip(k)) b[k] = v;
    b.output_format = 'png';
    return { form: null, body: b };
}

const SVG_AUTHOR_ATTEMPTS = 2;

/** gpt-image-2.6 SVG。先原样发上游:官 key 分组原生支持,直接用上游结果。适配器线(ch326 / ch327)会立即回
 *  「Invalid value: 'svg'」,这时改走官方同款两步:用客户自己的 key 出一张 png 参考图,再让 svg.model 照着写
 *  SVG(@/lib/image/svg-author)。两步都经 new-api、按客户分组倍率各计一笔;响应拼成官方形,
 *  usage = 参考图 token,svg_usage = 作者模型 token。 */
async function gptImage26SvgUpstream(
    req: NextRequest,
    form: FormData | null,
    body: JsonRecord | null,
    search: string,
): Promise<Response> {
    const native = await gptImageUpstreamWithSizeRetry(req, form, body, search);
    if (native.ok || native.status !== 400) return native;
    const nativeText = await native.text();
    if (!isNativeSvgUnsupported(nativeText))
        return new Response(nativeText, { status: native.status, headers: native.headers });

    const fields: JsonRecord = {};
    if (form) {
        for (const [k, v] of form.entries()) if (typeof v === 'string') fields[k] = v;
        foldSvgFormFields(fields);
    } else Object.assign(fields, body);
    const params = readSvgAuthorParams(fields.svg);
    const effortErr = svgEffortError(params.effort);
    if (effortErr) throw new SvgAuthorError(effortErr, 400, 'svg.reasoning.effort', 'invalid_value');
    if ((await svgAuthorModelAvailable(req, params.model)) === false)
        throw new SvgAuthorError(
            `The model '${params.model}' is not available for SVG generation.`,
            400,
            'svg.model',
            'model_not_found',
        );
    const prompt = typeof fields.prompt === 'string' ? fields.prompt : '';
    const background = normalizeSvgBackground(typeof fields.background === 'string' ? fields.background : '');
    const startedAt = Date.now();

    // ---- 第一步:参考图(照常按图片计费)----
    const refReq = svgReferenceRequest(form, body, background === 'transparent');
    const ref = await gptImageUpstreamWithSizeRetry(req, refReq.form, refReq.body, search);
    if (!ref.ok) return ref;
    const refText = await ref.text();
    const refHeaders = new Headers(ref.headers);
    refHeaders.delete('content-encoding');
    refHeaders.delete('content-length');
    let refJson: JsonRecord;
    try {
        refJson = JSON.parse(refText) as JsonRecord;
    } catch {
        return new Response(refText, { status: ref.status, headers: refHeaders });
    }
    const item = Array.isArray(refJson.data) ? (refJson.data[0] as JsonRecord | undefined) : undefined;
    let refB64 = typeof item?.b64_json === 'string' ? item.b64_json : '';
    if (!refB64 && typeof item?.url === 'string')
        refB64 = (await fetchStrippedImage(item.url))?.toString('base64') ?? '';
    if (!refB64) return new Response(refText, { status: ref.status, headers: refHeaders });
    const refBuf = Buffer.from(refB64, 'base64');
    const sized = /^(\d+)x(\d+)$/.exec(typeof refJson.size === 'string' ? refJson.size : '');
    const dims =
        imageDimensions(refBuf) ?? (sized ? { w: Number(sized[1]), h: Number(sized[2]) } : { w: 1024, h: 1024 });

    // ---- 第二步:作者模型写 SVG(按客户分组里的 GPT 文本渠道计费)----
    const authorBody = JSON.stringify(
        buildSvgAuthorBody({
            params,
            prompt,
            w: dims.w,
            h: dims.h,
            background,
            referenceB64: refB64,
            referenceMime: sniffImageMime(refBuf),
        }),
    );
    for (let attempt = 1; attempt <= SVG_AUTHOR_ATTEMPTS; attempt++) {
        let r: Response;
        try {
            r = await fetch(`${NEWAPI_BASE_URL}/v1/chat/completions`, {
                method: 'POST',
                headers: jsonForwardHeaders(req),
                body: authorBody,
                signal: AbortSignal.timeout(UPSTREAM_IMAGE_TIMEOUT_MS),
            });
        } catch (e) {
            console.warn('[svg-author] request failed', { attempt, err: e instanceof Error ? e.message : String(e) });
            continue;
        }
        const t = await r.text();
        if (!r.ok) {
            // 4xx(余额不足、模型参数不收等)换一次也一样 → 不重试,交给图片错误归一后告诉客户
            if (r.status < 500 && r.status !== 429) return new Response(t, { status: r.status, headers: r.headers });
            console.warn('[svg-author] upstream error', { attempt, status: r.status, body: t.slice(0, 300) });
            continue;
        }
        let chat: JsonRecord;
        try {
            chat = JSON.parse(t) as JsonRecord;
        } catch {
            console.warn('[svg-author] non-json reply', { attempt });
            continue;
        }
        const choice = (chat.choices as Array<{ message?: { content?: unknown }; finish_reason?: unknown }>)?.[0];
        const content = typeof choice?.message?.content === 'string' ? choice.message.content : '';
        const svg = extractSvg(content);
        const why = !svg ? 'no svg' : (svgSafetyError(svg) ?? ((await svgRenders(svg)) ? null : 'unrenderable'));
        if (!svg || why) {
            console.warn('[svg-author] rejected output', { attempt, why, finish: choice?.finish_reason });
            continue;
        }
        const out: JsonRecord = {
            created: typeof refJson.created === 'number' ? refJson.created : Math.floor(Date.now() / 1000),
            background:
                background === 'auto' ? (svgPaintsCanvas(svg, dims.w, dims.h) ? 'opaque' : 'transparent') : background,
            data: [{ b64_json: Buffer.from(svg).toString('base64') }],
            output_format: 'svg',
            quality: refJson.quality,
            size: typeof refJson.size === 'string' ? refJson.size : `${dims.w}x${dims.h}`,
            usage: refJson.usage,
            svg_usage: toSvgUsage(chat, params.model),
        };
        console.log('[svg-author] ok', {
            author: params.model,
            effort: params.effort,
            attempt,
            ms: Date.now() - startedAt,
            bytes: Buffer.byteLength(svg),
        });
        refHeaders.set('content-type', 'application/json');
        return new Response(JSON.stringify(out), { status: 200, headers: refHeaders });
    }
    throw new SvgAuthorError(
        'The server had an error while generating the SVG. Please retry your request.',
        502,
        null,
        null,
        'server_error',
    );
}

/** OpenAI gpt-image 用像素 size,不认 aspect_ratio / 比例串("16:9")—— 客户传比例时上游静默
 *  出方图(实测 aspect_ratio:"16:9" → 1254×1254 方图;size:"16:9" → 400)。把常见比例折成
 *  ~1MP 像素 size(zhiyunai 接受任意 WxH);表外比例按 1MP 等比折算、取整到 16。 */
const GPT_IMAGE_ASPECT_SIZE: Record<string, string> = {
    '1:1': '1024x1024',
    '3:2': '1536x1024',
    '2:3': '1024x1536',
    '4:3': '1152x896',
    '3:4': '896x1152',
    '5:4': '1120x896',
    '4:5': '896x1120',
    '16:9': '1536x864',
    '9:16': '864x1536',
    '21:9': '1536x672',
    '9:21': '672x1536',
    '2:1': '1408x704',
    '1:2': '704x1408',
};
const ASPECT_RATIO_RE = /^(\d{1,2}):(\d{1,2})$/;
/** gpt-image 尺寸重试的兜底默认(文生图、或读不出输入图尺寸时用)。 */
const DEFAULT_GPT_IMAGE_SIZE = '1024x1024';
function aspectToPixelSize(ratio: string): string | null {
    const fixed = GPT_IMAGE_ASPECT_SIZE[ratio];
    if (fixed) return fixed;
    const m = ASPECT_RATIO_RE.exec(ratio);
    if (!m) return null;
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (!w || !h) return null;
    const k = Math.sqrt((1024 * 1024) / (w * h));
    const px = (x: number) => Math.min(2048, Math.max(512, Math.round((x * k) / 16) * 16));
    return `${px(w)}x${px(h)}`;
}
/** 从 aspect_ratio 或比例形态的 size 取出比例 → 对应像素 size;无比例 → null。 */
function ratioToSize(aspectRatio: string, size: string): string | null {
    const ar = aspectRatio.trim();
    const sz = size.trim();
    const ratio = ASPECT_RATIO_RE.test(ar) ? ar : ASPECT_RATIO_RE.test(sz) ? sz : '';
    return ratio ? aspectToPixelSize(ratio) : null;
}
/** 走 gpt-image(OpenAI Images 契约、zhiyunai 上游)那套适配的模型:官方 `gpt-image*` +
 *  我们自设的 `az-gpt-image*` 别名(如 az-gpt-image-2 ¥2.2,new-api model_mapping 翻成 gpt-image-2 发上游)。
 *  这些都要在代理层做同样的适配(剥 response_format / 比例转 size / n 强转 / image[] / 图床 / chat 翻译)。 */
function isGptImageModel(model: string): boolean {
    return model.startsWith('gpt-image') || model.startsWith('az-gpt-image');
}
/** gpt-image-2.6 flare / sunburst。多数分组走 image-adapter25(xhigh / max 由适配器用 high 出图,回显计费按请求档),
 *  官 key 分组直连上游。只认这两个名:`-c` 等后缀变体是别的渠道。 */
function isGptImage26Model(model: string): boolean {
    return model === 'gpt-image-2.6-flare' || model === 'gpt-image-2.6-sunburst';
}
/** gpt-image-2.5 系(flare / sunburst):quality 官方枚举扩成 5 档(+xhigh / max),走独立的
 *  image-adapter25。此处只影响入参校验与响应回显的枚举门控;gpt-image-2 路径零变化。2.6 也收这 5 档。 */
function isGptImage25Model(model: string): boolean {
    return model.startsWith('gpt-image-2.5') || isGptImage26Model(model);
}
/** 旧 czeq SKU 名 gpt-image-2-{1,2,4}k 只是别名(zhiyunai 上游只有 gpt-image-2 一个模型,分辨率靠
 *  size 像素控制)→ 翻成 gpt-image-2 + 对应像素 size(1k→1024² / 2k→2048² / 4k→3840x2160)。
 *  az- 前缀别名(az-gpt-image-2-4k 等)同样翻:base 保留 az- 前缀(new-api 按 az 名计费/映射)。
 *  返回 null = 非变体名。 */
function gptImageVariant(model: string): { base: string; size: string } | null {
    const m = /^((?:az-)?gpt-image-2)-([124])[kK]$/.exec(model);
    if (!m) return null;
    const size = m[2] === '1' ? '1024x1024' : m[2] === '2' ? '2048x2048' : '3840x2160';
    return { base: m[1], size };
}
/** OpenAI images 的整型字段(n / output_compression / GIF 帧参数)—— 客户端可能发成字符串(`"n":"1"`),
 *  或 multipart→JSON 转换把 form 值(恒字符串)搬进 JSON —— new-api 按 uint 解析 JSON 会 500
 *  `cannot unmarshal string into Go struct field Alias.n of type uint`。就地把纯数字字符串强转成数字。 */
function coerceImageIntFields(obj: JsonRecord): void {
    for (const k of ['n', 'output_compression', 'frame_count', 'frame_duration_ms', 'partial_images']) {
        const v = obj[k];
        if (typeof v === 'string' && /^\d+$/.test(v.trim())) obj[k] = Number(v.trim());
    }
}
/** 官方 n 取值 = 1-10 的整数(空/缺省合法;字符串数字在 coerce 后到这)。非法 → 400 文案,合法 → null。
 *  代理层不校验的话 `n:1000` 会原样打上游(适配器渠道才 clamp 10,直连渠道全靠上游自觉)。 */
/** gpt-image 官方入参校验(2026-09-17 官方 key 逐条实测文案 / type / param / code;只收录实测过的项):
 *  - style → 400 unknown_parameter;input_fidelity → 400 invalid_input_fidelity_model(gpt-image-2 不支持)
 *  - prompt 缺 → missing_required_parameter;空串 → empty_string;非字符串 → invalid_type
 *  - n:JSON 非整数类型 → invalid_type(官方不收 "2" 字符串);<1 → integer_below_min_value;>10 → integer_above_max_value。
 *    multipart 字段天然是字符串,数字串放行(官方 multipart 同)。
 *  - quality 只认 'low' | 'medium' | 'high' | 'auto'(区分大小写;standard / hd / Low → invalid_value)
 *  - png(缺省)+ output_compression < 100 → invalid_png_output_compression
 *  有意偏离官方、保留的宽容:response_format(portal 文档化扩展 url / b64_json)、aspect_ratio 与 "16:9" 比例串
 *  (portal 扩展,normalize 后再按官方尺寸约束校验)、size 'AUTO' 大小写不限、quality 空串按缺省。
 *  2026-11-30(「image 逆向 大客户专属」客户官方对齐测试:这几项官方 400、我方静默出图计费)补:
 *  - background 不在 transparent / opaque / auto → invalid_value;moderation 不在 low / auto → invalid_value;
 *  - output_compression 不在 0–100 → integer_above_max_value / integer_below_min_value。
 *  文案按官方同类枚举 / 整数越界的通用格式写,未用官方 key 逐条实测;取值比较前 trim + 小写(portal 宽容)。
 *  output_format 的非法值本函数不管(strict 模式仍按 Azure 规则)。 */
interface GptImageParamInput {
    model: string;
    promptPresent: boolean;
    promptType: string;
    prompt: string;
    quality: unknown;
    nRaw: unknown;
    multipart: boolean;
    outputFormat: unknown;
    outputCompression: unknown;
    hasStyle: boolean;
    hasInputFidelity: boolean;
    background: unknown;
    moderation: unknown;
    /** gpt-image-2.5 系:quality 官方枚举多 xhigh / max 两档(image-adapter25 QUALITY_GRID_25)。 */
    tier5: boolean;
}
function jsTypeName(v: unknown): string {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'an array';
    if (typeof v === 'string') return 'a string';
    if (typeof v === 'number') return 'a number';
    if (typeof v === 'boolean') return 'a boolean';
    return 'an object';
}
function officialGptImageParamError(p: GptImageParamInput, cap: CaptureCtx | null): NextResponse | null {
    const bad = (message: string, param: string | null, code: string, type = 'invalid_request_error') =>
        imageError(message, 400, cap, { type, param, code });
    if (p.hasStyle) return bad("Unknown parameter: 'style'.", 'style', 'unknown_parameter');
    if (p.hasInputFidelity)
        return bad(
            `The model '${p.model}' does not support the 'input_fidelity' parameter.`,
            'input_fidelity',
            'invalid_input_fidelity_model',
            'image_generation_user_error',
        );
    if (!p.promptPresent) return bad("Missing required parameter: 'prompt'.", 'prompt', 'missing_required_parameter');
    if (p.promptType !== 'string')
        return bad(
            `Invalid type for 'prompt': expected a string, but got ${p.promptType === 'object' ? 'an object' : `a ${p.promptType}`} instead.`,
            'prompt',
            'invalid_type',
        );
    if (p.prompt === '')
        return bad(
            "Invalid 'prompt': empty string. Expected a string with minimum length 1, but got an empty string instead.",
            'prompt',
            'empty_string',
        );
    if (p.nRaw !== undefined && p.nRaw !== null && !(p.multipart && String(p.nRaw).trim() === '')) {
        let v: number;
        if (p.multipart) {
            const t = String(p.nRaw).trim();
            if (!/^-?\d+$/.test(t))
                return bad("Invalid type for 'n': expected an integer, but got a string instead.", 'n', 'invalid_type');
            v = Number(t);
        } else if (typeof p.nRaw !== 'number') {
            return bad(
                `Invalid type for 'n': expected an integer, but got ${jsTypeName(p.nRaw)} instead.`,
                'n',
                'invalid_type',
            );
        } else if (!Number.isInteger(p.nRaw)) {
            return bad("Invalid type for 'n': expected an integer, but got a number instead.", 'n', 'invalid_type');
        } else v = p.nRaw;
        if (v < 1)
            return bad(
                `Invalid 'n': integer below minimum value. Expected a value >= 1, but got ${v} instead.`,
                'n',
                'integer_below_min_value',
            );
        if (v > 10)
            return bad(
                `Invalid 'n': integer above maximum value. Expected a value <= 10, but got ${v} instead.`,
                'n',
                'integer_above_max_value',
            );
    }
    if (p.quality !== undefined && p.quality !== null && p.quality !== '') {
        if (typeof p.quality !== 'string')
            return bad(
                `Invalid type for 'quality': expected a string, but got ${jsTypeName(p.quality)} instead.`,
                'quality',
                'invalid_type',
            );
        const allowed = p.tier5 ? ['low', 'medium', 'high', 'xhigh', 'max', 'auto'] : ['low', 'medium', 'high', 'auto'];
        if (!allowed.includes(p.quality))
            return bad(
                p.tier5
                    ? `Invalid value: '${p.quality}'. Supported values are: 'low', 'medium', 'high', 'xhigh', 'max', and 'auto'.`
                    : `Invalid value: '${p.quality}'. Supported values are: 'low', 'medium', 'high', and 'auto'.`,
                'quality',
                'invalid_value',
            );
    }
    for (const [param, raw, allowed, list] of [
        ['background', p.background, ['transparent', 'opaque', 'auto'], "'transparent', 'opaque', and 'auto'"],
        ['moderation', p.moderation, ['low', 'auto'], "'low' and 'auto'"],
    ] as const) {
        if (raw === undefined || raw === null || raw === '') continue;
        if (typeof raw !== 'string')
            return bad(
                `Invalid type for '${param}': expected a string, but got ${jsTypeName(raw)} instead.`,
                param,
                'invalid_type',
            );
        const v = raw.trim().toLowerCase();
        if (v && !(allowed as ReadonlyArray<string>).includes(v))
            return bad(`Invalid value: '${raw}'. Supported values are: ${list}.`, param, 'invalid_value');
    }
    const of = typeof p.outputFormat === 'string' ? p.outputFormat.trim().toLowerCase() : '';
    if (
        p.outputCompression !== undefined &&
        p.outputCompression !== null &&
        String(p.outputCompression).trim() !== ''
    ) {
        const c =
            typeof p.outputCompression === 'number' ? p.outputCompression : Number(String(p.outputCompression).trim());
        if (Number.isFinite(c) && c > 100)
            return bad(
                `Invalid 'output_compression': integer above maximum value. Expected a value <= 100, but got ${c} instead.`,
                'output_compression',
                'integer_above_max_value',
            );
        if (Number.isFinite(c) && c < 0)
            return bad(
                `Invalid 'output_compression': integer below minimum value. Expected a value >= 0, but got ${c} instead.`,
                'output_compression',
                'integer_below_min_value',
            );
        if (Number.isFinite(c) && (of === '' || of === 'png') && c < 100)
            return bad(
                'Compression less than 100 is not supported for PNG output format',
                null,
                'invalid_png_output_compression',
                'image_generation_user_error',
            );
    }
    return null;
}

/** size 形态校验(官方:`Invalid size 'X'. Expected WIDTHxHEIGHT, for example '1824x1024'.`)。在 normalize 之后调用
 *  (比例串已翻成像素);auto(大小写不限,portal 宽容)/ 空 放行,其余非 `\d+x\d+` → 400。 */
function gptImageSizeFormatError(size: string): string | null {
    if (!size || size.trim().toLowerCase() === 'auto') return null;
    if (/^\d+x\d+$/.test(size)) return null;
    return `Invalid size '${size}'. Expected WIDTHxHEIGHT, for example '1824x1024'.`;
}
/** gpt-image JSON 规整:剥 response_format(zhiyunai 拒收 →400)+ 比例→像素 size(默认出方图)。
 *  一并剥 stream / partial_images:上游恒走非流(留着会让上游真返 SSE 时原样 200 透传、绕过
 *  C2PA 剥离 / 转码 / 图床整条后处理链);客户要的流式由代理层伪流实现(gptImageSseResponse)。 */
function normalizeGptImageJson(body: JsonRecord): void {
    delete body.response_format;
    delete body.stream;
    delete body.partial_images;
    delete body.fromurl; // 直链透传改走 user 尾标记(@/lib/image/fromurl),未知字段不发上游
    if (typeof body.user === 'string') body.user = stripFromUrlTag(stripPartialTag(body.user)); // 内部标记只能由代理打
    const vm = typeof body.model === 'string' ? gptImageVariant(body.model) : null;
    if (vm) {
        body.model = vm.base;
        const s = typeof body.size === 'string' ? body.size.trim() : '';
        if (!s || s.toLowerCase() === 'auto') body.size = vm.size; // 未显式给 size → 用变体默认
    }
    const ar = typeof body.aspect_ratio === 'string' ? body.aspect_ratio : '';
    const sz = typeof body.size === 'string' ? body.size : '';
    if (ASPECT_RATIO_RE.test(ar.trim()) || ASPECT_RATIO_RE.test(sz.trim())) {
        const px = ratioToSize(ar, sz);
        if (px) body.size = px;
        else delete body.size;
    }
    delete body.aspect_ratio;
    coerceImageIntFields(body);
}
/** gpt-image multipart 规整(同 normalizeGptImageJson,作用于 FormData)。 */
function normalizeGptImageForm(form: FormData): void {
    form.delete('response_format');
    form.delete('stream');
    form.delete('partial_images');
    form.delete('fromurl'); // 直链透传改走 user 尾标记(@/lib/image/fromurl),未知字段不发上游
    const user = form.get('user');
    if (typeof user === 'string') form.set('user', stripFromUrlTag(stripPartialTag(user))); // 内部标记只能由代理打
    const vm = gptImageVariant(String(form.get('model') ?? ''));
    if (vm) {
        form.set('model', vm.base);
        const s = String(form.get('size') ?? '').trim();
        if (!s || s.toLowerCase() === 'auto') form.set('size', vm.size);
    }
    const ar = String(form.get('aspect_ratio') ?? '');
    const sz = String(form.get('size') ?? '');
    if (ASPECT_RATIO_RE.test(ar.trim()) || ASPECT_RATIO_RE.test(sz.trim())) {
        const px = ratioToSize(ar, sz);
        if (px) form.set('size', px);
        else form.delete('size');
    }
    form.delete('aspect_ratio');
}

// ============ 伪流式(官方 Images streaming 契约,gpt-image)============
// 官方:`stream:true` → SSE,0-N 个 partial_image 事件 + 每张图一个 completed 事件。我们的上游不产渐进图。
// 第 5 批(2026-09-19)partial 用最终图缩放预览合成,但只能在拿到最终图后一次性发出 —— 生成期(慢上游
// 1–3 分钟)客户什么帧都收不到。2026-10-20 operator 方案:连接一开就按 partial_images 数量吐 N 帧**同一张**
// 固定「生成中」占位图(@/lib/image/stream-placeholder,按请求的尺寸 / 格式 / 透明生成,常用尺寸预热),
// completed 帧再给真图;生成期间每 15s 注 SSE 注释保活(CF ~100s 空闲掐线,慢图 300s+)。completed 字段对齐官方:
// b64_json / created_at / size / quality / background / output_format / usage;`response_format=url` 扩展时带 url。
// 失败:开流前的缓冲窗口内(IMAGE_STREAM_GRACE_MS,默认 5s)→ 真实状态码 + JSON;之后 → 官方 error 事件
// (SSE 已开、状态码回不去了,与官方流中错误行为一致)。
// 计费(2026-11-20 起按官方口径):每个实际发出的 partial 帧 +100 image output token。代理把帧数经 user 尾标记
// 传给适配器(@/lib/image/partial-billing),适配器加进 usage → new-api 计费、completed 帧回显同一份 usage。
// 占位图做不出来(不发帧)就不打标记、不收;直连官 key 渠道不认标记,按上游真实 usage 计。

const IMAGE_SSE_KEEPALIVE_MS = 15_000;

/** 开流前的报错缓冲窗口(2026-11-27)。窗口内先不发响应头:上游在窗口内报错 → 直接回真实状态码 + JSON 错误
 *  (与非流式一致,不发占位帧、失败请求本就不计费,客户端按普通失败重试);窗口到点仍无结果 → 才开 SSE 发占位帧。
 *  5s 取自线上分布(11-23 ~ 11-27,gpt-image 最终失败 200 万条):1s 内 81%、5s 内 86%、10s 内 89%,5s 之后
 *  每多等 1s 收益不到 1 个点;成功请求 5s 内完成的占 0.00%。挡不住的是慢失败:审核拒绝(中位 43s)与超时仍走流内
 *  error 事件。env IMAGE_STREAM_GRACE_MS 可调,0 = 关闭(开流即发占位帧的旧行为)。 */
const IMAGE_STREAM_GRACE_DEFAULT_MS = 5_000;
function imageStreamGraceMs(): number {
    const raw = process.env.IMAGE_STREAM_GRACE_MS;
    if (raw == null || raw.trim() === '') return IMAGE_STREAM_GRACE_DEFAULT_MS;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.min(n, 60_000) : IMAGE_STREAM_GRACE_DEFAULT_MS;
}

/** 等 work 至多 graceMs:窗口内以非 2xx 收尾 → 返回该响应(调用方原样回给客户);其余(成功 / 到点 / 抛错)→ null。
 *  抛错不在这里处理:极少见(run 内部已兜成 imageError),留给 SSE 分支按 error 事件发,行为不变。 */
async function settleEarlyImageError(work: Promise<NextResponse>, graceMs: number): Promise<NextResponse | null> {
    if (graceMs <= 0) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), graceMs);
    });
    try {
        const early = await Promise.race([work.catch(() => null), timeout]);
        return early && (early.status < 200 || early.status >= 300) ? early : null;
    } finally {
        clearTimeout(timer);
    }
}

/** `fromurl: true`(上游 monkeycoding 同名参数,@/lib/image/fromurl):客户要图片外链而不是 base64。
 *  显式 `response_format: b64_json` 时不生效(与上游行为一致)。返回 { requested, passthrough }:
 *  - requested:按 url 形态交付(`data[].url` + `data[].response_url`),适配器没给外链的张存我们图床兜底;
 *  - passthrough:请求不需要图字节(fromUrlEligible:png 输出、background 缺省 / auto)→ 给上游请求打标记,
 *    声明了 fromUrl 的适配器 provider 直接回上游外链,代理原样透传、不走图床。 */
function resolveFromUrl(
    flag: unknown,
    responseFormat: unknown,
    outputFormat: unknown,
    background: unknown,
): { requested: boolean; passthrough: boolean } {
    const rf = String(responseFormat ?? '')
        .trim()
        .toLowerCase();
    const requested = isFromUrlFlag(flag) && rf !== 'b64_json';
    return { requested, passthrough: requested && fromUrlEligible(outputFormat, background) };
}

/** partial_images(官方 0-3)→ 整数;非法 / 缺省 → 0。 */
function parsePartialImages(v: unknown): number {
    const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
    return Number.isInteger(n) && n >= 0 && n <= 3 ? n : 0;
}

/** 伪流式开流前:占位图做得出来(= partial 帧一定会发)才给上游请求打计费标记。返回实际会发的帧数。 */
async function markBilledPartialFrames(
    form: FormData | null,
    body: JsonRecord | null,
    partialImages: number,
    spec: PlaceholderSpec,
): Promise<number> {
    if (partialImages <= 0) return 0;
    const b64 = await getStreamPlaceholderB64(spec).catch(() => null);
    if (!b64) return 0;
    if (form) form.set('user', tagPartialFrames(String(form.get('user') ?? ''), partialImages));
    else if (body) body.user = tagPartialFrames(typeof body.user === 'string' ? body.user : '', partialImages);
    return partialImages;
}

/** partial 占位帧回显的请求侧字段(与 completed 的 common 同形;真值要等上游返回才知道)。 */
interface PlaceholderEcho {
    spec: PlaceholderSpec;
    quality: string | null;
}

/** 把非流式 images 流程(reshape 后的 NextResponse promise)包成官方形 SSE。
 *  事件族按客户调用的 path:/images/edits → image_edit.*,其余 → image_generation.*。
 *  先过报错缓冲窗口(settleEarlyImageError):窗口内上游报错 → 直接回那个非流式错误响应,不开 SSE。
 *  否则 partialImages > 0 且能做出占位图 → 开流即发 N 帧占位 partial_image(index 0..N-1),再等 work 发 completed。
 *  窗口内就成功(线上 5s 内 0.00%)也照发占位帧:计费标记在请求发出时已交给适配器,收了就得交付。 */
async function gptImageSseResponse(
    work: Promise<NextResponse>,
    clientPath: string,
    partialImages = 0,
    placeholder?: PlaceholderEcho,
    native?: NativePartialSink,
): Promise<NextResponse> {
    const earlyError = await settleEarlyImageError(work, imageStreamGraceMs());
    if (earlyError) return earlyError;
    const family = clientPath === '/images/edits' ? 'image_edit' : 'image_generation';
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            let closed = false;
            const emit = (chunk: string): void => {
                if (closed) return;
                try {
                    controller.enqueue(enc.encode(chunk));
                } catch {
                    closed = true; // 客户断开:别让后续 enqueue 抛到未处理 rejection
                }
            };
            const send = (event: string, data: Record<string, unknown>): void =>
                emit(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
            const keep = setInterval(() => emit(': keep-alive\n\n'), IMAGE_SSE_KEEPALIVE_MS);
            let seq = 0;
            // 原生流式分组:上游的真 partial 帧(work 里 collapseImageSse 读到一帧交一帧)原样转给客户,只重排
            // sequence_number;SSE 开之前(报错缓冲窗口内)到的先攒在 sink 里,这里一次补发。
            if (native) {
                const forward = (frame: Record<string, unknown>): void => {
                    const type = typeof frame.type === 'string' ? frame.type : `${family}.partial_image`;
                    send(type, { ...frame, type, sequence_number: seq++ });
                };
                for (const frame of native.buffered.splice(0)) forward(frame);
                native.emit = forward;
            }
            // 占位 partial 帧:开流即发(不等上游)。completed 必须排在它们之后,所以 work 的收尾 await 这个 promise。
            const partials: Promise<void> =
                partialImages > 0 && placeholder
                    ? getStreamPlaceholderB64(placeholder.spec)
                          .then((b64) => {
                              if (!b64) return;
                              const { spec } = placeholder;
                              const common = {
                                  created_at: Math.floor(Date.now() / 1000),
                                  size: `${spec.w}x${spec.h}`,
                                  quality: placeholder.quality,
                                  background: spec.transparent ? 'transparent' : 'opaque',
                                  output_format: spec.format,
                              };
                              for (let i = 0; i < partialImages; i++) {
                                  send(`${family}.partial_image`, {
                                      type: `${family}.partial_image`,
                                      b64_json: b64,
                                      ...common,
                                      partial_image_index: i,
                                      sequence_number: seq++,
                                  });
                              }
                          })
                          .catch(() => undefined)
                    : Promise.resolve();
            void work
                .then(async (resp) => {
                    await partials;
                    let j: JsonRecord | null = null;
                    try {
                        j = (await resp.json()) as JsonRecord;
                    } catch {
                        j = null;
                    }
                    const items = j && Array.isArray(j.data) ? (j.data as Array<Record<string, unknown>>) : [];
                    if (resp.status >= 200 && resp.status < 300 && j && items.length > 0) {
                        // 官方:每张图 0-N 个 partial_image + 1 个 completed,sequence_number 跨事件递增。
                        const common = {
                            created_at: j.created ?? Math.floor(Date.now() / 1000),
                            size: j.size ?? null,
                            quality: j.quality ?? null,
                            background: j.background ?? null,
                            output_format: j.output_format ?? null,
                        };
                        for (const it of items) {
                            const b64 = typeof it.b64_json === 'string' && it.b64_json ? it.b64_json : '';
                            send(`${family}.completed`, {
                                type: `${family}.completed`,
                                ...(b64 ? { b64_json: b64 } : {}),
                                ...(typeof it.url === 'string' && it.url ? { url: it.url } : {}),
                                ...common,
                                usage: j.usage ?? null,
                                sequence_number: seq++,
                            });
                        }
                    } else {
                        const err = (j?.error as Record<string, unknown> | undefined) ?? {
                            message: `image request failed with status ${resp.status}`,
                            type: 'server_error',
                            param: null,
                            code: null,
                        };
                        send('error', { type: 'error', error: err });
                    }
                })
                .catch((e: unknown) => {
                    send('error', {
                        type: 'error',
                        error: {
                            message: e instanceof Error ? e.message : String(e),
                            type: 'server_error',
                            param: null,
                            code: null,
                        },
                    });
                })
                .finally(() => {
                    clearInterval(keep);
                    if (native) native.emit = null;
                    closed = true;
                    try {
                        controller.close();
                    } catch {
                        /* 已因客户断开而关 */
                    }
                });
        },
        cancel() {
            /* 客户断开:work 继续跑完(上游已在扣费),结果丢弃即可 */
        },
    });
    return new NextResponse(stream, {
        status: 200,
        headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
            'x-accel-buffering': 'no',
            'X-Silkroadai-Pseudo-Stream': family,
        },
    });
}

// ============ 严格模式(opt-in,对标 Azure gpt-image 契约)============
// zhiyunai(渠道 44)对不支持的参数「静默忽略 / 静默改尺寸」而非按 Azure 那样 400。客户可发
// `X-Silkroadai-Strict: true`(或 `?strict=true`)让代理层先按 Azure 标准校验:webp/transparent/
// 非法尺寸 → 400;`output_format=jpeg` → 服务端 png→jpeg 转码(zhiyunai 恒返 png)。非严格模式
// 行为完全不变(不带开关 = 现状)。

/** 严格模式开关:请求头 `X-Silkroadai-Strict: true` 或 query `?strict=true`。 */
function isStrictImageMode(req: NextRequest, search: string): boolean {
    if ((req.headers.get('x-silkroadai-strict') || '').toLowerCase() === 'true') return true;
    return new URLSearchParams(search).get('strict') === 'true';
}

/** gpt-image 尺寸校验 —— 官方 api.openai.com 规则与文案(2026-09-17 官方 key 逐条实测):两边都是 16 的倍数、
 *  最长边 ≤ 3840、长/短 ≤ 3:1、总像素 ∈ [655,360, 8,294,400]。仅校验显式 WxH(auto / "" / 比例串交给 normalize)。
 *  返回官方原文或 null。此前只在 strict 模式且按 zhiyunai 规则(长边 ≥1024 / 短边 ≤2160)校验,非严格一律透传,
 *  上游会【静默改尺寸再计费】(1000²→1008²、512²→816²、4096×2304→4K),客户按官方对不上 → 改为默认生效。 */
const GPT_IMAGE_MIN_PIXELS = 655_360;
const GPT_IMAGE_MAX_PIXELS = 8_294_400;
function gptImageSizeError(size: string, gif26 = false): string | null {
    if (!size) return null;
    const m = size.match(/^(\d+)x(\d+)$/);
    if (!m) return null; // 非 WxH(auto / "16:9" 等)→ 不在此校验
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (w % 16 !== 0 || h % 16 !== 0) return `Invalid size '${size}'. Width and height must both be divisible by 16.`;
    const long = Math.max(w, h);
    const short = Math.min(w, h);
    if (long > 3840) return `Invalid size '${size}'. The longest edge must be less than or equal to 3840.`;
    if (long / short > 3) return `Invalid size '${size}'. The maximum supported aspect ratio is 3:1.`;
    // 2.6 GIF 官方示例 512×512,低于通用下限:适配器放大发上游再缩回(image-adapter25/gif.ts)
    if (w * h < GPT_IMAGE_MIN_PIXELS && !gif26)
        return `Invalid size '${size}'. Requested resolution is below the current minimum pixel budget.`;
    if (w * h > GPT_IMAGE_MAX_PIXELS)
        return `Invalid size '${size}'. Requested resolution is above the current maximum pixel budget.`;
    return null;
}

function isGptImage26Gif(model: string, outputFormat: string): boolean {
    return isGptImage26Model(model) && outputFormat.trim().toLowerCase() === 'gif';
}

/** 官方 GIF 不支持流式;代理层的伪流式会先发一张占位 PNG,所以在这里拦。 */
function gifStreamError(cap: CaptureCtx | null): NextResponse {
    return imageError('Streaming is not supported for GIF output.', 400, cap, {
        param: 'stream',
        code: 'invalid_value',
    });
}

interface Gpt26SvgParams {
    /** JSON 里的 svg 字段;multipart 由 svg[model] 折回对象后传入。 */
    svg: unknown;
    n: unknown;
    stream: boolean;
    outputCompression: unknown;
}

/** 2.6 SVG 入参校验,文案取自官方实测。放在代理层:上游 400 的 `svg.model` 会被 new-api 打码成 `***.model`,
 *  而且 SVG 走官 key 分组时没有适配器兜底。 */
export function gptImage26SvgError(p: Gpt26SvgParams): { message: string; param: string; code: string } | null {
    const invalid = (message: string, param: string) => ({ message, param, code: 'invalid_value' });
    if (p.stream) return invalid("The 'stream' parameter is not supported for SVG generation.", 'stream');
    if (p.n !== undefined && p.n !== null && String(p.n).trim() !== '' && Number(p.n) !== 1)
        return invalid("The 'n' parameter is not supported for SVG generation. Use n=1.", 'n');
    if (p.outputCompression !== undefined && p.outputCompression !== null && String(p.outputCompression).trim() !== '')
        return invalid("The 'output_compression' parameter is not supported for SVG generation.", 'output_compression');
    if (p.svg !== undefined && p.svg !== null && (typeof p.svg !== 'object' || Array.isArray(p.svg)))
        return {
            message: `Invalid type for 'svg': expected an object, but got ${jsTypeName(p.svg)} instead.`,
            param: 'svg',
            code: 'invalid_type',
        };
    const model = (p.svg as JsonRecord | null | undefined)?.model;
    if (typeof model !== 'string' || !model.trim())
        return {
            message: "SVG generation requires 'svg.model'.",
            param: 'svg.model',
            code: 'missing_required_parameter',
        };
    return null;
}

interface Gpt26ExtraParams {
    prompt: string;
    outputFormat: unknown;
    background: unknown;
    hasFrameCount: boolean;
    hasFrameDurationMs: boolean;
    safetyIdentifier: unknown;
    /** 原始 partial_images(JSON 值或 multipart 字符串);缺省 undefined / null。 */
    partialImages: unknown;
    stream: boolean;
    hasMask: boolean;
    hasMarkup: boolean;
}
const GPT_IMAGE_PROMPT_MAX_CHARS = 32_000;
/** gpt-image edits 单张输入图上限(官方 50MB)。 */
const GPT_IMAGE_INPUT_MAX_BYTES = 50 * 1024 * 1024;
const SAFETY_IDENTIFIER_MAX_CHARS = 128;

/** 透明背景配 jpeg:jpeg 无 alpha,官方 400。2.5 此前没拦 —— 上游兑现透明返 RGBA PNG、适配器再转码成 jpeg,
 *  交付黑底不透明图且重编码丢掉 OpenAI C2PA,照常计费(2026-11-25 客户「出图没有 c2pa」)。2.5 / 2.6 共用。 */
export function gptImageTransparentJpegError(
    background: unknown,
    outputFormat: unknown,
): { message: string; param: string; code: string } | null {
    const bg = typeof background === 'string' ? background.trim().toLowerCase() : '';
    const of = typeof outputFormat === 'string' ? outputFormat.trim().toLowerCase() : '';
    if (bg === 'transparent' && (of === 'jpeg' || of === 'jpg'))
        return {
            message: "Transparent background is not supported for output_format 'jpeg'. Use 'png', 'webp', or 'gif'.",
            param: 'background',
            code: 'invalid_value',
        };
    return null;
}

/** gif / svg 输出是 2.6 才有的官方能力;gpt-image-2 / 2.5 官方对这两个值回 400。此前我们不拦:svg 被静默改成 png
 *  交付(回显也写 png),gif 由上游给出约 414×414 的小图(2026-11-27 客户兼容测试,oai image 2 组 ch287/288 复现)。
 *  代理层前置 400,不打上游不计费。只认 gpt-image-2 / 2.5 家族(含 az- 前缀与 -1k/-2k/-4k 别名);
 *  2.6 及其后缀变体不在此列,仍走各自的 gif / svg 逻辑。 */
export function gptImageLegacyGifSvgError(
    model: string,
    outputFormat: unknown,
): { message: string; param: string; code: string } | null {
    const base = model.startsWith('az-') ? model.slice(3) : model;
    if (!base.startsWith('gpt-image-2') || base.startsWith('gpt-image-2.6')) return null;
    const of = typeof outputFormat === 'string' ? outputFormat.trim().toLowerCase() : '';
    if (of !== 'gif' && of !== 'svg') return null;
    return {
        message: `Invalid value: '${of}'. Supported values are: 'png', 'jpeg', and 'webp'.`,
        param: 'output_format',
        code: 'invalid_value',
    };
}

/** 2.6 入参里此前被静默吞掉、200 出图计费的非法组合(2026-11-21 客户 conformance 报告 F1 类,ch336 实测复现):
 *  prompt 超 32000 字符、safety_identifier 超 128 字符、partial_images 越界 / 不带 stream、
 *  帧参数配非 GIF 输出、透明背景配 jpeg、mask 与 markup 同传。都是换渠道也过不去的确定性错误 → 代理层 400,不打上游。
 *  文案:partial_images 不带 stream 是官 key 实测原文(2026-11-20 ch325);长度 / 整数越界沿用官方通用模板;
 *  其余三条官 key 渠道当时不可用、未取到原文,按既有文案风格写。只对 2.6 生效;透明配 jpeg 一条 2.5 也拦(见上)。 */
export function gptImage26ParamError(
    p: Gpt26ExtraParams,
): { message: string; param: string; code: string; type?: string } | null {
    if (p.prompt.length > GPT_IMAGE_PROMPT_MAX_CHARS)
        return {
            message: `Invalid 'prompt': string too long. Expected a string with maximum length ${GPT_IMAGE_PROMPT_MAX_CHARS}, but got a string with length ${p.prompt.length} instead.`,
            param: 'prompt',
            code: 'string_above_max_length',
        };
    if (p.safetyIdentifier !== undefined && p.safetyIdentifier !== null) {
        if (typeof p.safetyIdentifier !== 'string')
            return {
                message: `Invalid type for 'safety_identifier': expected a string, but got ${jsTypeName(p.safetyIdentifier)} instead.`,
                param: 'safety_identifier',
                code: 'invalid_type',
            };
        if (p.safetyIdentifier.length > SAFETY_IDENTIFIER_MAX_CHARS)
            return {
                message: `Invalid 'safety_identifier': string too long. Expected a string with maximum length ${SAFETY_IDENTIFIER_MAX_CHARS}, but got a string with length ${p.safetyIdentifier.length} instead.`,
                param: 'safety_identifier',
                code: 'string_above_max_length',
            };
    }
    if (p.partialImages !== undefined && p.partialImages !== null && String(p.partialImages).trim() !== '') {
        const raw = p.partialImages;
        const v = typeof raw === 'number' ? raw : /^-?\d+$/.test(String(raw).trim()) ? Number(String(raw).trim()) : NaN;
        if (!Number.isInteger(v))
            return {
                message: `Invalid type for 'partial_images': expected an integer, but got ${jsTypeName(raw)} instead.`,
                param: 'partial_images',
                code: 'invalid_type',
            };
        if (v < 0)
            return {
                message: `Invalid 'partial_images': integer below minimum value. Expected a value >= 0, but got ${v} instead.`,
                param: 'partial_images',
                code: 'integer_below_min_value',
            };
        if (v > 3)
            return {
                message: `Invalid 'partial_images': integer above maximum value. Expected a value <= 3, but got ${v} instead.`,
                param: 'partial_images',
                code: 'integer_above_max_value',
            };
        if (v > 0 && !p.stream)
            return {
                message: 'Partial images are only supported with streaming.',
                param: 'partial_images',
                code: 'invalid_value',
            };
    }
    const of = typeof p.outputFormat === 'string' ? p.outputFormat.trim().toLowerCase() : '';
    if (of !== 'gif') {
        const frameParam = p.hasFrameCount ? 'frame_count' : p.hasFrameDurationMs ? 'frame_duration_ms' : null;
        if (frameParam)
            return {
                message: `'${frameParam}' is only supported for GIF output. Set output_format to 'gif' or remove '${frameParam}'.`,
                param: frameParam,
                code: 'invalid_value',
            };
    }
    const tj = gptImageTransparentJpegError(p.background, p.outputFormat);
    if (tj) return tj;
    if (p.hasMask && p.hasMarkup)
        return {
            message: "Cannot use both 'mask' and 'markup' in the same request.",
            param: 'markup',
            code: 'invalid_value',
        };
    return null;
}

function isGptImage26Svg(model: string, outputFormat: string): boolean {
    return isGptImage26Model(model) && outputFormat.trim().toLowerCase() === 'svg';
}

/** multipart 的 svg[model] / svg[reasoning][effort] 折回 JSON 的 svg 对象;就地改。 */
function foldSvgFormFields(j: JsonRecord): void {
    const svg: JsonRecord = {};
    for (const k of Object.keys(j)) {
        const m = /^svg\[(\w+)\](?:\[(\w+)\])?$/.exec(k);
        if (!m) continue;
        if (m[2]) {
            const inner = (svg[m[1]] && typeof svg[m[1]] === 'object' ? svg[m[1]] : {}) as JsonRecord;
            inner[m[2]] = j[k];
            svg[m[1]] = inner;
        } else svg[m[1]] = j[k];
        delete j[k];
    }
    if (Object.keys(svg).length > 0) j.svg = svg;
}

/** 客户打的是 /images/edits 却一张输入图都没带 → 官方 400 `missing_required_parameter`(2026-09-17 官方实测)。
 *  此前统一分流会把它当文生图打 generations 并计费(客户按官方对不上,且"漏传图"这种客户端 bug 被静默吞掉)。
 *  统一分流仍保留其余语义:/generations 带图照旧转 edits。 */
function isImagesEditsPath(path: string): boolean {
    return path.replace(/\/+$/, '') === '/images/edits';
}
function missingImageError(cap: CaptureCtx | null): NextResponse {
    return imageError("Missing required parameter: 'image'.", 400, cap, {
        param: 'image',
        code: 'missing_required_parameter',
    });
}

/** 官方 size 错误体:type image_generation_user_error / param size / code invalid_value(官方实测三字段恒定)。 */
function gptImageSizeErrorResponse(msg: string, cap: CaptureCtx | null): NextResponse {
    return imageError(msg, 400, cap, { type: 'image_generation_user_error', param: 'size', code: 'invalid_value' });
}

/** 严格模式下校验 gpt-image 入参(output_format / background / size / moderation)。返回 400 文案或 null。 */
function strictGptImageError(outputFormat: string, background: string, size: string, moderation = ''): string | null {
    const of = outputFormat.toLowerCase();
    if (of && of !== 'png' && of !== 'jpeg') return `output_format '${outputFormat}' not supported (only png / jpeg)`;
    if (background.toLowerCase() === 'transparent') return `background 'transparent' not supported`;
    const mod = moderation.trim().toLowerCase();
    if (mod && mod !== 'auto' && mod !== 'low') return `invalid moderation '${moderation}': must be 'auto' or 'low'`;
    return gptImageSizeError(size);
}

/** 客户请求的 output_format → 需要服务端转码的目标(gpt-image 上游多恒返 png、无视 output_format)。
 *  jpeg/jpg → 'jpeg';webp → 'webp'(2026-09-19 第 5 批:改 sharp 后 webp 真交付,不再"交付 png 回显 png");
 *  png/空/未知 → null。 */
function gptImageTranscodeTarget(outputFormat: string): TranscodeTarget | null {
    return transcodeTargetOf(outputFormat);
}

/** output_compression(OpenAI:0-100 百分比,越大文件越大质量越高)→ jimp quality(1-100)。
 *  缺省/非法 → 默认质量 90(贴近官方观感)。 */
function transcodeQuality(compression: number | undefined): number {
    if (typeof compression === 'number' && compression >= 0 && compression <= 100) {
        return Math.max(1, Math.round(compression)); // 0 会被 jimp 当"最低质量",钳到 1 避免全糊
    }
    return 90;
}

/** base64 图 → jpeg / webp base64(sharp;已是目标格式原样返回 —— 适配器层已转过就不二次重编码;失败回退原图,永不抛)。
 *  上游恒返 png,客户请求 jpeg/webp 时在此本地转码【真交付】(#9/#13 客户反馈 + 第 5 批 webp)。
 *  副带把 png 里的 adobe C2PA 一并丢弃(重编码不保留辅助块)。 */
async function transcodePngB64(pngB64: string, target: TranscodeTarget, compression?: number): Promise<string> {
    return transcodeB64(pngB64, target, transcodeQuality(compression));
}

/** OpenAI gpt-image 图片输出 token 估算系数:~703 tok/百万像素(校准到 1536×1024≈1106,
 *  贴近客户参考样例 1105)。号池/new-api 不回真实 usage,这是【估算值】,不等于官方计费 token。 */
const OPENAI_IMAGE_OUTPUT_TOKENS_PER_MP = 703;

/** prompt 文本 token 粗估(无官方 tokenizer 的近似):CJK ~1.5 tok/字,其余 ~1 tok/4 字符。 */
function estimateTextTokens(s: string): number {
    if (!s) return 0;
    let cjk = 0;
    let other = 0;
    for (const ch of s) {
        const c = ch.codePointAt(0) ?? 0;
        if ((c >= 0x3000 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff)) cjk++;
        else other++;
    }
    return Math.max(1, Math.ceil(cjk * 1.5 + other / 4));
}

/** "1536x1024" → 估算输出图 token(按像素面积);无法解析返 0。 */
function estimateImageTokens(sizeStr: string): number {
    const m = /^(\d+)x(\d+)$/.exec(sizeStr.trim());
    if (!m) return 0;
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (!(w > 0 && h > 0)) return 0;
    return Math.round(((w * h) / 1_000_000) * OPENAI_IMAGE_OUTPUT_TOKENS_PER_MP);
}

/** 估算 OpenAI gpt-image `usage`(号池不回真实值)。输入只算 prompt 文本;输入图(edits)
 *  token 不估、记 0(估算局限)。
 *
 *  两套字段都给:
 *   - gpt-image-1 形 `input_tokens` / `output_tokens` / `*_details`(客户端 SDK / 展示读这套);
 *   - chat-completions 形 `prompt_tokens` / `completion_tokens`(**new-api 等中继按这套字段
 *     记 token** —— 客户把我们的 key 接进自己的 new-api 当上游时,它的调用日志读
 *     prompt/completion_tokens,缺了就显示 0,见客户反馈)。
 *  两套共用 `total_tokens`。 */
function buildEstimatedUsage(prompt: string, outSize: string): JsonRecord {
    const textTokens = estimateTextTokens(prompt);
    const outImageTokens = estimateImageTokens(outSize);
    return {
        // gpt-image-1 形
        input_tokens: textTokens,
        input_tokens_details: { image_tokens: 0, text_tokens: textTokens },
        output_tokens: outImageTokens,
        output_tokens_details: { image_tokens: outImageTokens, text_tokens: 0 },
        total_tokens: textTokens + outImageTokens,
        // chat-completions 形别名(中继/new-api 记 token 用)
        prompt_tokens: textTokens,
        completion_tokens: outImageTokens,
    };
}

/** 请求侧待回显的 images 顶层字段(OpenAI gpt-image 官方响应形:quality/background/output_format)。
 *  gptDefaults=true(gpt-image 系)时客户没传也按官方缺省补齐;否则只回显客户显式传的值。 */
type ImageEchoFields = {
    quality: string;
    background: string;
    outputFormat: string;
    gptDefaults: boolean;
    /** true = 我们明确认识的非 gpt-image 模型(seedream 等):上游「无渠道」按容量 503,不判 model_not_found。 */
    recognized?: boolean;
    /** true = gpt-image-2.5 系:quality 回显枚举扩成 5 档(low/medium/high/xhigh/max)。
     *  2.0 不设 → xhigh/max 仍归一 low(与 2.0 适配器计费口径一致)。 */
    tier5?: boolean;
    /** 客户传的 safety_identifier(已过长度校验)→ 响应顶层原样回显(官方 2.6 响应带此字段;适配器线上游不带)。 */
    safetyIdentifier?: string;
};

/** 非 Gemini 图片模型(gpt-image-2 等)透传 + 响应整形:
 *  - 上游报错(非 2xx)/ 非预期形态 → 透传 status+体(**绝不隐藏报错**,客户要求),
 *    仅两个例外:审核拒绝统一文案 + 恒 400;上游 200 包 error 体 → 500(见分支内注释)。
 *  - 成功 → 补 OpenAI gpt-image 形的顶层 `size` + 估算 `usage` + 回显 `quality` /
 *    `background` / `output_format`(上游已带则保留不覆盖)。data[].b64_json 等字段原样保留。 */
/** 官方 gpt-image 响应 quality 枚举只有 low/medium/high。入参 auto/standard/缺省/未知按官方语义
 *  归一成 low(与适配器计费口径 normQuality 同源)。gptDefaults=false(非 gpt-image 模型)时缺省
 *  不回显。返回 '' = 不回显。 */
export function normalizeEchoQuality(requested: string, gptDefaults: boolean, tier5 = false): string {
    const s = requested.trim().toLowerCase();
    if (s === 'medium' || s === 'high' || s === 'low') return s;
    // gpt-image-2.5 系官方多两档 xhigh / max(2026-09-09 官 key 实测各有独立 usage);2.0 不认 → 归一 low
    if (tier5 && (s === 'xhigh' || s === 'max')) return s;
    // auto / standard / hd / 空 / 未知 → low(gpt-image 模型才补,其余不回显)
    return gptDefaults ? 'low' : '';
}

/** 请求没指定档位(auto / 缺省)且上游回了合法官方枚举 → 返回上游档位;否则 null(由 normalizeEchoQuality 兜底)。
 *  只对 gpt-image 模型生效;xhigh / max 只在 tier5(2.5 / 2.6)下算合法。 */
export function resolveAutoEchoQuality(
    requested: string,
    upstream: unknown,
    gptDefaults: boolean,
    tier5 = false,
): string | null {
    if (!gptDefaults) return null;
    const req = requested.trim().toLowerCase();
    if (req !== '' && req !== 'auto') return null;
    if (typeof upstream !== 'string') return null;
    const up = upstream.trim().toLowerCase();
    if (up === 'low' || up === 'medium' || up === 'high') return up;
    if (tier5 && (up === 'xhigh' || up === 'max')) return up;
    return null;
}

/** 官方 background 枚举 opaque/transparent;缺省补 opaque(仅 gpt-image),非法值不回显。 */
export function normalizeEchoBackground(requested: string, gptDefaults: boolean): string {
    const s = requested.trim().toLowerCase();
    if (s === 'transparent' || s === 'opaque') return s;
    if (s === 'auto' || s === '') return gptDefaults ? 'opaque' : '';
    return ''; // 非法值不回显(不鹦鹉学舌)
}

/** output_format 请求侧归一(仅在无法从字节 sniff 时兜底);官方枚举 png/jpeg/webp/gif/svg。 */
export function normalizeEchoOutputFormat(requested: string, gptDefaults: boolean): string {
    const s = requested.trim().toLowerCase();
    if (s === 'png' || s === 'jpeg' || s === 'webp' || s === 'gif' || s === 'svg') return s;
    if (s === 'jpg') return 'jpeg';
    return gptDefaults ? 'png' : '';
}

/** 按【返回图实际首字节魔数】判定 output_format(PNG/JPEG/WebP/GIF/SVG)——回显以字节为准,消解"请求
 *  声称一种、上游出另一种"的不一致(F1/F2)。读不出(URL 模式无 b64 / 非常见格式)→ ''(退回请求侧)。 */
export function sniffImageFormat(data: JsonRecord[]): string {
    const b64 = typeof data[0]?.b64_json === 'string' ? (data[0].b64_json as string) : '';
    if (!b64) return '';
    let head: Buffer;
    try {
        head = Buffer.from(b64.slice(0, 684), 'base64'); // SVG 开头可能带 XML 声明和注释,多读一点
    } catch {
        return '';
    }
    if (head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'png';
    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
    if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP')
        return 'webp';
    if (head.length >= 4 && head.toString('latin1', 0, 4) === 'GIF8') return 'gif';
    if (isSvgBytes(head)) return 'svg';
    return '';
}

/** GIF、SVG 读不出像素透明度,background 只能信上游回显(官方 SVG 缺省时透明、不透明两种都回过)。 */
function upstreamBackground(j: JsonRecord): string {
    const v = typeof j.background === 'string' ? j.background.trim().toLowerCase() : '';
    return v === 'transparent' || v === 'opaque' ? v : '';
}

async function reshapeOpenAiImageResponse(
    upstream: Response,
    prompt: string,
    requestedSize: string,
    cap: CaptureCtx | null,
    req: NextRequest | null = null,
    storeToUrl = false,
    transcodeTo: TranscodeTarget | null = null,
    echo: ImageEchoFields | null = null,
    transcodeCompression?: number,
    fromUrl = false,
): Promise<NextResponse> {
    const text = await upstream.text();
    const headers = new Headers();
    upstream.headers.forEach((v, k) => {
        if (!STRIP_RESPONSE_HEADERS.has(k.toLowerCase())) headers.set(k, v);
    });

    let json: JsonRecord | null = null;
    try {
        json = JSON.parse(text) as JsonRecord;
    } catch {
        json = null;
    }
    const data = json && Array.isArray((json as { data?: unknown }).data) ? (json.data as JsonRecord[]) : null;

    // model 未被我们特殊处理(非 gpt-image)→ 上游报「无渠道」时判为未知 model(400 model_not_found)
    // 而非容量 503;gpt-image 模型的无渠道仍是容量 503(不误终态化真实的临时缺渠道)。
    const unrecognizedModel = echo ? !(echo.gptDefaults || echo.recognized) : false;

    // 上游报错 / 形态非预期(非 JSON、无 data)→ 透传为主,例外见下。
    if (!upstream.ok || !data) {
        if (cap) captureJsonResponse(cap, upstream.status, (json ?? { _raw: text.slice(0, 500) }) as JsonRecord);
        if (upstream.ok) {
            // 上游 200 但体不是标准图片 JSON,三分:
            // - 含审核标记(号池个别成员把拒绝包在 HTTP 200 体里)→ 统一审核文案 + 400,
            //   绝不让「200 + 错误体」出门 —— 客户网关会按成功入账(2026-08-08 客户反馈实例);
            // - 体带 error 字段(200 假成功,非审核类)→ 500 server_error,客户按失败重试;
            // - 其余(stream:true 的 SSE 成功体等)原样透传 200,连品牌替换都不做
            //   (\badobe\b 的 \b 会命中 b64 里 `/adobe+` 这类片段,替换会写坏图)。
            if (IMAGE_SAFETY_RE.test(text)) {
                headers.set('content-type', 'application/json');
                return new NextResponse(IMAGE_SAFETY_BODY, { status: 400, headers });
            }
            if (json && (json as { error?: unknown }).error) {
                // 200 假成功(非审核类)→ 按临时错归一(500 server_error 桶)
                const fake = normalizeImageError(text, 502);
                headers.set('content-type', 'application/json');
                return new NextResponse(fake.body, { status: fake.status, headers });
            }
            return new NextResponse(text, { status: 200, headers });
        }
        const sanitized = normalizeImageError(text, upstream.status, { unrecognizedModel });
        if (sanitized.body !== text) headers.set('content-type', 'application/json');
        if (sanitized.retryAfter) headers.set('retry-after', String(sanitized.retryAfter));
        return new NextResponse(sanitized.body, { status: sanitized.status, headers });
    }

    // 成功:补顶层 size + 估算 usage(保留上游已有的)。
    const j = json as JsonRecord; // data 非空 ⇒ json 非空
    const firstSize = typeof data[0]?.size === 'string' ? (data[0].size as string) : '';
    const outSize = (typeof j.size === 'string' && j.size) || firstSize || requestedSize || '';
    const out: JsonRecord = { ...j };
    if (out.size === undefined && outSize) out.size = outSize;
    if (out.usage === undefined) out.usage = buildEstimatedUsage(prompt, outSize);

    // gpt-image-2 上游返【url】(而非 b64,直连 adobe 渠道会这样)→ 拉下来剥 C2PA,改成 b64_json,与
    // 适配器路径归一:后面的转码 / background / 按 response_format 存图床都只认字节(此前这里直接转存,
    // 客户要 b64_json 也只拿到 url)。绝不透传上游 url(带 adobe 凭证 + 暴露上游域名)。仅 gpt-image
    // (gptDefaults)且拿得到 req 时做,不碰 gemini / 其它透传模型;拉取失败保留上游 url(极少见,不静默丢图)。
    if (echo?.gptDefaults && req) {
        for (const it of data) {
            if (!it.b64_json && typeof it.url === 'string' && it.url) {
                // fromurl 直链透传:适配器有意给的上游外链(response_url 与 url 同值是它的凭据)→ 原样交付,不拉回
                if (fromUrl && it.response_url === it.url) continue;
                const stripped = await fetchStrippedImage(it.url);
                if (stripped) {
                    it.b64_json = stripped.toString('base64');
                    delete it.url;
                }
            }
        }
    }

    // 候补 adobe(Firefly)出图内嵌 C2PA 会暴露真实上游 → 剥离图内元数据(自定向:仅命中 adobe/
    // firefly 标识的图才剥,azure/gemini 出图不含该标识 → 字节原样)。放在 transcode/存图/返回之前,
    // 三条出图路径(内联 b64 / jpeg 转码 / 转存 url)统一干净。out.data 与 data 同引用,就地改即生效。
    for (const it of data) {
        if (typeof it.b64_json === 'string' && it.b64_json) it.b64_json = stripAdobeImageMetadataB64(it.b64_json);
    }
    // 官方 data[] 每项带 generation_id(2026-09-17 实测);适配器已生成,非适配器上游(直连渠道)在此补齐。
    if (echo?.gptDefaults) {
        for (const it of data) {
            if (typeof it.generation_id !== 'string' || !it.generation_id) it.generation_id = newGenerationId();
        }
    }

    // output_format=jpeg/webp:上游恒返 png、无视该参数 → 服务端 png→目标格式转码【真交付】(#9/#13,
    // 就地改 data[].b64_json,out.data 同一引用会一并反映)。失败回退原 png(transcodePngB64 永不抛)。
    // 客户请求 jpeg/webp 就真给 jpeg/webp,不再谎报也不再只回 png。output_compression → 转码 quality。
    const imgMime = transcodeTo === 'jpeg' ? 'image/jpeg' : transcodeTo === 'webp' ? 'image/webp' : 'image/png';
    if (transcodeTo) {
        for (const item of data) {
            if (typeof item.b64_json === 'string' && item.b64_json) {
                item.b64_json = await transcodePngB64(item.b64_json, transcodeTo, transcodeCompression);
            }
        }
    }

    // background 按【交付图实际像素】定(放在转码之后:jpeg 天然不透明)。2026-11-02 客户:声明 opaque、
    // PNG 却约 1/3 像素全透明 —— 此前只按请求值回显。请求显式 opaque 而图带透明 → 白底压平兑现契约;
    // auto / 缺省 → 如实回显 transparent。请求 transparent 不动。url 形态(无字节)退回请求侧归一。
    let actualBackground: string | null = null;
    const deliveredFormat = sniffImageFormat(data);
    if (echo?.gptDefaults && deliveredFormat !== 'svg') {
        for (const item of data) {
            if (typeof item.b64_json !== 'string' || !item.b64_json) continue;
            const r = await resolveOutputBackground(item.b64_json, echo.background);
            item.b64_json = r.b64;
            if (r.background === 'transparent' || !actualBackground) actualBackground = r.background;
        }
    }

    // 回显 quality / background / output_format(官方 gpt-image 响应顶层字段)。链路上没有一层会带:
    // 适配器只合成 {created,data,usage},new-api 重组体只加 request_id/size —— 客户官方兼容测试校验
    // 回显(2026-08-11 反馈缺失)。⚠️ 回显值必须是【官方枚举】,不是鹦鹉学舌请求原值:
    //  - quality:官方响应枚举只有 low/medium/high;入参 auto/standard/缺省按官方语义归一成 low
    //    (与适配器计费口径 normQuality 同源)。客户传 auto 曾回 "auto"、上游漏 "standard" 都非法。
    //  - output_format:按【返回图实际字节】判定(PNG/JPEG/WebP 魔数;放在 transcode 之后 = 交付真形态),
    //    消解"请求 webp、上游出 png、却回显 webp"的不一致(F1/F2)。sniff 不出(URL 模式)退回请求侧归一。
    //  - background:opaque/transparent 枚举;非法值不回显,缺省补 opaque。
    // 覆盖上游带的非法值(不再 `undefined 才补`):上游把 quality 漏成 standard 等旧词也纠正。
    if (echo) {
        // 客户没指定档位(auto / 缺省)时,上游若回了合法枚举就以它为准:适配器按 provider 规则定档
        // (如逆向大客户线 auto → medium),回显要与账单一致。客户显式传档位时仍按请求值回显。
        const q =
            resolveAutoEchoQuality(echo.quality, j.quality, echo.gptDefaults, echo.tier5 === true) ??
            normalizeEchoQuality(echo.quality, echo.gptDefaults, echo.tier5 === true);
        if (q) out.quality = q;
        const bg = normalizeEchoBackground(echo.background, echo.gptDefaults);
        const trustUpstream = deliveredFormat === 'svg' || deliveredFormat === 'gif';
        const upstreamBg = trustUpstream ? upstreamBackground(j) : '';
        if (bg) out.background = upstreamBg || (actualBackground ?? bg);
        const of = deliveredFormat || normalizeEchoOutputFormat(echo.outputFormat, echo.gptDefaults);
        if (of) out.output_format = of;
        if (echo.safetyIdentifier && out.safety_identifier === undefined) out.safety_identifier = echo.safetyIdentifier;
    }

    // opt-in(response_format:url):把 b64_json 存客户 OSS→平台 R2,响应改回 url(镜像 Gemini 生图)。
    // 默认(无 response_format / b64_json)保持 b64_json 原样 —— OpenAI gpt-image 契约,不破坏现有客户。
    let refs: string[] = [];
    if (storeToUrl && req) {
        const newData: JsonRecord[] = [];
        for (const item of data) {
            const b64 = typeof item.b64_json === 'string' ? item.b64_json : null;
            if (!b64) {
                newData.push(item);
                continue;
            }
            const stored = await storeGeneratedImage(req, Buffer.from(b64, 'base64'), imgMime, b64);
            const d: JsonRecord = { ...item, url: stored.url };
            delete d.b64_json;
            if (fromUrl) d.response_url = stored.url; // fromurl 契约字段;渠道没给直链时图床兜底,字段形态一致
            newData.push(d);
            if (stored.ossFallback) headers.set('X-Silkroadai-Oss-Fallback', 'yes');
            if (stored.r2Fallback) headers.set('X-Silkroadai-R2-Fallback', 'yes');
            refs = hostedRefs(stored);
        }
        out.data = newData;
    }

    headers.set('content-type', 'application/json');
    if (cap) captureJsonResponse(cap, 200, out, refs);
    return new NextResponse(JSON.stringify(out), { status: 200, headers });
}

/**
 * /v1/images/edits + /v1/images/generations 的 DALL·E 兼容入口(W9 D4)。
 *
 * model 命中 GEMINI_IMAGE_MODELS → 翻译到 Gemini native generateContent
 * 注入 imageSize(1K/2K/4K)、按需注入 aspectRatio,响应包成 DALL·E 形
 * `{ created, data: [{ url | b64_json }] }`;否则(gpt-image-2 等)透传 new-api 并整形:
 * 成功补 OpenAI gpt-image 形的顶层 `size` + 估算 `usage`(上游不回 usage),上游报错原样透传。
 *
 * 边界与已知取舍(对照官方 DALL·E 的有意差异):
 * - `n`(多图):Gemini generateContent 单次只出 1 图(candidateCount 对生图不生效),
 *   proxy 层 fan-out n 个并行请求实现。clamp 1-4;每个请求独立过 new-api 计费,
 *   n 张 = n 次扣费。部分失败返成功子集(200 + X-Silkroadai-Images-Failed 头),
 *   全失败沿用单张语义(上游错误原样透传)。非 Gemini 模型的 n 原样透传上游。
 * - `size`:仅 `gemini-3-pro-image-preview` 可选(`2K`/`4K`,或 `2048x2048`/`4096x4096`,
 *   默认 4K),其余模型忽略 size 维持固定档(2.5→1K / 3.1-flash→2K);
 *   pro 传无法识别的 size → 400。比例仍由 aspect_ratio 决定。
 * - `aspect_ratio` 缺省 / `""` / `auto`(大小写不限)= "不指定" → 文生图不注入 aspectRatio
 *   (走 Gemini 默认);图生图读输入主图尺寸注入白名单里最近的比例(Gemini 不注入时
 *   默认 1:1、不跟随输入图);非空、非 auto 且不在该 model 官方白名单 → 400。
 * - 多参考图:`image` 字段可重复(multipart form.getAll('image') / JSON 数组),
 *   全部按顺序转 inlineData 塞进 parts。
 * - 鉴权不在本层 —— Authorization 透传,new-api 校验 sk-xxx。
 */
async function handleImagesDalle(
    req: NextRequest,
    path: string,
    search: string,
    cap: CaptureCtx | null = null,
): Promise<NextResponse> {
    const contentType = req.headers.get('content-type') || '';
    const isMultipart = contentType.includes('multipart/form-data');

    // ---- 解析入参(multipart 或 JSON)----
    let model = '';
    let prompt = '';
    let responseFormat = 'url';
    let aspectRatio = '';
    let sizeRaw = '';
    let nRaw = '';
    // gpt-image 默认返回 b64_json(OpenAI 契约);仅当客户显式 response_format:url 才存图床返 URL(opt-in)。
    let wantHostedUrl = false;
    const inputParts: GeminiInputPart[] = [];

    // Seedream multipart(OpenAI SDK images.edit 形)→ 先转 JSON(文件 → data URL),再走下面的 JSON 分支
    // (seedream 适配器只收 JSON /images/generations;图生图靠 image 字段)。
    let seedreamJson: JsonRecord | null = null;
    let multipartForm: FormData | null = null;
    try {
        if (isMultipart) {
            multipartForm = await req.formData();
            if (isSeedreamModel(String(multipartForm.get('model') ?? '')))
                seedreamJson = await seedreamFormToJson(multipartForm);
        }
        if (isMultipart && !seedreamJson) {
            const form = multipartForm as FormData;
            model = String(form.get('model') ?? '');
            prompt = String(form.get('prompt') ?? '');
            responseFormat = String(form.get('response_format') ?? 'url') || 'url';
            wantHostedUrl = String(form.get('response_format') ?? '').toLowerCase() === 'url';
            aspectRatio = String(form.get('aspect_ratio') ?? '');
            sizeRaw = String(form.get('size') ?? '');
            nRaw = String(form.get('n') ?? '');
            // model 非我们的 Gemini 生图 → 重建 FormData 透传(保留 gpt-image-2 等)
            if (!(model in GEMINI_IMAGE_MODELS)) {
                // gpt-image:剥 response_format + 把比例(aspect_ratio / "16:9" 形态 size)翻成像素 size
                let transcodeTo: TranscodeTarget | null = null;
                let transcodeCompression: number | undefined;
                let wantStream = false;
                let partialImages = 0;
                let fromUrl = { requested: false, passthrough: false };
                if (isGptImageModel(model)) {
                    wantStream = String(form.get('stream') ?? '').toLowerCase() === 'true';
                    // 严格模式(opt-in):先按 Azure 标准校验 output_format/background/size,不合规 → 400
                    if (isStrictImageMode(req, search)) {
                        const err = strictGptImageError(
                            String(form.get('output_format') ?? ''),
                            String(form.get('background') ?? ''),
                            sizeRaw,
                            String(form.get('moderation') ?? ''),
                        );
                        if (err)
                            return err.startsWith('Invalid size')
                                ? gptImageSizeErrorResponse(err, cap)
                                : imageError(err, 400, cap, { code: 'invalid_value' });
                    }
                    // 官方入参校验(style / input_fidelity / prompt / n / quality / png+compression),400 官方文案
                    const promptField = form.get('prompt');
                    const pErr = officialGptImageParamError(
                        {
                            model,
                            promptPresent: promptField !== null,
                            promptType: typeof promptField === 'string' ? 'string' : 'object',
                            prompt: typeof promptField === 'string' ? promptField : '',
                            quality: form.get('quality') ?? undefined,
                            nRaw: form.get('n') ?? undefined,
                            multipart: true,
                            outputFormat: form.get('output_format') ?? undefined,
                            outputCompression: form.get('output_compression') ?? undefined,
                            hasStyle: form.has('style'),
                            hasInputFidelity: form.has('input_fidelity'),
                            background: form.get('background') ?? undefined,
                            moderation: form.get('moderation') ?? undefined,
                            tier5: isGptImage25Model(model),
                        },
                        cap,
                    );
                    if (pErr) return pErr;
                    const legacyFmt = gptImageLegacyGifSvgError(model, form.get('output_format'));
                    if (legacyFmt)
                        return imageError(legacyFmt.message, 400, cap, {
                            param: legacyFmt.param,
                            code: legacyFmt.code,
                        });
                    if (isGptImage26Model(model)) {
                        const sid = form.get('safety_identifier');
                        const e26 = gptImage26ParamError({
                            prompt: typeof promptField === 'string' ? promptField : '',
                            outputFormat: form.get('output_format') ?? undefined,
                            background: form.get('background') ?? undefined,
                            hasFrameCount: String(form.get('frame_count') ?? '').trim() !== '',
                            hasFrameDurationMs: String(form.get('frame_duration_ms') ?? '').trim() !== '',
                            safetyIdentifier: typeof sid === 'string' ? sid : undefined,
                            partialImages: form.get('partial_images') ?? undefined,
                            stream: wantStream,
                            hasMask: form.has('mask'),
                            hasMarkup: form.has('markup'),
                        });
                        if (e26) return imageError(e26.message, 400, cap, { param: e26.param, code: e26.code });
                    } else if (isGptImage25Model(model)) {
                        const tj = gptImageTransparentJpegError(form.get('background'), form.get('output_format'));
                        if (tj) return imageError(tj.message, 400, cap, { param: tj.param, code: tj.code });
                    }
                    // 伪流式限 n=1(completed 事件按官方单图形;多图流式官方也没有稳定语义)
                    const nVal = String(form.get('n') ?? '').trim();
                    if (wantStream && nVal !== '' && Number(nVal) > 1)
                        return imageError('stream supports n=1 only', 400, cap, { code: 'invalid_value', param: 'n' });
                    // /images/edits 必须带输入图(官方 400 missing_required_parameter)
                    if (isImagesEditsPath(path) && formImageFiles(form).length === 0) return missingImageError(cap);
                    // 单张输入图 ≤ 50MB(官方上限;此前 55.8MB 也照收出图,2026-11-30 客户官方对齐测试)。文案未用官方 key 实测。
                    const oversized = formImageFiles(form).find((f) => f.size > GPT_IMAGE_INPUT_MAX_BYTES);
                    if (oversized)
                        return imageError(
                            `Invalid image file: image size ${(oversized.size / 1024 / 1024).toFixed(1)}MB exceeds the maximum of 50MB.`,
                            400,
                            cap,
                            { param: 'image', code: 'invalid_image_file' },
                        );
                    // mask 必须是非空文件(文本字段 / 空文件此前被静默丢弃 → 整图重绘照常计费)
                    const maskErr = multipartMaskShapeError(form.get('mask'));
                    if (maskErr) return imageError(maskErr.message, 400, cap, { code: maskErr.code, param: 'mask' });
                    // 严格 / 非严格都做:请求 jpeg/webp → 服务端转码交付(上游恒返 png、无视 output_format)
                    transcodeTo = gptImageTranscodeTarget(String(form.get('output_format') ?? ''));
                    const c = Number(form.get('output_compression'));
                    transcodeCompression =
                        Number.isFinite(c) && String(form.get('output_compression') ?? '') !== '' ? c : undefined;
                    partialImages = parsePartialImages(form.get('partial_images'));
                    fromUrl = resolveFromUrl(
                        form.get('fromurl'),
                        form.get('response_format'),
                        form.get('output_format'),
                        form.get('background'),
                    );
                    normalizeGptImageForm(form);
                    if (fromUrl.passthrough) form.set('user', tagFromUrl(String(form.get('user') ?? '')));
                    sizeRaw = String(form.get('size') ?? '');
                    const gif26 = isGptImage26Gif(model, String(form.get('output_format') ?? ''));
                    if (gif26 && wantStream) return gifStreamError(cap);
                    if (isGptImage26Svg(model, String(form.get('output_format') ?? ''))) {
                        const fields: JsonRecord = {};
                        for (const [k, v] of form.entries()) if (typeof v === 'string') fields[k] = v;
                        foldSvgFormFields(fields);
                        const svgErr = gptImage26SvgError({
                            svg: fields.svg,
                            n: fields.n,
                            stream: wantStream,
                            outputCompression: fields.output_compression,
                        });
                        if (svgErr)
                            return imageError(svgErr.message, 400, cap, { param: svgErr.param, code: svgErr.code });
                    }
                    // 官方尺寸约束默认生效(非法 → 400 官方文案,不打上游;上游会静默改尺寸再计费)
                    const sizeErr = gptImageSizeFormatError(sizeRaw) ?? gptImageSizeError(sizeRaw, gif26);
                    if (sizeErr) return gptImageSizeErrorResponse(sizeErr, cap);
                }
                // multipart 入参不拆图字节(brief §3 Out),只记文本字段摘要
                if (cap)
                    recordRequestBody(
                        cap,
                        JSON.stringify({ model, prompt, response_format: responseFormat, _multipart: true }),
                        model,
                        false,
                    );
                const echo: ImageEchoFields = {
                    quality: String(form.get('quality') ?? ''),
                    background: String(form.get('background') ?? ''),
                    outputFormat: String(form.get('output_format') ?? ''),
                    gptDefaults: isGptImageModel(model),
                    tier5: isGptImage25Model(model),
                    safetyIdentifier: isGptImage26Model(model)
                        ? String(form.get('safety_identifier') ?? '') || undefined
                        : undefined,
                };
                // 原生流式分组(见 @/lib/image/native-stream):非 null 时上游按 SSE 回,partial 帧经它实时转给客户
                let nativeSink: NativePartialSink | null = null;
                const run = async (): Promise<NextResponse> => {
                    try {
                        // 统一入口:gpt-image 按有无输入图分流到上游 edits/generations(与调用 path 无关);
                        // 其余非 Gemini 图片模型仍按调用 path 原样透传 multipart。
                        const upstream = isGptImage26Svg(model, String(form.get('output_format') ?? ''))
                            ? await gptImage26SvgUpstream(req, form, null, search)
                            : isGptImageModel(model)
                              ? await gptImageUpstreamWithSizeRetry(req, form, null, search)
                              : await fetchUpstreamMultipart(req, form, path, search);
                        return await reshapeOpenAiImageResponse(
                            nativeSink ? await collapseImageSse(upstream, nativeSink) : upstream,
                            prompt,
                            sizeRaw,
                            cap,
                            req,
                            isGptImageModel(model) && (wantHostedUrl || fromUrl.requested),
                            transcodeTo,
                            echo,
                            transcodeCompression,
                            fromUrl.requested,
                        );
                    } catch (e) {
                        if (e instanceof SvgAuthorError)
                            return imageError(e.message, e.status, cap, {
                                param: e.param,
                                code: e.code,
                                type: e.type,
                            });
                        if (e instanceof ImageUrlError)
                            return imageError(e.message, 400, cap, {
                                code: 'invalid_image',
                                param: e instanceof MaskImageError ? 'mask' : 'image',
                            });
                        // 连不上 new-api 等网络异常:透出真实原因(不被外层 catch 兜底成笼统 400)
                        return imageError(
                            `upstream request failed: ${e instanceof Error ? e.message : String(e)}`,
                            500,
                            cap,
                            { type: 'server_error' },
                        );
                    }
                };
                // 伪流式:gpt-image + stream:true → 立即 200 开 SSE 保活,完成后发 completed 事件
                if (wantStream && isGptImageModel(model)) {
                    // 原生流式分组:stream / partial_images 交还上游,不发占位帧、不打 partial 计费标记
                    if (await isNativeStreamKey(req.headers.get('authorization'))) {
                        nativeSink = createNativePartialSink();
                        form.set('stream', 'true');
                        if (partialImages > 0) form.set('partial_images', String(partialImages));
                        return await gptImageSseResponse(run(), path, 0, undefined, nativeSink);
                    }
                    warmStreamPlaceholders();
                    const spec = placeholderSpecFromRequest(sizeRaw, echo.outputFormat, echo.background);
                    const frames = await markBilledPartialFrames(form, null, partialImages, spec);
                    return await gptImageSseResponse(run(), path, frames, { spec, quality: echo.quality || null });
                }
                return await run();
            }
            for (const file of formImageFiles(form)) {
                if (file instanceof File && file.size > 0) {
                    const buf = Buffer.from(await file.arrayBuffer());
                    if (buf.byteLength > IMAGE_FETCH_MAX_BYTES) {
                        return imageError(
                            `image too large: ${buf.byteLength} bytes (max ${IMAGE_FETCH_MAX_BYTES})`,
                            400,
                            cap,
                        );
                    }
                    inputParts.push({
                        inlineData: { mimeType: file.type || 'image/png', data: buf.toString('base64') },
                    });
                }
            }
            // multipart Gemini 入参摘要(不含图字节,brief §3 Out)
            if (cap)
                recordRequestBody(
                    cap,
                    JSON.stringify({
                        model,
                        prompt,
                        response_format: responseFormat,
                        aspect_ratio: aspectRatio,
                        images: inputParts.length,
                        _multipart: true,
                    }),
                    model,
                    false,
                );
        } else {
            const body = seedreamJson ?? ((await req.json()) as JsonRecord);
            model = String(body.model ?? '');
            prompt = String(body.prompt ?? '');
            responseFormat = String(body.response_format ?? 'url') || 'url';
            wantHostedUrl = String(body.response_format ?? '').toLowerCase() === 'url';
            aspectRatio = String(body.aspect_ratio ?? '');
            sizeRaw = String(body.size ?? '');
            nRaw = String(body.n ?? '');
            if (cap) recordRequestBody(cap, JSON.stringify(body), model, false);
            if (!(model in GEMINI_IMAGE_MODELS)) {
                // gpt-image:剥 response_format(zhiyunai 拒收 →400)+ 比例→像素 size(zhiyunai 不认
                // aspect_ratio / "16:9" 形态 size,默认出方图)。见 normalizeGptImageJson。
                let transcodeTo: TranscodeTarget | null = null;
                let transcodeCompression: number | undefined;
                let wantStream = false;
                let partialImages = 0;
                let fromUrl = { requested: false, passthrough: false };
                const seedream = isSeedreamModel(model);
                if (seedream) {
                    // 缺省 = url(上游 / 火山默认;客户显式 b64_json 才内联)→ 适配器恒返 b64,回程存图床换 url。
                    wantHostedUrl = responseFormat.toLowerCase() === 'url';
                    // 图层拆分 prompt 可空(自动拆全部要素),但 new-api 要求 prompt 非空 → 占位一个空格,
                    // 适配器 trim 后按空串交上游(2026-09-06 直连实测空 prompt 拆层正常)。
                    if (body.layer_decomposition === true && !String(body.prompt ?? '').trim()) body.prompt = ' ';
                }
                if (isGptImageModel(model)) {
                    wantStream = body.stream === true || body.stream === 'true';
                    // 严格模式(opt-in):先按 Azure 标准校验 output_format/background/size,不合规 → 400
                    if (isStrictImageMode(req, search)) {
                        const err = strictGptImageError(
                            typeof body.output_format === 'string' ? body.output_format : '',
                            typeof body.background === 'string' ? body.background : '',
                            sizeRaw,
                            typeof body.moderation === 'string' ? body.moderation : '',
                        );
                        if (err)
                            return err.startsWith('Invalid size')
                                ? gptImageSizeErrorResponse(err, cap)
                                : imageError(err, 400, cap, { code: 'invalid_value' });
                    }
                    // 官方入参校验(style / input_fidelity / prompt / n / quality / png+compression),400 官方文案
                    const pErr = officialGptImageParamError(
                        {
                            model,
                            promptPresent: body.prompt !== undefined,
                            promptType: body.prompt === null ? 'object' : typeof body.prompt,
                            prompt: typeof body.prompt === 'string' ? body.prompt : '',
                            quality: body.quality,
                            nRaw: body.n,
                            multipart: false,
                            outputFormat: body.output_format,
                            outputCompression: body.output_compression,
                            hasStyle: 'style' in body,
                            hasInputFidelity: 'input_fidelity' in body,
                            background: body.background,
                            moderation: body.moderation,
                            tier5: isGptImage25Model(model),
                        },
                        cap,
                    );
                    if (pErr) return pErr;
                    const legacyFmt = gptImageLegacyGifSvgError(model, body.output_format);
                    if (legacyFmt)
                        return imageError(legacyFmt.message, 400, cap, {
                            param: legacyFmt.param,
                            code: legacyFmt.code,
                        });
                    if (isGptImage26Model(model)) {
                        const e26 = gptImage26ParamError({
                            prompt: typeof body.prompt === 'string' ? body.prompt : '',
                            outputFormat: body.output_format,
                            background: body.background,
                            hasFrameCount: body.frame_count !== undefined && body.frame_count !== null,
                            hasFrameDurationMs: body.frame_duration_ms !== undefined && body.frame_duration_ms !== null,
                            safetyIdentifier: body.safety_identifier,
                            partialImages: body.partial_images,
                            stream: wantStream,
                            hasMask: body.mask !== undefined && body.mask !== null,
                            hasMarkup: body.markup !== undefined && body.markup !== null,
                        });
                        if (e26) return imageError(e26.message, 400, cap, { param: e26.param, code: e26.code });
                    } else if (isGptImage25Model(model)) {
                        const tj = gptImageTransparentJpegError(body.background, body.output_format);
                        if (tj) return imageError(tj.message, 400, cap, { param: tj.param, code: tj.code });
                    }
                    // 伪流式限 n=1(completed 事件按官方单图形)
                    if (wantStream && body.n != null && Number(body.n) > 1)
                        return imageError('stream supports n=1 only', 400, cap, { code: 'invalid_value', param: 'n' });
                    // /images/edits 必须带输入图(JSON 形:官方 images[{image_url|file_id}],或自家 image / image_url)
                    if (isImagesEditsPath(path) && jsonImageRefs(body).length === 0) return missingImageError(cap);
                    // mask 形态(官方 { image_url | file_id } 恰好一个非空字符串):`{}` / 数字 file_id / 空串此前
                    // 解不出引用就被当成没传 mask 静默丢弃、200 出图计费(2026-11-02 客户官方兼容测试)。
                    const maskErr = jsonMaskShapeError(body.mask);
                    if (maskErr) return imageError(maskErr.message, 400, cap, { code: maskErr.code, param: 'mask' });
                    // 严格 / 非严格都做:请求 jpeg/webp → 服务端转码交付(上游恒返 png、无视 output_format)
                    transcodeTo = gptImageTranscodeTarget(
                        typeof body.output_format === 'string' ? body.output_format : '',
                    );
                    transcodeCompression =
                        typeof body.output_compression === 'number' ? body.output_compression : undefined;
                    partialImages = parsePartialImages(body.partial_images);
                    fromUrl = resolveFromUrl(body.fromurl, body.response_format, body.output_format, body.background);
                    normalizeGptImageJson(body);
                    if (fromUrl.passthrough) body.user = tagFromUrl(typeof body.user === 'string' ? body.user : '');
                    sizeRaw = typeof body.size === 'string' ? body.size : '';
                    const gif26 = isGptImage26Gif(
                        model,
                        typeof body.output_format === 'string' ? body.output_format : '',
                    );
                    if (gif26 && wantStream) return gifStreamError(cap);
                    if (isGptImage26Svg(model, typeof body.output_format === 'string' ? body.output_format : '')) {
                        const svgErr = gptImage26SvgError({
                            svg: body.svg,
                            n: body.n,
                            stream: wantStream,
                            outputCompression: body.output_compression,
                        });
                        if (svgErr)
                            return imageError(svgErr.message, 400, cap, { param: svgErr.param, code: svgErr.code });
                    }
                    // 官方尺寸约束默认生效(同 multipart 分支)
                    const sizeErr = gptImageSizeFormatError(sizeRaw) ?? gptImageSizeError(sizeRaw, gif26);
                    if (sizeErr) return gptImageSizeErrorResponse(sizeErr, cap);
                }
                const echo: ImageEchoFields = {
                    quality: typeof body.quality === 'string' ? body.quality : '',
                    background: typeof body.background === 'string' ? body.background : '',
                    outputFormat: typeof body.output_format === 'string' ? body.output_format : '',
                    gptDefaults: isGptImageModel(model),
                    recognized: seedream,
                    tier5: isGptImage25Model(model),
                    safetyIdentifier:
                        isGptImage26Model(model) && typeof body.safety_identifier === 'string'
                            ? body.safety_identifier || undefined
                            : undefined,
                };
                // 原生流式分组(见 @/lib/image/native-stream):非 null 时上游按 SSE 回,partial 帧经它实时转给客户
                let nativeSink: NativePartialSink | null = null;
                const run = async (): Promise<NextResponse> => {
                    try {
                        // 统一入口:gpt-image body 里带 images/image/image_url → 图生图 edits;否则文生图 generations。
                        const upstream = isGptImage26Svg(
                            model,
                            typeof body.output_format === 'string' ? body.output_format : '',
                        )
                            ? await gptImage26SvgUpstream(req, null, body, search)
                            : isGptImageModel(model)
                              ? await gptImageUpstreamWithSizeRetry(req, null, body, search)
                              : await fetchUpstreamJson(req, body, seedream ? '/images/generations' : path, search);
                        return await reshapeOpenAiImageResponse(
                            nativeSink ? await collapseImageSse(upstream, nativeSink) : upstream,
                            prompt,
                            sizeRaw,
                            cap,
                            req,
                            (isGptImageModel(model) || seedream) && (wantHostedUrl || fromUrl.requested),
                            transcodeTo,
                            echo,
                            transcodeCompression,
                            fromUrl.requested,
                        );
                    } catch (e) {
                        if (e instanceof SvgAuthorError)
                            return imageError(e.message, e.status, cap, {
                                param: e.param,
                                code: e.code,
                                type: e.type,
                            });
                        if (e instanceof ImageUrlError)
                            return imageError(e.message, 400, cap, {
                                code: 'invalid_image',
                                param: e instanceof MaskImageError ? 'mask' : 'image',
                            });
                        return imageError(
                            `upstream request failed: ${e instanceof Error ? e.message : String(e)}`,
                            500,
                            cap,
                            { type: 'server_error' },
                        );
                    }
                };
                // 伪流式:gpt-image + stream:true → 立即 200 开 SSE 保活,完成后发 completed 事件
                if (wantStream && isGptImageModel(model)) {
                    // 原生流式分组:stream / partial_images 交还上游,不发占位帧、不打 partial 计费标记
                    if (await isNativeStreamKey(req.headers.get('authorization'))) {
                        nativeSink = createNativePartialSink();
                        body.stream = true;
                        if (partialImages > 0) body.partial_images = partialImages;
                        return await gptImageSseResponse(run(), path, 0, undefined, nativeSink);
                    }
                    warmStreamPlaceholders();
                    const spec = placeholderSpecFromRequest(sizeRaw, echo.outputFormat, echo.background);
                    const frames = await markBilledPartialFrames(null, body, partialImages, spec);
                    return await gptImageSseResponse(run(), path, frames, { spec, quality: echo.quality || null });
                }
                return await run();
            }
            // JSON 形态:官方 images[{image_url|file_id}] / 自家 image、image_url(data URL / 外部 URL 字符串或数组)
            for (const img of await extractJsonInputImages(body, req)) inputParts.push({ inlineData: img });
        }
    } catch (e) {
        if (e instanceof ImageUrlError)
            return imageError(e.message, 400, cap, { code: 'invalid_image', param: 'image' });
        return imageError('invalid request body', 400, cap);
    }

    // ---- aspect_ratio 校验 ----
    // "" 和 "auto"(大小写不限)= "不指定"。业界客户端(OpenAI gpt-image size:"auto" 等)
    // 常默认发 auto,不能当非法值拒。
    const wantsAuto = aspectRatio === '' || aspectRatio.toLowerCase() === 'auto';
    const allowed = GEMINI_ASPECT_RATIOS[model];
    if (aspectRatio && !wantsAuto && !allowed.has(aspectRatio)) {
        return imageError(`unsupported aspect_ratio "${aspectRatio}" for ${model}`, 400, cap, {
            code: 'invalid_value',
            param: 'aspect_ratio',
        });
    }

    // size:仅 pro 可选 1K/2K/4K(默认 4K),其余模型忽略;非法值 → 400。
    let imageSize: '1K' | '2K' | '4K';
    try {
        imageSize = resolveImageSize(model, sizeRaw);
    } catch (e) {
        if (e instanceof ImageSizeError)
            return imageError(e.message, 400, cap, { code: 'invalid_value', param: 'size' });
        throw e;
    }

    // 显式合法比例 → 按显式注入;auto/空 + 有输入图(图生图)→ 读主图尺寸注入
    // 最近的合法比例(Gemini 默认 1:1 不跟随输入图,见 aspectRatioFromInput);
    // auto/空 + 无输入图(文生图)/ 尺寸读不出 → 不注入,走 Gemini 默认。
    const imageConfig: Record<string, string> = { imageSize };
    if (!wantsAuto) {
        imageConfig.aspectRatio = aspectRatio;
    } else {
        const inputAspect = aspectRatioFromInput(inputParts, model);
        if (inputAspect) imageConfig.aspectRatio = inputAspect;
    }

    // ---- 拼 Gemini contents:prompt 文本 + 参考图 inlineData ----
    const parts: GeminiInputPart[] = [{ text: prompt }, ...inputParts];
    // 多图:Gemini 忽略 imageConfig.aspectRatio,必须用文字强指令锁定画幅(imageConfig 对多图无效)。
    // 客户没选比例(auto)→ 跟随第一张参考图(配饰上身);选了比例 → 锁定客户选的比例(可选比例场景)。
    if (inputParts.length >= 2) {
        parts.push({ text: wantsAuto ? MULTI_IMAGE_ASPECT_INSTRUCTION : explicitAspectInstruction(aspectRatio) });
    }
    // n(多图):Gemini 单次只出 1 图 → fan-out n 个并行请求(clamp 1-4,防大 n 打爆并发/账单;
    // 非整数 / 缺省 / 非法值一律按 1)。每个请求独立过 new-api 计费,n 张 = n 次扣费。
    const nParsed = Number(nRaw);
    const n = Number.isFinite(nParsed) && nParsed >= 1 ? Math.min(4, Math.trunc(nParsed)) : 1;

    const requestBody = JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { imageConfig } });
    const settled = await Promise.allSettled(
        Array.from({ length: n }, () => geminiGenerateWithFailover(req, model, requestBody)),
    );

    // 汇总:成功的收图;失败的记数,留第一个非 2xx 响应做「全失败」时的透传载体
    // (n=1 时与旧单张行为逐字节一致:上游错误原样透传,含 status/body)。
    const images: Array<{ mimeType: string; data: string }> = [];
    let firstErrorResponse: Response | null = null;
    let failedCount = 0;
    for (const s of settled) {
        if (s.status === 'rejected') {
            failedCount++;
            continue;
        }
        const upstream = s.value;
        if (!upstream.ok) {
            failedCount++;
            if (!firstErrorResponse) firstErrorResponse = upstream;
            continue;
        }
        try {
            const upstreamData = (await upstream.json()) as {
                candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
            };
            const inlineData = (upstreamData.candidates?.[0]?.content?.parts ?? []).find(
                (p) => p.inlineData,
            )?.inlineData;
            if (inlineData) images.push(inlineData);
            else failedCount++;
        } catch {
            failedCount++;
        }
    }

    if (images.length === 0) {
        if (firstErrorResponse) {
            return cap ? captureResponse(cap, firstErrorResponse) : passthroughResponse(firstErrorResponse);
        }
        return imageError('no image generated', 500, cap, { type: 'server_error' });
    }

    // ---- 包成 DALL·E 响应(部分失败 → 返成功子集 200 + 头标失败数)----
    const respHeaders: Record<string, string> = { 'X-Silkroadai-Translated': 'gemini-native' };
    if (failedCount > 0) respHeaders['X-Silkroadai-Images-Failed'] = String(failedCount);
    const data: JsonRecord[] = [];
    let refs: string[] = [];
    for (const { mimeType, data: b64 } of images) {
        if (responseFormat === 'b64_json') {
            data.push({ b64_json: b64 });
        } else {
            const stored = await storeGeneratedImage(req, Buffer.from(b64, 'base64'), mimeType, b64);
            data.push({ url: stored.url });
            if (stored.ossFallback) respHeaders['X-Silkroadai-Oss-Fallback'] = 'yes';
            if (stored.r2Fallback) respHeaders['X-Silkroadai-R2-Fallback'] = 'yes';
            refs = refs.concat(hostedRefs(stored));
        }
    }

    const dalleResp = { created: Math.floor(Date.now() / 1000), data };
    if (cap) captureJsonResponse(cap, 200, dalleResp, refs);
    return NextResponse.json(dalleResp, { status: 200, headers: respHeaders });
}

/**
 * 视频轮询(GET /video/generations/{id}):转发 new-api,若任务已完成且 video_url 是我们平台 R2、
 * 且该客户配了自定义 OSS,则把成片转存到客户 bucket 并改写 video_url 为客户域名。
 * 这是视频版的「自定义对象存储」——镜像生图的 storeGeneratedImage,但生图在生成时存(代理里有客户 key),
 * 视频成片是 new-api 异步轮询时由适配器落到平台 R2(那一步没有客户身份),所以放到客户【轮询】这步做
 * (轮询请求带客户 sk-xxx → 能反查 user → OSS 配置)。HEAD 幂等:重复轮询不重复下载+上传。
 * 任何故障一律保持平台 R2 直链 —— 绝不因客户 OSS 转存失败而让客户拿不到片。
 */
async function handleVideoPoll(req: NextRequest, path: string, search: string): Promise<NextResponse> {
    const upstream = await fetch(`${NEWAPI_BASE_URL}/v1${path}${search}`, {
        method: 'GET',
        headers: forwardHeaders(req),
    });
    const text = await upstream.text();
    if (!upstream.ok) {
        return new NextResponse(text, { status: upstream.status, headers: { 'Content-Type': 'application/json' } });
    }
    let body: JsonRecord;
    try {
        body = JSON.parse(text) as JsonRecord;
    } catch {
        return new NextResponse(text, { status: upstream.status, headers: { 'Content-Type': 'application/json' } });
    }

    try {
        const data = body.data as JsonRecord | undefined;
        const inner = data?.data as JsonRecord | undefined;
        const status = String(data?.status ?? '').toUpperCase();
        const videoUrl = typeof inner?.video_url === 'string' ? (inner.video_url as string) : null;
        const r2Base = (process.env.R2_PUBLIC_URL || '').replace(/\/$/, '');
        if (status === 'SUCCESS' && videoUrl && r2Base && videoUrl.startsWith(r2Base + '/') && inner) {
            const userId = await resolveUserIdFromAuthHeader(req.headers.get('authorization'));
            const ossConfig = userId ? await getOssConfig(userId) : null;
            if (ossConfig && ossConfig.status === 'active') {
                const key = videoUrl.slice(r2Base.length + 1);
                let ossUrl: string | null = null;
                if (await objectExistsInOss(ossConfig, key)) {
                    ossUrl = ossPublicUrl(ossConfig, key);
                } else {
                    const vid = await fetch(videoUrl);
                    if (vid.ok) {
                        const buf = Buffer.from(await vid.arrayBuffer());
                        const ct = vid.headers.get('content-type') || 'video/mp4';
                        ossUrl = await uploadToCustomerOss(ossConfig, buf, key, ct);
                    }
                }
                if (ossUrl) {
                    inner.video_url = ossUrl;
                    inner.url = ossUrl;
                    if (Array.isArray(inner.urls)) inner.urls = [ossUrl];
                }
            }
        }

        // result_url 重写:new-api 生成的 result_url 是「内容代理」(…/v1/videos/{id}/content),需带 key
        // 且靠 new-api 从渠道 base_url 回抓视频;2026-07-04 把 ch41 base_url 内网化(修 CF 502/524)后
        // 回抓失效 → 401/403(客户反馈「result_url 不是视频地址」)。这里把它改写成 inner 里可播的直链
        // (客户 OSS 优先,否则平台 R2 —— 即上面同一份 video_url),让仍在用 result_url 的老客户自动恢复。
        // data.data.video_url 一直是对的直链,不受影响;失败/未完成任务不改写(finalVideoUrl 为空)。
        const finalVideoUrl = typeof inner?.video_url === 'string' ? (inner.video_url as string) : null;
        if (status === 'SUCCESS' && data && finalVideoUrl && /^https?:\/\//.test(finalVideoUrl)) {
            data.result_url = finalVideoUrl;
        }
    } catch (e) {
        // DB / OSS / R2 任一故障都不阻断:保持平台 R2 直链返回(客户照样拿得到片)
        console.warn('[v1-proxy] video customer-OSS rehost failed, keeping platform R2', e);
    }
    return NextResponse.json(body, { status: upstream.status });
}

/**
 * Claude prompt-cache 透明增强:把可缓存的 OpenAI 格式 Claude 请求翻译成原生
 * /v1/messages(注入 cache_control)发给 new-api,响应翻回 OpenAI 形。
 *
 * 安全:翻译请求被上游拒(网络异常 / 非 2xx)→ 回退原透传(翻译请求未计费,
 * 重发原 body 安全),零回归。响应翻译(含流式)失败也不重发(已计费),返错误形。
 * 详见 ./claude-chat-cache.ts。
 */
async function handleClaudeCachedChat(
    req: NextRequest,
    originalBody: JsonRecord,
    anthropicBody: JsonRecord,
    path: string,
    search: string,
    cap: CaptureCtx | null,
): Promise<NextResponse> {
    const model = String(originalBody.model ?? '');
    const wantStream = anthropicBody.stream === true;

    let upstream: Response;
    try {
        upstream = await fetch(`${NEWAPI_BASE_URL}/v1/messages`, {
            method: 'POST',
            headers: jsonForwardHeaders(req),
            body: JSON.stringify(anthropicBody),
        });
    } catch {
        return forwardToNewApi(req, originalBody, path, search, cap); // 网络异常 → 回退透传
    }

    // 上游拒(4xx/5xx):翻译请求未产生计费,重发原始请求安全 → 回退透传(零回归)
    if (!upstream.ok) {
        await upstream.body?.cancel().catch(() => {});
        return forwardToNewApi(req, originalBody, path, search, cap);
    }

    // 流式:逐事件翻 Anthropic SSE → OpenAI chunk
    if (wantStream) {
        if (!upstream.body) return forwardToNewApi(req, originalBody, path, search, cap);
        // 守卫在这条路径上只负责 keep-alive:翻译器内部把上游读错/无 message_stop 的
        // 提前收流都转成 finish_reason:"error" 尾帧后【干净 close】(它拿得到 id/model,
        // 尾帧形状更完整),错误不会传播到这里;shape 仅作防御性兜底。
        const translated = guardSseStream(translateAnthropicSseToOpenAi(upstream.body, model), {
            shape: 'openai',
            model,
            label: 'proxy/chat/completions#cache-injected',
        });
        const headers = new Headers({
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
        });
        const resp = cap
            ? captureResponse(cap, new Response(translated, { status: 200, headers }))
            : new NextResponse(translated, { status: 200, headers });
        resp.headers.set('X-Silkroadai-Cache-Injected', 'claude');
        return resp;
    }

    // 非流式:Anthropic message → OpenAI chat.completion
    let anthropicJson: JsonRecord;
    try {
        anthropicJson = (await upstream.json()) as JsonRecord;
    } catch {
        const err = { error: { message: 'upstream returned non-JSON', type: 'api_error' } };
        if (cap) captureJsonResponse(cap, 502, err);
        return NextResponse.json(err, { status: 502 });
    }
    const openai = anthropicToOpenAiChat(anthropicJson, model);
    if (cap) captureJsonResponse(cap, 200, openai);
    const resp = NextResponse.json(openai);
    resp.headers.set('X-Silkroadai-Cache-Injected', 'claude');
    return resp;
}

const BALANCE_PATHS = new Set(['/dashboard/billing/subscription', '/dashboard/billing/usage', '/balance']);

/**
 * GET /v1/key — key 自查端点(借鉴 OpenRouter `GET /api/v1/key`)。
 * 客户拿 sk- 编程自查:别名 / 状态 / 档次 / 账户余额 / 本 key 累计用量,不用登后台。
 * new-api 没有这个端点(纯透传时代这里是 404)→ 拦截是纯增量,零兼容风险。
 *
 * 语义:
 * - 预算在【账户级】(gotcha #12:token 恒 unlimited_quota),余额字段叫
 *   account_balance 明示"这是账户的、不是本 key 的";key 级只有累计消费
 *   (60s 行缓存,best-effort);
 * - 余额是本端点的主用途(脚本监控),拿不到就 503(与 /dashboard/billing/* 一致,
 *   不给 null 让脚本误判);档次显示名 / key 用量是次要信息,失败给 null 不拖垮响应;
 * - 撤销/未知 key 一律 401(与余额查询一致,revoked key 不该在任何端点可用);
 * - 与余额查询同样在 beginCapture 之前拦截,不记请求日志。
 */
async function handleKeySelfInspect(req: NextRequest): Promise<NextResponse> {
    const auth = req.headers.get('authorization') || '';
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (!m) return billingError('Missing bearer token', 401);
    const raw = m[1].trim();
    const stored = raw.startsWith('sk-') ? raw.slice(3) : raw; // DB 存无 sk- 前缀

    const token = await prisma.newApiToken.findUnique({
        where: { newapi_token_value: stored },
        select: {
            id: true,
            user_id: true,
            key_alias: true,
            status: true,
            tier: true,
            created_at: true,
            model_limits_enabled: true,
            model_limits: true,
            newapi_token_id: true,
            user: { select: { newapi_user_id: true, newapi_access_token: true, tenant_id: true } },
        },
    });
    if (!token || token.status !== 'active') return billingError('Invalid token', 401);

    let bal: CustomerBalance;
    try {
        bal = await getCustomerBalance(token.user_id);
    } catch (err) {
        console.warn('[key-inspect] balance unavailable', {
            err: err instanceof Error ? err.message : String(err),
        });
        return billingError('balance temporarily unavailable', 503);
    }

    // 档次显示名按 key 主人的 tenant 解析(与 /keys 页、建 key POST 同标准)——
    // 白标 tenant 客户不能看到平台的牌子(ChannelGroup 是 @@unique([tenant_id, key]))
    let tierDisplayName: string | null = null;
    try {
        const groups = await listEnabledChannelGroups(token.user.tenant_id ?? null);
        tierDisplayName = groups.find((g) => g.key === token.tier)?.display_name ?? null;
    } catch (err) {
        console.warn('[key-inspect] tier display name unavailable', {
            err: err instanceof Error ? err.message : String(err),
        });
    }

    // 本 key 用量(60s 行缓存,best-effort):
    // - recent_used_cny:字段名沿用(对外契约不改),2026-11-11 起取值是 new-api token
    //   行的【累计毛消费】used_quota(不含退款扣减,非对账口径);此前的「近 1000 条日志
    //   求和」实际在全表 count 且结果基本为 0,已废弃(见 token-usage.ts 头注释);
    // - last_used_at 只在 source==='live' 时给(缓存命中时 helper 返回的是缓存写入
    //   时间,不是真实最后使用时间 —— 机读端点不能给撒谎数据):字段省略 = 本次未知,
    //   null = 确认从未使用。
    let keyUsage: { recent_used_cny: number; last_used_at?: string | null; source: string } | null = null;
    try {
        if (token.user.newapi_user_id != null) {
            const snap = await getTokenUsageWithCache({
                prismaTokenId: token.id,
                newapiUserId: token.user.newapi_user_id,
                newapiAccessToken: token.user.newapi_access_token,
                newapiTokenId: token.newapi_token_id,
            });
            keyUsage = {
                recent_used_cny: quotaToCny(Number(snap.used_quota)),
                ...(snap.source === 'live'
                    ? { last_used_at: snap.last_used_at ? snap.last_used_at.toISOString() : null }
                    : {}),
                source: snap.source,
            };
        }
    } catch (err) {
        console.warn('[key-inspect] key usage unavailable', {
            err: err instanceof Error ? err.message : String(err),
        });
    }

    const round4 = (n: number) => Number(n.toFixed(4)); // 与 /v1/balance 同舍入,不漏浮点噪音
    return NextResponse.json({
        data: {
            key_alias: token.key_alias,
            status: token.status,
            tier: token.tier,
            tier_display_name: tierDisplayName,
            created_at: token.created_at.toISOString(),
            model_limits_enabled: token.model_limits_enabled,
            model_limits: token.model_limits,
            account_balance: {
                balance_cny: round4(bal.balanceCny),
                spent_cny: round4(bal.spentCny),
                currency: 'CNY',
                // 监控脚本必须能分辨"新鲜余额"和"new-api 不可达时的陈旧兜底值"
                stale: bal.stale,
            },
            key_usage: keyUsage,
        },
    });
}

/** OpenAI 形错误(与 new-api 一致,客户端余额工具能识别)。 */
function billingError(message: string, status: number): NextResponse {
    return NextResponse.json({ error: { message, type: 'new_api_error', code: '' } }, { status });
}

/**
 * 余额查询(portal 自答,不透传 new-api)。
 *
 * portal 给客户的 key 是 unlimited_quota(预算在账户级 user.quota,gotcha #12),new-api 的
 * 标准 /v1/dashboard/billing/* 只看 key 层 → 占位无限额度 + 0 用量,查不到真实余额。这里用
 * sk- 反查账户(NewApiToken.newapi_token_value 存 48 字符【无 sk- 前缀】,token-format.ts),
 * getCustomerBalance 拿真实 ¥(已扣视频失败退款),按端点形态返回:
 *   - /dashboard/billing/subscription → OpenAI 形,hard_limit_usd = 总额度(余+耗) USD
 *   - /dashboard/billing/usage        → OpenAI 形,total_usage = 已用美分(cents)
 *   - /balance                        → 直观 ¥ 形(portal 自有,脚本监控友好)
 */
async function handleBalanceQuery(req: NextRequest, path: string): Promise<NextResponse> {
    const auth = req.headers.get('authorization') || '';
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (!m) return billingError('Missing bearer token', 401);
    const raw = m[1].trim();
    const stored = raw.startsWith('sk-') ? raw.slice(3) : raw; // DB 存无 sk- 前缀

    const token = await prisma.newApiToken.findUnique({
        where: { newapi_token_value: stored },
        select: { user_id: true, status: true },
    });
    if (!token || token.status !== 'active') return billingError('Invalid token', 401);

    let bal: CustomerBalance;
    try {
        bal = await getCustomerBalance(token.user_id);
    } catch {
        return billingError('balance temporarily unavailable', 503);
    }

    // 真实汇率折 $(客户监控脚本看的是真美元)— 不能用 USD_TO_CNY_RATE(那是
    // quota 换算因子,计价单位迁移后 =1,不是汇率)。
    const toUsd = (cny: number) => cny / REAL_USD_TO_CNY;

    if (path === '/dashboard/billing/usage') {
        // OpenAI 兼容:total_usage 单位 = 美分(cents)。
        return NextResponse.json({ object: 'list', total_usage: Math.round(toUsd(bal.spentCny) * 100) });
    }
    if (path === '/dashboard/billing/subscription') {
        const limitUsd = toUsd(bal.balanceCny + bal.spentCny); // 总额度 = 余额 + 已用
        return NextResponse.json({
            object: 'billing_subscription',
            has_payment_method: true,
            soft_limit_usd: limitUsd,
            hard_limit_usd: limitUsd,
            system_hard_limit_usd: limitUsd,
            access_until: 0,
        });
    }
    // /balance — portal 自有直观形(¥ 余额直接给,脚本监控友好)
    return NextResponse.json({
        object: 'balance',
        currency: 'CNY',
        balance_cny: Number(bal.balanceCny.toFixed(4)),
        used_cny: Number(bal.spentCny.toFixed(4)),
        balance_usd: Number(toUsd(bal.balanceCny).toFixed(4)),
        stale: bal.stale,
    });
}

// ============================ 异步生图(opt-in ?async=true)============================
// DB + 信封在 ./async-image;这里做「提交(秒回 task_id)」「后台跑生图」「结果查询」三件。
// 后台执行放这里(不放 async-image)是因为要调本文件的 handleImagesDalle / storeGeneratedImage,
// 反过来 import 会成循环依赖。计费不变:后台真调 new-api,成功才扣 token。

/** 尽力从请求体嗅 model(仅 task 行展示;成功后 result_json 里有权威 model)。 */
function sniffModel(contentType: string, bodyBuf: ArrayBuffer): string | null {
    try {
        const text = Buffer.from(bodyBuf).toString('utf8');
        if (contentType.includes('application/json')) {
            const m = JSON.parse(text) as { model?: unknown };
            return typeof m.model === 'string' ? m.model : null;
        }
        const mm = text.match(/name="model"\r?\n\r?\n([^\r\n]+)/); // multipart 轻量取
        return mm ? mm[1].trim() : null;
    } catch {
        return null;
    }
}

function sniffImageMime(buf: Buffer): string {
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP')
        return 'image/webp';
    if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
    if (isSvgBytes(buf)) return 'image/svg+xml';
    return 'image/png';
}

/** 后台跑生图:用捕获的请求重建 Request → handleImagesDalle → 确保出图床 URL(b64 转存)→ 落库。 */
/** Phase 2:任务终态回调。POST `{ topic, data }` 到客户 webhook,best-effort,3 次重试,永不抛。 */
async function sendTaskWebhook(webhookUrl: string, body: unknown): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const r = await fetch(webhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(10_000),
            });
            if (r.ok) return;
        } catch {
            /* 网络失败 → 重试 */
        }
        if (attempt < 2) await new Promise((res) => setTimeout(res, 1000 * (attempt + 1)));
    }
    console.warn('[async-image] webhook delivery failed after retries:', webhookUrl.slice(0, 80));
}

async function runAsyncImageTask(
    taskId: string,
    webhookUrl: string | null,
    url: string,
    headers: Headers,
    bodyBuf: ArrayBuffer,
    path: string,
    search: string,
): Promise<void> {
    await markImageTaskStarted(taskId);
    try {
        const bgReq = new NextRequest(url, { method: 'POST', headers, body: bodyBuf });
        const resp = await handleImagesDalle(bgReq, path, search, null);
        const bodyText = await resp.text();
        let json: JsonRecord | null = null;
        try {
            json = bodyText ? (JSON.parse(bodyText) as JsonRecord) : null;
        } catch {
            json = null;
        }
        if (resp.status < 200 || resp.status >= 300 || !json) {
            await saveImageTaskFailure(taskId, `upstream ${resp.status}: ${bodyText.slice(0, 1000)}`);
            return;
        }
        // 确保每个 data 项都有图床 url(任何内联 b64_json → 转存换成稳定 url)
        const data = Array.isArray(json.data) ? (json.data as Array<Record<string, unknown>>) : [];
        for (const item of data) {
            if (!item.url && typeof item.b64_json === 'string' && item.b64_json) {
                const buf = Buffer.from(item.b64_json, 'base64');
                const stored = await storeGeneratedImage(bgReq, buf, sniffImageMime(buf), item.b64_json);
                item.url = stored.url;
                item.b64_json = '';
            }
        }
        await saveImageTaskSuccess(taskId, json);
    } catch (e) {
        await saveImageTaskFailure(taskId, e instanceof Error ? e.message : String(e));
    } finally {
        // 终态已落库(SUCCESS/FAILURE 任一路径都到这)→ 回调客户 webhook,带最终 status + url
        if (webhookUrl) {
            const body = await buildWebhookForTask(taskId).catch(() => null);
            if (body) await sendTaskWebhook(webhookUrl, body);
        }
    }
}

/** 提交:opt-in `?async=true`。秒回 task_id,后台异步生图。 */
async function handleAsyncImageSubmit(req: NextRequest, path: string, search: string): Promise<NextResponse> {
    let userId: string | null;
    try {
        userId = await resolveUserIdFromAuthHeader(req.headers.get('authorization'));
    } catch {
        return NextResponse.json({ code: 'error', message: 'auth lookup failed', data: null }, { status: 500 });
    }
    if (!userId)
        return NextResponse.json({ code: 'unauthorized', message: 'invalid api key', data: null }, { status: 401 });

    // Phase 2:可选 webhook 回调 URL(SSRF 守门:只放公网 http(s),拒 localhost/私网字面量)
    const webhookUrl = new URLSearchParams(search).get('webhook');
    if (webhookUrl && isDisallowedImageUrl(webhookUrl)) {
        return NextResponse.json(
            { code: 'invalid_webhook', message: 'webhook must be a public http(s) URL', data: null },
            { status: 400 },
        );
    }

    const bodyBuf = await req.arrayBuffer();
    const headers = new Headers(req.headers);
    const endpoint: ImageTaskEndpoint = path === '/images/edits' ? 'edits' : 'generations';
    const model = sniffModel(req.headers.get('content-type') || '', bodyBuf);
    const taskId = newImageTaskId();
    const submitTime = new Date();
    try {
        await createImageTask(taskId, userId, model, endpoint);
    } catch (e) {
        console.error('[async-image] createTask failed', e);
        return NextResponse.json({ code: 'error', message: 'failed to create task', data: null }, { status: 500 });
    }
    // 去掉 async/webhook,后台按普通同步生图跑
    const sp = new URLSearchParams(search);
    sp.delete('async');
    sp.delete('webhook');
    const cleanSearch = sp.toString() ? `?${sp.toString()}` : '';
    const cleanUrl = req.url.split('?')[0] + cleanSearch;
    void runAsyncImageTask(taskId, webhookUrl, cleanUrl, headers, bodyBuf, path, cleanSearch);
    return NextResponse.json(buildSubmitEnvelope(taskId, submitTime), { status: 200 });
}

/** 查询:GET /v1/images/tasks/{task_id}。IDOR 按 user_id 守门。 */
async function handleAsyncImageQuery(req: NextRequest, path: string): Promise<NextResponse> {
    let userId: string | null;
    try {
        userId = await resolveUserIdFromAuthHeader(req.headers.get('authorization'));
    } catch {
        return NextResponse.json({ code: 'error', message: 'auth lookup failed', data: null }, { status: 500 });
    }
    if (!userId)
        return NextResponse.json({ code: 'unauthorized', message: 'invalid api key', data: null }, { status: 401 });
    const taskId = path.split('/').pop() || '';
    let row;
    try {
        row = await getImageTask(taskId, userId);
    } catch {
        return NextResponse.json({ code: 'error', message: 'lookup failed', data: null }, { status: 500 });
    }
    if (!row) return NextResponse.json(notFoundEnvelope(), { status: 200 });
    return NextResponse.json(buildQueryEnvelope(row), { status: 200 });
}

async function handleRequest(req: NextRequest, params: Promise<{ path: string[] }>): Promise<NextResponse> {
    const { path: segments } = await params;
    const path = '/' + (segments ?? []).join('/');
    const search = req.nextUrl.search || '';

    // 独立门户形态(PORTAL_FLAVOR=seedance-enterprise 实例):/v1 只服务 seedance 视频
    // 端点(sk-ent- key + 每客户独立上游 key + ¥账本自扣),其余路径 404。主站实例不受影响。
    if (isEnterpriseFlavor()) return handleEnterpriseV1(req, path);

    // 临时诊断(env HDR_CAPTURE=1,默认关):记 /messages + /chat/completions POST 的请求头
    // 名+值(脱敏 auth),带账户 id + token 尾 4 位精确定位。用于抓客户端注入的异常头
    // (如 kiro profileArn)。查完把 HDR_CAPTURE 撤掉。
    if (
        process.env.HDR_CAPTURE === '1' &&
        req.method === 'POST' &&
        (path === '/messages' || path === '/chat/completions')
    ) {
        const auth = req.headers.get('authorization') || req.headers.get('x-api-key') || '';
        const tokFp = auth.replace(/^Bearer\s+/i, '').slice(-4);
        const hdrs: Record<string, string> = {};
        req.headers.forEach((v, k) => {
            hdrs[k] = /^(authorization|x-api-key|cookie|proxy-authorization)$/i.test(k) ? '***' : v;
        });
        let uid: string | null = null;
        try {
            uid = await resolveUserIdFromAuthHeader(auth || null); // 尽力而为,失败不影响记头
        } catch {
            /* 头才是重点 */
        }
        // body 形状(护栏:content-length < 15MB 才解析,避免 OOM);区分失败 vs 成功请求的差异
        let bodyInfo: Record<string, unknown>;
        const clen = Number(req.headers.get('content-length') || '0');
        if (clen > 0 && clen < 15_000_000) {
            try {
                const b = (await req.clone().json()) as Record<string, unknown>;
                const msgs = Array.isArray(b.messages) ? (b.messages as unknown[]) : [];
                const hasToolResult = msgs.some((m) => {
                    const c = (m as Record<string, unknown>)?.content;
                    return Array.isArray(c) && c.some((x) => (x as Record<string, unknown>)?.type === 'tool_result');
                });
                bodyInfo = {
                    model: b.model,
                    hasTools: Array.isArray(b.tools) && b.tools.length > 0,
                    hasToolResult,
                    numMsgs: msgs.length,
                    beta: hdrs['anthropic-beta'] ?? null,
                };
            } catch {
                bodyInfo = { parseErr: true };
            }
        } else {
            bodyInfo = { skipped: `clen=${clen}` };
        }
        console.log('[HDRCAP]', JSON.stringify({ uid, tokFp, path, hdrs, bodyInfo }));
    }

    // 余额查询拦截(在 capture 之前 return:GET 余额查询无需记录)。portal 给客户的 key 是
    // unlimited_quota(预算在账户级 user.quota,gotcha #12),new-api 标准 billing 端点只看
    // key 层 → 返回占位无限额度;故在代理层用 sk- 反查账户、自答真实余额。
    if (req.method === 'GET' && BALANCE_PATHS.has(path)) {
        return handleBalanceQuery(req, path);
    }

    // key 自查(OpenRouter GET /api/v1/key 模式)。同余额查询:capture 之前拦截,不记日志。
    if (req.method === 'GET' && path === '/key') {
        return handleKeySelfInspect(req);
    }

    // 逐请求用量 + 实际扣费查询(sk- 鉴权机读版,见 ./usage)。同上:capture 之前拦截。
    if (req.method === 'GET' && path === '/usage') {
        return handleUsageQuery(req);
    }

    // OpenAI Batch API 兼容(/v1/files + /v1/batches):portal 自答,不打 new-api
    // (new-api 无这两组端点,原先兜底透传全是它的 404)。管理面端点不捕获请求日志
    // —— 批任务逐行执行时 worker self-fetch 回 /v1/images/*,那一跳照常走 capture。
    if (path === '/files' || path.startsWith('/files/') || path === '/batches' || path.startsWith('/batches/')) {
        return handleBatchApi(req, path, search);
    }

    // 请求日志捕获(数据存储 Phase 1 第②步)。开关 off → null → 下面全程与今天
    // 字节级一致;on → 旁路捕获,best-effort,绝不影响客户请求(见 capture.ts)。
    const cap = beginCapture(req, path);

    if (path === '/chat/completions' && req.method === 'POST') {
        let body: JsonRecord;
        try {
            body = (await req.json()) as JsonRecord;
        } catch {
            return NextResponse.json(
                { error: { message: 'invalid JSON body', type: 'invalid_request_error' } },
                { status: 400 },
            );
        }

        // 请求体守门:先就地强转无歧义的字符串标量,再把仍会让 new-api 500 的输入挡成 400。
        // 见 @/lib/proxy/body-guard(三条面共用同一引擎,按面用不同 spec)。
        // 再查必填(缺 messages → new-api 本地回 500 `field messages is required`,应为 400)。
        const violation = coerceAndValidate(body, CHAT_SPEC).violation ?? validateRequired(body, 'chat');
        if (violation) return NextResponse.json(violationBody(violation), { status: 400 });

        const model = String(body.model ?? '');

        // Branch 1: Gemini image → native endpoint 翻译。
        // text-only 模式(REQUEST_LOGGING_SKIP_MEDIA)下生图不捕获 → imgCap=null(请求体也不记);
        // 否则用 cap 并先记请求体(handleGeminiImage 只捕响应侧)。
        if (model in GEMINI_IMAGE_MODELS) {
            const imgCap = isMediaCaptureSkipped() ? null : cap;
            if (imgCap) recordRequestBody(imgCap, JSON.stringify(body), model, body.stream === true);
            return withKeepalive(handleGeminiImage(req, body, model, imgCap), { sse: body.stream === true });
        }

        // Branch 1.1: gpt-image-2(图片模型)被当 chat 模型调 → 翻译到 Images 接口(否则上游
        // 400「The requested operation is unsupported」)。同 Gemini,出图包成 chat.completion 回复。
        if (isGptImageModel(model)) {
            const imgCap = isMediaCaptureSkipped() ? null : cap;
            if (imgCap) recordRequestBody(imgCap, JSON.stringify(body), model, body.stream === true);
            return withKeepalive(handleGptImageChat(req, body, model, imgCap));
        }

        // Branch 1.2: gpt-4o-image(zhiyunai chat 生图)→ 透传对话,但把返回的 CDN 图片 url 转存图床/客户 OSS,
        // 返回我们的稳定 url(pro.filesystem.site 链接会过期)。计费不变(new-api 按 chat token 扣)。
        if (model.startsWith('gpt-4o-image')) {
            const imgCap = isMediaCaptureSkipped() ? null : cap;
            if (imgCap) recordRequestBody(imgCap, JSON.stringify(body), model, body.stream === true);
            return withKeepalive(handleGpt4oImageChat(req, body, model, imgCap), { sse: body.stream === true });
        }

        // 捕获【原始】请求体(文本路径;clamp 分支也存未钳的,记录客户真实输入,brief §4)
        if (cap) recordRequestBody(cap, JSON.stringify(body), model, body.stream === true);

        // Branch 1.5: 可缓存的纯文本 Claude 请求 → 翻译到原生 /v1/messages 注入 cache_control。
        // new-api 的 OpenAI→Claude 转换会丢弃 cache_control,故用 OpenAI 格式调 Claude 拿不到
        // prompt 缓存、大上下文每轮全价重发。这里透明补上(gate 保守,带 tools/多模态/过小的请求
        // 不命中 → 落到下面的 clamp/透传,零回归)。max_tokens 钳在 build 内一并处理。
        if (model.startsWith('claude-') && isCacheableClaudeChat(body)) {
            const anthropicBody = buildAnthropicRequest(body);
            if (anthropicBody) {
                return handleClaudeCachedChat(req, body, anthropicBody, path, search, cap);
            }
            // null(结构无法干净翻译,如首条非 system 消息不是 user)→ 落到下面透传
        }

        // Branch 2: Claude max_tokens clamp
        const maxTokens = typeof body.max_tokens === 'number' ? body.max_tokens : 0;
        if (model.startsWith('claude-') && maxTokens > CLAUDE_MAX_TOKENS_CAP) {
            const clamped = { ...body, max_tokens: CLAUDE_MAX_TOKENS_CAP };
            const resp = await forwardToNewApi(req, clamped, path, search, cap);
            resp.headers.set('X-Silkroadai-Clamped', `max_tokens=${CLAUDE_MAX_TOKENS_CAP}-was-${maxTokens}`);
            return resp;
        }

        // Branch 3: 其他模型透传(body 已消费,重新序列化)
        return forwardToNewApi(req, body, path, search, cap);
    }

    // /images/variations:官方只有 dall-e-2 支持(我们不供),gpt-image 系不支持。此前裸透传
    // new-api → 上游原始报错直漏客户(不走错误脱敏)。这里直接按官方口径 400。
    if (path === '/images/variations' && req.method === 'POST') {
        return NextResponse.json(
            {
                error: {
                    message:
                        'images/variations is only available for dall-e-2, which is not offered; use /v1/images/edits with gpt-image-2 instead',
                    type: 'invalid_request_error',
                    param: null,
                    code: 'unsupported_endpoint',
                },
            },
            { status: 400 },
        );
    }

    // DALL·E 兼容图像接口:Gemini 生图模型翻译,其余(gpt-image-2 等)透传
    if ((path === '/images/edits' || path === '/images/generations') && req.method === 'POST') {
        // opt-in 异步:?async=true → 秒回 task_id,后台生图。不带 async 完全走原同步路径(字节不变)。
        if (new URLSearchParams(search).get('async') === 'true') {
            return handleAsyncImageSubmit(req, path, search);
        }
        return withKeepalive(handleImagesDalle(req, path, search, cap));
    }

    // 异步生图结果查询:GET /v1/images/tasks/{task_id}
    if (req.method === 'GET' && /^\/images\/tasks\/[^/]+$/.test(path)) {
        return handleAsyncImageQuery(req, path);
    }

    // seedance-cn 视频【提交】:端到端自扣(绕 new-api:门控 + 记录归属 + 轮询按真 usage 扣)。
    // 非 seedance-cn 的视频提交原样透传 new-api(现有 seedance 逆向/海外档等)。
    if (req.method === 'POST' && (path === '/video/generations' || path === '/videos')) {
        let vbody: JsonRecord;
        try {
            vbody = (await req.json()) as JsonRecord;
        } catch {
            return NextResponse.json(
                { error: { message: 'invalid JSON body', type: 'invalid_request_error' } },
                { status: 400 },
            );
        }
        if (isSeedanceCnModel(String(vbody.model ?? ''))) {
            return handleSeedanceVideoSubmit(req, vbody);
        }
        // kling 视频:同款端到端自扣,直连 token.xinhankr.com(new-api 无法中继该上游,
        // 格式恰为统一视频格式 → 纯转发;见 @/lib/kling/proxy 文件头)。
        if (isKlingVideoModel(String(vbody.model ?? ''))) {
            return handleKlingVideoSubmit(req, vbody);
        }
        return forwardToNewApi(req, vbody, path, search, cap);
    }

    // 视频轮询:seedance-cn 任务(我们记录过的)走端到端自扣轮询 + 扣费;其余走 new-api + 客户 OSS 转存。
    if (req.method === 'GET' && /^\/video\/generations\/[^/]+$/.test(path)) {
        const taskId = path.slice(path.lastIndexOf('/') + 1);
        if (await isSeedanceCnTask(taskId)) return handleSeedanceVideoPoll(req, taskId);
        if (await isKlingVideoTask(taskId)) return handleKlingVideoPoll(req, taskId);
        return handleVideoPoll(req, path, search);
    }

    // 任务查询别名:GET /v1/tasks/{id}(kling 上游文档提供的第二条轮询路径)。
    // 只拦我们记录过的 kling 任务;其余原样透传 new-api(维持既有行为)。
    if (req.method === 'GET' && /^\/tasks\/[^/]+$/.test(path)) {
        const taskId = path.slice(path.lastIndexOf('/') + 1);
        if (await isKlingVideoTask(taskId)) return handleKlingVideoPoll(req, taskId);
    }

    // 机器可读模型目录(OpenRouter /api/v1/models 模式):GET /models 的上游列表
    // (per-token 过滤)每条追加 `silkroadai` 命名空间元数据(价格/模态/厂商)。
    // OpenAI SDK 忽略未知字段;增强 best-effort,任何失败原样透传。
    if (path === '/models' && req.method === 'GET') {
        return handleModelsEnriched(req, search, cap);
    }

    // Anthropic 原生 /messages POST:流式走「持头转发」(假 200 → 真错误码 + failover
    // 重试 + 失败流自动退款,2026-07-29 根治件①②);非流式在 handler 内与原透传等价。
    if (path === '/messages' && req.method === 'POST') {
        return handleAnthropicMessages(req, path, search, cap);
    }

    // Responses 面 POST:请求体守门(OpenAIResponsesRequest 同样会对负数 uint 抛 500,
    // 实测 `max_output_tokens:-1` → 500 unmarshal)。守门要先读体 —— capture 打开时
    // forwardToNewApi 的透传分支本来就 buffer,这里读完直接把串交给它,不重复读。
    if (path === '/responses' && req.method === 'POST') {
        const raw = await req.text();
        const g = guardRawBody(raw, RESPONSES_SPEC, 'responses');
        if (g.violation) return NextResponse.json(violationBody(g.violation), { status: 400 });
        if (cap) recordRequestBody(cap, raw, g.model, g.streamed); // 记【原始】输入
        return forwardToNewApi(req, null, path, search, cap, g.body, /* failoverOn5xx */ true);
    }

    // 其他路径(/embeddings …)全部透传
    return forwardToNewApi(req, null, path, search, cap);
}

/** GET /v1/models 拦截:透传上游列表 + 逐条附加 silkroadai 元数据(见 machine-catalog.ts)。
 *  上游非 2xx / 非 JSON → 原样透传;增强链(目录 DB / 档次解析 / 形状)任何失败 →
 *  原字节回退,绝不打断请求。 */
async function handleModelsEnriched(req: NextRequest, search: string, cap: CaptureCtx | null): Promise<NextResponse> {
    const upstream = await fetch(`${NEWAPI_BASE_URL}/v1/models${search}`, {
        method: 'GET',
        headers: forwardHeaders(req),
    });
    const ct = upstream.headers.get('content-type') || '';
    if (!upstream.ok || !ct.includes('application/json')) {
        return cap ? captureResponse(cap, upstream) : passthroughResponse(upstream);
    }
    const text = await upstream.text();
    let json: JsonRecord | null = null;
    try {
        json = JSON.parse(text) as JsonRecord;
    } catch {
        /* content-type 撒谎(非 JSON 实体)→ 下面重建原响应走标准 capture/passthrough */
    }
    if (!json) {
        const rebuilt = new Response(text, { status: upstream.status, headers: upstream.headers });
        return cap ? captureResponse(cap, rebuilt) : passthroughResponse(rebuilt);
    }
    // 上游头逐条保留(x-oneapi-request-id 是排查链路的关键头,不能只在回退路径有),
    // strip 集剥掉会撒谎的;两条出口(增强/回退)头行为一致。
    const headers = new Headers();
    upstream.headers.forEach((v, k) => {
        if (!STRIP_RESPONSE_HEADERS.has(k.toLowerCase())) headers.set(k, v);
    });
    try {
        // 2.5s 钟:portal DB 慢/挂时别让 /models(纯透传时代零 DB)跟着 Prisma
        // 连接超时陪跑十几秒 —— 到点放弃增强走回退。
        const [meta, tier] = await withDeadline(
            Promise.all([loadCatalogMeta(), resolveTierFromAuthHeader(req.headers.get('authorization'))]),
            MODELS_ENRICH_DEADLINE_MS,
        );
        const enriched = enrichModelList(json, tier, meta);
        if (cap) captureJsonResponse(cap, 200, enriched);
        headers.set('content-type', 'application/json');
        headers.set('X-Silkroadai-Enriched', 'models');
        return new NextResponse(JSON.stringify(enriched), { status: upstream.status, headers });
    } catch (err) {
        console.warn('[models-enrich] enrichment failed, passthrough', {
            err: err instanceof Error ? err.message : String(err),
        });
        if (cap) captureJsonResponse(cap, upstream.status, json); // 回退也记日志(与纯透传时代等价)
        return new NextResponse(text, { status: upstream.status, headers });
    }
}

/** 目录增强的整体截止钟(loadCatalogMeta + 档次反查合起来)。 */
const MODELS_ENRICH_DEADLINE_MS = 2_500;

async function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            p,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`deadline ${ms}ms exceeded`)), ms);
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

type RouteContext = { params: Promise<{ path: string[] }> };

// ============ CORS(对标 api.openai.com:浏览器前端可直调 /v1)============
// 鉴权是 Bearer sk-key 不是 cookie,`Access-Control-Allow-Origin: *` 且【不带 credentials】
// 没有 CSRF 面(浏览器对 * + credentials 组合本就拒绝)。此前预检 OPTIONS 被 Next 自动应答成
// 裸 204(无 Allow-* 头)→ 浏览器直接拦,前端客户全灭;真实响应只有透传路径继承了 new-api 的
// ACAO 头,portal 自答的(校验 400 / 生图 reshape / 伪流式 SSE / balance / batch 面)都没带。
// 这里统一:预检自答 + 四个方法出口全部补头。

function withCors(resp: NextResponse): NextResponse {
    resp.headers.set('access-control-allow-origin', '*');
    // 透传自 new-api 的 allow-credentials 与 * 是 spec 非法组合(浏览器忽略),删掉防未来
    // 有人把 * 改成回显 origin 时意外打开带 cookie 的跨域。
    resp.headers.delete('access-control-allow-credentials');
    resp.headers.set('access-control-expose-headers', '*');
    return resp;
}

export async function OPTIONS(req: NextRequest) {
    return new NextResponse(null, {
        status: 204,
        headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
            // authorization 不被通配符覆盖(spec),必须回显请求要求的头
            'access-control-allow-headers':
                req.headers.get('access-control-request-headers') || 'authorization, content-type',
            'access-control-max-age': '86400',
        },
    });
}

export async function GET(req: NextRequest, ctx: RouteContext) {
    return withCors(await handleRequest(req, ctx.params));
}
export async function POST(req: NextRequest, ctx: RouteContext) {
    return withCors(await handleRequest(req, ctx.params));
}
export async function PUT(req: NextRequest, ctx: RouteContext) {
    return withCors(await handleRequest(req, ctx.params));
}
export async function DELETE(req: NextRequest, ctx: RouteContext) {
    return withCors(await handleRequest(req, ctx.params));
}
