/**
 * 独立门户 /v1 处理器(P1)—— PORTAL_FLAVOR=seedance-enterprise 实例上,/v1 只服务
 * seedance 视频端点(+ /models 目录),其余一律 404。
 *
 * 与 seedance-cn 渠道(cn-proxy)的差别:
 *  - 鉴权:门户自发 sk-ent- key(resolveEnterpriseCustomer),不是 new-api token;
 *  - 上游:每客户独立上游 key(决策②),进程内直调 cn-adapter 的 *WithKey 核心
 *    (不走 HTTP 自调,绕开适配器的全站单 key 鉴权);
 *  - 计费:纯 portal ¥账本(enterprise/billing),无 newapi 分支;
 *  - 任务行:seedance_video_tasks.tier = 'enterprise-portal' 区分归属,轮询按 tier 门。
 */
import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import {
    MODEL_MAP,
    isVolcModel,
    extractImageUrls,
    extractVideoUrls,
    extractAudioUrls,
    submitVideoWithKey,
    pollVideoWithKey,
    cancelVideoWithKey,
    regionForModel,
    variantForModel,
    maxDurationForVariant,
    resolveRequestedDuration,
    type SeedanceModelSpec,
    type SeedanceVariant,
    type SeedanceRegion,
} from '@/lib/seedance/cn-adapter';
import {
    submitVolcVideo,
    pollVolcVideo,
    cancelVolcVideo,
    customerVolcUpstreamKey,
    volcRefLimits,
    VOLC_MODELS,
    VOLC_RESOLUTIONS,
    isVolcModelWithdrawn,
    WITHDRAWN_VOLC_HINT,
} from '@/lib/seedance/volc-adapter';
import { VOLC_26, VOLC_26_BASE } from '@/lib/seedance/volc-models';
import { callerHasVolc, resolveEnterpriseAuth, getUpstreamKeyForUser, type EnterpriseCustomer } from './keys';
import { toUpstreamId } from './volc-id-map';
import { DraftTaskError, extractDraftTaskRef } from '@/lib/seedance/draft-task';
import { uploadImage } from '@/lib/r2/client';
import { normalizeReferenceImage } from '@/lib/image/normalize-reference';
import { randomUUID } from 'crypto';
import { ENTERPRISE_TIER, estimateEnterpriseCostCny, chargeEnterpriseVideoTask } from './billing';
import { AssetError, resolveAssetRefs } from './assets';
import {
    normalizeArkModel,
    stripAssetUri,
    arkStatus,
    buildArkTaskResponse,
    upstreamStr,
    upstreamNum,
    upstreamArkMeta,
    submittedArkParams,
} from './ark-format';
import type { Prisma } from '@prisma/client';
import { maybeBrandVideoUrl } from '@/lib/seedance/volc-brand';
import { maybeStoreVideoToCustomerOss } from '@/lib/seedance/customer-oss-video';
import { validateCallbackUrl, shouldFireCallback, fireTaskCallback } from './callback';
import { isTerminalTaskFailure, type UpstreamErrorCategory } from '@/lib/seedance/upstream-error';
import { invalidatePollCache, pollWithCache } from './poll-cache';
import { probeVideoMeta, ratioFromDimensions, roundDurationSec } from './video-probe';
import { estimateTokens, type Resolution } from '@/lib/seedance/cn-billing';
import {
    newRequestLogCtx,
    sanitizeRequestBody,
    shouldLogPoll,
    writeRequestLog,
    type RequestLogCtx,
} from './request-log';

/** 对客响应形态:'v1' = 我们现有形;'ark' = 火山方舟官方形(/api/v3/…)。 */
export type ClientFormat = 'v1' | 'ark';

/** 企业门户对客模型名(2026-07-20 归一,operator 拍板):按量计费下分辨率是参数不是模型名。
 *  `resolution` 参数选 480p/720p/1080p/4k(默认 720p;4k 仅 pro 与国内版 2.5;480p 与 720p 同费率),带参考图/视频/音频自动识别
 *  (不再需要 -ref 后缀)。旧 14 个长名(seedance2.0-pro-720p 等)保留兼容,不再对外宣传。 */
export const ENTERPRISE_MODELS: Record<string, SeedanceVariant> = {
    'seedance-2-0': 'pro',
    'seedance-2-0-fast': 'fast',
    'seedance-2-0-mini': 'mini',
    // 国内版 seedance 2.5(2026-08-07):新代模型,480p/720p/1080p/4k,费率独立
    'seedance-2-5': '2.5',
    // 国内版 seedance 2.5 flash(2026-11-19):2.5 轻量档,仅 480p/720p,无样片模式,费率同 2.0 pro
    'seedance-2-5-flash': '2.5-flash',
    // 海外版(2026-07-23):同厂商国际端口,协议/档位/定价与国内一致,仅出片节点在海外(BytePlus)
    'seedance-2-0-global': 'pro',
    'seedance-2-0-global-fast': 'fast',
    'seedance-2-0-global-mini': 'mini',
    // 海外版(global)seedance 2.5(2026-08-31):同上游 SKU、与 promax-2.5 同价(variant 复用),
    // 仅 720p/1080p;走客户 global key
    'seedance-2-5-global': 'promax-2.5',
    // 海外版proMax(2026-07-23):dreamina 系,费率独立(挂牌更高 ×0.85);fast/mini 仅 480p/720p
    'seedance-2-0-promax': 'promax',
    'seedance-2-0-promax-fast': 'promax-fast',
    'seedance-2-0-promax-mini': 'promax-mini',
    // 海外版 proMax seedance 2.5(2026-08-08):费率独立(按原价挂牌);2026-10-15 起 480p/720p/1080p
    'seedance-2-5-promax': 'promax-2.5',
};

// 2026-08-03 全线四档:volc 实测 480p 出片 864×496;cn/global/promax 上游挂牌本就含
// 480p(与 720p 统一价),MODEL_MAP 已加 480p SKU。
const RESOLUTIONS = ['480p', '720p', '1080p', '4k'] as const;

/** 短名 + body 参数 → 内部长名规格。非短名返回 null(走长名/未知分支)。 */
function resolveEnterpriseModel(
    rawModel: string,
    body: Record<string, unknown>,
): { spec: SeedanceModelSpec; longName: string } | { error: NextResponse } | null {
    const lower = rawModel.toLowerCase();
    // 「火山」渠道按模型选择分辨率，计费档位可复用。
    // resolution 参数 + ref 自动识别。走独立 adapter(火山方舟原生),不经 MODEL_MAP 长名机制。
    if (isVolcModel(lower)) {
        // 下架档位(env 临时下架,见 volc-adapter 的 isVolcModelWithdrawn(env 名单))——
        // 在解析最前面拦掉,连参数校验都不必走。
        if (isVolcModelWithdrawn(lower)) {
            return { error: errJson(400, 'model_unavailable', `${rawModel}:${WITHDRAWN_VOLC_HINT}`) };
        }
        const volc = VOLC_MODELS[lower];
        const allowed = volc.resolutions ?? VOLC_RESOLUTIONS[volc.variant];
        const resRaw = String(body.resolution ?? '720p').toLowerCase();
        if (!(allowed as readonly string[]).includes(resRaw)) {
            return {
                error: errJson(400, 'invalid_request', `${rawModel} 的 resolution 仅支持 ${allowed.join(' / ')}`),
            };
        }
        const images = extractImageUrls(body);
        const videos = extractVideoUrls(body);
        const audios = extractAudioUrls(body);
        const explicitFrames =
            (typeof body.first_frame === 'string' && body.first_frame !== '' ? 1 : 0) +
            (typeof body.last_frame === 'string' && body.last_frame !== '' ? 1 : 0);
        // 单次输入素材上限(上游分档矩阵):超限先给清晰 400,不白打上游。
        const limits = volcRefLimits(volc.variant);
        const totalImages = images.length + explicitFrames;
        if (totalImages > limits.images)
            return { error: errJson(400, 'invalid_request', `${rawModel} 最多 ${limits.images} 张参考图`) };
        if (videos.length > limits.videos)
            return { error: errJson(400, 'invalid_request', `${rawModel} 最多 ${limits.videos} 个参考视频`) };
        if (audios.length > limits.audios)
            return { error: errJson(400, 'invalid_request', `${rawModel} 最多 ${limits.audios} 段参考音频`) };
        // 2.5 / 2.6 首帧/首尾帧任务仅支持 ratio=adaptive。这里前置拦
        // 一次。未显式指定任务类型时，视频编辑/延长由模型根据提示词判断。
        if (volc.variant === '2.5') {
            const hasFrameRole =
                explicitFrames > 0 ||
                (Array.isArray(body.content) &&
                    body.content.some((c) => {
                        const role = (c as { role?: unknown })?.role;
                        return role === 'first_frame' || role === 'last_frame';
                    }));
            const rr = body.ratio ?? body.aspect_ratio;
            if (hasFrameRole && rr != null && String(rr) !== 'adaptive') {
                return {
                    error: errJson(
                        400,
                        'invalid_request',
                        `${rawModel} 的首帧/首尾帧任务仅支持 ratio=adaptive(输出宽高比跟随输入素材),当前 "${String(rr)}"`,
                    ),
                };
            }
        }
        return {
            spec: {
                resolution: resRaw as '480p' | '720p' | '1080p' | '4k',
                ref: totalImages > 0 || videos.length > 0 || audios.length > 0,
                variant: volc.variant,
                upstream: volc.upstream,
                region: 'volc',
            },
            longName: lower,
        };
    }
    const variant = ENTERPRISE_MODELS[lower];
    if (!variant) return null;
    const region = lower.includes('-promax') ? 'promax' : lower.includes('-global') ? 'global' : 'cn';
    const resRaw = String(body.resolution ?? '720p').toLowerCase();
    if (!(RESOLUTIONS as readonly string[]).includes(resRaw)) {
        return { error: errJson(400, 'invalid_request', 'resolution 仅支持 480p / 720p / 1080p / 4k') };
    }
    // 480p:cn / volc 一直有;global 2026-10-17 换 service-inference.ai 后开放;proMax 2026-10-23 换回 artsmcp intl
    // (intl 上游无 480p)→ 在这里 400 带指引,不打上游。
    if (region === 'promax' && resRaw === '480p') {
        return {
            error: errJson(
                400,
                'invalid_request',
                `${rawModel} 无 480p 档(proMax pro 支持 720p / 1080p / 4k,fast/mini 仅 720p);480p 请用国内版或海外版 global`,
            ),
        };
    }
    // seedance 2.5 flash(cn):仅 480p / 720p;无样片模式(draft:true 上游拒;draft_task 由适配器按变体拦)。
    if (variant === '2.5-flash') {
        if (resRaw !== '480p' && resRaw !== '720p') {
            return { error: errJson(400, 'invalid_request', `${rawModel} 仅支持 480p / 720p 档`) };
        }
        if (body.draft === true) {
            return {
                error: errJson(
                    400,
                    'invalid_request',
                    `${rawModel} 不支持样片模式(draft);样片 / 样片出正片请用 seedance-2-5`,
                ),
            };
        }
    }
    // 4k:2.0 pro(cn / global)、proMax pro、国内版 seedance-2-5(2026-11-19 开档)、海外版 seedance-2-5-global
    // (2026-11-25 开档,上游 dreamina 2.5 支持 4k)。global / proMax 的 2.5 共用 variant 'promax-2.5',
    // 按 region 区分:proMax 2.5(artsmcp intl)仍无 4k。
    const allows4k =
        variant === 'pro' ||
        variant === 'promax' ||
        variant === '2.5' ||
        (variant === 'promax-2.5' && region === 'global');
    if (resRaw === '4k' && !allows4k) {
        const tiers = region === 'promax' ? '720p / 1080p' : '480p / 720p / 1080p';
        return { error: errJson(400, 'invalid_request', `${rawModel} 无 4k 档(resolution 仅 ${tiers})`) };
    }
    // proMax fast/mini(artsmcp intl)仅 720p;global fast/mini(service-inference.ai dreamina)仅 480p/720p
    // (global fast/mini 1080p 2026-10-19 下架)。
    if ((variant === 'promax-fast' || variant === 'promax-mini') && resRaw !== '720p') {
        return { error: errJson(400, 'invalid_request', `${rawModel} 仅支持 720p 档`) };
    }
    if (region === 'global' && (variant === 'fast' || variant === 'mini') && resRaw !== '720p' && resRaw !== '480p') {
        return { error: errJson(400, 'invalid_request', `${rawModel} 仅支持 480p / 720p 档`) };
    }
    // tools(web_search)快失败(2026-10-19):global 线的 2.0 pro / fast 上游模型(dreamina-seedance-2-0 / -fast)
    // 在 t2v 下拒 tools(`the specified parameter tools is not supported for model in t2v, must be empty`),
    // 此前原样透传 → 客户拿到 200、十几秒后 failed。mini / 2.5 接受,不拦。cn / volc / proMax(artsmcp,10-23 起)原样透传。
    if (
        Array.isArray(body.tools) &&
        body.tools.length > 0 &&
        region === 'global' &&
        (variant === 'pro' || variant === 'fast')
    ) {
        return {
            error: errJson(
                400,
                'invalid_request',
                `${rawModel} 不支持 tools(web_search);请去掉 tools,或改用 mini / seedance-2-5 系模型`,
            ),
        };
    }
    // seedance 2.5(cn):480p / 720p / 1080p / 4k(480p 2026-09-07 开档;4k 2026-11-19 开档,与 720p/1080p 同走 pro 版 260801)
    const hasRefs =
        extractImageUrls(body).length > 0 ||
        extractVideoUrls(body).length > 0 ||
        extractAudioUrls(body).length > 0 ||
        (typeof body.first_frame === 'string' && body.first_frame !== '') ||
        (typeof body.last_frame === 'string' && body.last_frame !== '');
    // 长名:2.5 系是新代独立前缀 seedance2.5-…(cn = seedance2.5-{res};proMax = seedance2.5-promax-{res});
    // 其余走 seedance2.0-… 老机制(global 前缀在 variant 前;promax 系 variant 自带前缀)。
    const ref = hasRefs ? '-ref' : '';
    const longName =
        variant === '2.5'
            ? `seedance2.5-${resRaw}${ref}`
            : variant === '2.5-flash'
              ? `seedance2.5-flash-${resRaw}${ref}`
              : variant === 'promax-2.5'
                ? region === 'global'
                    ? `seedance2.5-global-${resRaw}${ref}`
                    : `seedance2.5-promax-${resRaw}${ref}`
                : `seedance2.0-${region === 'global' ? 'global-' : ''}${variant}-${resRaw}${ref}`;
    const spec = MODEL_MAP[longName];
    if (!spec) {
        // 组合表齐全时到不了这里;防御性兜底
        return { error: errJson(400, 'invalid_request', `unsupported combination: ${rawModel} @ ${resRaw}`) };
    }
    return { spec, longName };
}

export function isEnterpriseFlavor(): boolean {
    return process.env.PORTAL_FLAVOR === 'seedance-enterprise';
}

const localErrors = new WeakMap<
    NextResponse,
    { request_id: string; error: { code: string; message: string; type: string } }
>();
const errJson = (status: number, code: string, message: string) => {
    const body = { request_id: randomUUID(), error: { code, message, type: 'invalid_request_error' } };
    const response = NextResponse.json(body, { status, headers: { 'X-Request-Id': body.request_id } });
    localErrors.set(response, body);
    return response;
};

/** /v1 分发:models / 提交 / 轮询,其余 404。 */
export async function handleEnterpriseV1(req: NextRequest, path: string): Promise<NextResponse> {
    if (req.method === 'GET' && path === '/models') {
        const ids = Object.keys(ENTERPRISE_MODELS);
        if (await callerHasVolc(req.headers.get('authorization'))) ids.push(VOLC_MODELS[VOLC_26].upstream);
        return NextResponse.json({
            object: 'list',
            data: ids.map((id) => ({
                id,
                object: 'model',
                owned_by: 'silkroadai-enterprise',
            })),
        });
    }
    if (req.method === 'POST' && (path === '/video/generations' || path === '/videos')) {
        return handleSubmit(req);
    }
    const poll = /^\/(?:video\/generations|videos)\/([^/]+)$/.exec(path);
    if (req.method === 'GET' && poll) {
        return handlePoll(req, decodeURIComponent(poll[1]));
    }
    return errJson(404, 'not_found', 'this endpoint is not available on the seedance enterprise portal');
}

/**
 * 火山方舟(Ark)形态入口:/api/v3/*(对齐 docs.volcengine.com/docs/82379)。
 * 内部复用 handleSubmit/handlePoll 核心,仅出口序列化为火山形。models 形态与 v1 一致。
 */
/** GET /api/v3/contents/generations/tasks —— 查询该客户的任务列表(火山官方形)。
 *  从 seedance_video_tasks 按 user_id 分页返回;成片 URL 不落库 → 列表项 content 留空,
 *  客户查单个任务(GET .../tasks/{id})时实时取直链。分页 page_num/page_size,可选 status/model 过滤。 */
async function handleListTasks(req: NextRequest): Promise<NextResponse> {
    const cust = await resolveOr401(req);
    if (cust instanceof NextResponse) return cust;
    const sp = req.nextUrl.searchParams;
    const pageNum = Math.max(1, Math.trunc(Number(sp.get('page_num')) || 1));
    const pageSize = Math.min(500, Math.max(1, Math.trunc(Number(sp.get('page_size')) || 10)));
    const where: Record<string, unknown> = { user_id: cust.userId, tier: ENTERPRISE_TIER };
    const modelFilter = sp.get('model');
    if (modelFilter) where.model = normalizeArkModel(modelFilter);
    const statusFilter = sp.get('status');
    if (statusFilter) where.status = ARK_STATUS_TO_INTERNAL[statusFilter] ?? statusFilter;
    const [total, rows] = await Promise.all([
        prisma.seedanceVideoTask.count({ where }),
        prisma.seedanceVideoTask.findMany({
            where,
            orderBy: { created_at: 'desc' },
            skip: (pageNum - 1) * pageSize,
            take: pageSize,
        }),
    ]);
    const items = rows.map((t) => {
        const region = regionForModel(t.model);
        return buildArkTaskResponse({
            taskId: t.id,
            internalModel: t.model,
            status: arkStatus(t.status),
            videoUrl: null, // 成片不落库,列表不逐个回源;查单个任务取直链
            lastFrameUrl: null,
            usage: t.tokens ? { completion_tokens: Number(t.tokens), total_tokens: Number(t.tokens) } : null,
            failReason: t.fail_reason,
            createdAt: t.created_at,
            resolution: t.resolution,
            duration: t.duration,
            ratio: t.ratio,
            seed: t.seed,
            generateAudio: t.generate_audio,
            extended: region === 'global' || region === 'promax',
            submitted: submittedArkParams(t),
        });
    });
    return NextResponse.json({ items, total, page_num: pageNum, page_size: pageSize });
}

/** DELETE /api/v3/contents/generations/tasks/{task_id} —— 取消排队中的任务 / 删除任务记录(火山官方)。
 *  归属校验:仅本人任务(IDOR-safe),未找到 → 404;版本门与轮询一致(sk-ent 绑 region)。
 *  非终态(queued/in_progress)→ 尽力取消上游(停止排队/生成,从而不产生 completed 计费);上游不支持
 *  或报错时旧档仍可本地删除，2.6 需确认取消。成功后删库任务记录(火山「删除任务记录」语义);
 *  已计费任务的对客 ¥ 账本条目在 ledger 独立留存,删任务行不影响对账。成功 → 204 无体。 */
async function handleDeleteTask(req: NextRequest, taskId: string): Promise<NextResponse> {
    // 请求日志(2026-11-18):删除全量落行(含被拒的)。删除会抹掉任务行,之后轮询一律 404 ——
    // 不记这一行,后台「同任务时间线」上就只剩 submit + 一串 404,看不出是客户自己删的。
    const ctx = newRequestLogCtx('delete', 'ark', req);
    ctx.taskId = taskId;
    const res = await handleDeleteTaskInner(req, taskId, ctx);
    ctx.logId = localErrors.get(res)?.request_id;
    writeRequestLog(ctx, res);
    return res;
}

async function handleDeleteTaskInner(req: NextRequest, taskId: string, ctx: RequestLogCtx): Promise<NextResponse> {
    const cust = await resolveOr401(req);
    if (cust instanceof NextResponse) return cust;
    ctx.userId = cust.userId;
    ctx.keyId = cust.keyId;

    const task = await prisma.seedanceVideoTask.findUnique({ where: { id: taskId } });
    if (!task || task.tier !== ENTERPRISE_TIER || task.user_id !== cust.userId) {
        return errJson(404, 'not_found', 'task not found');
    }
    const taskRegion: SeedanceRegion = regionForModel(task.model);
    ctx.model = task.model;
    ctx.region = taskRegion;
    ctx.statusBefore = task.status;
    if (taskRegion !== 'volc' && !cust.accountLevel && cust.region !== taskRegion) {
        return errJson(
            403,
            'region_mismatch',
            `this task belongs to the ${taskRegion} region; use your ${taskRegion} API key to delete it`,
        );
    }

    // 非终态才需取消上游。2.6 未确认取消时保留任务继续对账，其他档保持原有 best-effort。
    if (task.status !== 'completed' && task.status !== 'failed') {
        try {
            if (taskRegion === 'volc') {
                const cancelled = await cancelVolcVideo(taskId, task.model);
                if (task.model === VOLC_26 && !cancelled?.ok) {
                    if (cancelled?.status === 409)
                        return errJson(
                            409,
                            'InvalidAction.RunningTaskDeletion',
                            '该任务当前无法取消，请继续查询任务状态',
                        );
                    return errJson(503, 'temporarily_unavailable', '暂时无法确认取消结果，请稍后查询任务状态');
                }
            } else {
                let upstreamKey = cust.upstreamKey;
                if (cust.accountLevel) upstreamKey = (await getUpstreamKeyForUser(cust.userId, taskRegion)) ?? '';
                if (upstreamKey) await cancelVideoWithKey(taskId, `Bearer ${upstreamKey}`, taskRegion);
            }
        } catch (e) {
            console.warn('[enterprise-proxy] upstream cancel best-effort failed', { taskId, err: String(e) });
            if (task.model === VOLC_26)
                return errJson(503, 'temporarily_unavailable', '暂时无法确认取消结果，请稍后查询任务状态');
        }
    }

    await prisma.seedanceVideoTask
        .delete({ where: { id: taskId } })
        .catch((e) => console.warn('[enterprise-proxy] delete task row failed', { taskId, err: String(e) }));

    // 非终态 = 取消排队(未产生计费);终态 = 仅删除记录(已计费的账本条目独立留存)。
    ctx.outcome = task.status === 'completed' || task.status === 'failed' ? 'deleted' : 'cancelled';
    return new NextResponse(null, { status: 204 });
}

export async function handleEnterpriseArkV3(req: NextRequest, path: string): Promise<NextResponse> {
    if (req.method === 'GET' && path === '/models') {
        // 火山形 models:列火山 id + owned_by=doubao;仍保留我们短名可调
        return NextResponse.json({
            object: 'list',
            data: [
                { id: 'doubao-seedance-2-0-260128', object: 'model', owned_by: 'doubao', type: 'video_generation' },
                {
                    id: 'doubao-seedance-2-0-fast-260128',
                    object: 'model',
                    owned_by: 'doubao',
                    type: 'video_generation',
                },
                {
                    id: 'doubao-seedance-2-0-mini-260615',
                    object: 'model',
                    owned_by: 'doubao',
                    type: 'video_generation',
                },
                { id: 'doubao-seedance-2-5-260628', object: 'model', owned_by: 'doubao', type: 'video_generation' },
                {
                    id: 'doubao-seedance-2-5-flash-261115',
                    object: 'model',
                    owned_by: 'doubao',
                    type: 'video_generation',
                },
                { id: VOLC_26_BASE, object: 'model', owned_by: 'doubao', type: 'video_generation' },
                { id: VOLC_MODELS[VOLC_26].upstream, object: 'model', owned_by: 'doubao', type: 'video_generation' },
            ],
        });
    }
    if (req.method === 'POST' && path === '/contents/generations/tasks') {
        return handleSubmit(req, 'ark');
    }
    // 任务列表(火山官方 GET /contents/generations/tasks,不带 id)——须在单任务 poll 正则之前判。
    if (req.method === 'GET' && path === '/contents/generations/tasks') {
        return handleListTasks(req);
    }
    const poll = /^\/contents\/generations\/tasks\/([^/]+)$/.exec(path);
    if (req.method === 'GET' && poll) {
        return handlePoll(req, decodeURIComponent(poll[1]), 'ark');
    }
    // 取消排队中的任务 / 删除任务记录(火山官方 DELETE .../tasks/{id},204=成功)。
    if (req.method === 'DELETE' && poll) {
        return handleDeleteTask(req, decodeURIComponent(poll[1]));
    }
    return errJson(404, 'not_found', 'this endpoint is not available');
}

/** 双通道鉴权(Bearer sk-ent / 火山 SignerV4 AK/SK)。AK/SK 验签需原始 body,故 caller 传 rawBody。 */
async function resolveOr401(
    req: NextRequest,
    expectedRegion?: string,
    rawBody = '',
): Promise<EnterpriseCustomer | NextResponse> {
    let r: Awaited<ReturnType<typeof resolveEnterpriseAuth>>;
    try {
        r = await resolveEnterpriseAuth(
            {
                authorization: req.headers.get('authorization'),
                method: req.method,
                path: req.nextUrl.pathname,
                query: req.nextUrl.searchParams,
                headers: req.headers,
                rawBody,
            },
            expectedRegion,
        );
    } catch (e) {
        console.error('[enterprise-proxy] resolve customer failed', e);
        return errJson(503, 'temporarily_unavailable', 'account lookup failed, please retry');
    }
    if (!r.ok) return errJson(r.status, r.code, r.message);
    return r.customer;
}

// ── 火山方舟形(ark)严格契约校验(仅 /api/v3 面;/v1 与主站保持宽松,不误伤存量宽松客户)──
/** 火山官方输出宽高比枚举(2.0/2.5 同集)。非法值 → 400(不再静默纠正成 16:9)。 */
const ARK_ALLOWED_RATIOS = new Set(['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive']);
/** ark 提交接受的顶层字段白名单(火山官方字段 + 我们支持的 OpenAI 形别名)。
 *  未声明字段 → 400(对齐火山严格校验;客户契约测试要求)。 */
const ARK_ALLOWED_FIELDS = new Set([
    // 火山官方
    'model',
    'content',
    'resolution',
    'ratio',
    'duration',
    'seed',
    'camera_fixed',
    'generate_audio',
    'watermark',
    'omni_reference_task_type',
    'output_format',
    'return_last_frame',
    'callback_url',
    'safety_identifier',
    'service_tier',
    'priority',
    'tools', // 2026-09-23:官方创建/查询都有 tools,此前被白名单 400 挡在门外
    'execution_expires_after', // 2026-09-23:官方创建参数(任务超时阈值),客户实测被 400
    'bitrate_mode', // 火山官方字段(2026-08-26 实测上游收),v1 面早已透传,ark 面补齐
    'moderation_options', // 火山官方(版权放行 ips);volc 透 ips、cn 暂消费掉,但不该 400
    // 样片模式(火山官方 2.5:draft=true 先出低成本预览片确认构图/运镜,再按样片任务号出正片)。
    // 2026-10-08 客户在国内版 2.5 传 draft:true 被本白名单 400「unknown parameter(s): draft」,
    // 上游(xinhankr / service-inference.ai 方舟原生体)实际支持;cn-adapter 反向白名单原样透传。
    'draft',
    // 我们支持的别名/OpenAI 形入参(保留兼容,均为已知字段)
    'prompt',
    'seconds',
    'aspect_ratio',
    'first_frame',
    'last_frame',
    'video_config',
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
]);

/** 火山 status(查询列表 filter 用)→ 我们内部 task.status(反向映射,对齐 arkStatus)。 */
const ARK_STATUS_TO_INTERNAL: Record<string, string> = {
    succeeded: 'completed',
    running: 'in_progress',
    queued: 'queued',
    failed: 'failed',
};

/** 提交:key 鉴权(绑版本)→ 模型门 → 余额门(¥账本)→ 直调适配器核心(客户上游 key)→ 记任务(fail closed)。 */
/** 上游回的已推导值(字符串);缺失/非法 → null,交由调用方回落库值。 */
/**
 * 深走 body,把所有 `asset://<对客号>` 换成 `asset://<上游号>`(volc 专用)。
 *
 * 引用可能出现在 content[].image_url.url / video_url.url / audio_url.url,也可能出现在
 * 顶层 images[] / first_frame 等别名里 —— 与其逐个字段列举(必然漏),不如整棵树扫一遍:
 * 只有恰好以 `asset://` 开头的字符串会被改写,其余原样。
 */
// 前缀大小写不敏感:客户偶发传 `Asset://`(上游只认 `asset://`),捕获 id 后统一输出小写 asset://。
const ASSET_URI = /^asset:\/\/(.+)$/i;
const DATA_URI = /^data:((?:image|audio|video)\/[a-z0-9.+-]+);base64,(.+)$/i;

/**
 * base64 data URL → 我们 R2 直链(volc)。
 *
 * 上游对 `content[].*_url.url` 有 **4000 字符硬上限**(实测原文:
 * `content[1].image_url.url is too long (6118 chars, max 4000)`),
 * 等于任何真实图片/音频的 base64 都进不去。而 cn 渠道早就支持 base64 —— 我们替客户
 * 转存 R2 再把直链发上游。volc 此前没做,同一个平台两条渠道能力不一致
 * (2026-08-28 客户列为「明确不兼容项」)。
 *
 * 这不违背「原生火山」:火山官方同样吃不下 6KB 的 base64,我们是**做了超集**,
 * 不是改了契约。上游看到的是普通 http 直链,与客户直接传 URL 无差别。
 */
const MAX_INLINE_MEDIA_BYTES = 20 * 1024 * 1024;
async function dataUrlToR2(dataUrl: string): Promise<string> {
    const m = dataUrl.match(DATA_URI);
    if (!m) return dataUrl;
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length === 0) throw new AssetError('invalid_request', 'base64 媒体内容为空', 400);
    if (buf.length > MAX_INLINE_MEDIA_BYTES) {
        throw new AssetError(
            'invalid_request',
            `内联 base64 媒体超过 20MB(实际 ${Math.round(buf.length / 1024 / 1024)}MB)—— 请改用公网 URL 或素材库`,
            400,
        );
    }
    // bmp → png / heif 品牌回写(上游对这两种「声明支持」的格式实际拒收,见 normalize-reference.ts)
    const n = await normalizeReferenceImage(buf, m[1]);
    return uploadImage(`seedance-volc-ref/${randomUUID()}`, n.buf, n.mime);
}

// 先展开平台素材，再把 /v1 顶层参考字段并入方舟 content。校验、含视频计价和实际转发
// 必须使用同一份素材，不能只按 reference_videos 打折却把视频留在适配器会忽略的顶层。
function normalizeVolc26Content(body: Record<string, unknown>): Record<string, unknown> {
    const { content, prompt, ...rest } = body;
    const items: unknown[] = Array.isArray(content) ? [...content] : [];
    if (typeof prompt === 'string' && prompt.trim()) items.unshift({ type: 'text', text: prompt });
    const append = (type: string, role: string, url: string) => items.push({ type, role, [type]: { url } });
    for (const role of ['first_frame', 'last_frame']) {
        const url = rest[role];
        if (typeof url === 'string' && url) append('image_url', role, url);
    }
    for (const url of extractImageUrls(rest)) append('image_url', 'reference_image', url);
    for (const url of extractVideoUrls(rest)) append('video_url', 'reference_video', url);
    for (const url of extractVideoUrls({ videos: [rest.video, rest.video_url] }))
        append('video_url', 'reference_video', url);
    for (const url of extractAudioUrls(rest)) append('audio_url', 'reference_audio', url);
    for (const key of [
        'first_frame',
        'last_frame',
        'image',
        'image_url',
        'images',
        'image_urls',
        'reference_image_urls',
        'video',
        'video_url',
        'reference_video',
        'reference_videos',
        'videos',
        'audio',
        'audio_url',
        'audios',
        'reference_audios',
    ])
        delete rest[key];
    return { ...rest, content: items };
}

async function translateVolcAssetRefs(
    body: Record<string, unknown>,
    platformOnly = false,
): Promise<Record<string, unknown>> {
    const seen = new Map<string, string>();
    let inlined = 0;
    const walk = async (v: unknown): Promise<unknown> => {
        if (typeof v === 'string') {
            if (DATA_URI.test(v)) {
                inlined += 1;
                return dataUrlToR2(v);
            }
            if (platformOnly && /^asset:\/\/\s*$/i.test(v.trim()))
                throw new AssetError('InvalidParameter', 'asset:// 素材 ID 不能为空', 400);
            const m = v.match(ASSET_URI);
            if (!m) return v;
            // 2.6 的独立账号不能使用旧账号的素材号。平台引用已按客户归属解析为 URL。
            if (platformOnly) throw new AssetError('AssetNotFound', '请使用当前账号素材库中的素材 ID', 400);
            const id = m[1];
            if (!seen.has(id)) seen.set(id, await toUpstreamId(id));
            return `asset://${seen.get(id)}`;
        }
        if (Array.isArray(v)) return Promise.all(v.map(walk));
        if (v && typeof v === 'object') {
            const out: Record<string, unknown> = {};
            for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = await walk(val);
            return out;
        }
        return v;
    };
    const translated = (await walk(body)) as Record<string, unknown>;
    const changed = [...seen.entries()].filter(([a, b]) => a !== b);
    if (changed.length) console.log('[enterprise-proxy] volc 素材引用翻回上游号', { count: changed.length });
    if (inlined) console.log('[enterprise-proxy] volc 内联 base64 媒体转存 R2', { count: inlined });
    return translated;
}

/** 适配器归一 JSON 里的方舟原生元数据 → ark 响应用(volc / service-inference.ai 线有值;xinhankr 全 null)。 */
async function handleSubmit(req: NextRequest, format: ClientFormat = 'v1'): Promise<NextResponse> {
    // 请求日志(2026-09-03):submit 全量落库(含被拒的)。wrapper 形 —— inner 沿途填 ctx,
    // 这里统一写行(fire-and-forget,绝不影响客户响应)。
    const ctx = newRequestLogCtx('submit', format, req);
    let res = await handleSubmitInner(req, format, ctx);
    const local = localErrors.get(res);
    ctx.logId = local?.request_id;
    // 火山客户端也从 RequestId 或 ResponseMetadata 读取请求号。只扩展本地拒绝的提交，
    // 让两种错误格式、响应头与后台日志使用同一编号，保留原有 error 字段。
    if (format === 'ark' && local && res.status >= 400 && res.status < 500) {
        const { request_id: RequestId, error } = local;
        res = NextResponse.json(
            {
                ...local,
                RequestId,
                ResponseMetadata: { RequestId, Error: { Code: error.code, Message: error.message } },
            },
            { status: res.status, headers: res.headers },
        );
    }
    writeRequestLog(ctx, res);
    return res;
}

async function handleSubmitInner(req: NextRequest, format: ClientFormat, ctx: RequestLogCtx): Promise<NextResponse> {
    // 先读原始 body(AK/SK 验签对原始字节算 hash),再解析 + 归一。
    // 到达对账三连(2026-09-03 weirdo 5 并发只见 4 个,无日志只能间接推断):
    // ① body 读失败(客户端上行中断/超时)② 非 JSON ③ 正常到达 —— 三条路都留痕,
    // 「客户说发了 N 个我们收到 M 个」以后直接数 submit received + client_request_id 对账。
    let rawBody: string;
    try {
        rawBody = await req.text();
    } catch (e) {
        console.warn('[enterprise-proxy] submit body read failed(传输中断)', {
            format,
            content_length: req.headers.get('content-length'),
            error: e instanceof Error ? e.message : String(e),
        });
        return errJson(400, 'invalid_request', 'request body incomplete');
    }
    let body: Record<string, unknown>;
    try {
        body = rawBody.trim() ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    } catch {
        console.warn('[enterprise-proxy] submit body not JSON', { format, bytes: rawBody.length });
        return errJson(400, 'invalid_json', 'request body must be JSON');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body))
        return errJson(400, 'invalid_request', 'request body must be a JSON object');
    console.log('[enterprise-proxy] submit received', {
        format,
        model: typeof body.model === 'string' ? body.model : null,
        client_request_id: typeof body.client_request_id === 'string' ? body.client_request_id : undefined,
        bytes: rawBody.length,
    });
    // 入参落日志(脱媒 + 截断,客户传的原始参数形);client_request_id 单列供对账精确检索
    ctx.requestBody = sanitizeRequestBody(rawBody);
    ctx.clientRequestId = typeof body.client_request_id === 'string' ? body.client_request_id : null;

    // 调用方是不是 volc 客户?(鉴权前的探测,只用来决定「模型名与未知字段按哪个渠道处理」)
    // ⚠️ 同一个火山原生 id 对 cn 客户与 volc 客户是两个意思 —— 2026-08-26 客户实测:
    // volc 客户传 doubao-seedance-2-5-260628 被按 cn 解释,直接 403 region_mismatch。
    const callerIsVolc = await callerHasVolc(req.headers.get('authorization'));

    // ark 面严格契约:未声明顶层字段 → 400(在任何 body 变换前,按原始键判)。
    if (format === 'ark') {
        const acceptsFrames = normalizeArkModel(String(body.model || ''), callerIsVolc) === VOLC_26;
        const unknown = Object.keys(body).filter(
            (k) => !ARK_ALLOWED_FIELDS.has(k) && !(acceptsFrames && k === 'frames'),
        );
        // volc =「原生火山」渠道:未知字段不由我们判,原样交给火山判 —— 我们的白名单
        // 只会越来越落后于上游(2026-08-26 实测:bitrate_mode / camera_fixed /
        // service_tier / priority 四个官方字段我们要么 400 要么静默丢)。只落日志。
        if (unknown.length && callerIsVolc) {
            console.log('[enterprise-proxy] volc 透传未声明字段给上游', { fields: unknown });
        } else if (unknown.length) {
            return errJson(400, 'invalid_request', `unknown parameter(s): ${unknown.join(', ')}`);
        }
    }

    // 入口归一:火山 model id(doubao-…)→ 内部短名(先归一 model 才能判 region)。
    // volc 客户下原生 id 解释成火山渠道对客名(见上面的 callerIsVolc)。
    body.model = normalizeArkModel(String(body.model || ''), callerIsVolc);

    const model = String(body.model || '');
    const isVolc = regionForModel(model) === 'volc';
    ctx.model = model || null;
    ctx.region = regionForModel(model);

    // 基本校验先于版本门(2026-10-13 智象未来 conformance):缺 model / 未知模型 / body 非对象
    // 此前都按 cn 解析 region,海外 key 一律先吃 403 region_mismatch,客户期望的是 400。
    // 只判「认不认识这个名」,不碰素材/鉴权;真正的解析仍在鉴权之后。
    if (!model) return errJson(400, 'invalid_request', 'model is required');
    if (!resolveEnterpriseModel(model, body) && !MODEL_MAP[model]) {
        return errJson(400, 'model_not_found', `unknown seedance model: ${model}`);
    }

    // service_tier / priority 同步校验(非 volc;volc 原生火山自己判):此前原样透传,上游是在
    // 任务里异步拒(InvalidParameter → failed,不计费),客户拿到 200 以为被受理并计费。
    // 上游实测规则:2.x 系 service_tier 必须为空(flex 不支持);priority 0–9 整数。
    if (!isVolc) {
        if (body.service_tier !== undefined) {
            if (body.service_tier !== 'default') {
                return errJson(
                    400,
                    'invalid_request',
                    'service_tier is not supported by seedance 2.x (only "default"); omit it',
                );
            }
            delete body.service_tier; // 上游要求为空,'default' 等价于不传
        }
        if (body.priority !== undefined) {
            const pr = body.priority;
            if (typeof pr !== 'number' || !Number.isInteger(pr) || pr < 0 || pr > 9) {
                return errJson(400, 'invalid_request', 'priority must be an integer between 0 and 9');
            }
        }
    }

    // 剥 asset:// 前缀(对 v1 也安全:v1 客户素材引用是裸 id,归一后不变)——
    // 仅非 volc:后面 resolveAssetRefs 认裸 asset-…。「火山」渠道素材由上游 provider
    // 解析,契约就是 asset://<id> 整串,剥了前缀上游按 URL 解析必 400
    // (`content[N].image_url is not valid`,2026-08-03 客户实测)。
    if (!isVolc) body = stripAssetUri(body);

    // 版本先于鉴权确定(模型名承载):key 与模型版本必须一致(单独 key,operator 决策),
    // 上游 key 也按版本行解密。未知模型按 cn 解析,后续 model_not_found 分支照常 400。
    // AK/SK 验签用原始 body(客户签的是含 doubao 名的原始字节,不能用归一后的)。
    const cust = await resolveOr401(req, regionForModel(model), rawBody);
    if (cust instanceof NextResponse) return cust;
    ctx.userId = cust.userId;
    ctx.keyId = cust.keyId;

    const is26 = model === VOLC_26;
    if (is26) {
        const frames = body.frames;
        if (
            frames !== undefined &&
            (typeof frames !== 'number' ||
                !Number.isSafeInteger(frames) ||
                frames < 25 ||
                frames > 721 ||
                (frames - 25) % 4 !== 0)
        ) {
            return errJson(400, 'invalid_request', 'frames must be 25 + 4n (25–721, integer n ≥ 0)');
        }
        if (body.service_tier !== undefined && body.service_tier !== 'default') {
            return errJson(400, 'invalid_request', 'unsupported service_tier for Seedance 2.6, use default');
        }
        // 在解引用、文件转存和创建付费任务前拒绝空引用及将组号用作单个素材的请求。
        if (Array.isArray(body.content)) {
            for (const item of body.content) {
                if (!['image_url', 'video_url', 'audio_url'].includes(item?.type)) continue;
                const url = item[item.type]?.url;
                if (typeof url === 'string' && /^asset:\/\/(?:\s*$|group-)/i.test(url.trim())) {
                    return errJson(400, 'invalid_request', 'asset:// requires a non-empty asset ID, not a group ID');
                }
            }
        }
    }
    if (
        is26 &&
        (body.draft === true ||
            body.draft_task != null ||
            (Array.isArray(body.content) && body.content.some((item) => item?.type === 'draft_task')))
    ) {
        return errJson(400, 'invalid_request', 'Seedance 2.6 不支持样片模式 (draft / draft_task)');
    }

    // P3 素材库引用:asset-…/group-… → R2 公网 URL(必须在 ref/hasVideo 检测之前,
    // 视频素材引用也要计入含视频费率档)。未知/非本人 id → 400。
    // 「火山」渠道走【混合解析】(lenient,2026-08-06):平台库素材(AIGC,全渠道共用)
    // 换 R2 直链发上游;认不出的引用(真人素材 / 存量 provider 素材,asset:// 整串)
    // 原样透传给 provider 解析 —— volc 也能用平台库素材,真人素材链路不变。
    // volc 入参归一(**必须在鉴权之后** —— 里面会往 R2 上传,未鉴权不能触发):
    //  ① asset://<火山素材号> → asset://<上游号>:#398 把对客素材号换成火山形后,
    //    生成请求里的引用没跟着翻,上游只认自己的十进制号 → 任务 failed
    //    「The specified asset … is not found」(2026-08-28 客户契约脚本 04 暴露)。
    //  ② 内联 base64 → 我们 R2 直链:上游 url 有 4000 字符硬上限,真实图片根本进不去。
    try {
        if (isVolc && !is26) body = await translateVolcAssetRefs(body);
    } catch (e) {
        if (e instanceof AssetError) return errJson(e.status, e.code, e.message);
        console.error('[enterprise-proxy] volc 入参归一失败', e);
        return errJson(503, 'temporarily_unavailable', 'media staging failed, please retry');
    }

    try {
        body = await resolveAssetRefs(body, cust.userId, isVolc && !is26 ? { lenient: true } : undefined);
        if (is26) body = normalizeVolc26Content(await translateVolcAssetRefs(body, true));
    } catch (e) {
        if (e instanceof AssetError) return errJson(e.status, e.code, e.message);
        console.error('[enterprise-proxy] asset ref resolve failed', e);
        return errJson(503, 'temporarily_unavailable', 'asset lookup failed, please retry');
    }

    // 样片出正片(火山官方 draft_task,2026-10-08):content 里引用样片任务号 → 归属 / 完成态 / 渠道
    // 按我们库行先校验(IDOR:别人的样片号不能拿来出片),号的翻译(→ 方舟真号)在适配器里做。
    // 正片的提示词 / 参考 / 时长 / 比例 / 音频官方语义是沿用样片 → 客户没传的估价 / 落库口径取样片行。
    let draftRef: { id: string } | null = null;
    try {
        draftRef = extractDraftTaskRef(body);
    } catch (e) {
        if (e instanceof DraftTaskError) return errJson(400, 'invalid_request', e.message);
        throw e;
    }
    let draftRow: {
        has_video: boolean;
        duration: number;
        ratio: string | null;
        generate_audio: boolean | null;
    } | null = null;
    if (draftRef) {
        const row = await prisma.seedanceVideoTask.findUnique({ where: { id: draftRef.id } });
        if (!row || row.tier !== ENTERPRISE_TIER || row.user_id !== cust.userId) {
            return errJson(400, 'invalid_request', `draft_task.id ${draftRef.id} 不是你名下的任务`);
        }
        if (row.status !== 'completed') {
            return errJson(
                400,
                'invalid_request',
                `样片任务 ${draftRef.id} 尚未完成(当前 ${arkStatus(row.status)}),完成后再出正片`,
            );
        }
        if (regionForModel(row.model) !== regionForModel(model)) {
            return errJson(
                400,
                'invalid_request',
                `样片任务 ${draftRef.id} 与当前模型不在同一渠道,请用生成样片的模型出正片`,
            );
        }
        draftRow = row;
    }

    // 模型解析:归一短名(seedance-2-0[-fast|-mini] + resolution 参数 + ref 自动识别)
    // 优先;旧长名(MODEL_MAP)保留兼容。任务行存客户实际调用的名字。
    let map: SeedanceModelSpec;
    let adapterModel: string; // 发给适配器核心的长名
    const short = resolveEnterpriseModel(model, body);
    if (short && 'error' in short) return short.error;
    if (short) {
        map = short.spec;
        adapterModel = short.longName;
    } else if (MODEL_MAP[model]) {
        map = MODEL_MAP[model];
        adapterModel = model;
    } else {
        return errJson(400, 'model_not_found', `unknown seedance model: ${model}`);
    }

    // ark 面严格契约:非法 ratio 值 → 400(不再静默纠正成 16:9;v1 面仍宽松纠正)。
    if (format === 'ark') {
        const rr = body.ratio ?? body.aspect_ratio;
        if (rr != null && !ARK_ALLOWED_RATIOS.has(String(rr))) {
            return errJson(400, 'invalid_request', `ratio 仅支持 ${[...ARK_ALLOWED_RATIOS].join(' / ')}`);
        }
    }

    // 回调 URL(2026-10-19):校验后落库,由我们在终态投递(绝不转发上游);不合法 → 400 不建任务。
    const cb = validateCallbackUrl(body.callback_url);
    if (cb && !cb.ok) return errJson(400, 'invalid_request', cb.message);
    const hasVideo = extractVideoUrls(body).length > 0 || (draftRow?.has_video ?? false);
    // duration:2.5 系 4-30s,2.0 系 4-15s(火山官方 2026-08 提升 2.5 至 30s;探测 volc/cn/global
    // 2.0 上游 3s/16s 皆 400,4s 全变体真出片)。显式非法值 400(不静默改秒数 —— 计费
    // 按 token,静默换时长=换价)。body 没传时认 prompt 内联 `--duration N`(火山官方弱校验通道),
    // 都没有才取模型默认值(2.6 为 -1，其余为 5)。-1 = 智能时长(上游自选,落库 -1;余额门按上限估价)。
    // 解析口径与适配器核心共用 resolveRequestedDuration —— 估价 / 落库 / 实际转发必须同值。
    const maxDur = maxDurationForVariant(map.variant);
    // 样片出正片且客户没传时长 → 沿用样片行的秒数(估价 / 落库口径;适配器也不会注入默认 5s)。
    const resolvedDuration =
        draftRow && body.duration == null && body.seconds == null
            ? draftRow.duration
            : resolveRequestedDuration(
                  body,
                  maxDur,
                  isVolc ? VOLC_MODELS[model.toLowerCase()].defaultDuration : undefined,
              );
    if (resolvedDuration == null) {
        return errJson(400, 'invalid_request', `duration 仅支持 4-${maxDur} 之间的整数秒或 -1(智能时长)`);
    }
    const duration = resolvedDuration;
    if (is26) {
        const kind = body.omni_reference_task_type;
        const ratio = body.ratio ?? body.aspect_ratio;
        if (kind != null && !['auto', 'reference', 'edit', 'extend'].includes(String(kind))) {
            return errJson(400, 'invalid_request', 'omni_reference_task_type 仅支持 auto / reference / edit / extend');
        }
        if (kind === 'edit' || kind === 'extend') {
            const hasReference =
                Array.isArray(body.content) &&
                body.content.some(
                    (item) => item?.type === 'video_url' && item.role === 'reference_video' && item.video_url?.url,
                );
            if (!hasReference) return errJson(400, 'invalid_request', '编辑或延长需要 reference_video');
            if (ratio != null && ratio !== 'adaptive')
                return errJson(400, 'invalid_request', '编辑或延长仅支持 ratio=adaptive');
            if (kind === 'edit' && duration !== -1)
                return errJson(400, 'invalid_request', '视频编辑仅支持 duration=-1');
        }
    }
    // 余额门:-1 时长未定,按【上限】估价挡防欠扣(最终按 token 结算,不受影响)。
    const estDuration = duration === -1 ? maxDur : duration;

    // 余额门(视频后付费,提交时按估价挡,防大额透支)。企业客户余额 = Account.balance_cny 唯一真相。
    try {
        const account = await prisma.account.findUnique({
            where: { user_id: cust.userId },
            select: { balance_cny: true },
        });
        const balance = account ? Number(account.balance_cny) : 0;
        const est = await estimateEnterpriseCostCny(
            cust.userId,
            map.resolution,
            estDuration,
            hasVideo,
            map.variant,
            map.region ?? 'cn',
        );
        if (balance < est) {
            return errJson(
                402,
                'insufficient_balance',
                `余额不足(需约 ¥${est.toFixed(2)},当前 ¥${balance.toFixed(2)})`,
            );
        }
    } catch (e) {
        // 余额查询失败不硬阻断(避免 DB 抖动误杀),记日志继续 —— 同 cn-proxy 语义
        console.warn('[enterprise-proxy] balance gate skipped (lookup failed)', e);
    }

    ctx.region = map.region ?? 'cn';
    const upstreamT0 = Date.now();
    const res =
        map.region === 'volc'
            ? await submitVolcVideo(body, {
                  clientModel: adapterModel,
                  resolution: map.resolution,
                  duration,
                  upstreamKey: customerVolcUpstreamKey(cust.upstreamKey),
              })
            : await submitVideoWithKey({ ...body, model: adapterModel }, `Bearer ${cust.upstreamKey}`);
    const text = await res.text();
    ctx.upstreamMs = Date.now() - upstreamT0;
    ctx.upstreamStatus = res.status;
    ctx.upstreamBody = text;
    if (!res.ok) {
        // 带客户身份落日志(适配器层只有上游视角):upstream_error 投诉可直接定位到人
        console.warn('[enterprise-proxy] submit error', {
            user_id: cust.userId,
            model,
            status: res.status,
            body: text.slice(0, 2000),
        });
        return new NextResponse(text, { status: res.status, headers: { 'Content-Type': 'application/json' } });
    }
    let j: { id?: string; task_id?: string; model?: string } | null;
    try {
        j = JSON.parse(text) as { id?: string; task_id?: string; model?: string };
    } catch {
        j = null;
    }
    const taskId = j?.task_id || j?.id;
    if (!taskId) return errJson(502, 'upstream_error', 'no task_id from upstream');
    ctx.taskId = taskId;
    // 响应 model 回显客户调用的名字(短名路径下适配器回显的是内部长名)
    if (j && j.model && j.model !== model) j.model = model;

    try {
        // 提交参数落库(2026-08-06):火山方舟形查询响应要逐字段回显 ratio/seed/generate_audio
        // ratio 客户没传 → 落 NULL(=模型自选,成片出来后按实测回填),不再落 '16:9' 冒充提交参数:
        // 文生视频模型常自选 9:16,回显却是 16:9(2026-09-29 客户对照基线实测)。
        const ratioRaw = body.ratio ?? body.aspect_ratio;
        const ratioSubmitted = ratioRaw == null || ratioRaw === '' ? null : String(ratioRaw).slice(0, 16);
        await prisma.seedanceVideoTask.create({
            data: {
                id: taskId,
                tenant_id: cust.tenantId,
                user_id: cust.userId,
                newapi_user_id: null,
                tier: ENTERPRISE_TIER,
                model,
                resolution: map.resolution,
                has_video: hasVideo,
                duration,
                ratio: ratioSubmitted ?? draftRow?.ratio ?? null,
                seed:
                    typeof body.seed === 'number' && Number.isFinite(body.seed) ? BigInt(Math.trunc(body.seed)) : null,
                generate_audio:
                    typeof body.generate_audio === 'boolean' ? body.generate_audio : (draftRow?.generate_audio ?? true),
                // 回调投递(2026-10-19):按提交入口记形;pending = 待投
                callback_url: cb?.ok ? cb.url : null,
                callback_format: cb?.ok ? format : null,
                callback_status: cb?.ok ? 'pending' : null,
                // 2026-09-23 火山官方查询响应新增回显字段:xinhankr 上游不回显,只能落库再回显
                safety_identifier:
                    typeof body.safety_identifier === 'string' && body.safety_identifier
                        ? body.safety_identifier.slice(0, 64)
                        : null,
                output_format:
                    typeof body.output_format === 'string' && ['mp4', 'mov'].includes(body.output_format.toLowerCase())
                        ? body.output_format.toLowerCase()
                        : null,
                tools:
                    Array.isArray(body.tools) && body.tools.length ? (body.tools as Prisma.InputJsonValue) : undefined,
                execution_expires_after:
                    typeof body.execution_expires_after === 'number' && Number.isInteger(body.execution_expires_after)
                        ? body.execution_expires_after
                        : null,
                // 样片模式(2026-10-08):draft 布尔原样落库;正片落客户样片号供查询回显 draft_task_id
                draft: typeof body.draft === 'boolean' ? body.draft : null,
                draft_task_id: draftRef?.id ?? null,
            },
        });
    } catch (e) {
        // 记录失败 = 无法扣费 → 拒绝(fail closed,防生成了却收不到钱)
        console.error('[enterprise-proxy] task record failed, rejecting submit', e);
        return errJson(503, 'temporarily_unavailable', 'billing record failed, please retry');
    }
    // 火山形提交成功仅返 { id }(前缀 cgt-);v1 形返完整对象。
    // volc 提交响应同样带 upstream_id(客户脚本 create 与 query 两处都读)。
    // 其余渠道保持火山官方形「提交只返 {id}」不变。
    if (format === 'ark') {
        return NextResponse.json(map.region === 'volc' ? { id: taskId, upstream_id: taskId } : { id: taskId });
    }
    return j
        ? NextResponse.json(j)
        : new NextResponse(text, { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** 轮询:归属 + tier + 版本三门(IDOR)→ 直调适配器核心(按版本 base)→ 完成写 tokens + 幂等扣费 → 透传响应。 */
async function handlePoll(req: NextRequest, taskId: string, format: ClientFormat = 'v1'): Promise<NextResponse> {
    // 请求日志(2026-09-03):poll 只落有信息量的行(终态迁移 / 上游真报错 / 我们拒的),
    // 判定见 shouldLogPoll —— 例行轮询高峰 350 次/分钟,全量落库没意义。
    const ctx = newRequestLogCtx('poll', format, req);
    ctx.taskId = taskId;
    const res = await handlePollInner(req, taskId, format, ctx);
    ctx.logId = localErrors.get(res)?.request_id;
    if (shouldLogPoll(ctx, res.status)) writeRequestLog(ctx, res);
    return res;
}

async function handlePollInner(
    req: NextRequest,
    taskId: string,
    format: ClientFormat,
    ctx: RequestLogCtx,
): Promise<NextResponse> {
    const cust = await resolveOr401(req);
    if (cust instanceof NextResponse) return cust;
    ctx.userId = cust.userId;
    ctx.keyId = cust.keyId;

    const task = await prisma.seedanceVideoTask.findUnique({ where: { id: taskId } });
    if (!task || task.tier !== ENTERPRISE_TIER || task.user_id !== cust.userId) {
        return errJson(404, 'not_found', 'task not found');
    }
    const taskRegion: SeedanceRegion = regionForModel(task.model);
    ctx.model = task.model;
    ctx.region = taskRegion;
    ctx.statusBefore = task.status;
    // 版本门只对 sk-ent(绑 region)生效:本人任务但 key 版本不符 → 提示换对应版本 key。
    // volc 用平台 env、AK/SK 账号级(能查自己所有渠道任务)→ 不做版本门(归属已由 user_id 把关)。
    if (taskRegion !== 'volc' && !cust.accountLevel && cust.region !== taskRegion) {
        return errJson(
            403,
            'region_mismatch',
            `this task belongs to the ${taskRegion} region; use your ${taskRegion} API key to poll it`,
        );
    }

    /** 失败终态的对客响应(v1 形 / 火山形)。库里 fail_reason 是权威。 */
    const failedResponse = (failReason: string): NextResponse => {
        const body = failedBody(failReason);
        // 回调投递(2026-10-19):失败终态也投;CAS 保证只投一次(已投/已 failed 的不会再进)。
        if (shouldFireCallback(task)) fireTaskCallback(taskId, body);
        return NextResponse.json(body);
    };
    const failedBody = (failReason: string): Record<string, unknown> => {
        if (format === 'ark') {
            const extended = taskRegion === 'global' || taskRegion === 'promax';
            return buildArkTaskResponse({
                taskId,
                internalModel: task.model,
                status: 'failed',
                failReason,
                createdAt: task.created_at,
                resolution: task.resolution,
                duration: task.duration,
                ratio: task.ratio,
                seed: task.seed,
                generateAudio: task.generate_audio,
                extended,
                // 失败态也要出齐火山官方字段集(客户契约校验不分成功失败)。
                volcMeta: taskRegion === 'volc' ? {} : null,
                submitted: submittedArkParams(task),
            });
        }
        return {
            id: taskId,
            task_id: taskId,
            object: 'video',
            status: 'failed',
            progress: 100,
            fail_reason: failReason,
        };
    };

    /**
     * 上游轮询【瞬时】失败时的降级响应:返回库里最后已知状态(queued / in_progress)。
     *
     * 轮询失败 ≠ 任务失败 —— 上游 429/5xx 时任务多半还在跑,但客户脚本拿到 4xx/5xx
     * 往往直接当异常中断整条流水线(2026-08-18 客户就是这么报障的)。降级后客户照常轮询,
     * 任务真出片时自然拿到结果。响应带 `X-Silkroadai-Poll-Degraded: 1` 供我们排查区分。
     */
    const lastKnownResponse = (): NextResponse => {
        const headers = { 'X-Silkroadai-Poll-Degraded': '1' };
        const our = task.status === 'in_progress' ? 'in_progress' : 'queued';
        if (format === 'ark') {
            const extended = taskRegion === 'global' || taskRegion === 'promax';
            return NextResponse.json(
                buildArkTaskResponse({
                    taskId,
                    internalModel: task.model,
                    status: arkStatus(our),
                    createdAt: task.created_at,
                    resolution: task.resolution,
                    duration: task.duration,
                    ratio: task.ratio,
                    seed: task.seed,
                    generateAudio: task.generate_audio,
                    extended,
                    // 降级路径同样要出齐字段(值走火山官方默认,上游此刻无数据)。
                    volcMeta: taskRegion === 'volc' ? {} : null,
                    submitted: submittedArkParams(task),
                }),
                { headers },
            );
        }
        return NextResponse.json(
            { id: taskId, task_id: taskId, object: 'video', status: our, progress: our === 'queued' ? 0 : 50 },
            { headers },
        );
    };

    // 已终态失败短路:库里已 failed 就不再打上游(上游会清除失败任务,再查返「任务不存在」,
    // 真实原因反而丢失)。
    if (task.status === 'failed') {
        ctx.statusAfter = 'failed'; // 与 statusBefore 相同 → 不落行(终态迁移那次已记过)
        return failedResponse(task.fail_reason || 'generation failed');
    }

    // 轮询要打客户上游:sk-ent 用鉴权时装载的 cust.upstreamKey;AK/SK 账号级(/api 轮询
    // 未按 region 装载,cust.upstreamKey='')→ 按【任务的 region】补加载客户上游 key。
    // ⚠️ volc 也必须补加载(2026-09-23 修):提交路径按模型渠道装载了客户的 volc 行 —— 若客户行是
    // 真实 sk-inf- key(自带 service-inference 账号),任务建在客户账号下;轮询若不补加载就回落
    // 平台 env key → 上游「Task not found」404 永远查不到(北京独立系统首日客户实测)。
    // 客户行是占位符时 customerVolcUpstreamKey 仍回落平台 key,行为不变。
    let upstreamKey = cust.upstreamKey;
    if (cust.accountLevel) {
        const k = await getUpstreamKeyForUser(cust.userId, taskRegion);
        if (taskRegion !== 'volc') {
            if (!k) return errJson(503, 'account_not_configured', 'no upstream key configured for this region');
            upstreamKey = k;
        } else {
            upstreamKey = k ?? '';
        }
    }

    // 短 TTL 缓存 + 同任务并发合流:客户的轮询频率不再 1:1 传导到上游(见 poll-cache 头部)。
    // 缓存的是原始 (status, text),下游逻辑照常全跑 —— 落 tokens / 幂等扣费 / 客户 OSS 转存
    // 一个不少,对客语义完全不变。
    const pollT0 = Date.now();
    const { result: upstream, cached } = await pollWithCache(taskId, async () => {
        const r =
            taskRegion === 'volc'
                ? await pollVolcVideo(taskId, customerVolcUpstreamKey(upstreamKey))
                : await pollVideoWithKey(taskId, `Bearer ${upstreamKey}`, taskRegion);
        return { status: r.status, text: await r.text() };
    });
    const res = { ok: upstream.status < 400, status: upstream.status };
    const text = upstream.text;
    ctx.upstreamMs = Date.now() - pollT0;
    ctx.upstreamStatus = upstream.status;
    ctx.upstreamBody = text;
    ctx.cacheHit = cached;
    if (!res.ok) {
        // 上游用 HTTP 4xx 表达【任务已废】(如 seedance 2.5 的 TaskTypeConstraint、内容审核、
        // 参数不合法):这类再轮询多少次都是同一个错。以前我们一律当「轮询瞬时失败」透传,
        // 任务永远停在 queued,客户脚本无限重试 —— 2026-08-18 实测一条这样的任务被轮询了
        // 8925 次 / 22 小时,还顺带把上游打到 429。现在:终态化落库 + 返回 status=failed,
        // 客户拿到终态自然停止。5xx / 429 / 上游账户异常仍按瞬时透传,绝不误杀在跑的任务。
        const category = (() => {
            try {
                return (JSON.parse(text) as { error?: { category?: string } })?.error?.category ?? '';
            } catch {
                return '';
            }
        })();
        const failMsg = (() => {
            try {
                return (JSON.parse(text) as { error?: { message?: string } })?.error?.message ?? '';
            } catch {
                return '';
            }
        })();
        const terminal = isTerminalTaskFailure(category as UpstreamErrorCategory, res.status);
        console.warn('[enterprise-proxy] poll error', {
            user_id: cust.userId,
            task_id: taskId,
            status: res.status,
            category,
            terminal,
            cached,
            body: text.slice(0, 2000),
        });
        if (terminal) {
            ctx.statusAfter = 'failed';
            const reason = failMsg || '上游判定任务失败';
            await prisma.seedanceVideoTask
                .updateMany({ where: { id: taskId }, data: { status: 'failed', fail_reason: reason.slice(0, 500) } })
                .catch((e) => console.warn('[enterprise-proxy] terminalize failed', { taskId, err: String(e) }));
            invalidatePollCache(taskId);
            return failedResponse(reason);
        }
        // 【瞬时】失败(上游限流 429 / 5xx / 不可达)→ 降级返库内最后已知状态,不把错误抛给客户。
        // 只认这两类明确的瞬时信号:4xx 的 unknown / task_gone 仍照常透传 —— 对那些降级会造出
        // 新的无限轮询(客户永远拿到 in_progress、却永远等不到完成)。
        if (res.status === 429 || res.status >= 500) {
            return lastKnownResponse();
        }
        return new NextResponse(text, { status: res.status, headers: { 'Content-Type': 'application/json' } });
    }
    let j: Record<string, unknown> | null;
    try {
        j = JSON.parse(text) as Record<string, unknown>;
    } catch {
        j = null;
    }
    ctx.statusAfter = typeof j?.status === 'string' ? j.status : task.status;
    if (typeof j?.vendor_task_id === 'string') ctx.vendorTaskId = j.vendor_task_id;

    if (j && j.status === 'completed') {
        const usage = j.usage as { completion_tokens?: number; total_tokens?: number } | undefined;
        const tokens = usage?.completion_tokens ?? usage?.total_tokens;
        if (tokens && tokens > 0 && task.tokens == null) {
            await prisma.seedanceVideoTask
                .update({ where: { id: taskId }, data: { tokens: BigInt(tokens), status: 'completed' } })
                .catch((e) => console.warn('[enterprise-proxy] write tokens failed', e));
        }
        try {
            const r = await chargeEnterpriseVideoTask(taskId);
            if (r.outcome === 'deduct_failed')
                console.error('[enterprise-proxy] charge deduct_failed', { taskId, cost: r.costCny });
        } catch (e) {
            console.error('[enterprise-proxy] charge threw', e);
        }
    } else if (j && j.status === 'failed' && task.status !== 'failed') {
        // 失败不计费(火山对失败不收费);fail_reason 落库(2026-07-24 企业权责透明)
        await prisma.seedanceVideoTask
            .update({
                where: { id: taskId },
                data: {
                    status: 'failed',
                    fail_reason: typeof j.fail_reason === 'string' ? j.fail_reason.slice(0, 500) : null,
                },
            })
            .catch(() => {});
    }

    // 成片落客户自定义 OSS(客户在 /enterprise/storage 配了自己的桶时):把上游成片(火山签名直链,
    // ~24h 过期)转存客户 bucket,返回客户域名下的永久 URL。region/format 无关,ark + v1 两个面共用;
    // 未配置 / 任何失败 → null,回退上游直链(不断流)。幂等 by taskId(helper 内 HEAD 客户桶)。
    const rawVideoUrl = typeof j?.video_url === 'string' ? j.video_url : ((j?.url as string | undefined) ?? null);
    let customerOssVideoUrl: string | null = null;
    if (rawVideoUrl && j?.status === 'completed') {
        customerOssVideoUrl = await maybeStoreVideoToCustomerOss({
            userId: cust.userId,
            taskId,
            upstreamUrl: rawVideoUrl,
        });
    }

    // 成片真值(时长 / 宽高比):上游给了【已推导】的值就用它;上游不回显的渠道(国内版 xinhankr
    // 线只回 status / url / usage)从成片头部实测。只在库里是「未定」(duration=-1 / ratio 空)时才测,
    // 测到即回填任务行 —— 之后的查询与列表都回显真值,也不再重复探测。
    let actualDuration = upstreamNum(j?.duration);
    let actualRatio = upstreamStr(j?.ratio);
    if (j?.status === 'completed') {
        const needDuration = task.duration === -1;
        const needRatio = !task.ratio;
        if (rawVideoUrl && ((needDuration && actualDuration == null) || (needRatio && actualRatio == null))) {
            const probed = await probeVideoMeta(rawVideoUrl);
            if (probed?.durationSec != null && actualDuration == null)
                actualDuration = roundDurationSec(probed.durationSec);
            if (probed?.width && probed?.height && actualRatio == null)
                actualRatio = ratioFromDimensions(probed.width, probed.height);
            if (!probed) console.warn('[enterprise-proxy] video probe failed', { taskId });
        }
        const backfill: { duration?: number; ratio?: string } = {};
        if (needDuration && actualDuration != null && actualDuration > 0) backfill.duration = actualDuration;
        if (needRatio && actualRatio) backfill.ratio = actualRatio.slice(0, 16);
        if (Object.keys(backfill).length) {
            await prisma.seedanceVideoTask
                .update({ where: { id: taskId }, data: backfill })
                .catch((e) =>
                    console.warn('[enterprise-proxy] backfill actual meta failed', { taskId, err: String(e) }),
                );
        }
        // 探测失败的兜底(仅回显、不落库,下次查询重测):无输入视频时 token 只含输出时长,
        // 按每秒 token 锚点反推整数秒。含输入视频的任务 token 混了输入时长,反推不出 → 保持 -1。
        // 2.5 flash 的 token 不服从每秒锚点(上游回报偏高且不恒定),反推会把秒数算大 → 不反推,保持 -1。
        if (needDuration && actualDuration == null && !task.has_video && variantForModel(task.model) !== '2.5-flash') {
            const usage = j.usage as { completion_tokens?: number; total_tokens?: number } | undefined;
            const tokens = usage?.completion_tokens ?? usage?.total_tokens ?? Number(task.tokens ?? 0);
            const perSec = estimateTokens(task.resolution as Resolution, 1);
            if (tokens > 0 && perSec > 0) actualDuration = Math.max(1, Math.round(tokens / perSec));
        }
    }

    // 2026-08-19 起不再有 X-Silkroadai-Vendor-Task-Id 头 —— volc 客户拿到的 `id` 本身
    // 就是火山官方任务号了(提交时压着等来的),再单出一个「渠道侧原始 id」既冗余、
    // 也提示了中间层的存在。火山官方既没有这个头也没有这个字段。
    const vendorHeaders: Record<string, string> = {};

    // 火山形查询响应:status 翻译 + video_url/last_frame_url 挪进 content + 元数据回填。
    if (format === 'ark') {
        const ourStatus = typeof j?.status === 'string' ? j.status : task.status;
        const usage = (j?.usage ?? null) as { completion_tokens?: number; total_tokens?: number } | null;
        const failReason =
            typeof j?.fail_reason === 'string'
                ? j.fail_reason
                : typeof task.fail_reason === 'string'
                  ? task.fail_reason
                  : null;
        // 按渠道分形:global/promax = BytePlus ModelArk 形(带扩展字段,#326);
        // cn/volc = 火山方舟官方形(只出官方声明字段,客户严格白名单校验用)。
        const taskRegion = regionForModel(task.model);
        const extended = taskRegion === 'global' || taskRegion === 'promax';
        // 优先客户自定义 OSS(落客户自己的桶);未配才回退火山形品牌化,再回退上游直链。
        let videoUrl = customerOssVideoUrl ?? rawVideoUrl;
        // 火山形视频 URL 品牌化(仅国内渠道 + 白名单客户;env 双开关都设才生效,否则内部直接返 null)。
        // 转存成片到我们 R2 + 返回火山形域名 URL;任何失败回退原上游直链(不断流)。
        if (!customerOssVideoUrl && videoUrl && taskRegion === 'cn' && arkStatus(String(ourStatus)) === 'succeeded') {
            const branded = await maybeBrandVideoUrl({ userId: cust.userId, taskId, upstreamUrl: videoUrl });
            if (branded) videoUrl = branded;
        }
        const arkBody = buildArkTaskResponse({
            taskId,
            internalModel: task.model,
            status: arkStatus(String(ourStatus)),
            videoUrl,
            lastFrameUrl: typeof j?.last_frame_url === 'string' ? j.last_frame_url : null,
            usage,
            failReason,
            createdAt: task.created_at,
            // 上游给了【已推导】的值就用它,库里的提交参数只作兜底。
            // 客户传 duration=-1(智能时长)时,库里存的就是 -1,一直回显 -1 是错的 ——
            // 上游完成时会给模型真正选的秒数(2026-08-26 客户报障)。ratio 同理。
            // 上游不回显的渠道走成片实测值(见上 actualDuration / actualRatio)。
            resolution: upstreamStr(j?.resolution) ?? task.resolution,
            duration: actualDuration ?? task.duration,
            ratio: actualRatio ?? task.ratio,
            seed: task.seed,
            generateAudio: task.generate_audio,
            extended,
            // volc = 原生火山:火山官方字段集要齐(客户按基准做契约校验)。
            // 其余渠道传 null,行为逐字不变。
            volcMeta: taskRegion === 'volc' ? upstreamArkMeta(j) : null,
            // cn 官方形也补齐 2026-09 新字段:国内版 2.5 480p(service-inference.ai)有上游真值,
            // xinhankr 线全 null → 走落库提交参数 / 官方默认值。
            upstreamMeta: taskRegion !== 'volc' ? upstreamArkMeta(j) : null,
            submitted: submittedArkParams(task),
        });
        // 回调投递(2026-10-19):终态(计费已在上面完成)才投,body = 本次查询响应体。
        if ((ourStatus === 'completed' || ourStatus === 'failed') && shouldFireCallback(task))
            fireTaskCallback(taskId, arkBody);
        return NextResponse.json(arkBody, { headers: vendorHeaders });
    }

    // v1(OpenAI-video)形:成片落客户 OSS 时,把 video_url/url 换成客户域名 URL 再回序列化;
    // 否则原样透传上游归一 JSON。
    if (customerOssVideoUrl && j) {
        j.video_url = customerOssVideoUrl;
        j.url = customerOssVideoUrl;
    }
    // 回调投递(2026-10-19):终态才投,body = 客户此刻查询拿到的 v1 形(含客户 OSS 替换后的 URL)。
    if (j && (j.status === 'completed' || j.status === 'failed') && shouldFireCallback(task))
        fireTaskCallback(taskId, { ...j, id: taskId, task_id: taskId });
    if (customerOssVideoUrl && j) {
        return NextResponse.json(j, { status: 200, headers: vendorHeaders });
    }
    return new NextResponse(text, {
        status: 200,
        headers: { 'Content-Type': 'application/json', ...vendorHeaders },
    });
}
