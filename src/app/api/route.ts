import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { assetPage, paginationFields } from '@/lib/enterprise/asset-pagination';
import { resolveEnterpriseAuth } from '@/lib/enterprise/keys';
import {
    AssetError,
    deleteAsset,
    deleteAssetGroup,
    updateAssetInfo,
    fetchAssetFromUrl,
    newAssetId,
    storeAsset,
    assetDisplayUrl,
    type AssetType,
    type AssetDownloadAttempt,
} from '@/lib/enterprise/assets';
import { RealPersonError, createVisualValidateSession, getVisualValidateGroupId } from '@/lib/enterprise/real-person';
import { decryptUpstreamKey } from '@/lib/enterprise/crypto';

/** 真人活体认证入口开关(缺省【关】= 下架;置 "1" 恢复)。见 handler 内说明。 */
function realPersonEnabled(): boolean {
    return process.env.ENTERPRISE_REALPERSON_ENABLED === '1';
}
import {
    newRequestLogCtx,
    sanitizeRequestBody,
    writeRequestLog,
    type RequestLogCtx,
} from '@/lib/enterprise/request-log';

export const runtime = 'nodejs';

/**
 * P3 素材库 Action API —— 对标火山方舟素材库契约(operator 提供的网关文档):
 * `POST /api?Action=<action>&Version=2024-01-01&ns=asset_manager`,JSON body,
 * `Authorization: Bearer sk-ent-…`,响应 {ResponseMetadata, Result} 火山 envelope。
 *
 * 素材字节存我们 R2(公网直链),隔离 = 门户 user_id 行级归属(与上游无关,
 * operator 2026-07-19 确认上游对直传 URL 全权限)。生成里用:请求体写 asset-…/
 * group-… id,enterprise proxy 解析注入(见 lib/enterprise/assets resolveAssetRefs)。
 *
 * ⚠️ 本路由挂在 /api 精确路径(不影响 /api/* 子路由);主站实例同样可达但同样
 * sk-ent 鉴权 —— 非企业 key 一律 401。middleware 企业白名单已放行 `/api`。
 */
const VERSION = '2024-01-01';

// 拒绝已知字段的错拼，避免校验时静默丢弃 group_id 而写入未分组素材。
const fieldNames = [
    'Id',
    'Name',
    'Description',
    'URL',
    'GroupId',
    'GroupType',
    'AssetType',
    'ProjectName',
    'Filter',
    'GroupIds',
    'Statuses',
    'PageNumber',
    'PageSize',
    'NextToken',
    'MaxResults',
    'BytedToken',
    'CallbackURL',
];
const canonicalFields = new Map(fieldNames.map((field) => [field.toLowerCase(), field]));
function misnamedField(input: object, prefix = ''): string | undefined {
    for (const [name, value] of Object.entries(input)) {
        const expected = canonicalFields.get(name.replaceAll('_', '').toLowerCase());
        if (expected && expected !== name) return '字段名大小写错误，请使用 ' + prefix + expected;
        if (!prefix && name === 'Filter' && value && typeof value === 'object') {
            const nested = misnamedField(value, 'Filter.');
            if (nested) return nested;
        }
    }
}

function pad(n: number): string {
    return String(n).padStart(2, '0');
}

function meta(action: string) {
    const d = new Date();
    const ts = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
    return {
        RequestId: `${ts}${randomBytes(8).toString('hex').toUpperCase()}`,
        Action: action,
        Version: VERSION,
        Service: 'ark',
        Region: 'cn-beijing',
    };
}

const ok = (action: string, result: unknown) => NextResponse.json({ ResponseMetadata: meta(action), Result: result });

/** zod 校验失败 → 带字段路径的报错文案 + 落日志。多条错误按官方语义用 \n 逐条列出
 *  (727 文档:「一次请求存在多个校验错误时,message 中以换行符 \n 分隔逐条列出」)。 */
function zodFail(action: string, err: z.ZodError): NextResponse {
    const msg = err.issues
        .map((i) => `${i.path?.length ? i.path.join('.') : 'body'}: ${i.message || 'invalid'}`)
        .join('\n');
    console.warn('[enterprise-action] InvalidParameter', { action, msg });
    return fail(action, 400, 'InvalidParameter', msg || 'invalid request');
}

const fail = (action: string, status: number, code: string, message: string) =>
    NextResponse.json({ ResponseMetadata: { ...meta(action), Error: { Code: code, Message: message } } }, { status });

const ASSET_TYPES = ['image', 'video', 'audio'] as const;
// 对齐火山官方 AssetType 大写(Image/Video/Audio):入口大小写都收、归一小写(内部/DB 存小写,
// 兼容历史数据);出口用 ASSET_TYPE_OUT 统一回大写。
const assetTypeInput = z
    .string()
    .transform((s) => s.toLowerCase())
    .pipe(z.enum(ASSET_TYPES));
const ASSET_TYPE_OUT: Record<string, string> = { image: 'Image', video: 'Video', audio: 'Audio' };

const createAssetSchema = z.object({
    AssetType: assetTypeInput,
    URL: z.string().min(1).max(2000),
    // 火山官方 Name 可选(#300 曾在 volc 翻译层修过,R2 路径 2026-08-06 统一托管后同步):
    // 缺省从 URL 文件名派生。长度上限对齐官方:名称 64、描述 300。
    Name: z.string().trim().min(1).max(64).optional(),
    Description: z.string().trim().max(300).optional(),
    GroupId: z.string().trim().max(60).optional(),
});

/** Name 缺省时从 URL 末段文件名派生素材名(对齐火山官方 Name 可选语义)。 */
function deriveAssetName(url: string): string {
    try {
        const base = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
        return decodeURIComponent(base).slice(0, 64) || 'asset';
    } catch {
        return 'asset';
    }
}
const idSchema = z.object({ Id: z.string().trim().min(1).max(60) });
const updateAssetSchema = idSchema.extend({
    Name: z.string().trim().min(1).max(64).optional(),
    Description: z.string().trim().max(300).nullable().optional(),
    GroupId: z.string().trim().max(60).nullable().optional(),
});
const groupTypeInput = z.enum(['AIGC', 'LivenessFace']);
// 火山官方 Status 枚举(Title-case);平台侧素材上传即 Active,无 Processing/Failed 生命周期
const assetStatusInput = z.enum(['Active', 'Processing', 'Failed']);
const listAssetsSchema = z.object({
    GroupId: z.string().trim().max(60).optional(),
    AssetType: assetTypeInput.optional(),
    GroupType: groupTypeInput.optional(),
    Filter: z
        .object({
            GroupType: groupTypeInput.optional(),
            // 对齐火山官方 ListAssets.Filter:名称模糊 / 状态 / 组 id 数组
            Name: z.string().trim().max(64).optional(),
            Statuses: z.array(assetStatusInput).max(10).optional(),
            GroupIds: z.array(z.string().trim().max(60)).max(50).optional(),
        })
        .optional(),
    ...paginationFields,
});
const createGroupSchema = z.object({
    Name: z.string().trim().min(1).max(64),
    Description: z.string().trim().max(300).optional(),
    // 对齐火山官方:AIGC(虚拟/生成素材,缺省)| LivenessFace(真人素材,四渠道通用,平台托管)
    GroupType: groupTypeInput.default('AIGC'),
});
const updateGroupSchema = idSchema.extend({
    Name: z.string().trim().min(1).max(64).optional(),
    Description: z.string().trim().max(300).nullable().optional(),
});
const listGroupsSchema = z.object({
    // 官方语义:query 缺省只列 AIGC,真人组须显式 GroupType=LivenessFace
    GroupType: groupTypeInput.optional(),
    Filter: z
        .object({
            GroupType: groupTypeInput.optional(),
            // 对齐火山官方 ListAssetGroups.Filter:组名称模糊
            Name: z.string().trim().max(64).optional(),
            // 对齐火山官方 ListAssetGroups.Filter:按组 id 数组过滤
            GroupIds: z.array(z.string().trim().max(60)).max(50).optional(),
        })
        .optional(),
    ...paginationFields,
});

function assetResult(a: {
    id: string;
    name: string;
    description: string | null;
    asset_type: string;
    group_id: string | null;
    public_url: string;
    customer_url: string | null;
    bytes: number;
    mime: string | null;
    created_at: Date;
}) {
    return {
        Id: a.id,
        Name: a.name,
        Description: a.description ?? undefined,
        AssetType: ASSET_TYPE_OUT[a.asset_type] ?? a.asset_type,
        GroupId: a.group_id ?? undefined,
        // 火山官方 Status 枚举 Title-case;平台校验在上传时同步完成,入库即 Active
        Status: 'Active',
        URL: assetDisplayUrl(a),
        Bytes: a.bytes,
        MimeType: a.mime ?? undefined,
        CreatedAt: a.created_at.toISOString(),
    };
}

function groupResult(g: {
    id: string;
    name: string;
    description: string | null;
    group_type: string;
    cascade_delete: boolean;
    created_at: Date;
}) {
    return {
        Id: g.id,
        Name: g.name,
        Description: g.description ?? undefined,
        GroupType: g.group_type,
        CascadeDelete: g.cascade_delete,
        CreatedAt: g.created_at.toISOString(),
    };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
    // 请求日志 P2(2026-09-04):素材库 Action 全量落库(量级远低于视频轮询)。
    // wrapper 形与 enterprise/proxy 的 handleSubmit 一致 —— inner 沿途填 ctx,这里统一写行
    // (fire-and-forget,绝不影响客户响应)。
    const ctx = newRequestLogCtx('asset_action', undefined, req);
    const res = await handleAssetAction(req, ctx);
    writeRequestLog(ctx, res);
    return res;
}

async function handleAssetAction(req: NextRequest, ctx: RequestLogCtx): Promise<NextResponse> {
    const action = req.nextUrl.searchParams.get('Action') || '';
    ctx.action = action || null;
    if (!action) return fail('Unknown', 400, 'MissingParameter', 'query 参数 Action 必填');

    // AK/SK 火山签名验签需要原始 body,故先读 body 再鉴权(sk-ent Bearer 不受影响)。
    const raw = await req.text();
    ctx.requestBody = sanitizeRequestBody(raw);
    // middleware 把 `/`(火山官方根路径形态)/ `/api/`(尾斜杠)rewrite 到本路由,
    // 原始 path 在 x-enterprise-orig-path —— SignerV4 客户签的是实际请求 path,验签
    // 必须用它。只信白名单值(外部伪造该头拿不到任何好处,签名仍要过 HMAC)。
    const origPath = req.headers.get('x-enterprise-orig-path');
    const auth = await resolveEnterpriseAuth({
        authorization: req.headers.get('authorization'),
        method: req.method,
        path: origPath === '/' || origPath === '/api/' ? origPath : req.nextUrl.pathname,
        query: req.nextUrl.searchParams,
        headers: req.headers,
        rawBody: raw,
    });
    if (!auth.ok) return fail(action, auth.status, 'UnauthorizedOperation', auth.message);
    const userId = auth.customer.userId;
    ctx.userId = userId;
    ctx.keyId = auth.customer.keyId;
    const isRealPersonAction = action === 'CreateVisualValidateSession' || action === 'GetVisualValidateResult';
    ctx.format = isRealPersonAction ? 'kuaizi' : 'platform';

    let body: unknown = {};
    if (raw.trim()) {
        try {
            body = JSON.parse(raw);
        } catch {
            return fail(action, 400, 'InvalidParameter', '请求体必须是 JSON');
        }
    }
    if (!body || typeof body !== 'object' || Array.isArray(body))
        return fail(action, 400, 'InvalidParameter', '请求体必须是 JSON 对象');
    const mismatch = misnamedField(body);
    if (mismatch) return fail(action, 400, 'InvalidParameter', mismatch);

    // 「火山」渠道客户?= 已开通 volc(有 volc 上游 key 行)。AK/SK 是账号级(非按 region),
    // 故按"客户是否开通 volc"判定。真人认证是 volc 专属服务;素材库四渠道统一走平台库(2026-09-22 起
    // volc 也不再接上游素材库 —— 新上游 service-inference.ai 没有 list/delete/组 接口,见 volc-adapter 头注)。
    // 客户 volc 行 + 自己的筷子 key:真人认证仍走筷子 provider(代码保留,入口下架),故仍按 kz- 前缀识别。
    const volcRow = await prisma.enterpriseUpstreamKey.findUnique({
        where: { user_id_region: { user_id: userId, region: 'volc' } },
        select: { upstream_key_enc: true, deleted_at: true },
    });
    const isVolc = !!volcRow && !volcRow.deleted_at;
    let custKuaiziKey: string | undefined;
    if (isVolc && isRealPersonAction) {
        try {
            const k = decryptUpstreamKey(volcRow.upstream_key_enc);
            if (k.startsWith('kz-')) custKuaiziKey = k;
        } catch (e) {
            console.warn('[asset-api] volc key decrypt failed, fallback env', { userId, err: String(e) });
        }
    }

    // 真人活体认证【下架】(2026-09-22,operator 拍板):与筷子合作终止,活体链路的上游没了;新上游
    // service-inference.ai 无活体通道(含真人人脸的素材直接被拒)。接口与 real-person.ts 实现整体保留,
    // 待未来接到新 provider 后置 ENTERPRISE_REALPERSON_ENABLED=1 恢复,不必改代码。
    if (isRealPersonAction && !realPersonEnabled()) {
        return fail(action, 503, 'ServiceUnavailable', '真人活体认证服务暂停中,恢复时间另行通知;如有需要请联系服务方');
    }
    // 真人认证是「火山」渠道专属服务:未开通 volc → 403。
    if (isRealPersonAction && !isVolc) {
        return fail(action, 403, 'ChannelNotEnabled', '真人认证为「火山」渠道专属服务,请先开通火山渠道');
    }

    // 素材/组 id 单列落库(检索 q 命中);创建类 Action 在成功后回填新建 id。
    {
        const rid = (body as { Id?: unknown })?.Id;
        if (typeof rid === 'string' && rid) ctx.resourceId = rid;
    }

    // 素材库(2026-08-06 v3,operator 拍板):【全部素材统一平台托管】—— 真人素材四渠道
    // 通用,LivenessFace 只是分组类型不再决定存储位置;727 provider 素材路由下线
    // (volc-assets.ts 保留未挂接,provider 账号复活后如需可重接)。
    // 2026-08-17 ~ 2026-09-22 期间 volc 客户曾分流到筷子私域素材库(kuaizi-assets.ts,已删):
    // 合作终止 + 新上游无素材管理接口 → volc 回归平台库,生成时 asset:// 由 proxy 解析成 R2 直链发上游。
    // 真人认证走 provider(筷子,已下架见上),其余平台 R2 托管库
    try {
        switch (action) {
            case 'CreateAsset': {
                const p = createAssetSchema.safeParse(body);
                if (!p.success) return zodFail(action, p.error);
                const { AssetType: at, URL, Name, Description, GroupId } = p.data;
                const attempts: AssetDownloadAttempt[] = [];
                const started = Date.now();
                let fetched;
                try {
                    fetched = await fetchAssetFromUrl(URL, at as AssetType, attempts);
                } finally {
                    // 平台素材走 URL 下载，日志只存耗时与传输统计，不存响应内容。
                    if (attempts.length) {
                        ctx.upstreamMs = Date.now() - started;
                        ctx.upstreamStatus = attempts.at(-1)?.http_status;
                        ctx.upstreamBody = JSON.stringify({ attempts });
                    }
                }
                const row = await storeAsset({
                    userId,
                    assetType: at as AssetType,
                    name: Name ?? deriveAssetName(URL),
                    description: Description,
                    groupId: GroupId,
                    bytes: fetched.bytes,
                    mime: fetched.mime,
                    sourceUrl: URL,
                });
                // 火山官方 CreateAsset Result 仅返 {Id}(客户脚本严格校验;URL/状态经 GetAsset 查,#300 同步)
                ctx.resourceId = row.id;
                return ok(action, { Id: row.id });
            }
            case 'GetAsset': {
                const p = idSchema.safeParse(body);
                if (!p.success) return zodFail(action, p.error);
                const a = await prisma.enterpriseAsset.findFirst({ where: { id: p.data.Id, user_id: userId } });
                if (!a) return fail(action, 404, 'AssetNotFound', `素材不存在: ${p.data.Id}`);
                return ok(action, assetResult(a));
            }
            case 'UpdateAsset': {
                const p = updateAssetSchema.safeParse(body);
                if (!p.success) return zodFail(action, p.error);
                // 不部分应用同时包含不可变字段的修改。
                if (isVolc && ('URL' in body || 'AssetType' in body))
                    return fail(action, 400, 'InvalidParameter', 'URL 和 AssetType 不可修改');
                const { Id, Name, Description, GroupId } = p.data;
                const r = await updateAssetInfo(userId, Id, {
                    ...(Name !== undefined ? { name: Name } : {}),
                    ...(Description !== undefined ? { description: Description } : {}),
                    ...(GroupId !== undefined ? { group_id: GroupId } : {}),
                });
                if (r.count === 0) return fail(action, 404, 'AssetNotFound', `素材不存在: ${Id}`);
                // 火山官方 UpdateAsset Result 返 {Id}(客户脚本据此确认更新对象,#300 同步)
                return ok(action, { Id });
            }
            case 'DeleteAsset': {
                const p = idSchema.safeParse(body);
                if (!p.success) return zodFail(action, p.error);
                const done = await deleteAsset(userId, p.data.Id);
                if (!done) return fail(action, 404, 'AssetNotFound', `素材不存在: ${p.data.Id}`);
                return ok(action, {});
            }
            case 'ListAssets': {
                const p = listAssetsSchema.safeParse(body);
                if (!p.success) return zodFail(action, p.error);
                const page = assetPage(action, userId, p.data, isVolc);
                if (isVolc && !p.data.Filter?.GroupType)
                    return fail(action, 400, 'MissingParameter', 'Filter.GroupType 必填');
                // 平台素材上传即 Active,无 Processing/Failed。Statuses 显式指定且不含
                // Active → 必然空集,直接短路返回(对齐官方筛选语义,不误返 Active 素材)。
                const statuses = p.data.Filter?.Statuses;
                if (statuses && statuses.length && !statuses.includes('Active')) {
                    return ok(action, page.result([], 0, assetResult));
                }
                // 组过滤优先级:顶层 GroupId > Filter.GroupIds(数组)> GroupType 语义。
                const groupIds = p.data.Filter?.GroupIds?.filter(Boolean) ?? [];
                const explicitGroup = Boolean(p.data.GroupId) || groupIds.length > 0;
                // GroupType 过滤(官方语义,显式指定组时以组为准跳过):LivenessFace →
                // 仅真人组内;AIGC/缺省 → 排除真人组(含未分组)。
                const at = p.data.Filter?.GroupType ?? p.data.GroupType ?? 'AIGC';
                let typeCond: Record<string, unknown> = {};
                if (!explicitGroup) {
                    const liveness = await prisma.enterpriseAssetGroup.findMany({
                        where: { user_id: userId, group_type: 'LivenessFace' },
                        select: { id: true },
                    });
                    const ids = liveness.map((g) => g.id);
                    if (at === 'LivenessFace') {
                        typeCond = { group_id: { in: ids } };
                    } else if (ids.length) {
                        typeCond = { OR: [{ group_id: null }, { group_id: { notIn: ids } }] };
                    }
                }
                const groupCond = p.data.GroupId
                    ? { group_id: p.data.GroupId }
                    : groupIds.length
                      ? { group_id: { in: groupIds } }
                      : typeCond;
                const name = p.data.Filter?.Name;
                const where = {
                    user_id: userId,
                    ...groupCond,
                    ...(p.data.AssetType ? { asset_type: p.data.AssetType } : {}),
                    // 名称模糊(不区分大小写),对齐火山官方 Filter.Name
                    ...(name ? { name: { contains: name, mode: 'insensitive' as const } } : {}),
                };
                const [total, items] = await Promise.all([
                    page.useCursor ? 0 : prisma.enterpriseAsset.count({ where }),
                    prisma.enterpriseAsset.findMany({
                        where: { ...where, ...page.after },
                        ...page.query,
                    }),
                ]);
                return ok(action, page.result(items, total, assetResult));
            }
            case 'CreateAssetGroup': {
                const p = createGroupSchema.safeParse(body);
                if (!p.success) return zodFail(action, p.error);
                const g = await prisma.enterpriseAssetGroup.create({
                    data: {
                        id: newAssetId('group'),
                        user_id: userId,
                        name: p.data.Name,
                        description: p.data.Description ?? null,
                        group_type: p.data.GroupType,
                        cascade_delete: isVolc,
                    },
                });
                ctx.resourceId = g.id;
                return ok(action, { Id: g.id });
            }
            case 'GetAssetGroup': {
                const p = idSchema.safeParse(body);
                if (!p.success) return zodFail(action, p.error);
                const g = await prisma.enterpriseAssetGroup.findFirst({ where: { id: p.data.Id, user_id: userId } });
                if (!g) return fail(action, 404, 'GroupNotFound', `素材组不存在: ${p.data.Id}`);
                const count = await prisma.enterpriseAsset.count({ where: { user_id: userId, group_id: g.id } });
                return ok(action, { ...groupResult(g), AssetCount: count });
            }
            case 'UpdateAssetGroup': {
                const p = updateGroupSchema.safeParse(body);
                if (!p.success) return zodFail(action, p.error);
                const r = await prisma.enterpriseAssetGroup.updateMany({
                    where: { id: p.data.Id, user_id: userId },
                    data: {
                        ...(p.data.Name !== undefined ? { name: p.data.Name } : {}),
                        ...(p.data.Description !== undefined ? { description: p.data.Description } : {}),
                    },
                });
                if (r.count === 0) return fail(action, 404, 'GroupNotFound', `素材组不存在: ${p.data.Id}`);
                // 火山官方 UpdateAssetGroup Result 返 {Id}(#300 同步)
                return ok(action, { Id: p.data.Id });
            }
            case 'DeleteAssetGroup': {
                const p = idSchema.safeParse(body);
                if (!p.success) return zodFail(action, p.error);
                await deleteAssetGroup(userId, p.data.Id, true);
                return ok(action, {});
            }
            case 'ListAssetGroups': {
                const p = listGroupsSchema.safeParse(body);
                if (!p.success) return zodFail(action, p.error);
                const page = assetPage(action, userId, p.data, isVolc);
                if (isVolc && !p.data.Filter?.GroupType)
                    return fail(action, 400, 'MissingParameter', 'Filter.GroupType 必填');
                // 官方语义:缺省列 AIGC;真人组须显式 GroupType=LivenessFace
                const gt = p.data.Filter?.GroupType ?? p.data.GroupType ?? 'AIGC';
                const gName = p.data.Filter?.Name;
                const gGroupIds = p.data.Filter?.GroupIds?.filter(Boolean) ?? [];
                const gWhere = {
                    user_id: userId,
                    group_type: gt,
                    // 按组 id 数组过滤,对齐火山官方 Filter.GroupIds
                    ...(gGroupIds.length ? { id: { in: gGroupIds } } : {}),
                    // 组名称模糊(不区分大小写),对齐火山官方 Filter.Name
                    ...(gName ? { name: { contains: gName, mode: 'insensitive' as const } } : {}),
                };
                const [total, items] = await Promise.all([
                    page.useCursor ? 0 : prisma.enterpriseAssetGroup.count({ where: gWhere }),
                    prisma.enterpriseAssetGroup.findMany({
                        where: { ...gWhere, ...page.after },
                        ...page.query,
                    }),
                ]);
                return ok(action, page.result(items, total, groupResult));
            }
            // ── 真人视觉认证(「火山」渠道,翻译到新 provider REST;不计费)──────────
            case 'CreateVisualValidateSession': {
                // 筷子上游【必填】CallbackURL(活体完成后的跳转目标);客户没传就由
                // real-person 层用门户域名兜底。ProjectName 上游不支持,忽略。
                const cb = z.object({ CallbackURL: z.string().trim().url().max(2000).optional() }).safeParse(body);
                if (!cb.success) return zodFail(action, cb.error);
                const s = await createVisualValidateSession(cb.data.CallbackURL, custKuaiziKey);
                return ok(action, {
                    BytedToken: s.bytedToken,
                    H5Link: s.h5Link,
                    ...(s.expiresIn !== undefined ? { ExpiresIn: s.expiresIn } : {}),
                });
            }
            case 'GetVisualValidateResult': {
                const p = z.object({ BytedToken: z.string().trim().min(1).max(200) }).safeParse(body);
                if (!p.success) return fail(action, 400, 'InvalidParameter', 'BytedToken 必填');
                const groupId = await getVisualValidateGroupId(p.data.BytedToken, custKuaiziKey);
                return ok(action, { GroupId: groupId });
            }
            default:
                return fail(action, 400, 'InvalidAction', `不支持的 Action: ${action}`);
        }
    } catch (e) {
        if (e instanceof RealPersonError) {
            if (e.upstream) {
                ctx.upstreamStatus = e.upstream.status ?? null;
                ctx.upstreamBody = e.upstream.body ?? null;
            }
            return fail(action, e.status, e.code, e.message);
        }
        if (e instanceof AssetError) return fail(action, e.status, e.code, e.message);
        console.error('[asset-api] internal error', action, e);
        return fail(action, 500, 'InternalError', 'internal error');
    }
}
