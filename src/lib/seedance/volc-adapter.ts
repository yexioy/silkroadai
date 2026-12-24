/**
 * 「火山」渠道视频适配器 —— 对 proxy 的门面(submit / poll / cancel + 档位表),上游按 provider 分发:
 *   2026-11-04 起缺省 **筷子**(kuaizi-adapter.ts,operator 决定换回);env `ENTERPRISE_VOLC_PROVIDER=svcinf`
 *   切回 service-inference.ai `/v2`(svcinf-client.ts)。轮询按映射表上游号前缀分流,两家历史任务都能查。
 *   下面这段头注是 service-inference.ai 线(2026-09-22 ~ 11-04)的实测记录,仍然有效,保留。
 *
 * 上游 = service-inference.ai `/v2` doubao-sd-max 线(2026-09-22 换上游)。
 *
 * 历史:volc 渠道先后走过 new-api 形 provider(727 系)→ 筷子开放平台(2026-08-17,kuaizi-adapter.ts,
 * 已删)。与筷子合作终止后换到 service-inference.ai:
 *   提交 POST {BASE}/v2/video/generate        → { task: { id: "mvt-…", status } }
 *   轮询 GET  {BASE}/v2/video/tasks/{id}      → { task: { …, metadata: <火山方舟原生任务体> } }
 *   鉴权 Authorization: Bearer <sk-inf-v1-…>
 *
 * 实测(2026-09-22,四档各一条真金任务)要点,全部在本文件内吸收,proxy / 计费 / 对客契约不变:
 *  - 【四档全落真火山方舟】`task.metadata` 就是方舟原生任务体(`id: cgt-…`、`content.video_url` 为
 *    ark-acg-cn-beijing.tos-cn-beijing.volces.com 直链、duration/ratio/resolution/seed/framespersecond/
 *    generate_audio/execution_expires_after/created_at/updated_at/usage …),token 数与筷子时代逐字一致。
 *    筷子时代 fast/mini 漂到非方舟渠道的问题在这家不存在 → 两档恢复在售(下架名单改由 env 控制)。
 *  - 【task id】上游受理号 `mvt-…`(唯一可轮询句柄)。对客沿用「提交即自造火山方舟形号
 *    `cgt-YYYYMMDDHHMMSS-xxxxx`」(makeArkTaskId)+ volc_id_map 映射(对客号 → mvt-)供轮询换回。
 *    方舟真号(metadata.id)仅落日志供内部对账,不对客(#271 同口径:客户的 id 本身就是火山型号)。
 *  - 【状态】preparing(素材上传中,尚无 metadata)/ pending / processing / completed / failed。
 *    失败原因在 `task.error`(**字符串**,含 TOS 内部噪音如 `RequestID=… EC=`,对客前剥掉)。
 *  - 【resolution 必填】文档写缺省 720p,实测缺失 → 400 `Missing required field: resolution`;
 *    我们本就总传,记录在此以防将来改成"不传交上游定"。
 *  - 【未知字段原样转给方舟】文档写"忽略",实测 camera_fixed / service_tier 在 fast t2v 被方舟 400 拒
 *    → 反向白名单「其余一律透传、能不能用由火山判」语义与筷子时代完全一致。
 *  - 【错误信封】`{error:{message,type:'proxy_error'},request_id}`,方舟原始报错以**转义 JSON 且常被截断**
 *    的形式嵌在 message 里(外壳码 `fail_to_fetch_task` 无信息量)—— 见 unwrapUpstreamError。
 *  - 【无取消端点】cancel 返 null(proxy 侧 best-effort,不阻断删除)。
 *  - 【素材】上游只有「传 URL 拿句柄 / 按 id 查」两条,无 list / delete / 组 → 素材库不再接上游,
 *    volc 客户与其它渠道一样走平台素材库(R2 + 行级归属);生成时 `asset://` 由 proxy 解析成 R2 直链
 *    发上游,上游自动经 `preparing` 上传(实测 ~4s)。
 *
 * 平台级共享上游 key(env,非按客户);客户在 enterprise_upstream_keys(region='volc')配了自己的
 * `sk-inf-` key 时优先用它(customerVolcUpstreamKey),否则回落平台 env key。
 * 计费仍走 usage.completion_tokens × 官方挂牌费率 × 客户 discount。
 *
 * env(lazy 读,便于改 key 不重启 + 可测):
 *   ENTERPRISE_VOLC_UPSTREAM_BASE_URL   缺省 https://model.service-inference.ai
 *   ENTERPRISE_VOLC_UPSTREAM_KEY        平台 key(sk-inf-v1-…),Bearer 携带
 *   ENTERPRISE_VOLC_MODEL_{PRO,FAST,MINI,25}  上游模型名覆盖(缺省 = 方舟 id + `-max`;
 *                                        文档说部分套餐看到的名字不带 -max,以 GET /v1/models 为准)
 *   ENTERPRISE_VOLC_WITHDRAWN_MODELS    逗号分隔的对客模型名,临时下架用(缺省空 = 四档全在售)
 */
import 'server-only';
import { NextResponse } from 'next/server';
import { VOLC_26, VOLC_26_BASE, VOLC_MODELS } from './volc-models';
import { type SeedanceVariant } from './cn-adapter';
import { rememberVolcId, toUpstreamTask } from '@/lib/enterprise/volc-id-map';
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
import {
    cancelQueuedKuaiziTask,
    getKuaiziConfig,
    isKuaiziKey,
    KUAIZI_KEY_PREFIX,
    KUAIZI_TASK_ID_PREFIX,
    pollKuaiziTask,
    submitKuaiziTask,
    type KuaiziConfig,
} from './kuaizi-adapter';
import {
    fromMilluMappedId,
    getMilluConfig,
    isMilluKey,
    isMilluMappedId,
    milluModelName,
    toMilluMappedId,
} from './millu-adapter';
import {
    DraftTaskError,
    extractDraftTaskRef,
    resolveDraftTaskArkId,
    resolveDraftTaskArkIdKuaizi,
    resolveDraftTaskArkIdMillu,
    rewriteDraftTaskId,
} from './draft-task';

// 提交/轮询信封、错误拆包、失败原因脱敏 → svcinf-client.ts(cn 2.5 480p 单档也用同一上游,2026-09-22 抽出)。
export { unwrapUpstreamError } from './svcinf-client';

const ERR_TYPE = 'seedance_volc_adapter_error';
const LOG = 'volc-adapter';

/** category:机器可读分类,供调用方判定终态 / 瞬时(见 upstream-error.isTerminalTaskFailure)。 */
function err(status: number, code: string, message: string, category?: string) {
    return NextResponse.json(
        { error: { code, message, type: ERR_TYPE, ...(category ? { category } : {}) } },
        { status },
    );
}

/**
 * 火山渠道【提交】走哪家上游(2026-11-04 起 env 可选):
 *  - `kuaizi`(缺省):筷子 AI 开放平台(kuaizi-adapter.ts)—— operator 2026-11-04 决定换回。
 *  - `svcinf`:service-inference.ai /v2(svcinf-client.ts)—— 2026-09-22 ~ 11-04 用的那家,代码保留。
 *  - `millu`:agent.millu.tv(millu-adapter.ts,2026-11-25 接入)—— 方舟官方契约直通,受理号即方舟真号。
 * 【轮询】不看这个开关,按 volc_id_map 里上游号前缀分流(kz-cgt- → 筷子;mvt- → svcinf;millu: → millu),
 * 所以各家的历史任务都能查、切换时在途任务不会孤儿化(2026-09-27 切 svcinf v1→v2 时吃过这个亏)。
 */
export type VolcProvider = 'kuaizi' | 'svcinf' | 'millu';
export function volcProvider(): VolcProvider {
    const v = process.env.ENTERPRISE_VOLC_PROVIDER?.trim().toLowerCase();
    return v === 'svcinf' || v === 'millu' ? v : 'kuaizi';
}

/** service-inference.ai 线配置(/v2:直传 URL 素材经 preparing 自动上传 + 支持预传句柄)。 */
export function getVolcUpstreamConfig(overrideKey?: string): SvcinfConfig | null {
    const key = overrideKey || process.env.ENTERPRISE_VOLC_UPSTREAM_KEY;
    if (!key) return null;
    return {
        base: (process.env.ENTERPRISE_VOLC_UPSTREAM_BASE_URL || SVCINF_DEFAULT_BASE).replace(/\/$/, ''),
        key,
        api: 'v2',
    };
}

/** 客户 upstream key 行里存的是真实上游 key 还是占位符?(占位 = 走平台 env key)
 *  两家的 key 形态都认(kz- 筷子 / sk-inf- svcinf);真正用哪把由对应 provider 自己按前缀挑(见 keyFor)。 */
export function customerVolcUpstreamKey(upstreamKey: string | undefined | null): string | undefined {
    if (!upstreamKey) return undefined;
    return upstreamKey.startsWith(KUAIZI_KEY_PREFIX) ||
        upstreamKey.startsWith(SVCINF_KEY_PREFIX) ||
        isMilluKey(upstreamKey)
        ? upstreamKey
        : undefined;
}

/** 客户自带 key 只在形态与该 provider 匹配时才用,否则回落平台 env key。 */
function keyFor(provider: VolcProvider, customerKey?: string): string | undefined {
    if (!customerKey) return undefined;
    if (provider === 'kuaizi') return isKuaiziKey(customerKey) ? customerKey : undefined;
    if (provider === 'millu') return isMilluKey(customerKey) ? customerKey : undefined;
    return customerKey.startsWith(SVCINF_KEY_PREFIX) ? customerKey : undefined;
}

/** 对客 cgt-X → 筷子 kz-cgt-X:映射表查不到的远古任务(2026-08 筷子第一期)兜底还原。 */
function undisguiseKuaiziId(clientId: string): string {
    return clientId.startsWith('cgt-') && !clientId.startsWith(KUAIZI_TASK_ID_PREFIX)
        ? KUAIZI_TASK_ID_PREFIX + clientId.slice('cgt-'.length)
        : clientId;
}

/** 火山官方输出宽高比枚举(上游同集);非法值回落 16:9(v1 面宽松语义,ark 面 proxy 已前置 400)。 */
const ALLOWED_RATIOS = new Set(['16:9', '9:16', '4:3', '3:4', '1:1', '21:9', 'adaptive']);

export { VOLC_MODELS } from './volc-models';

// 新账号与旧账号的任务不互通。映射只记线路标记，绝不存 key；旧任务继续使用原来的配置。
const KUAIZI_26_PREFIX = 'kz26:';
function kuaizi26Config(): KuaiziConfig | null {
    const key = process.env.ENTERPRISE_KUAIZI_26_KEY?.trim();
    return isKuaiziKey(key) ? getKuaiziConfig(key) : null;
}

// 统一视频接口收短模型名，轮询指定方舟返回格式。只读平台专用配置，不复用客户或其他渠道的 key。
const UNIFIED_26_PREFIX = 'unified26:';
function unified26Config(): KuaiziConfig | null {
    const key = process.env.ENTERPRISE_VOLC_26_KEY?.trim();
    const base = process.env.ENTERPRISE_VOLC_26_BASE_URL?.trim().replace(/\/$/, '');
    if (!key?.startsWith('sk-') || !base || !/^https:\/\/[a-z0-9.-]+$/i.test(base)) return null;
    return { base, key, name: 'unified26', tasksPath: '/v1/video/generations', volcResponse: true };
}

// 切换只作用于新提交。滚动发布先启用两套轮询，再更改此开关。
const ROUTES_26 = {
    kuaizi: { prefix: KUAIZI_26_PREFIX, config: kuaizi26Config, model: VOLC_MODELS[VOLC_26].upstream },
    unified: { prefix: UNIFIED_26_PREFIX, config: unified26Config, model: VOLC_26_BASE },
};
function submitRoute26() {
    const provider = process.env.ENTERPRISE_VOLC_26_PROVIDER?.trim() || 'kuaizi';
    return provider === 'kuaizi' || provider === 'unified' ? ROUTES_26[provider] : null;
}

const MODEL_ENV: Partial<Record<SeedanceVariant, string>> = {
    pro: 'ENTERPRISE_VOLC_MODEL_PRO',
    fast: 'ENTERPRISE_VOLC_MODEL_FAST',
    mini: 'ENTERPRISE_VOLC_MODEL_MINI',
    '2.5': 'ENTERPRISE_VOLC_MODEL_25',
};

/** 发给 service-inference.ai 的模型名:env 覆盖,否则方舟 id + `-max`(本平台套餐实测形态)。 */
export function upstreamModelName(clientModel: string): string | null {
    const spec = VOLC_MODELS[clientModel];
    if (!spec || clientModel === VOLC_26) return null;
    const envKey = MODEL_ENV[spec.variant];
    const override = envKey ? process.env[envKey]?.trim() : '';
    return override || `${spec.upstream}-max`;
}

/**
 * 临时下架名单(env `ENTERPRISE_VOLC_WITHDRAWN_MODELS`,逗号分隔对客模型名,缺省空)。
 *
 * 筷子时代 fast / mini 因实测不落方舟被硬编码下架;新上游四档实测全落方舟(metadata.id 皆 cgt-),
 * 两档恢复在售。保留这道闸只为运维:上游某档出问题时改 env 即可下架、不必发版。
 */
export function isVolcModelWithdrawn(model: string): boolean {
    const raw = process.env.ENTERPRISE_VOLC_WITHDRAWN_MODELS || '';
    if (!raw.trim()) return false;
    const set = new Set(
        raw
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
    );
    return set.has(String(model || '').toLowerCase());
}

/** 下架档位的对客文案(proxy 与 adapter 两处共用,口径一致)。 */
export const WITHDRAWN_VOLC_HINT = '该档位暂停服务 —— 请改用 doubao-seedance-2.0 或 doubao-seedance-2.5';

/** 各档位支持的分辨率(上游模型表,2026-09-22 实测:fast/mini 传 1080p → 400):
 *  pro 480p/720p/1080p/4k;fast、mini 仅 480p/720p;2.5 480p/720p/1080p(无 4k)。 */
export const VOLC_RESOLUTIONS: Record<SeedanceVariant, ReadonlyArray<'480p' | '720p' | '1080p' | '4k'>> = {
    pro: ['480p', '720p', '1080p', '4k'],
    fast: ['480p', '720p'],
    mini: ['480p', '720p'],
    '2.5': ['480p', '720p', '1080p'],
    // 2.5 flash / proMax 系不在 volc 渠道(走 cn-adapter);列全只为类型完整。
    '2.5-flash': [],
    promax: [],
    'promax-fast': [],
    'promax-mini': [],
    'promax-2.5': [],
};

/** 单次输入素材上限(上游素材限制表):2.5 放宽到 30/10/10,2.0 系 9/3/3。 */
export function volcRefLimits(variant: SeedanceVariant): { images: number; videos: number; audios: number } {
    return variant === '2.5' ? { images: 30, videos: 10, audios: 10 } : { images: 9, videos: 3, audios: 3 };
}

/**
 * 我们自己消费 / 翻译掉的键 —— 不能再原样透传给上游(会撞上游校验或语义重复)。
 * 不在这张表里的一律透传(见 submitVolcVideo 尾部的「原生透传」)。
 */
const CONSUMED_BODY_KEYS = new Set([
    // 我们显式构造的
    'model',
    'content',
    'prompt',
    'resolution',
    'duration',
    'seconds',
    'ratio',
    'aspect_ratio',
    'generate_audio',
    'moderation_options',
    // 参考输入的各种别名 —— proxy 已把它们并进 content,再透传上游会重复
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
]);

/**
 * 认识但**故意不透传**的键。
 * `callback_url`:上游会直接回调客户,回调体是上游自己的任务对象(mvt- 号 + metadata),
 * 既拆穿了原生形态也泄露了中间层(#271)。要支持得我们自己中转,另起一件事做。
 */
const NEVER_FORWARD_KEYS = new Set(['callback_url']);

/** 从客户 body 抽 content 数组(火山方舟形);无则用 prompt 兜底成单条 text。 */
function buildContent(body: Record<string, unknown>): unknown[] | null {
    if (Array.isArray(body.content) && body.content.length > 0) return body.content;
    if (typeof body.prompt === 'string' && body.prompt.trim()) {
        return [{ type: 'text', text: body.prompt }];
    }
    return null;
}

export interface VolcSubmitOptions {
    /** 客户自己的上游 key(sk-inf-…);缺省用平台 env key。 */
    upstreamKey?: string;
    /** 对客模型名(VOLC_MODELS 的 key);caller(proxy 短名解析)已校验。 */
    clientModel: string;
    resolution: '480p' | '720p' | '1080p' | '4k';
    /** 秒数,或 -1 = 智能时长。 */
    duration: number;
}

/**
 * 提交:火山方舟原生 body 透传上游(model 换成 service-inference.ai 的模型名)。
 * 返回归一形 {id, task_id, model, status} 供 proxy.handleSubmit 记账 —— id 已是 cgt- 形。
 */
export async function submitVolcVideo(body: Record<string, unknown>, opts: VolcSubmitOptions): Promise<NextResponse> {
    const is26 = opts.clientModel === VOLC_26;
    const route26 = is26 ? submitRoute26() : null;
    const provider = is26 ? 'volc26' : volcProvider();
    const svcCfg: SvcinfConfig | null =
        provider === 'svcinf' ? getVolcUpstreamConfig(keyFor('svcinf', opts.upstreamKey)) : null;
    const kzCfg: KuaiziConfig | null = is26
        ? (route26?.config() ?? null)
        : provider === 'kuaizi'
          ? getKuaiziConfig(keyFor('kuaizi', opts.upstreamKey))
          : null;
    const mlCfg: KuaiziConfig | null = provider === 'millu' ? getMilluConfig(keyFor('millu', opts.upstreamKey)) : null;
    if (!svcCfg && !kzCfg && !mlCfg) return err(503, 'temporarily_unavailable', '火山渠道未配置,请联系服务方');

    const spec = VOLC_MODELS[opts.clientModel];
    // 筷子收火山方舟官方 Model ID;service-inference.ai 收套餐形态(-max);millu 收它自己的别名。
    const upstreamModel =
        provider === 'kuaizi' || provider === 'volc26'
            ? (route26?.model ?? spec?.upstream)
            : provider === 'millu'
              ? spec && milluModelName(spec.variant)
              : upstreamModelName(opts.clientModel);
    if (!spec || !upstreamModel) return err(400, 'model_not_found', `unknown model: ${opts.clientModel}`);
    // 兜底(主闸在 proxy 的 resolveEnterpriseModel):下架档位不打上游,避免白花钱。
    if (isVolcModelWithdrawn(opts.clientModel)) return err(400, 'model_unavailable', WITHDRAWN_VOLC_HINT);

    let content = buildContent(body);
    if (!content) return err(400, 'invalid_request', 'prompt (text) or content is required');
    // 样片出正片(draft_task,2026-10-08):客户样片号 → 方舟真号(上游不翻译 mvt- 号)。
    let draftRef: { id: string } | null = null;
    try {
        draftRef = extractDraftTaskRef(body);
    } catch (e) {
        if (e instanceof DraftTaskError) return err(400, 'invalid_request', e.message);
        throw e;
    }
    if (draftRef) {
        // 样片在哪家建的就去哪家取方舟真号(按映射表上游号前缀判,与提交 provider 无关)。
        const r = mlCfg
            ? await resolveDraftTaskArkIdMillu(draftRef.id)
            : kzCfg
              ? await resolveDraftTaskArkIdKuaizi(kzCfg, draftRef.id, LOG)
              : await resolveDraftTaskArkId(svcCfg as SvcinfConfig, draftRef.id, LOG);
        if (!r.ok) return err(r.status, r.code, r.message);
        content = rewriteDraftTaskId(content, r.arkId);
    }

    // ratio:**客户没传就不注入**,由上游按任务类型自己定。
    // 硬塞 16:9 会主动打断「视频续写 / 视频编辑」:那两类任务上游只接受 ratio=adaptive,客户按火山
    // 官方用法不传 ratio,我们却替他填了 16:9 → 上游拒。「不指定」是一种有意义的取值。
    const ratioRaw = body.ratio ?? body.aspect_ratio;
    const ratio = ratioRaw == null || ratioRaw === '' ? undefined : String(ratioRaw);

    const upstreamBody: Record<string, unknown> = {
        model: upstreamModel,
        content,
        resolution: opts.resolution, // 上游必填(实测缺失 400),我们总传
        duration: opts.duration,
        generate_audio: body.generate_audio !== false,
    };
    // 样片出正片:时长 / 音频官方语义是「沿用样片」,客户没显式传就不注入默认值(显式传了由上游判)。
    if (draftRef) {
        if (body.duration == null && body.seconds == null) delete upstreamBody.duration;
        if (typeof body.generate_audio !== 'boolean') delete upstreamBody.generate_audio;
    }
    // 显式传了才注入;非法值仍按 v1 面的宽松口径纠正成 16:9(ark 面有独立的严格校验)。
    if (ratio !== undefined) upstreamBody.ratio = ALLOWED_RATIOS.has(ratio) ? ratio : '16:9';
    if (typeof body.seed === 'number') upstreamBody.seed = body.seed;
    if (typeof body.watermark === 'boolean') upstreamBody.watermark = body.watermark;
    if (typeof body.return_last_frame === 'boolean') upstreamBody.return_last_frame = body.return_last_frame;
    // 上游支持但我们只做「有则透传」的火山官方字段(校验交上游,避免我们的白名单落后于上游)。
    if (typeof body.safety_identifier === 'string' && body.safety_identifier)
        upstreamBody.safety_identifier = body.safety_identifier.slice(0, 64);
    if (typeof body.output_format === 'string' && ['mp4', 'mov'].includes(body.output_format.toLowerCase()))
        upstreamBody.output_format = body.output_format.toLowerCase();
    if (
        typeof body.omni_reference_task_type === 'string' &&
        ['auto', 'reference', 'edit', 'extend'].includes(body.omni_reference_task_type)
    )
        upstreamBody.omni_reference_task_type = body.omni_reference_task_type;
    if (Array.isArray(body.tools) && body.tools.length) upstreamBody.tools = body.tools;
    // 版权放行:只透传 ips(ip_mode 由平台统一控制,不透传)。
    const mod = body.moderation_options as { ips?: unknown } | undefined;
    if (mod && Array.isArray(mod.ips) && mod.ips.length) upstreamBody.moderation_options = { ips: mod.ips };

    // 其余字段【一律透传】给上游 —— 本渠道卖的是「原生火山」,能不能用由火山判,不由我们判。
    // 上游实测会把未知字段原样转给方舟(camera_fixed / service_tier 等由方舟按任务类型判)。
    // 改成反向白名单:只挡我们自己消费或翻译掉的键,其余原样过去。
    const extras: string[] = [];
    for (const [k, v] of Object.entries(body)) {
        if (CONSUMED_BODY_KEYS.has(k) || k in upstreamBody || v === undefined) continue;
        if (NEVER_FORWARD_KEYS.has(k)) {
            console.warn('[volc-adapter] 该字段需要单独适配,未透传', { field: k });
            continue;
        }
        upstreamBody[k] = v;
        extras.push(k);
    }
    if (extras.length) console.log('[volc-adapter] 透传客户额外字段', { fields: extras });

    const tag = { log: LOG, errType: ERR_TYPE, model: opts.clientModel };
    let taskId: string;
    // svcinf 要记 API 版本(/v1 与 /v2 任务互不可见,轮询按创建版本打);筷子无此概念。
    let apiVersion: SvcinfApiVersion | undefined;
    // millu:受理号本身就是方舟真号 → 直接作对客号;映射行带线标供轮询分流(见 millu-adapter 头注)。
    let clientTaskId: string | undefined;
    if (mlCfg) {
        const r = await submitKuaiziTask(mlCfg, upstreamBody, tag);
        if (!r.ok) return r.res;
        clientTaskId = r.taskId;
        taskId = toMilluMappedId(r.taskId);
    } else if (kzCfg) {
        const r = await submitKuaiziTask(kzCfg, upstreamBody, tag);
        if (!r.ok) return r.res;
        taskId = (route26?.prefix ?? '') + r.taskId;
    } else {
        const r = await submitSvcinfTask(svcCfg as SvcinfConfig, upstreamBody, tag);
        if (!r.ok) return r.res;
        taskId = r.taskId;
        apiVersion = r.api;
    }
    // 对客 id = 我们【即时自造】的火山方舟形任务号;上游受理号(kz-cgt-… / mvt-…)是唯一可轮询句柄,
    // 存映射供轮询按前缀分流换回去打上游。方舟真号(vendor_task_id / metadata.id)只落日志供内部对账。
    clientTaskId ??= makeArkTaskId();
    await rememberVolcId(clientTaskId, taskId, 'task', undefined, apiVersion);
    return NextResponse.json(
        {
            id: clientTaskId,
            task_id: clientTaskId,
            object: 'video',
            model: opts.clientModel,
            status: 'queued',
            progress: 0,
        },
        { status: 200 },
    );
}

/**
 * 轮询:GET 上游任务 → 归一形 {status, video_url, last_frame_url, usage, …火山官方字段}(见 svcinf-client)。
 * 入参 id 是对客形(cgt-X):经 volc_id_map 换回上游号(mvt-X)再打上游;查不到映射时原样打
 * (宽进 —— 上游本来就 404,由报错分支如实返回)。
 */
export async function pollVolcVideo(id: string, upstreamKey?: string): Promise<NextResponse> {
    const mapped = await toUpstreamTask(id);
    const tag = { log: LOG, errType: ERR_TYPE };
    const route26 = Object.values(ROUTES_26).find(({ prefix }) => mapped.upstreamId.startsWith(prefix));
    if (route26) {
        const cfg = route26.config();
        if (!cfg) return err(503, 'temporarily_unavailable', '火山渠道未配置,请联系服务方');
        return pollKuaiziTask(cfg, id, mapped.upstreamId.slice(route26.prefix.length), tag);
    }
    // 按上游号前缀分流(不看提交 provider 开关):mvt- = service-inference.ai 建的;其余 = 筷子
    // (kz-cgt-;映射表查不到的远古任务按 cgt-X → kz-cgt-X 兜底)。
    if (isSvcinfTaskId(mapped.upstreamId)) {
        const cfg = getVolcUpstreamConfig(keyFor('svcinf', upstreamKey));
        if (!cfg) return err(503, 'temporarily_unavailable', '火山渠道(service-inference.ai 线)未配置,请联系服务方');
        // svcinf 线自上线起恒 /v2(cfg.api 固定),存量无版本行也一定是 /v2 建的 → 钉死版本,404 不回退 /v1 白打一次。
        return pollSvcinfTask(cfg, id, mapped.upstreamId, tag, { apiVersion: mapped.apiVersion ?? cfg.api });
    }
    // 映射行缺失(rememberVolcId 写失败不抛)且当前提交线是 millu → 对客号本身就是方舟真号,直接按 millu 查,
    // 不落到下面「远古筷子任务」的 kz-cgt- 兜底里去 404。
    const milluUnmapped = mapped.upstreamId === id && volcProvider() === 'millu' && id.startsWith('cgt-');
    if (isMilluMappedId(mapped.upstreamId) || milluUnmapped) {
        const ml = getMilluConfig(keyFor('millu', upstreamKey));
        if (!ml) return err(503, 'temporarily_unavailable', '火山渠道(millu 线)未配置,请联系服务方');
        return pollKuaiziTask(ml, id, milluUnmapped ? id : fromMilluMappedId(mapped.upstreamId), tag);
    }
    const kz = getKuaiziConfig(keyFor('kuaizi', upstreamKey));
    if (!kz) return err(503, 'temporarily_unavailable', '火山渠道未配置,请联系服务方');
    return pollKuaiziTask(kz, id, undisguiseKuaiziId(mapped.upstreamId), tag);
}

// 旧档保持原来的本地删除语义。2.6 仅允许取消仍在排队的任务。
export async function cancelVolcVideo(id: string, model?: string): Promise<Response | null> {
    if (model !== VOLC_26) return null;
    const { upstreamId } = await toUpstreamTask(id);
    // 统一视频接口无取消协议。不能把仍在计费的任务从本地删除。
    if (upstreamId.startsWith(UNIFIED_26_PREFIX)) return new Response(null, { status: 409 });
    const cfg = kuaizi26Config();
    if (!cfg || !upstreamId.startsWith(KUAIZI_26_PREFIX)) return new Response(null, { status: 503 });
    const status = await cancelQueuedKuaiziTask(cfg, upstreamId.slice(KUAIZI_26_PREFIX.length));
    return new Response(null, { status });
}
