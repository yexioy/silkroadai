/**
 * Seedance 国内企业级端口 适配器(火山方舟 doubao-seedance / token.xinhankr.com)。
 *
 * 上游网关「与 OpenAI 官方视频规范完全对齐」:提交 POST /v1/video/generations、
 * 轮询 GET /v1/video/generations/{task_id}、完成响应 { status, data:[{url}], usage }。
 * 因此本适配器比海外档(service-inference.ai 自定义 API)简单得多 —— 近乎透传,
 * 只做两件事:①档位模型名 → 上游单模型 artsdance-2-0-pro-260801 + resolution + 参考模式门控;
 * ②入参图/视频/音频 data URL 先转存我们 R2(上游 images[]/videos[]/audios[] 只吃 http(s) 直链)。
 * 成片【不转存】,直接返回火山 volcvideo.com 原始直链(operator 要「真实感」:客户看到火山官方
 * VOD 域名,已隐藏 token.xinhankr 上游、只露 Volcengine=火山方舟)。⚠️ 火山直链是【签名 URL ~24h 过期】,
 * 客户须及时下载/转存(不像 R2 永久)。见 /docs 说明。
 *
 * 计费:【按 token 量】—— 上游按 token 计价(usage.completion_tokens 权威),我们对客 = 实际 token ×
 * 零售单价(官方价 × 0.85;上游给我们 0.6,2026-11-19 起,此前 0.75)。分辨率(480p/720p/1080p/4k,-ref 后缀 = 带参考输入)
 * 决定每-token 费率档;pollVideo 回传 usage 供 new-api ModelRatio 或适配器自扣计费(见按 token 计费方案)。
 * ⚠️ 参考视频档(输入视频也计 token)成本高于无视频,不能按无视频档收 —— 待接入含视频费率档(off-peak)。
 * 适配器强制档位与实际输入一致(无参考档带图 → 400;参考档不带图/视频 → 400),防止客户挑便宜档串用。
 *
 * ⚠️ 上游账户余额 < ¥5 会对【所有】请求回 403「账户余额不足5元」—— 保持上游充值。
 *
 * 2026-10-15~10-23:海外版 proMax 曾切 service-inference.ai dreamina 线;**2026-10-23 换回 artsmcp intl**(operator 指定,
 * 新 key 写进各客户 promax 行),480p 随之关闭。`SEEDANCE_SVCINF_PROMAX_KEY` 现只用于轮询存量 svcinf proMax 任务。
 * 2026-10-17:海外版 global 同样切到这条线(独立 key `SEEDANCE_SVCINF_GLOBAL_KEY`),global 480p 随之开放;
 * global fast/mini 的 1080p 档(新上游无)2026-10-19 下架。
 */
import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { uploadImage } from '@/lib/r2/client';
import { normalizeReferenceImage } from '@/lib/image/normalize-reference';
import { classifyUpstreamError } from './upstream-error';
import { rememberVolcId, toUpstreamId, toUpstreamTask } from '@/lib/enterprise/volc-id-map';
import { DraftTaskError, extractDraftTaskRef, resolveDraftTaskArkId } from './draft-task';
import {
    SVCINF_DEFAULT_BASE,
    SVCINF_KEY_PREFIX,
    isSvcinfTaskId,
    makeArkTaskId,
    pollSvcinfTask,
    submitSvcinfTask,
    type SvcinfApiVersion,
    type SvcinfConfig,
} from './svcinf-client';

const XHK_BASE = process.env.SEEDANCE_XHK_BASE_URL || 'https://token.xinhankr.com';
/** 上游 pro 模型名(SEEDANCE_XHK_MODEL 仅覆盖 pro;fast/mini 上游 id 固定)。 */
// 上游 2026-08-11 升级到 260801 版(连字符命名,同 2.5;480p/720p/1080p/4k 分辨率支持与旧 260701 一致,实测)。
const UPSTREAM_MODEL = process.env.SEEDANCE_XHK_MODEL || 'artsdance-2-0-pro-260801';
const UPSTREAM_FAST = 'artsdance-2-0-fast-260801';
const UPSTREAM_MINI = 'artsdance-2-0-mini-260801';
// 海外版(2026-07-23,同上游厂商的国际端口 BytePlus 出片;协议与国内完全一致,实测见
// seedance-enterprise-intl-design.md):仅 base/key/模型名不同。key 按客户存
// enterprise_upstream_keys(region='global') 行。
const INTL_BASE = process.env.SEEDANCE_INTL_BASE_URL || 'https://ai.artsmcp.com';
const UPSTREAM_INTL_PRO = 'artsdance2-0-pro-intl-260701';
const UPSTREAM_INTL_FAST = 'artsdance2-0-fast-intl-260701';
const UPSTREAM_INTL_MINI = 'artsdance2-0-mini-intl-260701';
// 海外版proMax(2026-07-23):同 intl base/key,dreamina 系上游模型(挂牌更高,零售=挂牌×0.85)。
// pro 有 480p/720p/1080p/4k,fast/mini 上游仅 480p/720p。mini 实测 token 基数
// 与现有渠道一致(720p 5s = 108,900);计费按 usage 实报,基数差异不影响正确性。
// proMax 三档 2026-08-08 全部由 dreamina 系迁到 artsdance intl 系(= global 同一上游名,生产已验证)。
// artsdance intl 不支持 480p → proMax 全档去 480p:pro 保留 720p/1080p/4k,fast/mini 仅 720p。价格不变。
// 2026-10-23 起 proMax 全档回到 artsmcp intl(2026-10-15~10-23 曾切 service-inference.ai);key 按客户 promax 行。
// UPSTREAM_SVCINF_PROMAX_* 保留:global 线缺省沿用这四个套餐名,且存量 svcinf proMax 任务仍按 PROMAX key 轮询。
const UPSTREAM_PROMAX_PRO = 'artsdance2-0-pro-intl-260701';
const UPSTREAM_PROMAX_FAST = 'artsdance2-0-fast-intl-260701';
const UPSTREAM_PROMAX_MINI = 'artsdance2-0-mini-intl-260701';
// 海外版 proMax seedance 2.5(2026-08-08):intl 新代模型,仅 720p/1080p,费率独立(按原价挂牌)。
const UPSTREAM_PROMAX_25 = process.env.SEEDANCE_PROMAX_MODEL_25 || 'artsdance2-5-intl-260628';
// 海外版(global)seedance 2.5(2026-08-31):同一 intl 端口、同一上游 SKU,费率与 promax-2.5
// 相同(operator 拍板)—— 差别只在走客户的 global key(而非 promax key)。
const UPSTREAM_GLOBAL_25 = process.env.SEEDANCE_GLOBAL_MODEL_25 || UPSTREAM_PROMAX_25;
// 国内版 seedance 2.5(2026-08-07):国内版渠道(token.xinhankr)上游新代模型。
// 上游名 2026-08-08 由 doubao-seedance-2-5-260628 换成 artsdance-2-5-pro-260801
// (实测:新名支持 720p/1080p、【不支持 480p】;旧名支持 480p/720p)。费率独立(含视/无视两档)。
// 4k(2026-11-19 开档,挂牌 无视 ¥31 / 含视 ¥19 每 1M):同走 pro 版 260801 —— 当日实测 artsdance-2-5-pro-260801 @4k
// 受理出片,doubao-seedance-2-5-260628 @4k 3/3 被拒「当前分辨率 4k 不支持」(国内版上游本就是 artsdance 系)。
// 2026-11-26 上游把 pro 版由 260801 升级为 261101,旧名请求已不通 → 默认值换新名(GET /v1/models 实证在列)。
const UPSTREAM_XHK_25 = process.env.SEEDANCE_XHK_MODEL_25 || 'artsdance-2-5-pro-261101';
// 480p 单档走 260628(pro 版 260801 拒 480p)。⚠️ 用 doubao- 前缀名而非 artsdance- 名:
// 2026-09-09 实测 artsdance-2-5-260628 @480p 后端只有 ~50% 支持(12 打 6 随机「480p 不支持」,
// 720p 却 100% 稳),doubao-seedance-2-5-260628 @480p 是 28/28 全稳(含 audio=false)——
// 同一底模,doubao- 名路由到全支持 480p 的稳定后端。720p/1080p 仍走 pro 版 260801。
const UPSTREAM_XHK_25_480P = process.env.SEEDANCE_XHK_MODEL_25_480P || 'doubao-seedance-2-5-260628';
// 国内版 seedance 2.5 flash(2026-11-19):上游新模型,2.5 的轻量档 —— 仅 480p/720p、无样片模式、
// 参考素材上限 10 图 / 5 视频 / 5 音频(2.5 是 30/10/10),时长同 2.5(4~30 / -1);费率 = 2.0 pro 的 480p/720p 档(¥46 / ¥28)。
// 上游同时挂着 -261101 与 -261115 两个名,operator 指定 261101;要换用 env 覆盖。
const UPSTREAM_XHK_25_FLASH = process.env.SEEDANCE_XHK_MODEL_25_FLASH || 'artsdance-2-5-flash-261101';
// 2026-09-22 起 480p 单档改走 service-inference.ai(operator 拍板,与火山渠道同一家上游、独立 key;2026-09-27 起 /v2):
// 上游模型名 `doubao-seedance-2-5-260628-max`(本平台套餐形态,GET /v1/models 为准),协议见 svcinf-client。
// 只有配了 SEEDANCE_SVCINF_KEY 才切;未配回落上面的 xinhankr 260628(部署缺 env 不断档)。
const UPSTREAM_SVCINF_25_480P = process.env.SEEDANCE_SVCINF_MODEL_25_480P || 'doubao-seedance-2-5-260628-max';
// 样片出正片(draft_task,2026-10-08)强制走 service-inference.ai(样片在那条线生成,方舟真号只有它认),
// 正片分辨率由请求体承载;cn 线模型名与 480p 档同一个套餐名(env 可覆盖),global / proMax 线用各自套餐名(2026-10-23)。
const UPSTREAM_SVCINF_25 = process.env.SEEDANCE_SVCINF_MODEL_25 || 'doubao-seedance-2-5-260628-max';
// 样片出正片放行的变体:cn 2.5 + 海外 global / proMax 2.5(后两者 variant 共用 'promax-2.5' 只为同价,
// 都是 svcinf 的 2.5 -max 套餐,上游同样支持 draft / draft_task,见 seedance-max.md §4)。
// 2026-10-23 前只认 '2.5',global / promax 客户第二步一律被 400「仅 seedance-2-5 支持」(zhixiangweilai 报障)。
const DRAFT_TASK_VARIANTS: ReadonlySet<SeedanceVariant> = new Set<SeedanceVariant>(['2.5', 'promax-2.5']);
/**
 * 国内版 2.5 480p 普通任务的上游(2026-12-07,operator 指定换回 token.xinhankr):
 *  - 缺省 'xhk' → xinhankr `doubao-seedance-2-5-260628`(当日真金实测 480p 4s 文生 completed,38830 token,与 svcinf 一致);
 *  - `SEEDANCE_CN_25_480P_PROVIDER=svcinf` → 切回 service-inference.ai(仍需配 SEEDANCE_SVCINF_KEY),改 env 重建即可,不用发版。
 * 样片模式不受此开关影响:`draft:true`(样片)与 draft_task(样片出正片)始终走 service-inference.ai ——
 * 样片必须建在那条线上,第二步才能拿到方舟真号(见 draft-task.ts);xinhankr 出的样片出不了正片。
 * 在途的 svcinf 任务按 volc_id_map 映射继续轮询,切换不孤儿化。
 */
export function cn25480pProvider(): 'xhk' | 'svcinf' {
    return process.env.SEEDANCE_CN_25_480P_PROVIDER?.trim().toLowerCase() === 'svcinf' ? 'svcinf' : 'xhk';
}
/** 国内版 2.5 480p 的 service-inference.ai 配置(lazy 读 env,便于改 key 不重启 + 可测);未配 → null。 */
export function getSvcinfCnConfig(): SvcinfConfig | null {
    const key = process.env.SEEDANCE_SVCINF_KEY?.trim();
    if (!key) return null;
    // 2026-09-27 operator 指定改走 /v2(与火山渠道同一入口;直传 URL 素材经 preparing 自动上传)。
    // 缺省 v2;置 SEEDANCE_SVCINF_API_VERSION=v1 可切回(两版信封相同)。
    const api: SvcinfApiVersion = process.env.SEEDANCE_SVCINF_API_VERSION === 'v1' ? 'v1' : 'v2';
    return { base: (process.env.SEEDANCE_SVCINF_BASE_URL || SVCINF_DEFAULT_BASE).replace(/\/$/, ''), key, api };
}

// ── service-inference.ai dreamina-sd-max 线套餐名(2026-10-15 引入;10-23 起 proMax 已换回 artsmcp,这四个名
//    现只给 global 线作缺省 + 存量 svcinf proMax 任务轮询)。上游文档 console.service-inference.ai/docs/seedance-max,
//    以该 key `GET /v1/models` 为准,部分套餐不带 -max 后缀 → 按档 env 覆盖。
const UPSTREAM_SVCINF_PROMAX_PRO = process.env.SEEDANCE_SVCINF_PROMAX_MODEL_PRO || 'dreamina-seedance-2-0-260128-max';
const UPSTREAM_SVCINF_PROMAX_FAST =
    process.env.SEEDANCE_SVCINF_PROMAX_MODEL_FAST || 'dreamina-seedance-2-0-fast-260128-max';
const UPSTREAM_SVCINF_PROMAX_MINI =
    process.env.SEEDANCE_SVCINF_PROMAX_MODEL_MINI || 'dreamina-seedance-2-0-mini-260615-max';
const UPSTREAM_SVCINF_PROMAX_25 = process.env.SEEDANCE_SVCINF_PROMAX_MODEL_25 || 'dreamina-seedance-2-5-260628-max';

/** 客户 upstream key 行里存的是真实 service-inference key(sk-inf-)还是别家 / 占位符?(后者走平台 env key) */
function customerSvcinfKey(auth: string | undefined | null): string | undefined {
    const key = String(auth || '')
        .replace(/^Bearer\s+/i, '')
        .trim();
    return key.startsWith(SVCINF_KEY_PREFIX) ? key : undefined;
}

// ── 海外版 global → 同一条 service-inference.ai dreamina-sd-max 线(2026-10-17,operator 指定;对客模型/价格不变)──
// 与 proMax 同四个套餐名,但**独立 key**(`SEEDANCE_SVCINF_GLOBAL_KEY`,各线独立计量)+ 独立版本 env。
// 上游 fast/mini 只有 480p/720p → global fast/mini 的 1080p 档 2026-10-19 下架(artsmcp 共享 key 已失效,留着只会 401);
// global 全档都走新上游;global 480p 随之开放(此前 intl 上游无 480p)。
const UPSTREAM_SVCINF_GLOBAL_PRO = process.env.SEEDANCE_SVCINF_GLOBAL_MODEL_PRO || UPSTREAM_SVCINF_PROMAX_PRO;
const UPSTREAM_SVCINF_GLOBAL_FAST = process.env.SEEDANCE_SVCINF_GLOBAL_MODEL_FAST || UPSTREAM_SVCINF_PROMAX_FAST;
const UPSTREAM_SVCINF_GLOBAL_MINI = process.env.SEEDANCE_SVCINF_GLOBAL_MODEL_MINI || UPSTREAM_SVCINF_PROMAX_MINI;
const UPSTREAM_SVCINF_GLOBAL_25 = process.env.SEEDANCE_SVCINF_GLOBAL_MODEL_25 || UPSTREAM_SVCINF_PROMAX_25;

/** 各 region 在 service-inference.ai 上的 env 前缀(key / base / 版本三件套;cn 线历史命名无 region 段)。 */
const SVCINF_ENV_PREFIX: Partial<Record<SeedanceRegion, string>> = {
    promax: 'SEEDANCE_SVCINF_PROMAX',
    global: 'SEEDANCE_SVCINF_GLOBAL',
};

/**
 * 海外版(promax / global)的 service-inference.ai 配置(lazy 读 env;未配 → null = 回落 artsmcp intl 线)。
 * key:客户该 region 行存了 sk-inf- 真 key 时优先用客户的(任务建在他账号下,轮询也必须用同一把),
 * 否则平台级 `<PREFIX>_KEY`(promax / global / cn 2.5 480p / 火山 四把 key 互不借用,各线独立计量)。
 * API 版本:缺省 /v2(直传 URL 素材经 preparing 由网关代传 + 支持 asset://mva- 句柄);
 * `<PREFIX>_API_VERSION=v1` 切 /v1(直传 URL 直接 pending,不支持句柄)。
 * ⚠️ 两版任务互不可见 —— 提交时把版本记进 volc_id_map.api_version,轮询按行上的版本打,切 env 不孤儿化在途任务。
 */
export function getSvcinfRegionConfig(region: SeedanceRegion, customerAuth?: string | null): SvcinfConfig | null {
    const prefix = SVCINF_ENV_PREFIX[region];
    if (!prefix) return null;
    const key = customerSvcinfKey(customerAuth) || process.env[`${prefix}_KEY`]?.trim();
    if (!key) return null;
    const api: SvcinfApiVersion = process.env[`${prefix}_API_VERSION`] === 'v1' ? 'v1' : 'v2';
    return {
        base: (process.env[`${prefix}_BASE_URL`] || SVCINF_DEFAULT_BASE).replace(/\/$/, ''),
        key,
        api,
    };
}
/** @deprecated 2026-10-17 起用 getSvcinfRegionConfig('promax', auth);保留名字给既有调用/测试。 */
export function getSvcinfPromaxConfig(customerAuth?: string | null): SvcinfConfig | null {
    return getSvcinfRegionConfig('promax', customerAuth);
}

/** provider='svcinf' 的档按 region 取各自那条线的配置(cn 480p 线 / proMax 线 / global 线各自独立 key + 版本)。 */
function svcinfConfigForRegion(region: SeedanceRegion, customerAuth?: string | null): SvcinfConfig | null {
    return region === 'promax' || region === 'global'
        ? getSvcinfRegionConfig(region, customerAuth)
        : getSvcinfCnConfig();
}

/** 版本 → 上游 base URL(global 与 promax 同为 intl 端口,仅模型名/费率不同)。
 *  volc(火山渠道)走独立上游 + 火山方舟原生协议,不经此函数(见 volc-adapter)。 */
export type SeedanceRegion = 'cn' | 'global' | 'promax' | 'volc';
export function baseForRegion(region: SeedanceRegion): string {
    return region === 'global' || region === 'promax' ? INTL_BASE : XHK_BASE;
}

/** 「火山」渠道对客模型名(火山方舟点分形)。2026-08-17 换上游后由单模型
 *  扩到四档;上游 Model ID 与档位映射见 volc-adapter 的 VOLC_MODELS。
 *  ⚠️ 必须是点分形 —— 连字符形(doubao-seedance-2-0-260128 等)被 ark-format 归一到国内版
 *  短名 seedance-2-0 系(cn 渠道),两套命名不能相撞。 */
export const VOLC_MODEL = 'doubao-seedance-2.0';
const VOLC_MODEL_NAMES = new Set([
    VOLC_MODEL,
    'doubao-seedance-2.0-fast',
    'doubao-seedance-2.0-mini',
    'doubao-seedance-2.5',
]);
/** 是否「火山」渠道对客模型名(点分形四档)。 */
export function isVolcModel(model: string): boolean {
    return VOLC_MODEL_NAMES.has(String(model || '').toLowerCase());
}

// 默认单次输入上限(旧档 pro/fast/mini/promax…):9 图 / 3 视频 / 音频不限数(仅需配图)。
const MAX_REF_IMAGES = 9;
const MAX_REF_VIDEOS = 3;

/** seedance 变体(2026-07-19 加 fast/mini;2026-07-23 加 promax 系,费率独立;
 *  2026-08-07 加 '2.5' = 国内版新代模型,费率独立):费率按 variant × resolution × 含视频 分档。 */
export type SeedanceVariant =
    | 'pro'
    | 'fast'
    | 'mini'
    | '2.5'
    | '2.5-flash'
    | 'promax'
    | 'promax-fast'
    | 'promax-mini'
    | 'promax-2.5';

/** 单次输入素材上限(按变体)。seedance 2.5 系(cn / global / proMax;2026-08-07 上游放宽):30 图 + 10 视频 + 10 音频;
 *  其余档沿用默认 9 图 / 3 视频 / 音频不限数(Infinity —— 保留旧行为,只需「音频需配图」约束)。
 *  上限比上游宽或等 —— 超限我们先 400 给清晰文案,不白打上游。 */
const REF_LIMITS: Partial<Record<SeedanceVariant, { images: number; videos: number; audios: number }>> = {
    '2.5': { images: 30, videos: 10, audios: 10 },
    // 海外 global / proMax 2.5 与国内 2.5 同代同能力。2026-11-23 前漏配 → 落回旧档 9 图 / 3 视频,
    // 客户 seedance-2-5-global 传 10+ 图被我们自己 400「at most 9 images」误拒(未打上游)。
    'promax-2.5': { images: 30, videos: 10, audios: 10 },
    '2.5-flash': { images: 10, videos: 5, audios: 5 },
};
/** 可「纯音频」提交的变体(火山官方:仅 Seedance 2.5 支持单独传入音频;2.0 系须配 ≥1 视频或图)。 */
const AUDIO_ONLY_VARIANTS: ReadonlySet<SeedanceVariant> = new Set<SeedanceVariant>(['2.5', '2.5-flash', 'promax-2.5']);
function refLimitsFor(variant: SeedanceVariant): { images: number; videos: number; audios: number } {
    return REF_LIMITS[variant] ?? { images: MAX_REF_IMAGES, videos: MAX_REF_VIDEOS, audios: Infinity };
}

export interface SeedanceModelSpec {
    resolution: '480p' | '720p' | '1080p' | '4k';
    ref: boolean;
    variant: SeedanceVariant;
    /** 该档实际发给上游的模型 id(分辨率/参考模式由请求体承载)。 */
    upstream: string;
    /** 版本:缺省 'cn';'global' 走海外 base(INTL_BASE)。 */
    region?: SeedanceRegion;
    /** 'svcinf' = 该档走 service-inference.ai(配了 SEEDANCE_SVCINF_KEY 时);缺省走 region 对应的 xinhankr/intl base。 */
    provider?: 'svcinf';
    /** provider='svcinf' 时发给 service-inference.ai 的模型名(`upstream` 仍是未配 key 时的回落模型)。 */
    svcinfModel?: string;
}

/** 客户/new-api 档位模型名 → 档位规格(每档 × {无参考,-ref} 两名)。2k 已下线(2026-07-15)。
 *  2026-08-03 全线加 480p:上游(artsdance 国内/intl + dreamina)挂牌本就含 480p,
 *  与 720p 统一价(token ∝ 像素,整条约半价)。 */
export const MODEL_MAP: Record<string, SeedanceModelSpec> = {
    // ── 国内(cn):pro 4 档,fast/mini 480p/720p/1080p ──
    ...Object.fromEntries(
        (
            [
                ['pro', UPSTREAM_MODEL, ['480p', '720p', '1080p', '4k']],
                ['fast', UPSTREAM_FAST, ['480p', '720p', '1080p']],
                ['mini', UPSTREAM_MINI, ['480p', '720p', '1080p']],
            ] as Array<[SeedanceVariant, string, Array<'480p' | '720p' | '1080p' | '4k'>]>
        ).flatMap(([variant, upstream, resolutions]) =>
            resolutions.flatMap((resolution) =>
                [false, true].map((ref) => [
                    `seedance2.0-${variant}-${resolution}${ref ? '-ref' : ''}`,
                    { resolution, ref, variant, upstream },
                ]),
            ),
        ),
    ),
    // ── 国内 seedance 2.5(cn):费率独立;720p/1080p 走 pro 版 261101;480p 2026-12-07 起缺省走 xinhankr
    //    doubao-260628(09-22 ~ 12-07 走 service-inference.ai;现仅样片模式 / env 切回时走它,见 cn25480pProvider);
    //    4k(2026-11-19 开档)与 720p/1080p 同走 pro 版 260801 ──
    ...Object.fromEntries(
        (['480p', '720p', '1080p', '4k'] as const).flatMap((resolution) =>
            [false, true].map((ref) => [
                `seedance2.5-${resolution}${ref ? '-ref' : ''}`,
                {
                    resolution,
                    ref,
                    variant: '2.5' as const,
                    upstream: resolution === '480p' ? UPSTREAM_XHK_25_480P : UPSTREAM_XHK_25,
                    // 480p 单档可走 service-inference.ai 的标记;是否真走由 cn25480pProvider / 样片模式在提交时定
                    ...(resolution === '480p'
                        ? { provider: 'svcinf' as const, svcinfModel: UPSTREAM_SVCINF_25_480P }
                        : {}),
                },
            ]),
        ),
    ),
    // ── 国内 seedance 2.5 flash(cn,2026-11-19):仅 480p/720p,全走 xinhankr(不经 service-inference.ai)──
    ...Object.fromEntries(
        (['480p', '720p'] as const).flatMap((resolution) =>
            [false, true].map((ref) => [
                `seedance2.5-flash-${resolution}${ref ? '-ref' : ''}`,
                { resolution, ref, variant: '2.5-flash' as const, upstream: UPSTREAM_XHK_25_FLASH },
            ]),
        ),
    ),
    // ── 海外版 proMax seedance 2.5(2026-08-08):费率独立(按原价挂牌);上游 artsmcp intl `artsdance2-5-intl-260628`,
    //    仅 720p/1080p(intl 无 480p)。2026-10-15~10-23 曾切 service-inference.ai 并开 480p,10-23 operator 指定换回 artsmcp
    //    (新 key 写进各客户 promax 行),480p 随之再次关闭 ──
    ...Object.fromEntries(
        (['720p', '1080p'] as const).flatMap((resolution) =>
            [false, true].map((ref) => [
                `seedance2.5-promax-${resolution}${ref ? '-ref' : ''}`,
                {
                    resolution,
                    ref,
                    variant: 'promax-2.5' as const,
                    upstream: UPSTREAM_PROMAX_25,
                    region: 'promax' as const,
                },
            ]),
        ),
    ),
    // ── 海外版(global)seedance 2.5(2026-08-31):variant 复用 promax-2.5(费率同价、单一价源);
    //    2026-10-17 起上游 = service-inference.ai(有 key 才切,否则回落 artsmcp intl),480p 随之开放;
    //    2026-11-25 上游 dreamina 2.5 开 4k → global 2.5 跟开(proMax 2.5 走 artsmcp intl,仍无 4k)──
    ...Object.fromEntries(
        (['480p', '720p', '1080p', '4k'] as const).flatMap((resolution) =>
            [false, true].map((ref) => [
                `seedance2.5-global-${resolution}${ref ? '-ref' : ''}`,
                {
                    resolution,
                    ref,
                    variant: 'promax-2.5' as const,
                    upstream: UPSTREAM_GLOBAL_25,
                    region: 'global' as const,
                    provider: 'svcinf' as const,
                    svcinfModel: UPSTREAM_SVCINF_GLOBAL_25,
                },
            ]),
        ),
    ),
    // ── 海外版proMax(promax,2026-07-23):费率独立;上游 artsmcp intl(artsdance2-*-intl-260701,key 按客户 promax 行):
    //    pro 720p/1080p/4k,fast/mini 仅 720p(intl 无 480p、fast/mini 无 1080p)。
    //    2026-10-15~10-23 曾切 service-inference.ai dreamina 并开 480p;10-23 operator 指定换回 artsmcp。
    //    存量 svcinf 任务(mvt- 映射)仍由 getSvcinfRegionConfig('promax') 用 PROMAX key 轮询到终态,不受影响。──
    ...Object.fromEntries(
        (
            [
                ['promax', UPSTREAM_PROMAX_PRO, ['720p', '1080p', '4k']],
                ['promax-fast', UPSTREAM_PROMAX_FAST, ['720p']],
                ['promax-mini', UPSTREAM_PROMAX_MINI, ['720p']],
            ] as Array<[SeedanceVariant, string, Array<'480p' | '720p' | '1080p' | '4k'>]>
        ).flatMap(([variant, upstream, resolutions]) =>
            resolutions.flatMap((resolution) =>
                [false, true].map((ref) => [
                    `seedance2.0-${variant}-${resolution}${ref ? '-ref' : ''}`,
                    { resolution, ref, variant, upstream, region: 'promax' as const },
                ]),
            ),
        ),
    ),
    // ── 海外版(global,2026-07-23):档位与国内一致(operator 拍板同 4k/15s/定价),费率同 cn 变体。
    //    2026-10-17 起上游 = service-inference.ai dreamina(有 key 才切,否则回落 artsdance intl);480p 随之开放。
    //    新上游 fast/mini 只有 480p/720p → global fast/mini 的 1080p 档 2026-10-19 下架(此前曾留 artsmcp intl,
    //    但 artsmcp 共享 key 已失效 → 客户 10-18 实测 6/6 都 401;proxy 对 global fast/mini 1080p 返带指引 400)。 ──
    ...Object.fromEntries(
        (
            [
                ['pro', UPSTREAM_INTL_PRO, UPSTREAM_SVCINF_GLOBAL_PRO, ['480p', '720p', '1080p', '4k']],
                ['fast', UPSTREAM_INTL_FAST, UPSTREAM_SVCINF_GLOBAL_FAST, ['480p', '720p']],
                ['mini', UPSTREAM_INTL_MINI, UPSTREAM_SVCINF_GLOBAL_MINI, ['480p', '720p']],
            ] as Array<[SeedanceVariant, string, string, Array<'480p' | '720p' | '1080p' | '4k'>]>
        ).flatMap(([variant, upstream, svcinfModel, resolutions]) =>
            resolutions.flatMap((resolution) =>
                [false, true].map((ref) => [
                    `seedance2.0-global-${variant}-${resolution}${ref ? '-ref' : ''}`,
                    {
                        resolution,
                        ref,
                        variant,
                        upstream,
                        region: 'global' as const,
                        provider: 'svcinf' as const,
                        svcinfModel,
                    },
                ]),
            ),
        ),
    ),
};

/** model 名 → 版本(计费折扣/上游 base 用):MODEL_MAP 优先,短名按 '-global' 识别,缺省 cn。 */
export function regionForModel(model: string): SeedanceRegion {
    const hit = MODEL_MAP[model]?.region;
    if (hit) return hit;
    const m = String(model || '').toLowerCase();
    if (isVolcModel(m)) return 'volc';
    if (m.includes('-promax')) return 'promax';
    if (m.includes('-global')) return 'global';
    return 'cn';
}

/** 任务行只存 model 名 → 变体(计费用)。长名走 MODEL_MAP;企业门户短名
 *  (seedance-2-0[-fast|-mini],2026-07-20 归一)按后缀识别;未知名回落 pro(宁多收不少收)。 */
export function variantForModel(model: string): SeedanceVariant {
    const hit = MODEL_MAP[model]?.variant;
    if (hit) return hit;
    const m = model.toLowerCase();
    if (m === VOLC_MODEL) return 'pro'; // 火山渠道 2.0 主档 = pro(国内版同价)
    // 火山渠道其余三档(doubao-seedance-2.0-fast / -mini / doubao-seedance-2.5)由下面的
    // 通用后缀识别命中 fast / mini / '2.5',与国内版同费率表。
    // 2.5 系:费率独立。promax-2.5 含 '2-5' 且 '-promax',必须【先于】纯 2.5 与 promax 判,
    // 否则会落到 cn '2.5' 或 'promax' 档按错价计费。
    const is25 = m.includes('2-5') || m.includes('2.5');
    if (is25 && m.includes('-promax')) return 'promax-2.5';
    // 海外版 global 2.5 与 promax-2.5 同费率(2026-08-31,operator 拍板同价)——
    // 必须先于纯 2.5 判,否则落到 cn '2.5' 档(70/90)按错价计费。
    if (is25 && m.includes('-global')) return 'promax-2.5';
    // 2.5 flash(国内版轻量档,2026-11-19):费率独立(= 2.0 pro 档),必须先于纯 2.5 判,否则按 70/42 多收。
    if (is25 && m.includes('-flash')) return '2.5-flash';
    if (is25) return '2.5';
    if (m.includes('-promax')) {
        // promax 系费率独立,必须先于 -fast/-mini 判(seedance-2-0-promax-fast 含 '-fast')
        if (m.includes('-fast')) return 'promax-fast';
        if (m.includes('-mini')) return 'promax-mini';
        return 'promax';
    }
    if (m.includes('-fast')) return 'fast';
    if (m.includes('-mini')) return 'mini';
    return 'pro';
}

/** 单次生成时长上限(秒):seedance 2.5 系(含 flash)= 30s(火山官方 2026-08 提升,4~30);
 *  2.0 全系仍 15s(4~15)。低于 4 或超上限 → 调用方回落缺省 5(cn-adapter/cn-proxy)或 400(proxy)。 */
export function maxDurationForVariant(v: SeedanceVariant): number {
    return v === '2.5' || v === '2.5-flash' || v === 'promax-2.5' ? 30 : 15;
}

/** 合法时长:-1(智能时长)或 [4, maxDur] 的整数秒。 */
function isValidDuration(n: number, maxDur: number): boolean {
    return n === -1 || (Number.isInteger(n) && n >= 4 && n <= maxDur);
}

/**
 * prompt 内联指令 `--duration N` / `--dur N`(火山官方的「弱校验」通道:参数写在提示词文本里)。
 *
 * 火山官方语义(2026-09-29 客户对照国内基线实测):body 没传 duration 时,文本里的
 * `--duration 25` 生效(出 25s);body 传了则 body 胜出。弱校验 = 内联值不合法就当没写
 * (不报错,走缺省)。多次出现取最后一个。
 */
export function inlineDurationFromPrompt(body: Record<string, unknown>, maxDur: number): number | null {
    const text = extractPrompt(body);
    if (!text) return null;
    let hit: number | null = null;
    for (const m of text.matchAll(/(?:^|\s)--(?:duration|dur)\s+(-?\d+)(?=\s|$)/gi)) {
        const n = Number(m[1]);
        if (isValidDuration(n, maxDur)) hit = n;
    }
    return hit;
}

/**
 * 请求时长的【唯一】解析口径(enterprise proxy / cn-proxy / 适配器核心三处共用 ——
 * 估价、落库、实际转发给上游的值必须一致,否则按 token 结算时「估的」和「出的」对不上)。
 *
 * 优先级:body.duration(/seconds)> prompt 内联 `--duration N` > 缺省 5。
 * body 显式传了但不合法 → null,由调用方决定 400(proxy)还是回落 5(适配器 / cn-proxy)。
 *
 * ⚠️ 此前缺省时我们硬填 5 并总往上游 body 注入 duration,body 参数压过文本指令 →
 * 客户写在提示词里的 `--duration 25` 静默失效、按 5s 出片计费(2026-09-29 客户报障)。
 */
export function resolveRequestedDuration(body: Record<string, unknown>, maxDur: number): number | null {
    if (body.duration != null || body.seconds != null) {
        const n = Number(body.duration ?? body.seconds);
        return isValidDuration(n, maxDur) ? n : null;
    }
    return inlineDurationFromPrompt(body, maxDur) ?? 5;
}

// 火山官方 2.5 支持 adaptive(首尾帧/视频编辑/延长任务【必须】adaptive → 输出跟随输入宽高比)。
const ALLOWED_RATIOS = new Set(['16:9', '9:16', '4:3', '3:4', '1:1', '21:9', 'adaptive']);

// 反向白名单透传(与火山渠道 volc-adapter 对齐,2026-09-10):我们只挡【自己消费/翻译掉】的键,
// 其余客户传的字段一律原样转发给上游 —— 逐个列白名单必然落后于上游,曾把 bitrate_mode /
// watermark / service_tier / priority 等火山官方字段静默吃掉(客户 liyan2 传 bitrate_mode 上游没收到)。
// CONSUMED = 我们显式构造 upstreamBody 时读掉的键(含各种参考输入别名,proxy 已并进 images/videos,
// 再透传会重复);此外 `k in upstreamBody` 会自动跳过我们已放进去的键(camera_fixed/seed/... )。
const CONSUMED_BODY_KEYS = new Set([
    'model',
    'content',
    'prompt',
    'resolution',
    'duration',
    'seconds',
    'ratio',
    'aspect_ratio',
    'generate_audio',
    // 参考输入的各种别名(已并进 upstreamBody.images/videos/audios)
    'first_frame',
    'last_frame',
    'image',
    'image_url',
    'images',
    'image_urls',
    'reference_image_urls',
    'video',
    'video_url',
    'videos',
    'reference_video',
    'reference_videos',
    'audio',
    'audio_url',
    'audios',
    'reference_audios',
    'video_config',
    // 我们【显式校验后按需注入】的键:有效值走上面的校验分支进 upstreamBody,
    // 无效值应【丢弃】而非原样透传(保持既有语义,不把非法值漏给上游)。
    'camera_fixed',
    'seed',
    'omni_reference_task_type',
    'output_format',
    // moderation_options:火山渠道会挑 ips 单独透传(上游不认 ip_mode)。cn 档暂不做版权放行,
    // 整个 key 归入消费集,不原样透传(避免把 ip_mode 漏给上游被拒)。
    'moderation_options',
]);
// 绝不透传:callback_url 会让上游直接回调客户并带上游任务号(泄露中间层身份,#271)。
const NEVER_FORWARD_KEYS = new Set(['callback_url']);

/** category:机器可读分类。调用方(enterprise proxy / 对账器)据此判定
 *  「任务已废」还是「瞬时抖动」—— 见 upstream-error.isTerminalTaskFailure。 */
function err(status: number, code: string, message: string, category?: string) {
    return NextResponse.json(
        { error: { code, message, type: 'seedance_cn_adapter_error', ...(category ? { category } : {}) } },
        { status },
    );
}

// 上游报错体 → 对客文案的分类/脱敏已抽到 ./upstream-error(2026-08-17 重写,见该文件头部
// 「为什么重写」)。此处 re-export 保持既有 import 路径不变。
export { friendlyUpstreamError, classifyUpstreamError } from './upstream-error';

function isAuthorized(auth: string): boolean {
    const key = auth.replace(/^Bearer\s+/i, '').trim();
    // 渠道 key(= new-api 下发的 channel key)。设了 SEEDANCE_XHK_KEY 就精确校验,防路由被外部直接打;
    // 未设(本地/测试)时放行任何 sk- 前缀。运行时读 env(不缓存),便于改 key 不重启 + 可测。
    const configured = process.env.SEEDANCE_XHK_KEY || '';
    if (configured) return key === configured;
    return /^sk-/.test(key);
}

/** OpenAI/视频两种风格都抽:prompt / content[].text / messages[].content。 */
function extractPrompt(body: Record<string, unknown>): string {
    if (typeof body.prompt === 'string' && body.prompt.trim()) return body.prompt;
    const content = body.content;
    if (Array.isArray(content)) {
        const t = content
            .filter((c): c is { type: string; text: string } => {
                const o = c as { type?: unknown; text?: unknown };
                return o?.type === 'text' && typeof o?.text === 'string';
            })
            .map((c) => c.text)
            .join('\n');
        if (t.trim()) return t;
    }
    const messages = body.messages;
    if (Array.isArray(messages)) {
        const lastUser = [...messages].reverse().find((m) => (m as { role?: string })?.role === 'user') as
            | { content?: unknown }
            | undefined;
        const mc = lastUser?.content;
        if (typeof mc === 'string') return mc;
        if (Array.isArray(mc)) {
            return mc
                .filter((c): c is { text: string } => (c as { type?: string })?.type === 'text')
                .map((c) => c.text)
                .join('\n');
        }
    }
    return '';
}

function pushUrl(list: string[], u: unknown) {
    if (typeof u === 'string' && u) list.push(u);
    else if (u && typeof u === 'object' && typeof (u as { url?: unknown }).url === 'string')
        list.push((u as { url: string }).url);
}

function urlOf(u: unknown): string {
    if (typeof u === 'string') return u;
    if (u && typeof u === 'object' && typeof (u as { url?: unknown }).url === 'string')
        return (u as { url: string }).url;
    return '';
}

/** 从 content 数组抽出图片项 + 其显式 role(火山官方形:first_frame / last_frame / reference_image)。
 *  用于保留客户在 content-item 上显式指定的帧角色;未识别的 role 归一为 reference_image。 */
export function extractImageRolesFromContent(body: Record<string, unknown>): Array<{ url: string; role: string }> {
    const out: Array<{ url: string; role: string }> = [];
    const content = body.content;
    if (!Array.isArray(content)) return out;
    for (const c of content) {
        const o = c as { type?: string; image_url?: unknown; role?: unknown };
        if (o?.type !== 'image_url' && o?.type !== 'input_image') continue;
        const url = urlOf(o.image_url);
        if (!url) continue;
        const r = typeof o.role === 'string' ? o.role : '';
        out.push({ url, role: r === 'first_frame' || r === 'last_frame' ? r : 'reference_image' });
    }
    return out;
}

/** 入参图 URL(顶层 image_url / image / images / reference_image_urls + content[].image_url)。 */
export function extractImageUrls(body: Record<string, unknown>): string[] {
    const urls: string[] = [];
    pushUrl(urls, body.image_url);
    if (typeof body.image === 'string') urls.push(body.image);
    if (Array.isArray(body.images)) for (const i of body.images) pushUrl(urls, i);
    if (Array.isArray(body.image_urls)) for (const i of body.image_urls) pushUrl(urls, i);
    if (Array.isArray(body.reference_image_urls)) for (const i of body.reference_image_urls) pushUrl(urls, i);
    const content = body.content;
    if (Array.isArray(content)) {
        for (const c of content) {
            const o = c as { type?: string; image_url?: unknown };
            if (o?.type === 'image_url' || o?.type === 'input_image') pushUrl(urls, o.image_url);
        }
    }
    return urls;
}

/** 入参视频 URL(reference_video / reference_videos / videos + content[].video_url)。 */
export function extractVideoUrls(body: Record<string, unknown>): string[] {
    const urls: string[] = [];
    pushUrl(urls, body.reference_video);
    if (Array.isArray(body.reference_videos)) for (const v of body.reference_videos) pushUrl(urls, v);
    if (Array.isArray(body.videos)) for (const v of body.videos) pushUrl(urls, v);
    const content = body.content;
    if (Array.isArray(content)) {
        for (const c of content) {
            const o = c as { type?: string; video_url?: unknown };
            if (o?.type === 'video_url' || o?.type === 'input_video') pushUrl(urls, o.video_url);
        }
    }
    return urls;
}

/** 入参音频 URL(audio_url / audio / audios / reference_audios + content[].audio_url)。 */
export function extractAudioUrls(body: Record<string, unknown>): string[] {
    const urls: string[] = [];
    pushUrl(urls, body.audio_url);
    if (typeof body.audio === 'string') urls.push(body.audio);
    if (Array.isArray(body.audios)) for (const a of body.audios) pushUrl(urls, a);
    if (Array.isArray(body.reference_audios)) for (const a of body.reference_audios) pushUrl(urls, a);
    const content = body.content;
    if (Array.isArray(content)) {
        for (const c of content) {
            const o = c as { type?: string; audio_url?: unknown };
            if (o?.type === 'audio_url' || o?.type === 'input_audio') pushUrl(urls, o.audio_url);
        }
    }
    return urls;
}

/** media URL → 上游能抓的 http(s) 直链。data URL 解码上传我们 R2(无扩展名,content-type 权威);
 *  http(s) 原样透传(上游 Volcengine 抓取器直接吃网络直链)。 */
/** 已是我们 R2 公网域名(转存过 / 生图产出)→ 不再重复转存。 */
function isOurR2Url(u: string): boolean {
    const base = (process.env.R2_PUBLIC_URL || '').replace(/\/+$/, '');
    return !!base && u.startsWith(base);
}

/** 把 http(s) 输入媒体转存到 Cloudflare R2(全球 CDN,海外上游可达),返回 R2 直链;
 *  任何失败(拉取超时/非 2xx/超限)→ null,调用方回退原 URL(不硬失败)。 */
async function rehostHttpMediaToR2(url: string): Promise<string | null> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25_000);
    try {
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res.ok) return null;
        const len = Number(res.headers.get('content-length') || 0);
        if (len > 50 * 1024 * 1024) return null; // >50MB 不转存(参考视频兜底上限)
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0 || buf.length > 50 * 1024 * 1024) return null;
        let ct = res.headers.get('content-type') || '';
        if (!/^(image|video|audio)\//.test(ct)) {
            ct = /\.(mp4|mov|webm)(\?|$)/i.test(url)
                ? 'video/mp4'
                : /\.(mp3|wav|m4a|aac)(\?|$)/i.test(url)
                  ? 'audio/mpeg'
                  : 'image/jpeg';
        }
        const n = await normalizeReferenceImage(buf, ct);
        return await uploadImage(`seedance-input/${randomUUID()}`, n.buf, n.mime);
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** URL 路径以 .bmp / .heic / .heif 结尾 → 即使国内档也要先转存归一(上游按字节拒收这两族)。 */
function needsFormatNormalize(u: string): boolean {
    try {
        return /\.(bmp|heic|heif)$/i.test(new URL(u).pathname);
    } catch {
        return false;
    }
}

async function toHttpMediaUrl(url: string, opts?: { rehostHttp?: boolean }): Promise<string> {
    const u = url.trim();
    const m = /^data:((?:image|audio|video)\/[a-z0-9.+-]+);base64,(.+)$/i.exec(u);
    if (m) {
        const buf = Buffer.from(m[2], 'base64');
        if (buf.length > 20 * 1024 * 1024) throw new Error('media exceeds 20MB');
        // bmp → png / heif 品牌回写(上游对这两种「声明支持」的格式实际拒收,见 normalize-reference.ts)
        const n = await normalizeReferenceImage(buf, m[1]);
        return uploadImage(`seedance-cn-ref/${randomUUID()}`, n.buf, n.mime);
    }
    if (!/^https?:\/\//i.test(u)) throw new Error('media must be an http(s) URL or a base64 data URL');
    // 海外档(global/promax):把 http 输入媒体转存 Cloudflare R2,避免海外上游跨境拉国内 CDN
    // (popreels.cn 等)超时(Gateway Time-out)。已是我们 R2 域名的跳过;转存失败回退原 URL。
    // 国内档本来原样透传,但 .bmp / .heic / .heif 直链上游同样拒收 → 也拉下来归一后转存(失败回退原 URL)。
    if ((opts?.rehostHttp || needsFormatNormalize(u)) && !isOurR2Url(u)) {
        const rehosted = await rehostHttpMediaToR2(u);
        if (rehosted) return rehosted;
    }
    return u;
}

const fetchXhk = (path: string, auth: string, init: RequestInit = {}, base: string = XHK_BASE) =>
    fetch(`${base}${path}`, {
        ...init,
        headers: { Authorization: auth, Accept: 'application/json', ...(init.headers || {}) },
    });

/** POST 提交:OpenAI-video → token.xinhankr.com /v1/video/generations。 */
export async function submitVideo(req: NextRequest): Promise<NextResponse> {
    const auth = req.headers.get('authorization') || '';
    if (!isAuthorized(auth)) return err(401, 'unauthorized', 'invalid credentials for seedance-cn adapter');

    let body: Record<string, unknown>;
    try {
        body = (await req.json()) as Record<string, unknown>;
    } catch {
        return err(400, 'invalid_json', 'request body must be JSON');
    }
    return submitVideoWithKey(body, auth);
}

/** 提交核心(独立门户直调:body + 上游 key 授权头,进程内调用,不走 HTTP/适配器单 key 鉴权)。 */
export async function submitVideoWithKey(body: Record<string, unknown>, auth: string): Promise<NextResponse> {
    const model = String(body.model || '');
    const map = MODEL_MAP[model];
    if (!map) return err(400, 'model_not_found', `unknown seedance-cn model: ${model}`);

    // 样片出正片:content 里带 draft_task 引用时,提示词等由样片沿用,text 可省。
    let draftRef: { id: string } | null = null;
    try {
        draftRef = extractDraftTaskRef(body);
    } catch (e) {
        if (e instanceof DraftTaskError) return err(400, 'invalid_request', e.message);
        throw e;
    }
    const prompt = extractPrompt(body);
    if (!prompt && !draftRef) return err(400, 'invalid_request', 'prompt (text) is required');

    // 入参图/视频 + 帧角色(first_frame/last_frame 显式优先;reference_mode 次之;否则智能模式)
    const rawImages = extractImageUrls(body);
    const rawVideos = extractVideoUrls(body);
    const refMode = String(
        (body.video_config as { reference_mode?: unknown } | undefined)?.reference_mode || '',
    ).toLowerCase();
    const explicitFirst = typeof body.first_frame === 'string' ? body.first_frame : '';
    const explicitLast = typeof body.last_frame === 'string' ? body.last_frame : '';
    const rawAudios = extractAudioUrls(body);
    const totalImages = rawImages.length + (explicitFirst ? 1 : 0) + (explicitLast ? 1 : 0);

    // 档位与输入一致性门控(防串档薅便宜档)
    const hasInputs = totalImages > 0 || rawVideos.length > 0 || rawAudios.length > 0;
    if (!map.ref && hasInputs)
        return err(400, 'invalid_request', `${model} is text-only; use a "-ref" model for image/video/audio inputs`);
    if (map.ref && !hasInputs)
        return err(
            400,
            'invalid_request',
            `${model} requires a reference (image_url / images / reference_image_urls / first_frame / last_frame / reference_videos)`,
        );
    // 音频不能单独传(对齐火山官方:2.0 系「应至少包含 1 个参考视频或图片」;2.5 系可纯音频)。
    // 2026-10-20 前这里只数图不数视频,把官方明确支持的「视频 + 音频」组合误拒(客户 zhixiang 报障)。
    if (rawAudios.length > 0 && totalImages === 0 && rawVideos.length === 0 && !AUDIO_ONLY_VARIANTS.has(map.variant))
        return err(
            400,
            'invalid_request',
            'audio requires at least one reference video or image (reference_video / image / first_frame)',
        );
    // 单次输入上限按变体(seedance 2.5 系 = 30 图 / 10 视频 / 10 音频;其余 9 图 / 3 视频 / 音频不限数)
    const limits = refLimitsFor(map.variant);
    if (totalImages > limits.images) return err(400, 'invalid_request', `at most ${limits.images} images`);
    if (rawVideos.length > limits.videos) return err(400, 'invalid_request', `at most ${limits.videos} videos`);
    if (rawAudios.length > limits.audios) return err(400, 'invalid_request', `at most ${limits.audios} audios`);

    // duration:2.5 系 4-30s,2.0 系 4-15s(火山官方 2026-08 提升 2.5 至 30s);-1 = 智能时长
    // (上游在有效范围内自选,火山官方全系支持)。范围外/非整数回落 5。
    // body 没传时认 prompt 内联 `--duration N`(见 resolveRequestedDuration)。
    const maxDur = maxDurationForVariant(map.variant);
    const duration = resolveRequestedDuration(body, maxDur) ?? 5;
    // ratio:**客户没传就不注入**,由上游按任务类型自己定 —— 与火山渠道 volc-adapter 对齐。
    // 此前硬塞 16:9:首帧/首尾帧任务上游要求「输出比例跟随首帧图」(只接受不指定/adaptive),
    // 我们替客户填了 16:9 → 上游 task_type_constraint 拒(2026-09-11 客户 jingdong 报障)。
    // 「不指定」是有意义的取值,不能被默认值吃掉。显式传了才注入;非法值宽松纠正成 16:9。
    const ratioRaw = body.ratio ?? body.aspect_ratio;
    const ratio = ratioRaw == null || ratioRaw === '' ? undefined : String(ratioRaw);
    const generateAudio = body.generate_audio !== false; // 满血企业档默认出声;传 false 关(音频零额外 token 成本)

    // 上游请求体(images/videos 用带 role 的对象;帧角色显式指定优先)
    const upstreamBody: Record<string, unknown> = {
        model: map.upstream,
        prompt,
        resolution: map.resolution,
        duration,
        generate_audio: generateAudio,
    };
    // 样片出正片:时长 / 音频等官方语义是「沿用样片」,客户没显式传就不注入我们的默认值
    //(注入了会被方舟按「重复指定」拒或悄悄改掉样片口径)。显式传了原样过去,由上游判。
    if (draftRef) {
        if (body.duration == null && body.seconds == null) delete upstreamBody.duration;
        if (typeof body.generate_audio !== 'boolean') delete upstreamBody.generate_audio;
    }
    if (ratio !== undefined) upstreamBody.ratio = ALLOWED_RATIOS.has(ratio) ? ratio : '16:9';
    if (typeof body.camera_fixed === 'boolean') upstreamBody.camera_fixed = body.camera_fixed;
    if (typeof body.seed === 'number') upstreamBody.seed = body.seed;
    // 全模态参考任务类型引导(火山官方 2.5:auto/edit/extend);有则透传,上游做特殊参数校验。
    if (
        typeof body.omni_reference_task_type === 'string' &&
        ['auto', 'edit', 'extend'].includes(body.omni_reference_task_type)
    )
        upstreamBody.omni_reference_task_type = body.omni_reference_task_type;
    // 输出格式(火山官方 2.5 新增 mov;缺省 mp4);有则透传。
    if (typeof body.output_format === 'string' && ['mp4', 'mov'].includes(body.output_format.toLowerCase()))
        upstreamBody.output_format = body.output_format.toLowerCase();

    // 其余字段【一律透传】给上游(反向白名单,与火山渠道对齐)—— 只挡我们消费掉的键与
    // 绝不转发的键(callback_url),其余(bitrate_mode / watermark / service_tier / priority /
    // return_last_frame / safety_identifier 等火山官方字段)原样过去,能不能用由上游判。
    const extras: string[] = [];
    for (const [k, v] of Object.entries(body)) {
        if (CONSUMED_BODY_KEYS.has(k) || k in upstreamBody || v === undefined) continue;
        if (NEVER_FORWARD_KEYS.has(k)) {
            console.warn('[seedance-cn-adapter] 该字段需要单独适配,未透传', { field: k });
            continue;
        }
        upstreamBody[k] = v;
        extras.push(k);
    }
    if (extras.length) console.log('[seedance-cn-adapter] 透传客户额外字段', { fields: extras });

    if (map.ref) {
        try {
            // 海外档(global/promax)上游在境外,拉国内 CDN(popreels.cn 等)输入图会跨境超时 →
            // 先把 http 输入媒体转存 Cloudflare R2(全球 CDN),让海外上游从 images.silkroadai.io 拉。
            // 国内版(cn)上游在境内、能直拉,保持透传。data URL 各档本就转存 R2。
            const rehost = map.region === 'global' || map.region === 'promax';
            const toUrl = (u: string) => toHttpMediaUrl(u, { rehostHttp: rehost });
            // 先只确定每张图的(原始 url, role),不做 IO;再把图/视频/音频【全部并行】转存(保序 + role 不变)。
            // 海外档多图串行转存会累加延迟(13 图 × ~4s ≈ 50s);并行后 ≈ 单张耗时。
            // 客户在 content-item 上显式指定 role(first_frame/last_frame/reference_image)时原样保留
            // (火山官方形);否则回落到顶层 first_frame/last_frame + reference_mode + 智能模式(存量行为)。
            const contentRoled = extractImageRolesFromContent(body);
            const hasContentFrameRole = contentRoled.some((i) => i.role === 'first_frame' || i.role === 'last_frame');
            const imageSpecs: Array<{ url: string; role: string }> = [];
            if (explicitFirst) imageSpecs.push({ url: explicitFirst, role: 'first_frame' });
            if (explicitLast) imageSpecs.push({ url: explicitLast, role: 'last_frame' });
            if (!explicitFirst && !explicitLast && hasContentFrameRole) {
                for (const it of contentRoled) imageSpecs.push({ url: it.url, role: it.role });
            } else if (!explicitFirst && !explicitLast && refMode === 'start_frame' && rawImages.length >= 1) {
                imageSpecs.push({ url: rawImages[0], role: 'first_frame' });
            } else if (!explicitFirst && !explicitLast && refMode === 'start_end' && rawImages.length >= 2) {
                imageSpecs.push({ url: rawImages[0], role: 'first_frame' });
                imageSpecs.push({ url: rawImages[1], role: 'last_frame' });
            } else if (!explicitFirst && !explicitLast) {
                for (const u of rawImages) imageSpecs.push({ url: u, role: 'reference_image' });
            }
            const [imageUrls, videos, audios] = await Promise.all([
                Promise.all(imageSpecs.map((s) => toUrl(s.url))),
                Promise.all(rawVideos.map((u) => toUrl(u))),
                Promise.all(rawAudios.map((u) => toUrl(u))),
            ]);
            if (imageSpecs.length)
                upstreamBody.images = imageSpecs.map((s, i) => ({ url: imageUrls[i], role: s.role }));
            if (videos.length) upstreamBody.videos = videos;
            if (audios.length) upstreamBody.audios = audios;
        } catch (e) {
            return err(400, 'invalid_request', `reference media processing failed: ${String(e).slice(0, 160)}`);
        }
    }

    console.log('[seedance-cn-adapter] submit', {
        model,
        resolution: map.resolution,
        ref: map.ref,
        images: totalImages,
        videos: rawVideos.length,
        audios: rawAudios.length,
        duration,
        ratio,
        genAudio: generateAudio,
    });

    // provider='svcinf' 的档(cn 2.5 480p 单档 / proMax 全档)→ service-inference.ai。
    // key:cn 线平台 `SEEDANCE_SVCINF_KEY`;proMax 线客户 sk-inf- 行优先、否则平台 `SEEDANCE_SVCINF_PROMAX_KEY`
    //(不用客户/渠道的 xinhankr / artsmcp key)。只翻译 body 形态(prompt + images/videos/audios →
    // 方舟 content 数组),其余字段原样;对客 id 自造火山方舟形号 + volc_id_map 记映射(上游受理号 mvt- +
    // 所用 API 版本),轮询按映射分流。未配 key → 跳过本分支,走各 region 原上游(缺 env 不断档)。
    let svc = map.provider === 'svcinf' ? svcinfConfigForRegion(map.region ?? 'cn', auth) : null;
    // cn 2.5 480p 普通任务 2026-12-07 起缺省走 xinhankr(见 cn25480pProvider);样片(draft:true)留在 svcinf,
    // draft_task 在下面的分支里照旧强制 svcinf。global / proMax 线不受影响。
    if (svc && (map.region ?? 'cn') === 'cn' && !draftRef && body.draft !== true && cn25480pProvider() !== 'svcinf')
        svc = null;
    let svcModel = map.svcinfModel ?? map.upstream;
    let draftArkId: string | null = null;
    if (draftRef) {
        // 样片出正片:仅 2.5 系(cn / global / proMax,方舟官方能力),且不论正片分辨率一律走 service-inference.ai ——
        // 样片在那条线生成,draft_task.id 必须是方舟真号(mvt- 受理号 → metadata.id,见 draft-task.ts)。
        // key 与上游套餐名必须取【出样片的那条线】(按 region):svcinf 任务按 key 隔离,拿 cn 线的 key 查
        // global 样片是 404;上游也要求正片 model 与样片相同。proxy 已校验样片与正片同渠道(region)。
        if (!DRAFT_TASK_VARIANTS.has(map.variant))
            return err(
                400,
                'invalid_request',
                'draft_task(样片出正片)仅 2.5 系模型支持(seedance-2-5 / seedance-2-5-global / seedance-2-5-promax)',
            );
        const draftRegion = map.region ?? 'cn';
        // cn 2.5 的 4k 档只在 xinhankr 线开通;样片出正片强制走 service-inference.ai,那条线的 4k 未核实
        //(能否出片、成本价都不明)→ 先拦,不拿未验证的组合按 4k 费率收钱。
        if (draftRegion === 'cn' && map.resolution === '4k')
            return err(
                400,
                'invalid_request',
                'draft_task(样片出正片)暂不支持 4k 档,正片 resolution 请用 480p / 720p / 1080p',
            );
        svc = svcinfConfigForRegion(draftRegion, auth);
        if (!svc) return err(503, 'temporarily_unavailable', '样片出正片上游未配置,请联系服务方');
        const r = await resolveDraftTaskArkId(svc, draftRef.id, 'seedance-cn-adapter');
        if (!r.ok) return err(r.status, r.code, r.message);
        draftArkId = r.arkId;
        // cn 线正片不论分辨率用 2.5 套餐名(720p/1080p 档本身无 svcinfModel);global 各档都带本线套餐名;
        // proMax 2026-10-23 已换回 artsmcp(档位表无 svcinfModel),存量 svcinf 样片出正片仍用 dreamina 2.5 套餐名
        //(新样片建在 artsmcp 上,resolveDraftTaskArkId 会按「不是可出正片的样片」400,proMax 样片模式随之下线)。
        svcModel =
            draftRegion === 'cn'
                ? UPSTREAM_SVCINF_25
                : draftRegion === 'promax'
                  ? UPSTREAM_SVCINF_PROMAX_25
                  : (map.svcinfModel ?? UPSTREAM_SVCINF_GLOBAL_25);
        console.log('[seedance-cn-adapter] draft_task → 方舟真号', {
            client_draft_id: draftRef.id,
            model,
            region: draftRegion,
        });
    }
    if (svc) {
        const content: Array<Record<string, unknown>> = [];
        if (prompt) content.push({ type: 'text', text: prompt });
        if (draftArkId) content.push({ type: 'draft_task', draft_task: { id: draftArkId } });
        for (const im of (upstreamBody.images as Array<{ url: string; role: string }> | undefined) ?? [])
            content.push({ type: 'image_url', image_url: { url: im.url }, role: im.role });
        for (const v of (upstreamBody.videos as string[] | undefined) ?? [])
            content.push({ type: 'video_url', video_url: { url: v }, role: 'reference_video' });
        for (const a of (upstreamBody.audios as string[] | undefined) ?? [])
            content.push({ type: 'audio_url', audio_url: { url: a }, role: 'reference_audio' });
        const svcBody: Record<string, unknown> = { ...upstreamBody, model: svcModel, content };
        delete svcBody.prompt;
        delete svcBody.images;
        delete svcBody.videos;
        delete svcBody.audios;
        const r = await submitSvcinfTask(svc, svcBody, {
            log: 'seedance-cn-adapter',
            errType: 'seedance_cn_adapter_error',
            model,
        });
        if (!r.ok) return r.res;
        const clientTaskId = makeArkTaskId();
        // 记下所用 API 版本:/v1 与 /v2 的任务互不可见,轮询必须按创建版本打(切 env 不孤儿化在途任务)。
        await rememberVolcId(clientTaskId, r.taskId, 'task', undefined, r.api);
        console.log('[seedance-cn-adapter] svcinf accepted', {
            model,
            region: map.region ?? 'cn',
            upstream_model: svcModel,
            api: r.api,
        });
        return NextResponse.json(
            {
                id: clientTaskId,
                task_id: clientTaskId,
                object: 'video',
                model,
                status: 'queued',
                progress: 0,
                created_at: Math.floor(Date.now() / 1000),
            },
            { status: 200 },
        );
    }

    const upstreamBase = baseForRegion(map.region ?? 'cn');
    let upstream: Response;
    try {
        upstream = await fetchXhk(
            '/v1/video/generations',
            auth,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(upstreamBody),
            },
            upstreamBase,
        );
    } catch (e) {
        // 安全:不回显 upstreamBase / 异常文本(含上游域名/IP)给客户 —— 只落日志
        console.warn('[seedance-cn-adapter] submit unreachable', { base: upstreamBase, err: String(e) });
        return err(502, 'upstream_unreachable', 'upstream temporarily unavailable, please retry');
    }
    const text = await upstream.text();
    let j: { id?: string; task_id?: string; error?: { message?: string } } | null;
    try {
        j = JSON.parse(text) as { id?: string; task_id?: string };
    } catch {
        j = null;
    }
    const taskId = j?.task_id || j?.id;
    if (!upstream.ok || !taskId) {
        // 上游原始报错体落日志(2000 字):客户投诉 upstream_error 时按时间点反查根因
        const cls = classifyUpstreamError(text, upstream.status);
        console.warn('[seedance-cn-adapter] submit failed', {
            model,
            upstream_model: map.upstream,
            status: upstream.status,
            category: cls.category,
            body: text.slice(0, 2000),
        });
        // 安全:上游原始报错(可能含域名/server 标识)只落日志(见上 console.warn);
        // 客户拿【分类 + 脱敏】后的文案 —— 带主体(提示词/参考图/…)与脱敏后的上游原因。
        return err(upstream.status >= 400 ? upstream.status : 502, 'upstream_error', cls.message, cls.category);
    }
    return NextResponse.json(
        {
            id: taskId,
            task_id: taskId,
            object: 'video',
            model,
            status: 'queued',
            progress: 0,
            created_at: Math.floor(Date.now() / 1000),
        },
        { status: 200 },
    );
}

function mapStatus(s: unknown): 'queued' | 'in_progress' | 'completed' | 'failed' {
    const x = String(s || '').toLowerCase();
    if (['completed', 'success', 'succeeded'].includes(x)) return 'completed';
    if (['failed', 'error', 'cancelled', 'canceled'].includes(x)) return 'failed';
    if (x === 'queued' || x === 'pending') return 'queued';
    return 'in_progress';
}

/** 上游完成响应 data 是数组 [{url}];取第一条视频直链。 */
function firstVideoUrl(data: unknown): string | null {
    if (!Array.isArray(data)) return null;
    const first = data[0] as { url?: unknown } | undefined;
    return typeof first?.url === 'string' ? first.url : null;
}

/** 上游 `data[0].last_frame_url`(客户 return_last_frame=true 时 xinhankr / intl 都会给)。
 *  2026-10-13 智象未来 conformance:上游明明回了末帧,我们轮询只取 url 把它丢了 →
 *  客户看到 succeeded 却没有 content.last_frame_url。 */
function firstLastFrameUrl(data: unknown): string | null {
    if (!Array.isArray(data)) return null;
    const first = data[0] as { last_frame_url?: unknown } | undefined;
    return typeof first?.last_frame_url === 'string' && first.last_frame_url ? first.last_frame_url : null;
}

/** GET 轮询:token.xinhankr.com /v1/video/generations/{id} → OpenAI-video 形。 */
export async function pollVideo(req: NextRequest, id: string): Promise<NextResponse> {
    return pollVideoWithKey(id, req.headers.get('authorization') || '');
}

/** DELETE 取消/删除:token.xinhankr.com /v1/video/generations/{id}(火山官方 cancel/delete 语义)。
 *  尽力而为——上游支持则真取消排队任务;不支持/报错由调用方决定不阻断客户,且绝不透传上游 body(#271)。
 *  返回原始 upstream Response(调用方一般只看是否 2xx)。 */
export async function cancelVideoWithKey(id: string, auth: string, region: SeedanceRegion = 'cn'): Promise<Response> {
    // service-inference.ai 任务(cn 2.5 480p / proMax):上游无取消端点 → 合成 501,调用方 best-effort 不阻断。
    if (isSvcinfTaskId(await toUpstreamId(id))) {
        return new Response(JSON.stringify({ error: { code: 'not_supported', message: 'cancel not supported' } }), {
            status: 501,
            headers: { 'Content-Type': 'application/json' },
        });
    }
    return fetchXhk(
        `/v1/video/generations/${encodeURIComponent(id)}`,
        auth,
        { method: 'DELETE' },
        baseForRegion(region),
    );
}

/** 轮询核心(独立门户直调:id + 上游 key 授权头;region 决定打哪个 base,缺省国内)。 */
export async function pollVideoWithKey(id: string, auth: string, region: SeedanceRegion = 'cn'): Promise<NextResponse> {
    // service-inference.ai 任务(cn 2.5 480p / proMax 全档):对客号 → volc_id_map → 上游 mvt- 号 + 创建版本
    // → 按 region 取那条线的 key 轮询(proMax 客户 sk-inf- 行优先,否则平台 key)。
    // 查不到映射 / 非 mvt- → 存量 xinhankr / artsmcp 任务,照旧。（每次轮询 +1 次主键查表,可接受。）
    const mapped = await toUpstreamTask(id);
    if (isSvcinfTaskId(mapped.upstreamId)) {
        const svc = svcinfConfigForRegion(region, auth);
        if (!svc) return err(503, 'temporarily_unavailable', '该任务的上游未配置,请联系服务方');
        return pollSvcinfTask(
            svc,
            id,
            mapped.upstreamId,
            { log: 'seedance-cn-adapter', errType: 'seedance_cn_adapter_error' },
            { apiVersion: mapped.apiVersion },
        );
    }
    let upstream: Response;
    try {
        upstream = await fetchXhk(`/v1/video/generations/${encodeURIComponent(id)}`, auth, {}, baseForRegion(region));
    } catch (e) {
        console.warn('[seedance-cn-adapter] poll unreachable', { id, err: String(e) });
        return err(502, 'upstream_unreachable', 'upstream temporarily unavailable, please retry');
    }
    const text = await upstream.text();
    let j: Record<string, unknown> | null;
    try {
        j = JSON.parse(text) as Record<string, unknown>;
    } catch {
        j = null;
    }
    if (!upstream.ok || !j) {
        const cls = classifyUpstreamError(text, upstream.status);
        console.warn('[seedance-cn-adapter] poll failed', {
            id,
            status: upstream.status,
            category: cls.category,
            body: text.slice(0, 2000),
        });
        // 安全:上游原始报错只落日志(见上 console.warn);客户拿【分类 + 脱敏】后的文案。
        // 注:内容审核失败走 HTTP 200 + status:failed + fail_reason(不经此分支),客户仍能看到审核提示。
        return err(upstream.status >= 400 ? upstream.status : 502, 'upstream_error', cls.message, cls.category);
    }
    const status = mapStatus(j.status);
    const videoUrl = firstVideoUrl(j.data);
    const lastFrameUrl = firstLastFrameUrl(j.data);
    const failReason =
        status === 'failed'
            ? String((j.error as { message?: string } | undefined)?.message || j.message || 'generation failed')
            : '';
    if (failReason) console.warn('[seedance-cn-adapter] task failed upstream', { id, fail_reason: failReason });
    // 上游按 token 计费(usage.completion_tokens = 权威 token 数,= 火山公式 (输入+输出时长)×宽×高×帧率/1024;
    // 参考视频档因输入视频时长也计入,token 更多)。回传给下游做【按 token 量计费】—— 见按 token 计费方案。
    // ⚠️ 早期上游报的 token 数偏小一半(2026-07-15 修复),现以 usage 实报为准。
    const usage = (j.usage ?? undefined) as Record<string, unknown> | undefined;
    return NextResponse.json(
        {
            id,
            task_id: id,
            object: 'video',
            status,
            progress: status === 'completed' || status === 'failed' ? 100 : 50,
            video_url: videoUrl ?? undefined,
            url: videoUrl ?? undefined,
            last_frame_url: lastFrameUrl ?? undefined,
            fail_reason: failReason || undefined,
            // 完成时透传上游 usage(供 new-api ModelRatio 或适配器自扣按 token 计费)
            usage: status === 'completed' ? usage : undefined,
        },
        { status: 200 },
    );
}

/** GET 内容代理:new-api result_url 回抓这里 → 拉上游成片流式回(隐藏上游直链)。 */
export async function streamContent(req: NextRequest, id: string): Promise<Response> {
    const auth = req.headers.get('authorization') || '';
    let taskRes: Response;
    try {
        taskRes = await fetchXhk(`/v1/video/generations/${encodeURIComponent(id)}`, auth);
    } catch (e) {
        console.warn('[seedance-cn-adapter] streamContent poll unreachable', { id, err: String(e) });
        return err(502, 'upstream_unreachable', 'upstream temporarily unavailable, please retry');
    }
    const j = (await taskRes.json().catch(() => null)) as { data?: unknown } | null;
    const videoUrl = firstVideoUrl(j?.data);
    if (!videoUrl) return err(409, 'not_ready', 'video not available yet');
    let vid: Response;
    try {
        vid = await fetch(videoUrl, { headers: { Authorization: auth } });
    } catch (e) {
        console.warn('[seedance-cn-adapter] streamContent fetch video failed', { id, err: String(e) });
        return err(502, 'upstream_unreachable', 'upstream temporarily unavailable, please retry');
    }
    if (!vid.ok || !vid.body) return err(502, 'upstream_error', `video fetch ${vid.status}`);
    const headers: Record<string, string> = { 'Content-Type': vid.headers.get('content-type') || 'video/mp4' };
    const len = vid.headers.get('content-length');
    if (len) headers['Content-Length'] = len;
    return new Response(vid.body, { status: 200, headers });
}
