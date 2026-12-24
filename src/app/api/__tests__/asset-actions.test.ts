/**
 * P3 火山形 Action API 单测:envelope / 鉴权 / CRUD 全 Action / IDOR / 分页。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { db, resolveEnterpriseAuth, fetchAssetFromUrl, storeAsset, deleteAssetFn } = vi.hoisted(() => ({
    db: {
        enterpriseAsset: {
            findFirst: vi.fn(),
            findMany: vi.fn(),
            count: vi.fn(),
            updateMany: vi.fn(),
        },
        enterpriseAssetGroup: {
            create: vi.fn(),
            findFirst: vi.fn(),
            findMany: vi.fn(),
            count: vi.fn(),
            updateMany: vi.fn(),
            delete: vi.fn(),
        },
        enterpriseUpstreamKey: { findUnique: vi.fn() },
        enterpriseRequestLog: { create: vi.fn(async () => ({})) },
        $transaction: vi.fn(),
        $queryRaw: vi.fn(),
    },
    resolveEnterpriseAuth: vi.fn(),
    fetchAssetFromUrl: vi.fn(),
    storeAsset: vi.fn(),
    deleteAssetFn: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('@/lib/enterprise/keys', () => ({ resolveEnterpriseAuth }));
vi.mock('@/lib/enterprise/assets', async (importOriginal) => {
    const mod = await importOriginal<typeof import('@/lib/enterprise/assets')>();
    return { ...mod, fetchAssetFromUrl, storeAsset, deleteAsset: deleteAssetFn };
});
const { handleVolcAssetAction } = vi.hoisted(() => ({ handleVolcAssetAction: vi.fn() }));
vi.mock('@/lib/enterprise/volc-assets', async (importOriginal) => {
    const mod = await importOriginal<typeof import('@/lib/enterprise/volc-assets')>();
    return { ...mod, handleVolcAssetAction };
});
// 真人认证上游 mock(筷子 provider,代码保留、入口缺省下架):只在 ENTERPRISE_REALPERSON_ENABLED=1 的用例里触发。
const { createVisualValidateSession } = vi.hoisted(() => ({ createVisualValidateSession: vi.fn() }));
vi.mock('@/lib/enterprise/real-person', async (importOriginal) => {
    const mod = await importOriginal<typeof import('@/lib/enterprise/real-person')>();
    return { ...mod, createVisualValidateSession };
});
import { RealPersonError } from '@/lib/enterprise/real-person';

import { POST } from '../route';

const CUSTOMER = { ok: true, customer: { userId: 'u1', tenantId: null, keyId: 'k1', upstreamKey: 'up' } };

function req(action: string, body?: unknown): NextRequest {
    return new NextRequest(`http://128.241.232.23/api?Action=${action}&Version=2024-01-01&ns=asset_manager`, {
        method: 'POST',
        headers: { authorization: 'Bearer sk-ent-' + 'a'.repeat(48), 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    resolveEnterpriseAuth.mockResolvedValue(CUSTOMER);
    // 默认非 volc 客户(无 volc 上游 key 行)→ 走 R2 素材库路径
    db.enterpriseUpstreamKey.findUnique.mockResolvedValue(null);
});

describe('envelope + 守门', () => {
    it('无 Action → 400 MissingParameter', async () => {
        const res = await POST(
            new NextRequest('http://x/api', { method: 'POST', headers: { authorization: 'Bearer x' } }),
        );
        expect(res.status).toBe(400);
    });

    it('key 无效 → 401,火山 Error envelope', async () => {
        resolveEnterpriseAuth.mockResolvedValue({ ok: false, status: 401, code: 'x', message: 'bad key' });
        const res = await POST(req('ListAssets', {}));
        expect(res.status).toBe(401);
        const j = (await res.json()) as { ResponseMetadata: { Error: { Code: string } } };
        expect(j.ResponseMetadata.Error.Code).toBe('UnauthorizedOperation');
    });

    it('x-enterprise-orig-path(middleware rewrite)→ 验签 path 用原始值;非白名单值忽略', async () => {
        db.enterpriseAssetGroup.count.mockResolvedValue(0);
        db.enterpriseAssetGroup.findMany.mockResolvedValue([]);
        const mk = (orig?: string) =>
            new NextRequest('http://128.241.232.23/api?Action=ListAssetGroups&Version=2024-01-01', {
                method: 'POST',
                headers: {
                    authorization: 'Bearer sk-ent-' + 'a'.repeat(48),
                    'content-type': 'application/json',
                    ...(orig ? { 'x-enterprise-orig-path': orig } : {}),
                },
                body: '{}',
            });
        // 火山官方根路径形态:客户签的是 "/"
        await POST(mk('/'));
        expect(resolveEnterpriseAuth.mock.calls[0][0].path).toBe('/');
        // 尾斜杠形态:客户签的是 "/api/"
        await POST(mk('/api/'));
        expect(resolveEnterpriseAuth.mock.calls[1][0].path).toBe('/api/');
        // 外部伪造任意值 → 忽略,回落真实 pathname
        await POST(mk('/evil'));
        expect(resolveEnterpriseAuth.mock.calls[2][0].path).toBe('/api');
        // 无头 → 原行为
        await POST(mk());
        expect(resolveEnterpriseAuth.mock.calls[3][0].path).toBe('/api');
    });

    it('未知 Action → 400 InvalidAction;成功响应带完整 ResponseMetadata', async () => {
        const res = await POST(req('DoWeirdThing', {}));
        expect(res.status).toBe(400);
        db.enterpriseAssetGroup.count.mockResolvedValue(0);
        db.enterpriseAssetGroup.findMany.mockResolvedValue([]);
        const ok = await POST(req('ListAssetGroups', {}));
        const j = (await ok.json()) as { ResponseMetadata: Record<string, string>; Result: unknown };
        expect(j.ResponseMetadata.Action).toBe('ListAssetGroups');
        expect(j.ResponseMetadata.Version).toBe('2024-01-01');
        expect(j.ResponseMetadata.Service).toBe('ark');
        expect(j.ResponseMetadata.RequestId).toBeTruthy();
    });
});

describe('CreateAsset', () => {
    it('happy:抓 URL → storeAsset → Result 仅 {Id}(火山官方,URL/状态经 GetAsset 查)', async () => {
        fetchAssetFromUrl.mockResolvedValue({ bytes: Buffer.from('img'), mime: 'image/png' });
        storeAsset.mockResolvedValue({ id: 'asset-20260719120000-abcdef', public_url: 'https://r2/a.png' });
        const res = await POST(
            req('CreateAsset', { AssetType: 'image', URL: 'https://example.com/a.png', Name: '主角图' }),
        );
        expect(res.status).toBe(200);
        const j = (await res.json()) as { Result: Record<string, unknown> };
        expect(j.Result).toEqual({ Id: 'asset-20260719120000-abcdef' });
        expect(storeAsset).toHaveBeenCalledWith(
            expect.objectContaining({ userId: 'u1', assetType: 'image', sourceUrl: 'https://example.com/a.png' }),
        );
    });

    it('Name 可选(火山官方):缺省从 URL 文件名派生;zod 报错带字段路径', async () => {
        fetchAssetFromUrl.mockResolvedValue({ bytes: Buffer.from('img'), mime: 'image/png' });
        storeAsset.mockResolvedValue({ id: 'asset-20260806000000-abcdef', public_url: 'https://r2/b.png' });
        const res = await POST(req('CreateAsset', { AssetType: 'Image', URL: 'https://example.com/照片.png' }));
        expect(res.status).toBe(200);
        expect(storeAsset).toHaveBeenCalledWith(expect.objectContaining({ name: '照片.png' }));
        // 缺 URL → 400 且 message 带字段名(客户 Go 报错可定位)
        const bad = await POST(req('CreateAsset', { AssetType: 'Image', Name: 'x' }));
        expect(bad.status).toBe(400);
        const j = (await bad.json()) as { ResponseMetadata: { Error: { Message: string } } };
        expect(j.ResponseMetadata.Error.Message).toContain('URL');
    });

    it('AssetType 非法 → 400 InvalidParameter,不抓 URL', async () => {
        const res = await POST(req('CreateAsset', { AssetType: 'doc', URL: 'https://x.com/a', Name: 'x' }));
        expect(res.status).toBe(400);
        expect(fetchAssetFromUrl).not.toHaveBeenCalled();
    });
});

describe('CreateAsset 下载与入库', () => {
    const source = 'https://example.org/clip.mp4?signature=private-value';
    const create = () => POST(req('CreateAsset', { AssetType: 'Video', URL: source }));
    const logRow = () => {
        const calls = db.enterpriseRequestLog.create.mock.calls as unknown as Array<
            [{ data: Record<string, unknown> }]
        >;
        return calls[0][0].data;
    };
    const download = vi.fn<typeof fetch>();

    beforeEach(async () => {
        const real = await vi.importActual<typeof import('@/lib/enterprise/assets')>('@/lib/enterprise/assets');
        fetchAssetFromUrl.mockImplementationOnce(real.fetchAssetFromUrl);
        storeAsset.mockResolvedValue({ id: 'asset-test' });
        vi.stubGlobal('fetch', download);
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        download.mockReset();
    });

    it('已收到 HTTP 200 的正文超时后换新 signal，从头下载且只入库一次', async () => {
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
            const controller = new AbortController();
            setTimeout(() => controller.abort(new DOMException('expired', 'TimeoutError')), ms);
            return controller.signal;
        });
        download
            .mockImplementationOnce(async (_, init) => {
                const stream = new ReadableStream<Uint8Array>({
                    start(c) {
                        c.enqueue(new Uint8Array([1, 2]));
                        init!.signal!.addEventListener('abort', () =>
                            c.error(new DOMException('aborted', 'AbortError')),
                        );
                    },
                });
                return new Response(stream);
            })
            .mockResolvedValueOnce(
                new Response('complete', { headers: { 'content-type': 'video/mp4; charset=binary' } }),
            );
        const response = create();
        await vi.advanceTimersByTimeAsync(119999);
        expect(download).toHaveBeenCalledTimes(1);
        expect(storeAsset).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(501);
        expect((await response).status).toBe(200);
        expect(timeout.mock.calls).toEqual([[120000], [120000]]);
        expect(download.mock.calls[0][1]?.signal).not.toBe(download.mock.calls[1][1]?.signal);
        expect(storeAsset).toHaveBeenCalledTimes(1);
        expect(storeAsset).toHaveBeenCalledWith(
            expect.objectContaining({ bytes: Buffer.from('complete'), mime: 'video/mp4' }),
        );
        const row = logRow();
        expect(row.upstream_ms).toBe(120500);
        expect(JSON.parse(String(row.upstream_body)).attempts).toMatchObject([
            {
                attempt: 1,
                http_status: 200,
                headers_ms: 0,
                body_ms: 120000,
                bytes: 2,
                error_code: 'AssetDownloadTimeout',
            },
            { attempt: 2, http_status: 200, bytes: 8 },
        ]);
    });

    it.each([
        [new DOMException(source, 'TimeoutError'), 504, 'AssetDownloadTimeout'],
        [new TypeError(source), 502, 'AssetDownloadFailed'],
    ] as const)('连续两次连接异常后返回明确的火山错误 %s', async (error, status, code) => {
        download.mockRejectedValue(error);
        const response = create();
        await vi.advanceTimersByTimeAsync(500);
        const res = await response;
        expect(res.status).toBe(status);
        const j = await res.json();
        expect(j.ResponseMetadata.Error).toMatchObject({ Code: code, Message: expect.stringContaining('重试') });
        await vi.advanceTimersByTimeAsync(0);
        expect(download).toHaveBeenCalledTimes(2);
        expect(storeAsset).not.toHaveBeenCalled();
        expect(logRow()).toMatchObject({ http_status: status, error_code: code });
        expect(JSON.stringify(j) + logRow().upstream_body).not.toContain('private-value');
    });

    it('第一次源站临时不可用，第二次断流，返回 502 且不写素材', async () => {
        download.mockResolvedValueOnce(new Response('busy', { status: 503 })).mockResolvedValueOnce(
            new Response(
                new ReadableStream({
                    start(c) {
                        c.error(new TypeError(source));
                    },
                }),
            ),
        );
        const response = create();
        await vi.advanceTimersByTimeAsync(500);
        expect((await response).status).toBe(502);
        expect(download).toHaveBeenCalledTimes(2);
        expect(storeAsset).not.toHaveBeenCalled();
    });

    it.each([403, 404, 200])('源站 HTTP %i 的永久错误或空文件不重试', async (status) => {
        download.mockResolvedValueOnce(new Response(null, { status }));
        expect((await create()).status).toBe(400);
        expect(download).toHaveBeenCalledTimes(1);
        expect(storeAsset).not.toHaveBeenCalled();
    });

    it.each([true, false])('超限不重试，兼容是否有 Content-Length (%s)', async (declared) => {
        vi.stubEnv('ENTERPRISE_MAX_ASSET_FILE_BYTES', '3');
        download.mockResolvedValueOnce(new Response('1234', { headers: declared ? { 'content-length': '4' } : {} }));
        expect((await (await create()).json()).ResponseMetadata.Error.Code).toBe('QuotaExceeded');
        expect(download).toHaveBeenCalledTimes(1);
        expect(storeAsset).not.toHaveBeenCalled();
    });
});

describe('GetAsset / UpdateAsset / DeleteAsset', () => {
    it('GetAsset 非本人 → 404 AssetNotFound(查询带 user_id)', async () => {
        db.enterpriseAsset.findFirst.mockResolvedValue(null);
        const res = await POST(req('GetAsset', { Id: 'asset-20260719120000-abcdef' }));
        expect(res.status).toBe(404);
        expect(db.enterpriseAsset.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ user_id: 'u1' }) }),
        );
    });

    it('UpdateAsset:updateMany 带 (id, user_id),0 行 → 404', async () => {
        db.enterpriseAsset.updateMany.mockResolvedValue({ count: 0 });
        const res = await POST(req('UpdateAsset', { Id: 'asset-x', Name: '新名' }));
        expect(res.status).toBe(404);
    });

    it('DeleteAsset happy → Result {}', async () => {
        deleteAssetFn.mockResolvedValue(true);
        const res = await POST(req('DeleteAsset', { Id: 'asset-x' }));
        expect(res.status).toBe(200);
        expect(deleteAssetFn).toHaveBeenCalledWith('u1', 'asset-x');
    });
});

describe('ListAssets 分页', () => {
    it('PageNumber/PageSize → skip/take;返回 Total', async () => {
        db.enterpriseAsset.count.mockResolvedValue(42);
        db.enterpriseAsset.findMany.mockResolvedValue([]);
        const res = await POST(req('ListAssets', { PageNumber: 3, PageSize: 10 }));
        const j = (await res.json()) as { Result: { Total: number } };
        expect(j.Result.Total).toBe(42);
        expect(db.enterpriseAsset.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 20, take: 10 }));
    });

    it('PageSize > 100 → 400', async () => {
        expect((await POST(req('ListAssets', { PageSize: 500 }))).status).toBe(400);
    });
});

describe('素材组', () => {
    it('CreateAssetGroup → Result.Id group- 前缀', async () => {
        db.enterpriseAssetGroup.create.mockImplementation(({ data }: { data: { id: string } }) =>
            Promise.resolve({ id: data.id }),
        );
        const res = await POST(req('CreateAssetGroup', { Name: '主角参考' }));
        const j = (await res.json()) as { Result: { Id: string } };
        expect(j.Result.Id).toMatch(/^group-/);
    });

    it('DeleteAssetGroup:成员解除引用 + 删组(事务)', async () => {
        db.$queryRaw.mockResolvedValueOnce([{ cascade_delete: false }]);
        db.$transaction.mockImplementationOnce((fn) => fn(db));
        const res = await POST(req('DeleteAssetGroup', { Id: 'group-x' }));
        expect(res.status).toBe(200);
        expect(db.enterpriseAsset.updateMany).toHaveBeenCalledWith({
            where: { group_id: 'group-x', user_id: 'u1' },
            data: { group_id: null },
        });
        expect(db.enterpriseAssetGroup.delete).toHaveBeenCalledWith({ where: { id: 'group-x', user_id: 'u1' } });
        expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('GetAssetGroup 带 AssetCount', async () => {
        db.enterpriseAssetGroup.findFirst.mockResolvedValue({
            id: 'group-x',
            name: 'g',
            description: null,
            created_at: new Date(),
        });
        db.enterpriseAsset.count.mockResolvedValue(3);
        const res = await POST(req('GetAssetGroup', { Id: 'group-x' }));
        const j = (await res.json()) as { Result: { AssetCount: number } };
        expect(j.Result.AssetCount).toBe(3);
    });
});

describe('素材库统一平台托管(2026-08-06 v3:真人素材四渠道通用,provider 路由下线)', () => {
    it('volc 客户 + LivenessFace 建组 → 平台库存 group_type(不再走 provider)', async () => {
        db.enterpriseUpstreamKey.findUnique.mockResolvedValue({ id: 'up-volc' });
        db.enterpriseAssetGroup.create.mockResolvedValue({
            id: 'group-r2-lf',
            name: '真人组',
            description: null,
            group_type: 'LivenessFace',
            created_at: new Date(),
        });
        const res = await POST(req('CreateAssetGroup', { Name: '真人组', GroupType: 'LivenessFace' }));
        expect(res.status).toBe(200);
        expect(db.enterpriseAssetGroup.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ group_type: 'LivenessFace' }),
        });
        expect(handleVolcAssetAction).not.toHaveBeenCalled();
    });

    it('建组缺省 GroupType=AIGC;非法值 400', async () => {
        db.enterpriseAssetGroup.create.mockResolvedValue({
            id: 'group-r2-a',
            name: 'g',
            description: null,
            group_type: 'AIGC',
            created_at: new Date(),
        });
        let res = await POST(req('CreateAssetGroup', { Name: 'g' }));
        expect(res.status).toBe(200);
        expect(db.enterpriseAssetGroup.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ group_type: 'AIGC' }),
        });
        res = await POST(req('CreateAssetGroup', { Name: 'g', GroupType: 'Weird' }));
        expect(res.status).toBe(400);
    });

    it('ListAssetGroups 官方语义:缺省只列 AIGC;显式 LivenessFace 列真人组;GroupType 回显', async () => {
        db.enterpriseAssetGroup.count.mockResolvedValue(1);
        db.enterpriseAssetGroup.findMany.mockResolvedValue([
            {
                id: 'group-lf-1',
                name: '真人组',
                description: null,
                group_type: 'LivenessFace',
                created_at: new Date(),
            },
        ]);
        const res = await POST(req('ListAssetGroups', { GroupType: 'LivenessFace' }));
        expect(res.status).toBe(200);
        const j = (await res.json()) as { Result: { Items: Array<{ GroupType: string }> } };
        expect(j.Result.Items[0].GroupType).toBe('LivenessFace');
        expect(db.enterpriseAssetGroup.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { user_id: 'u1', group_type: 'LivenessFace' } }),
        );
        // 缺省 AIGC
        await POST(req('ListAssetGroups', {}));
        expect(db.enterpriseAssetGroup.findMany).toHaveBeenLastCalledWith(
            expect.objectContaining({ where: { user_id: 'u1', group_type: 'AIGC' } }),
        );
    });

    it('ListAssets Filter.GroupType=LivenessFace → 限真人组内素材;缺省排除真人组', async () => {
        db.enterpriseAssetGroup.findMany.mockResolvedValue([{ id: 'group-lf-1' }]);
        db.enterpriseAsset.count.mockResolvedValue(0);
        db.enterpriseAsset.findMany.mockResolvedValue([]);
        let res = await POST(req('ListAssets', { Filter: { GroupType: 'LivenessFace' } }));
        expect(res.status).toBe(200);
        expect(db.enterpriseAsset.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ group_id: { in: ['group-lf-1'] } }),
            }),
        );
        res = await POST(req('ListAssets', {}));
        expect(res.status).toBe(200);
        expect(db.enterpriseAsset.findMany).toHaveBeenLastCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    OR: [{ group_id: null }, { group_id: { notIn: ['group-lf-1'] } }],
                }),
            }),
        );
        expect(handleVolcAssetAction).not.toHaveBeenCalled();
    });

    it('volc 客户 CreateAsset 也走平台库(provider 素材路由已下线)', async () => {
        db.enterpriseUpstreamKey.findUnique.mockResolvedValue({ id: 'up-volc' });
        fetchAssetFromUrl.mockResolvedValue({ bytes: 100, mime: 'image/png' });
        storeAsset.mockResolvedValue({ id: 'asset-r2-2', public_url: 'https://r2/b.png' });
        const res = await POST(
            req('CreateAsset', {
                GroupId: 'group-20260806120000-a1b2c3',
                URL: 'https://x/b.png',
                AssetType: 'Image',
                Name: 'b.png',
            }),
        );
        expect(res.status).toBe(200);
        expect(storeAsset).toHaveBeenCalled();
        expect(handleVolcAssetAction).not.toHaveBeenCalled();
    });

    it('非 volc 客户 → CreateAsset 走 R2(不变)', async () => {
        db.enterpriseUpstreamKey.findUnique.mockResolvedValue(null);
        fetchAssetFromUrl.mockResolvedValue({ bytes: 100, mime: 'image/png' });
        storeAsset.mockResolvedValue({ id: 'asset-r2-1', public_url: 'https://r2/a.png' });
        const res = await POST(
            req('CreateAsset', {
                GroupId: 'group-20260806120000-a1b2c3',
                URL: 'https://x/a.png',
                AssetType: 'image',
                Name: 'f.png',
            }),
        );
        expect(res.status).toBe(200);
        expect(storeAsset).toHaveBeenCalled();
        expect(handleVolcAssetAction).not.toHaveBeenCalled();
    });
});

describe('ListAssets / ListAssetGroups Filter(对齐火山官方 Name / Statuses / GroupIds)', () => {
    it('ListAssets Filter.Name → 名称模糊(不区分大小写)', async () => {
        db.enterpriseAssetGroup.findMany.mockResolvedValue([]); // 无真人组
        db.enterpriseAsset.count.mockResolvedValue(0);
        db.enterpriseAsset.findMany.mockResolvedValue([]);
        const res = await POST(req('ListAssets', { Filter: { Name: '测试' } }));
        expect(res.status).toBe(200);
        expect(db.enterpriseAsset.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ name: { contains: '测试', mode: 'insensitive' } }),
            }),
        );
    });

    it('ListAssets Filter.Statuses 不含 Active → 短路空集,不查库(平台素材恒 Active)', async () => {
        const res = await POST(req('ListAssets', { Filter: { Statuses: ['Processing', 'Failed'] } }));
        expect(res.status).toBe(200);
        const j = (await res.json()) as { Result: { Items: unknown[]; Total: number } };
        expect(j.Result.Items).toEqual([]);
        expect(j.Result.Total).toBe(0);
        expect(db.enterpriseAsset.findMany).not.toHaveBeenCalled();
        expect(db.enterpriseAsset.count).not.toHaveBeenCalled();
    });

    it('ListAssets Filter.Statuses 含 Active → 正常查库', async () => {
        db.enterpriseAssetGroup.findMany.mockResolvedValue([]);
        db.enterpriseAsset.count.mockResolvedValue(1);
        db.enterpriseAsset.findMany.mockResolvedValue([]);
        const res = await POST(req('ListAssets', { Filter: { Statuses: ['Active'] } }));
        expect(res.status).toBe(200);
        expect(db.enterpriseAsset.findMany).toHaveBeenCalled();
    });

    it('ListAssets Filter.GroupIds(数组)→ group_id in,跳过 GroupType 语义(不查真人组)', async () => {
        db.enterpriseAsset.count.mockResolvedValue(0);
        db.enterpriseAsset.findMany.mockResolvedValue([]);
        const res = await POST(req('ListAssets', { Filter: { GroupIds: ['group-a', 'group-b'] } }));
        expect(res.status).toBe(200);
        // 显式组 → 不做真人组排除查询
        expect(db.enterpriseAssetGroup.findMany).not.toHaveBeenCalled();
        expect(db.enterpriseAsset.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ group_id: { in: ['group-a', 'group-b'] } }),
            }),
        );
    });

    it('顶层 GroupId 优先于 Filter.GroupIds', async () => {
        db.enterpriseAsset.count.mockResolvedValue(0);
        db.enterpriseAsset.findMany.mockResolvedValue([]);
        const res = await POST(req('ListAssets', { GroupId: 'group-top', Filter: { GroupIds: ['group-a'] } }));
        expect(res.status).toBe(200);
        expect(db.enterpriseAsset.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ group_id: 'group-top' }) }),
        );
    });

    it('ListAssetGroups Filter.Name → 组名称模糊', async () => {
        db.enterpriseAssetGroup.count.mockResolvedValue(0);
        db.enterpriseAssetGroup.findMany.mockResolvedValue([]);
        const res = await POST(req('ListAssetGroups', { Filter: { Name: 'v-group' } }));
        expect(res.status).toBe(200);
        expect(db.enterpriseAssetGroup.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    group_type: 'AIGC',
                    name: { contains: 'v-group', mode: 'insensitive' },
                }),
            }),
        );
    });

    it('ListAssetGroups Filter.GroupIds(数组)→ id in', async () => {
        db.enterpriseAssetGroup.count.mockResolvedValue(0);
        db.enterpriseAssetGroup.findMany.mockResolvedValue([]);
        const res = await POST(req('ListAssetGroups', { Filter: { GroupIds: ['group-a', 'group-b'] } }));
        expect(res.status).toBe(200);
        expect(db.enterpriseAssetGroup.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    group_type: 'AIGC',
                    id: { in: ['group-a', 'group-b'] },
                }),
            }),
        );
    });
});

describe('AssetType 大写对齐火山官方', () => {
    it('CreateAsset 传大写 Image → 接受,归一小写存 R2', async () => {
        db.enterpriseUpstreamKey.findUnique.mockResolvedValue(null); // 非 volc → R2
        fetchAssetFromUrl.mockResolvedValue({ bytes: Buffer.from('x'), mime: 'image/png' });
        storeAsset.mockResolvedValue({ id: 'asset-up-1', public_url: 'https://r2/a.png' });
        const res = await POST(req('CreateAsset', { AssetType: 'Image', URL: 'https://x/a.png', Name: '主角' }));
        expect(res.status).toBe(200);
        expect(storeAsset).toHaveBeenCalledWith(expect.objectContaining({ assetType: 'image' }));
    });

    it('GetAsset 输出 AssetType 回大写(对齐官方)', async () => {
        db.enterpriseAsset.findFirst.mockResolvedValue({
            id: 'asset-1',
            name: 'a',
            description: null,
            asset_type: 'video',
            group_id: null,
            public_url: 'https://r2/a.mp4',
            bytes: 1,
            mime: 'video/mp4',
            created_at: new Date(),
        });
        const res = await POST(req('GetAsset', { Id: 'asset-1' }));
        const j = (await res.json()) as { Result: { AssetType: string } };
        expect(j.Result.AssetType).toBe('Video');
    });
});

describe('请求日志落库(P2 2026-09-04)', () => {
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const reqlogRows = () =>
        (db.enterpriseRequestLog.create.mock.calls as unknown as Array<[{ data: Record<string, unknown> }]>).map(
            (c) => c[0].data,
        );

    it('CreateAsset 成功 → 全量落行(action / 归属 / 新建素材 id / 入参 / format=platform)', async () => {
        fetchAssetFromUrl.mockResolvedValue({ bytes: Buffer.from('x'), mime: 'image/png' });
        storeAsset.mockResolvedValue({ id: 'asset-20260904000000-abc123', public_url: 'https://r2/a.png' });
        await POST(req('CreateAsset', { AssetType: 'image', URL: 'https://x/a.png', Name: '主角' }));
        await flush();
        const rows = reqlogRows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            kind: 'asset_action',
            action: 'CreateAsset',
            format: 'platform',
            user_id: 'u1',
            key_id: 'k1',
            resource_id: 'asset-20260904000000-abc123',
            http_status: 200,
        });
        expect(String(rows[0].request_body)).toContain('https://x/a.png');
        expect(typeof rows[0].duration_ms).toBe('number');
    });

    it('GetAsset 404 → 落行带 error_code(火山 envelope 的 Error.Code)+ 请求里的 Id', async () => {
        db.enterpriseAsset.findFirst.mockResolvedValue(null);
        await POST(req('GetAsset', { Id: 'asset-nope' }));
        await flush();
        const rows = reqlogRows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            kind: 'asset_action',
            action: 'GetAsset',
            resource_id: 'asset-nope',
            http_status: 404,
            error_code: 'AssetNotFound',
        });
        expect(String(rows[0].error_message)).toContain('asset-nope');
    });

    it('鉴权失败(401)也落行:user 空 + UnauthorizedOperation', async () => {
        resolveEnterpriseAuth.mockResolvedValue({ ok: false, status: 401, message: 'invalid key' });
        await POST(req('ListAssets', {}));
        await flush();
        const rows = reqlogRows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            kind: 'asset_action',
            action: 'ListAssets',
            user_id: null,
            http_status: 401,
            error_code: 'UnauthorizedOperation',
        });
    });

    it('日志写失败不影响客户响应(fire-and-forget)', async () => {
        db.enterpriseRequestLog.create.mockRejectedValue(new Error('db down'));
        db.enterpriseAssetGroup.create.mockImplementation(({ data }: { data: { id: string } }) =>
            Promise.resolve({ id: data.id }),
        );
        const res = await POST(req('CreateAssetGroup', { Name: 'g' }));
        expect(res.status).toBe(200);
        await flush();
    });
});

describe('真人活体认证入口下架(2026-09-22,代码保留、env 恢复)', () => {
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const reqlogRows = () =>
        (db.enterpriseRequestLog.create.mock.calls as unknown as Array<[{ data: Record<string, unknown> }]>).map(
            (c) => c[0].data,
        );
    afterEach(() => vi.unstubAllEnvs());

    it.each(['CreateVisualValidateSession', 'GetVisualValidateResult'])(
        '%s 缺省 → 503 ServiceUnavailable(暂停文案),不打上游;请求日志照记',
        async (action) => {
            db.enterpriseUpstreamKey.findUnique.mockResolvedValue({ id: 'up-volc' }); // 即使是 volc 客户
            const res = await POST(req(action, { CallbackURL: 'https://x/cb', BytedToken: 't' }));
            expect(res.status).toBe(503);
            const j = (await res.json()) as { ResponseMetadata: { Error: { Code: string; Message: string } } };
            expect(j.ResponseMetadata.Error.Code).toBe('ServiceUnavailable');
            expect(j.ResponseMetadata.Error.Message).toContain('暂停');
            expect(createVisualValidateSession).not.toHaveBeenCalled();
            await flush();
            expect(reqlogRows()[0]).toMatchObject({ kind: 'asset_action', action, http_status: 503 });
        },
    );

    it('ENTERPRISE_REALPERSON_ENABLED=1 → 恢复原逻辑(非 volc 客户仍 403 ChannelNotEnabled)', async () => {
        vi.stubEnv('ENTERPRISE_REALPERSON_ENABLED', '1');
        db.enterpriseUpstreamKey.findUnique.mockResolvedValue(null);
        const res = await POST(req('CreateVisualValidateSession', { CallbackURL: 'https://x/cb' }));
        expect(res.status).toBe(403);
        expect(createVisualValidateSession).not.toHaveBeenCalled();
    });

    it('ENTERPRISE_REALPERSON_ENABLED=1 + volc 客户 → 打 provider;上游失败原文进 upstream_body、不对客(#271)', async () => {
        vi.stubEnv('ENTERPRISE_REALPERSON_ENABLED', '1');
        db.enterpriseUpstreamKey.findUnique.mockResolvedValue({ id: 'up-volc', upstream_key_enc: 'enc' });
        createVisualValidateSession.mockRejectedValue(
            new RealPersonError(502, 'UpstreamError', '活体会话创建失败,请稍后重试').withUpstream(
                500,
                '{"ResponseMetadata":{"Error":{"Message":"rpc error kz-internal"}}}',
            ),
        );
        const res = await POST(req('CreateVisualValidateSession', { CallbackURL: 'https://x/cb' }));
        expect(res.status).toBe(502);
        const bodyText = JSON.stringify(await res.json());
        expect(bodyText).toContain('活体会话创建失败');
        expect(bodyText).not.toContain('kz-internal');
        await flush();
        const rows = reqlogRows();
        expect(rows[0]).toMatchObject({
            kind: 'asset_action',
            action: 'CreateVisualValidateSession',
            format: 'kuaizi',
            http_status: 502,
            error_code: 'UpstreamError',
            upstream_status: 500,
        });
        expect(String(rows[0].upstream_body)).toContain('rpc error');
    });
});

describe('素材与素材组分页及严格模式', () => {
    const Filter = { GroupType: 'AIGC', GroupIds: ['group-a', 'group-b'] };
    const row = (id: string) => ({
        id,
        name: 'sample',
        asset_type: 'image',
        group_type: 'AIGC',
        public_url: 'https://example.invalid/file',
        customer_url: null,
        created_at: new Date('2026-01-01T12:00:00Z'),
    });
    beforeEach(async () => {
        vi.stubEnv('ENTERPRISE_UPSTREAM_ENC_KEY', 'a'.repeat(64));
        const { encryptSecret } = await import('@/lib/enterprise/crypto');
        db.enterpriseUpstreamKey.findUnique.mockResolvedValue({
            deleted_at: null,
            upstream_key_enc: encryptSecret('example'),
        });
    });
    afterEach(() => vi.unstubAllEnvs());

    it.each(['ListAssets', 'ListAssetGroups'])(
        '%s 支持两种分页、末页无令牌，游标绑定账号、操作和筛选项',
        async (action) => {
            const table = action === 'ListAssets' ? db.enterpriseAsset : db.enterpriseAssetGroup;
            table.findMany.mockResolvedValueOnce([row('b'), row('a')]).mockResolvedValueOnce([row('a')]);
            const first = (await (await POST(req(action, { Filter, MaxResults: 1 }))).json()).Result;
            expect(first).toEqual({ Items: [expect.objectContaining({ Id: 'b' })], NextToken: expect.any(String) });
            expect(table.findMany).toHaveBeenCalledWith(
                expect.objectContaining({ take: 2, orderBy: [{ created_at: 'desc' }, { id: 'desc' }] }),
            );
            const NextToken = first.NextToken;
            const second = (await (await POST(req(action, { Filter, NextToken }))).json()).Result;
            expect(second).toEqual({ Items: [expect.objectContaining({ Id: 'a' })] });
            expect(table.findMany).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    take: 11,
                    where: expect.objectContaining({
                        user_id: 'u1',
                        AND: [
                            {
                                OR: [
                                    { created_at: { lt: row('b').created_at } },
                                    { created_at: row('b').created_at, id: { lt: 'b' } },
                                ],
                            },
                        ],
                    }),
                }),
            );
            expect(table.count).not.toHaveBeenCalled();
            expect((await POST(req(action, { Filter: { ...Filter, Name: 'different' }, NextToken }))).status).toBe(400);
            expect(
                (await POST(req(action === 'ListAssets' ? 'ListAssetGroups' : 'ListAssets', { Filter, NextToken })))
                    .status,
            ).toBe(400);
            resolveEnterpriseAuth.mockResolvedValueOnce({
                ok: true,
                customer: { ...CUSTOMER.customer, userId: 'other' },
            });
            expect((await POST(req(action, { Filter, NextToken }))).status).toBe(400);
            expect(table.findMany).toHaveBeenCalledTimes(2);
            table.count.mockResolvedValueOnce(2);
            table.findMany.mockResolvedValueOnce([row('a')]);
            const numbered = await POST(req(action, { Filter, PageNumber: 2, PageSize: 1 }));
            expect((await numbered.json()).Result).toEqual({
                Items: [expect.objectContaining({ Id: 'a' })],
                PageNumber: 2,
                PageSize: 1,
                TotalCount: 2,
            });
        },
    );

    it.each(['ListAssets', 'ListAssetGroups'])('%s 无效参数只有错误和请求号，不返回结果', async (action) => {
        for (const body of [
            {},
            { Filter: {} },
            { Filter, PageSize: 5 },
            { Filter, PageNumber: 1 },
            { Filter, PageNumber: 201, PageSize: 100 },
            { Filter, MaxResults: 0 },
            { Filter, MaxResults: 101 },
            { Filter, MaxResults: 1.5 },
            { Filter, NextToken: 'bogus' },
            { Filter, MaxResults: 10, PageNumber: 1, PageSize: 10 },
            { Filter, NextToken: 'bad', PageNumber: 1, PageSize: 10 },
            { Filter: { GroupType: 'AIGC', GroupIds: [null] } },
        ]) {
            const res = await POST(req(action, body));
            expect(res.status).toBe(400);
            const json = await res.json();
            expect(json.ResponseMetadata.RequestId).toBeTruthy();
            expect(json.ResponseMetadata.Error.Code).toBeTruthy();
            expect(json.ResponseMetadata.Error.Message).toBeTruthy();
            expect(json).not.toHaveProperty('Result');
        }
        expect(db.enterpriseAssetGroup.findMany).not.toHaveBeenCalled();
        expect(db.enterpriseAsset.findMany).not.toHaveBeenCalled();
    });

    it('字段大小写错误先于写入与已关闭的认证服务检查', async () => {
        const params = { AssetType: 'Image', URL: 'https://example.invalid/1.jpg' };
        for (const key of ['group_id', 'groupId', 'asset_type', 'url']) {
            const res = await POST(req('CreateAsset', { ...params, [key]: 'bad' }));
            expect(res.status).toBe(400);
            expect(await res.json()).not.toHaveProperty('Result');
        }
        expect((await POST(req('GetVisualValidateResult', { byted_token: 'wrong' }))).status).toBe(400);
        expect(fetchAssetFromUrl).not.toHaveBeenCalled();
        expect(storeAsset).not.toHaveBeenCalled();
    });

    it('混合修改不可变的媒体字段被完整拒绝', async () => {
        const res = await POST(
            req('UpdateAsset', {
                Id: 'asset-x',
                Name: 'new',
                GroupId: 'group-b',
                AssetType: 'Video',
                URL: 'https://example.invalid/x',
            }),
        );
        expect(res.status).toBe(400);
        expect(db.enterpriseAsset.updateMany).not.toHaveBeenCalled();
    });
    it('严格模式创建的组固化删除规则，存量组保持解组', async () => {
        db.enterpriseAssetGroup.create.mockImplementation(({ data }) => Promise.resolve(data));
        await POST(req('CreateAssetGroup', { Name: 'g' }));
        expect(db.enterpriseAssetGroup.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ cascade_delete: true }),
        });
        db.$transaction.mockImplementationOnce((fn) => fn(db));
        db.$queryRaw.mockResolvedValueOnce([{ cascade_delete: false }]);
        expect((await POST(req('DeleteAssetGroup', { Id: 'old' }))).status).toBe(200);
        expect(db.enterpriseAsset.updateMany).toHaveBeenCalledWith({
            where: { group_id: 'old', user_id: 'u1' },
            data: { group_id: null },
        });
    });
});
