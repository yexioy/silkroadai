/**
 * 独立门户 /v1 处理器单测:分发白名单 / 鉴权 / 余额门 / 任务落库(fail closed)/ 轮询 IDOR + 扣费。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const {
    db,
    resolveEnterpriseAuth,
    getUpstreamKeyForUser,
    submitVideoWithKey,
    pollVideoWithKey,
    submitVolcVideo,
    pollVolcVideo,
    estimateEnterpriseCostCny,
    chargeEnterpriseVideoTask,
} = vi.hoisted(() => ({
    db: {
        seedanceVideoTask: {
            create: vi.fn(),
            findUnique: vi.fn(),
            update: vi.fn(),
            updateMany: vi.fn(),
            delete: vi.fn(async () => ({})),
        },
        account: { findUnique: vi.fn() },
        enterpriseRequestLog: { create: vi.fn(async () => ({})) },
    },
    resolveEnterpriseAuth: vi.fn(),
    getUpstreamKeyForUser: vi.fn(),
    submitVideoWithKey: vi.fn(),
    pollVideoWithKey: vi.fn(),
    submitVolcVideo: vi.fn(),
    pollVolcVideo: vi.fn(),
    estimateEnterpriseCostCny: vi.fn(),
    chargeEnterpriseVideoTask: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ prisma: db }));
// callerHasVolc:鉴权前的「调用方是不是 volc 客户」探测(决定火山原生模型名按哪个渠道解释)。
// 缺省 false = 按 cn 解释,与既有用例的期望一致;需要 volc 语义的用例自行 mockResolvedValue(true)。
const { callerHasVolc } = vi.hoisted(() => ({ callerHasVolc: vi.fn(async () => false) }));
vi.mock('../keys', () => ({ resolveEnterpriseAuth, getUpstreamKeyForUser, callerHasVolc }));
const { toUpstreamId } = vi.hoisted(() => ({ toUpstreamId: vi.fn(async (id: string) => id) }));
vi.mock('../volc-id-map', () => ({ toUpstreamId }));
const { uploadImage } = vi.hoisted(() => ({
    uploadImage: vi.fn(async (key: string) => `https://images.silkroadai.io/${key}.jpg`),
}));
vi.mock('@/lib/r2/client', () => ({ uploadImage }));
const { cancelVideoWithKey } = vi.hoisted(() => ({ cancelVideoWithKey: vi.fn(async () => new Response(null)) }));
vi.mock('@/lib/seedance/cn-adapter', async (importOriginal) => {
    const mod = await importOriginal<typeof import('@/lib/seedance/cn-adapter')>();
    return { ...mod, submitVideoWithKey, pollVideoWithKey, cancelVideoWithKey };
});
vi.mock('@/lib/seedance/volc-adapter', async (importOriginal) => {
    const mod = await importOriginal<typeof import('@/lib/seedance/volc-adapter')>();
    return { ...mod, submitVolcVideo, pollVolcVideo };
});
vi.mock('../billing', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../billing')>();
    return { ...mod, estimateEnterpriseCostCny, chargeEnterpriseVideoTask };
});
const { resolveAssetRefs } = vi.hoisted(() => ({ resolveAssetRefs: vi.fn() }));
vi.mock('../assets', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../assets')>();
    return { ...mod, resolveAssetRefs };
});
// 成片探测要打真实网络 → 一律 mock;缺省探不到(null),需要实测值的用例自行 mockResolvedValue。
const { probeVideoMeta } = vi.hoisted(() => ({ probeVideoMeta: vi.fn() }));
vi.mock('../video-probe', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../video-probe')>();
    return { ...mod, probeVideoMeta };
});
import { AssetError } from '../assets';

import { handleEnterpriseArkV3, handleEnterpriseV1, isEnterpriseFlavor } from '../proxy';
import { __resetPollCache } from '../poll-cache';

const CUSTOMER = { userId: 'u1', tenantId: null, keyId: 'k1', region: 'cn', upstreamKey: 'sk-upstream-u1' };

function req(method: string, url: string, body?: unknown): NextRequest {
    return new NextRequest(`http://128.241.232.23${url}`, {
        method,
        headers: { authorization: 'Bearer sk-ent-' + 'a'.repeat(48), 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    __resetPollCache();
    resolveEnterpriseAuth.mockResolvedValue({ ok: true, customer: CUSTOMER });
    db.account.findUnique.mockResolvedValue({ balance_cny: '100' });
    estimateEnterpriseCostCny.mockResolvedValue(4.26);
    db.seedanceVideoTask.create.mockResolvedValue({});
    db.seedanceVideoTask.update.mockResolvedValue({});
    resolveAssetRefs.mockImplementation((body: Record<string, unknown>) => Promise.resolve(body));
    getUpstreamKeyForUser.mockResolvedValue('sk-upstream-by-region');
    probeVideoMeta.mockResolvedValue(null);
});

describe('企业火山 Seedance 2.6', () => {
    const path = '/contents/generations/tasks';
    const model = 'doubao-seedance-2-6-261215';
    const content = [{ type: 'text', text: '云海' }];
    const submit = (extra: Record<string, unknown>) =>
        handleEnterpriseArkV3(req('POST', '/api/v3' + path, { model, content, ...extra }), path);
    const video = { type: 'video_url', role: 'reference_video', video_url: { url: 'https://example.org/clip.mp4' } };
    const audio = { type: 'audio_url', role: 'reference_audio', audio_url: { url: 'https://example.org/a.mp3' } };
    const image = { type: 'image_url', role: 'reference_image', image_url: { url: 'https://example.org/ref.jpg' } };
    beforeEach(() => {
        resolveEnterpriseAuth.mockResolvedValue({ ok: true, customer: { ...CUSTOMER, region: 'volc' } });
        submitVolcVideo.mockImplementation(async () =>
            NextResponse.json({ id: 'cgt-26', task_id: 'cgt-26', status: 'queued' }),
        );
    });

    it.each([
        { frames: 30 },
        { frames: 21 },
        { frames: 725 },
        { frames: '29' },
        { frames: 25.5 },
        { service_tier: 'flex' },
        ...['asset://', 'ASSET://  ', 'asset://group-20260101000000-012345', 'asset://asset-missing'].map((url) => ({
            content: [{ ...image, image_url: { url } }],
        })),
    ])('不支持的参数或素材同步拒绝并返回可检索请求号 %#', async (extra) => {
        callerHasVolc.mockResolvedValueOnce(true);
        const response = await submit(extra);
        const json = await response.json();
        expect(response.status).toBe(400);
        expect(json.error.code).toBeTruthy();
        expect(json.error.message).toBeTruthy();
        expect(json.request_id).toBeTruthy();
        expect(json.RequestId).toBe(json.request_id);
        expect(json.ResponseMetadata).toEqual({
            RequestId: json.request_id,
            Error: { Code: json.error.code, Message: json.error.message },
        });
        expect(response.headers.get('x-request-id')).toBe(json.request_id);
        expect(json).not.toHaveProperty('id');
        expect(json).not.toHaveProperty('task_id');
        expect(submitVolcVideo).not.toHaveBeenCalled();
        expect(db.seedanceVideoTask.create).not.toHaveBeenCalled();
        expect(estimateEnterpriseCostCny).not.toHaveBeenCalled();
        await vi.waitFor(() =>
            expect(db.enterpriseRequestLog.create).toHaveBeenCalledWith({
                data: expect.objectContaining({ id: json.request_id, http_status: 400 }),
            }),
        );
    });

    it('空素材引用重复提交时，每个请求单独生成可追踪的 RequestId', async () => {
        callerHasVolc.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
        const input = {
            duration: 5,
            ratio: '16:9',
            content: [...content, { ...image, image_url: { url: 'asset://' } }],
        };
        const responses = await Promise.all([submit(input), submit(input)]);
        const ids = await Promise.all(
            responses.map(async (response) => {
                expect(response.status).toBe(400);
                const body = await response.json();
                expect(body.error.code).toBe('invalid_request');
                expect(body.RequestId).toBeTruthy();
                expect(body.ResponseMetadata.RequestId).toBe(body.RequestId);
                expect(response.headers.get('x-request-id')).toBe(body.RequestId);
                return body.RequestId;
            }),
        );
        expect(new Set(ids).size).toBe(2);
        expect(submitVolcVideo).not.toHaveBeenCalled();
        expect(db.seedanceVideoTask.create).not.toHaveBeenCalled();
    });

    it('v1 校验错误保留原有响应格式', async () => {
        const r = await handleEnterpriseV1(req('POST', '/v1/video/generations', {}), '/video/generations');
        expect(r.status).toBe(400);
        const body = await r.json();
        expect(body.request_id).toBeTruthy();
        expect(body).not.toHaveProperty('RequestId');
        expect(body).not.toHaveProperty('ResponseMetadata');
    });

    it('2.6 短名、合法帧数与默认服务档位正常提交', async () => {
        callerHasVolc.mockResolvedValueOnce(true);
        const res = await submit({ model: 'doubao-seedance-2-6', frames: 121, service_tier: 'default' });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ id: 'cgt-26', upstream_id: 'cgt-26' });
        expect(submitVolcVideo).toHaveBeenCalledWith(
            expect.objectContaining({ frames: 121 }),
            expect.objectContaining({ clientModel: 'doubao-seedance-2.6' }),
        );
    });

    it('纯音频参考，省略时长时按 30s 预估，提交和落库均为 -1', async () => {
        const r = await submit({ content: [audio] });
        expect(r.status).toBe(200);
        expect(resolveEnterpriseAuth).toHaveBeenCalledWith(expect.anything(), 'volc');
        expect(estimateEnterpriseCostCny).toHaveBeenCalledWith('u1', '720p', 30, false, '2.5', 'volc');
        expect(submitVolcVideo).toHaveBeenCalledWith(
            expect.objectContaining({ content: [audio] }),
            expect.objectContaining({ clientModel: 'doubao-seedance-2.6', duration: -1, resolution: '720p' }),
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ model: 'doubao-seedance-2.6', duration: -1 }),
        });
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('支持 4k / 30 秒及 30 图、10 视频、10 音频，含视频计价', async () => {
        const r = await submit({
            resolution: '4K',
            duration: 30,
            content: [...Array(30).fill(image), ...Array(10).fill(video), ...Array(10).fill(audio)],
        });
        expect(r.status).toBe(200);
        expect(estimateEnterpriseCostCny).toHaveBeenCalledWith('u1', '4k', 30, true, '2.5', 'volc');
        expect(submitVolcVideo).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ duration: 30, resolution: '4k' }),
        );
    });

    it('使用已归属的门户素材生成编辑视频，保留任务类型', async () => {
        const url = 'asset://asset-20261221110101-012345';
        const data = {
            content: [{ ...video, video_url: { url } }],
            omni_reference_task_type: 'edit',
            resolution: '1080p',
        };
        resolveAssetRefs.mockImplementationOnce(async (b) => ({ ...b, content: [video] }));
        expect((await submit(data)).status).toBe(200);
        expect(resolveAssetRefs).toHaveBeenCalledWith(expect.objectContaining(data), 'u1', undefined);
        expect(toUpstreamId).not.toHaveBeenCalled();
        expect(submitVolcVideo).toHaveBeenCalledWith(
            expect.objectContaining({ content: [video], omni_reference_task_type: 'edit' }),
            expect.objectContaining({ duration: -1, resolution: '1080p' }),
        );
    });

    it('v1 顶层素材和 prompt 都实际进入 content，含视频按 2.5 视频档预估', async () => {
        const r = await handleEnterpriseV1(
            req('POST', '/v1/videos', {
                model,
                prompt: '云海',
                images: [image.image_url.url],
                reference_videos: [video.video_url.url],
                audios: [audio.audio_url.url],
                duration: 4,
            }),
            '/videos',
        );
        expect(r.status).toBe(200);
        expect(submitVolcVideo.mock.calls[0][0]).toEqual({
            model: 'doubao-seedance-2.6',
            content: [...content, image, video, audio],
            duration: 4,
        });
        expect(estimateEnterpriseCostCny).toHaveBeenCalledWith('u1', '720p', 4, true, '2.5', 'volc');
    });

    it('单个 video_url 也参与含视频计价和实际转发', async () => {
        expect((await submit({ video_url: video.video_url, duration: 5 })).status).toBe(200);
        expect(submitVolcVideo.mock.calls[0][0].content).toEqual([...content, video]);
        expect(estimateEnterpriseCostCny).toHaveBeenCalledWith('u1', '720p', 5, true, '2.5', 'volc');
    });

    it('v1 接受点分别名与提示词时长，只有火山客户的 v1 列表新增 2.6', async () => {
        callerHasVolc.mockResolvedValueOnce(true);
        const list = await handleEnterpriseV1(req('GET', '/v1/models'), '/models');
        expect((await list.json()).data).toContainEqual(expect.objectContaining({ id: model }));
        const r = await handleEnterpriseV1(
            req('POST', '/v1/videos', { model: 'doubao-seedance-2.6', prompt: '云海 --duration 8' }),
            '/videos',
        );
        expect(r.status).toBe(200);
        expect(submitVolcVideo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ duration: 8 }));
    });

    it.each([
        { omni_reference_task_type: 'bad' },
        { resolution: '480p' },
        { duration: 31 },
        { duration: 3 },
        { draft: true },
        { content: [{ type: 'draft_task', draft_task: { id: 'cgt-25' } }] },
        { model: 'doubao-seedance-2-6-flash-261215' },
        { content: Array(31).fill(image) },
        { content: Array(11).fill(video) },
        { content: Array(11).fill(audio) },
        { content: [{ ...image, role: 'first_frame' }], ratio: '16:9' },
        { omni_reference_task_type: 'edit', content: [video], duration: 4 },
        { omni_reference_task_type: 'extend', content: [video], ratio: '1:1' },
        { omni_reference_task_type: 'extend' },
        { content: [{ ...image, image_url: { url: 'asset://9999' } }] },
    ])('拒绝不支持的参数或非本账号素材 #%#', async (extra) => {
        expect((await submit(extra)).status).toBe(400);
        expect(submitVolcVideo).not.toHaveBeenCalled();
        expect(submitVideoWithKey).not.toHaveBeenCalled();
        expect(db.seedanceVideoTask.create).not.toHaveBeenCalled();
    });
});

describe('火山渠道(volc)路由', () => {
    it('model doubao-seedance-2.0 → 走 volc 适配器(不走 cn),任务落库 resolution 参数化', async () => {
        submitVolcVideo.mockResolvedValue(NextResponse.json({ id: 'task_v1', task_id: 'task_v1', status: 'queued' }));
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.0',
                prompt: '一只猫',
                resolution: '1080p',
            }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVolcVideo).toHaveBeenCalledWith(expect.objectContaining({ prompt: '一只猫' }), {
            clientModel: 'doubao-seedance-2.0',
            resolution: '1080p',
            duration: 5,
        });
        expect(submitVideoWithKey).not.toHaveBeenCalled();
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                id: 'task_v1',
                model: 'doubao-seedance-2.0',
                tier: 'enterprise-portal',
                resolution: '1080p',
            }),
        });
    });

    it('volc 提交:content 里的 asset:// 前缀不剥(上游契约整串 asset://<id>,剥了必 400)', async () => {
        submitVolcVideo.mockResolvedValue(NextResponse.json({ id: 'cgt-a1', task_id: 'cgt-a1', status: 'queued' }));
        const content = [
            { type: 'text', text: '让画面动起来' },
            { type: 'image_url', image_url: { url: 'asset://asset-20260803095838-5n989' }, role: 'first_frame' },
        ];
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'doubao-seedance-2.0', content, resolution: '720p' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVolcVideo).toHaveBeenCalledWith(expect.objectContaining({ content }), {
            clientModel: 'doubao-seedance-2.0',
            resolution: '720p',
            duration: 5,
        });
        // volc 走【混合解析】(lenient):平台素材换直链,认不出的 asset:// 原样透传(mock 原样返回)
        expect(resolveAssetRefs).toHaveBeenCalledWith(expect.anything(), 'u1', { lenient: true });
    });

    it('volc 支持 480p(2026-08-03 开放):透传适配器 + 任务落库 480p', async () => {
        submitVolcVideo.mockResolvedValue(NextResponse.json({ id: 'task_v2', task_id: 'task_v2', status: 'queued' }));
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.0',
                prompt: '一只猫',
                resolution: '480p',
            }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVolcVideo).toHaveBeenCalledWith(expect.objectContaining({ prompt: '一只猫' }), {
            clientModel: 'doubao-seedance-2.0',
            resolution: '480p',
            duration: 5,
        });
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ model: 'doubao-seedance-2.0', resolution: '480p' }),
        });
    });

    it('volc 支持 4-15 任意整数秒(2026-08-03 开放):7 秒透传适配器 + 落库', async () => {
        submitVolcVideo.mockResolvedValue(NextResponse.json({ id: 'task_d7', task_id: 'task_d7', status: 'queued' }));
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'doubao-seedance-2.0', prompt: 'x', duration: 7 }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVolcVideo).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ resolution: '720p', duration: 7 }),
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ duration: 7 }),
        });
    });

    it('volc duration 边界:4 和 15 接受,3 / 16 / 7.5 → 400;缺省 = 5', async () => {
        submitVolcVideo.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'task_db', task_id: 'task_db', status: 'queued' })),
        );
        for (const ok of [4, 15]) {
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model: 'doubao-seedance-2.0', prompt: 'x', duration: ok }),
                '/video/generations',
            );
            expect(res.status).toBe(200);
            expect(submitVolcVideo).toHaveBeenLastCalledWith(
                expect.anything(),
                expect.objectContaining({ resolution: '720p', duration: ok }),
            );
        }
        for (const bad of [3, 16, 7.5]) {
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model: 'doubao-seedance-2.0', prompt: 'x', duration: bad }),
                '/video/generations',
            );
            expect(res.status).toBe(400);
            const body = await res.json();
            expect(body.error.message).toContain('4-15');
        }
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'doubao-seedance-2.0', prompt: 'x' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVolcVideo).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ resolution: '720p', duration: 5 }),
        );
    });

    it('cn/global 渠道也开 4-15(2026-08-03 探测):7 秒落库 7;3 秒 → 400', async () => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-d1', task_id: 'cgt-d1', status: 'queued' })),
        );
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0', prompt: 'x', duration: 7 }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ duration: 7 }),
        });
        const bad = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0-global', prompt: 'x', duration: 3 }),
            '/video/generations',
        );
        expect(bad.status).toBe(400);
        const body = await bad.json();
        expect(body.error.message).toContain('4-15');
    });

    it('seedance 2.5 系 duration 上限 30(4-30):16/30 接受落库,31 → 400 文案含 4-30', async () => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-25', task_id: 'cgt-25', status: 'queued' })),
        );
        for (const ok of [16, 30]) {
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', {
                    model: 'seedance-2-5',
                    prompt: 'x',
                    resolution: '720p',
                    duration: ok,
                }),
                '/video/generations',
            );
            expect(res.status).toBe(200);
            expect(db.seedanceVideoTask.create).toHaveBeenLastCalledWith({
                data: expect.objectContaining({ duration: ok }),
            });
        }
        const bad = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-5',
                prompt: 'x',
                resolution: '720p',
                duration: 31,
            }),
            '/video/generations',
        );
        expect(bad.status).toBe(400);
        const body = await bad.json();
        expect(body.error.message).toContain('4-30');
    });

    it('duration=-1(智能时长)接受并落库 -1(余额门按上限估价,不 400)', async () => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-neg1', task_id: 'cgt-neg1', status: 'queued' })),
        );
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-5',
                prompt: 'x',
                resolution: '720p',
                duration: -1,
            }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(db.seedanceVideoTask.create).toHaveBeenLastCalledWith({
            data: expect.objectContaining({ duration: -1 }),
        });
    });

    it('volc 非法 resolution(360p)→ 400,错误文案含 480p 白名单', async () => {
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.0',
                prompt: 'x',
                resolution: '360p',
            }),
            '/video/generations',
        );
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.message).toContain('480p');
        expect(submitVolcVideo).not.toHaveBeenCalled();
    });

    it('480p 全线开放(2026-08-03):cn 短名 seedance-2-0 传 480p → 长名 seedance2.0-pro-480p', async () => {
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-p480', task_id: 'cgt-p480', status: 'queued' }),
        );
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0', prompt: 'x', resolution: '480p' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.0-pro-480p' }),
            expect.any(String),
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ model: 'seedance-2-0', resolution: '480p' }),
        });
    });

    it('promax-fast 仅 720p(2026-10-23 换回 artsmcp intl):720p → seedance2.0-promax-fast-720p;480p / 1080p → 400 不打上游', async () => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-pm720', task_id: 'cgt-pm720', status: 'queued' })),
        );
        const ok = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-0-promax-fast',
                prompt: 'x',
                resolution: '720p',
            }),
            '/video/generations',
        );
        expect(ok.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.0-promax-fast-720p' }),
            expect.any(String),
        );
        for (const resolution of ['480p', '1080p']) {
            submitVideoWithKey.mockClear();
            const bad = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model: 'seedance-2-0-promax-fast', prompt: 'x', resolution }),
                '/video/generations',
            );
            expect(bad.status).toBe(400);
            expect(submitVideoWithKey).not.toHaveBeenCalled();
        }
    });

    it('seedance-2-5(国内版新代):720p → 长名 seedance2.5-720p,任务行存短名', async () => {
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-25a', task_id: 'cgt-25a', status: 'queued' }),
        );
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-5', prompt: 'x', resolution: '720p' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.5-720p' }),
            expect.any(String),
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ model: 'seedance-2-5', resolution: '720p' }),
        });
    });

    it('seedance-2-5 带参考图 + 1080p → -ref 长名(seedance2.5-1080p-ref)', async () => {
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-25b', task_id: 'cgt-25b', status: 'queued' }),
        );
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-5',
                prompt: 'x',
                resolution: '1080p',
                image: 'https://example.com/a.jpg',
            }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.5-1080p-ref' }),
            expect.any(String),
        );
    });

    it('seedance-2-5 480p(2026-09-07 开档,走原版 260628 上游):→ 长名 seedance2.5-480p', async () => {
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-25c', task_id: 'cgt-25c', status: 'queued' }),
        );
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-5', prompt: 'x', resolution: '480p' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.5-480p' }),
            expect.any(String),
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ model: 'seedance-2-5', resolution: '480p' }),
        });
    });

    it('seedance-2-5 4k(2026-11-19 开档):→ 长名 seedance2.5-4k,带参考图 → seedance2.5-4k-ref', async () => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 't25-4k', task_id: 't25-4k', status: 'queued' })),
        );
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-5', prompt: 'x', resolution: '4k' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.5-4k' }),
            expect.anything(),
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ model: 'seedance-2-5', resolution: '4k' }),
        });
        submitVideoWithKey.mockClear();
        await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-5',
                prompt: 'x',
                resolution: '4k',
                images: ['https://cdn/a.jpg'],
            }),
            '/video/generations',
        );
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.5-4k-ref' }),
            expect.anything(),
        );
    });

    it('seedance-2-5-flash(2026-11-19):480p / 720p → 长名 seedance2.5-flash-{res}[-ref],任务行存短名', async () => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 't25f', task_id: 't25f', status: 'queued' })),
        );
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-5-flash', prompt: 'x', resolution: '480p' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.5-flash-480p' }),
            expect.anything(),
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ model: 'seedance-2-5-flash', resolution: '480p' }),
        });
        submitVideoWithKey.mockClear();
        // 缺省分辨率 720p + 带参考图 → -ref
        await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-5-flash',
                prompt: 'x',
                images: ['https://cdn/a.jpg'],
            }),
            '/video/generations',
        );
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.5-flash-720p-ref' }),
            expect.anything(),
        );
    });

    it('seedance-2-5-flash:1080p / 4k / draft:true → 400,不打上游', async () => {
        for (const extra of [{ resolution: '1080p' }, { resolution: '4k' }, { draft: true }]) {
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model: 'seedance-2-5-flash', prompt: 'x', ...extra }),
                '/video/generations',
            );
            expect(res.status).toBe(400);
        }
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('seedance-2-5-flash 时长上限 30(同 2.5):30 接受,31 → 400', async () => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 't25f-d', task_id: 't25f-d', status: 'queued' })),
        );
        const ok = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-5-flash', prompt: 'x', duration: 30 }),
            '/video/generations',
        );
        expect(ok.status).toBe(200);
        const bad = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-5-flash', prompt: 'x', duration: 31 }),
            '/video/generations',
        );
        expect(bad.status).toBe(400);
    });

    it('proMax 2.5 仍无 4k(与 global 2.5 共用 variant,按 region 拦):传 4k → 400,不打上游', async () => {
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-5-promax', prompt: 'x', resolution: '4k' }),
            '/video/generations',
        );
        expect(res.status).toBe(400);
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('callback_url(2026-10-19):合法公网 URL 落库 pending + 入口形;不转发给适配器;私网/非法 → 400 不建任务', async () => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-cb', task_id: 'cgt-cb', status: 'queued' })),
        );
        const ok = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-0',
                prompt: 'x',
                resolution: '720p',
                callback_url: 'https://webhook.site/abc',
            }),
            '/video/generations',
        );
        expect(ok.status).toBe(200);
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                id: 'cgt-cb',
                callback_url: 'https://webhook.site/abc',
                callback_format: 'v1',
                callback_status: 'pending',
            }),
        });
        for (const bad of ['http://127.0.0.1/cb', 'ftp://x/cb', 'nope']) {
            submitVideoWithKey.mockClear();
            db.seedanceVideoTask.create.mockClear();
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model: 'seedance-2-0', prompt: 'x', callback_url: bad }),
                '/video/generations',
            );
            expect(res.status).toBe(400);
            expect(((await res.json()) as { error: { message: string } }).error.message).toContain('callback_url');
            expect(submitVideoWithKey).not.toHaveBeenCalled();
            expect(db.seedanceVideoTask.create).not.toHaveBeenCalled();
        }
        // 没传 → 三列 null
        db.seedanceVideoTask.create.mockClear();
        await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0', prompt: 'x' }),
            '/video/generations',
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ callback_url: null, callback_format: null, callback_status: null }),
        });
    });

    it('global fast/mini 1080p 下架(2026-10-19,artsmcp key 失效):→ 400 带指引,不打上游;pro 1080p 仍放行', async () => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-g1080', task_id: 'cgt-g1080', status: 'queued' })),
        );
        for (const model of ['seedance-2-0-global-fast', 'seedance-2-0-global-mini']) {
            submitVideoWithKey.mockClear();
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model, prompt: 'x', resolution: '1080p' }),
                '/video/generations',
            );
            expect(res.status).toBe(400);
            expect(((await res.json()) as { error: { message: string } }).error.message).toContain(
                '仅支持 480p / 720p',
            );
            expect(submitVideoWithKey).not.toHaveBeenCalled();
        }
        const ok = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0-global', prompt: 'x', resolution: '1080p' }),
            '/video/generations',
        );
        expect(ok.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.0-global-pro-1080p' }),
            expect.any(String),
        );
    });

    it('tools 快失败(2026-10-19;10-23 起仅 global):global 2.0 pro / fast 带非空 tools → 400 不打上游;mini / 2.5 / proMax / 空数组放行', async () => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-tl', task_id: 'cgt-tl', status: 'queued' })),
        );
        const tools = [{ type: 'web_search' }];
        for (const model of ['seedance-2-0-global', 'seedance-2-0-global-fast']) {
            submitVideoWithKey.mockClear();
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model, prompt: 'x', resolution: '720p', tools }),
                '/video/generations',
            );
            expect(res.status).toBe(400);
            expect(((await res.json()) as { error: { message: string } }).error.message).toContain('tools');
            expect(submitVideoWithKey).not.toHaveBeenCalled();
        }
        for (const [model, extra] of [
            ['seedance-2-0-global-mini', { tools }],
            ['seedance-2-5-global', { tools }],
            ['seedance-2-0-promax', { tools }], // proMax 2026-10-23 换回 artsmcp:tools 原样透传,不拦
            ['seedance-2-0-promax-fast', { tools }],
            ['seedance-2-0-promax-mini', { tools }],
            ['seedance-2-0-global', { tools: [] }], // 空数组 = 没传
        ] as Array<[string, Record<string, unknown>]>) {
            submitVideoWithKey.mockClear();
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model, prompt: 'x', resolution: '720p', ...extra }),
                '/video/generations',
            );
            expect(res.status).toBe(200);
            expect(submitVideoWithKey).toHaveBeenCalledTimes(1);
        }
    });

    it('global 480p 开放(2026-10-17 换 service-inference.ai 上游):三变体 480p → 对应长名放行', async () => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-g480', task_id: 'cgt-g480', status: 'queued' })),
        );
        for (const [model, long] of [
            ['seedance-2-0-global', 'seedance2.0-global-pro-480p'],
            ['seedance-2-0-global-fast', 'seedance2.0-global-fast-480p'],
            ['seedance-2-0-global-mini', 'seedance2.0-global-mini-480p'],
        ]) {
            submitVideoWithKey.mockClear();
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model, prompt: 'x', resolution: '480p' }),
                '/video/generations',
            );
            expect(res.status).toBe(200);
            expect(submitVideoWithKey).toHaveBeenCalledWith(
                expect.objectContaining({ model: long }),
                expect.any(String),
            );
        }
    });

    it('非 volc 提交仍剥 asset:// 前缀(resolveAssetRefs 收到裸 id)', async () => {
        submitVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-c1', task_id: 'cgt-c1', status: 'queued' }));
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-0',
                content: [
                    { type: 'text', text: 'x' },
                    { type: 'image_url', image_url: { url: 'asset://asset-1' }, role: 'first_frame' },
                ],
                resolution: '720p',
            }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        const passed = resolveAssetRefs.mock.calls[0][0] as {
            content: Array<{ image_url?: { url: string } }>;
        };
        expect(passed.content[1].image_url?.url).toBe('asset-1');
    });
});

describe('isEnterpriseFlavor', () => {
    it('只在 PORTAL_FLAVOR=seedance-enterprise 时为 true', () => {
        delete process.env.PORTAL_FLAVOR;
        expect(isEnterpriseFlavor()).toBe(false);
        process.env.PORTAL_FLAVOR = 'seedance-enterprise';
        expect(isEnterpriseFlavor()).toBe(true);
        delete process.env.PORTAL_FLAVOR;
    });
});

describe('分发白名单', () => {
    it('GET /models → 13 个归一短名(国内 3 + 2.5 + 2.5 flash + global 3 + global 2.5 + promax 3 + promax 2.5)', async () => {
        const res = await handleEnterpriseV1(req('GET', '/v1/models'), '/models');
        const j = (await res.json()) as { data: Array<{ id: string }> };
        expect(res.status).toBe(200);
        expect(j.data.map((m) => m.id)).toEqual([
            'seedance-2-0',
            'seedance-2-0-fast',
            'seedance-2-0-mini',
            'seedance-2-5',
            'seedance-2-5-flash',
            'seedance-2-0-global',
            'seedance-2-0-global-fast',
            'seedance-2-0-global-mini',
            'seedance-2-5-global',
            'seedance-2-0-promax',
            'seedance-2-0-promax-fast',
            'seedance-2-0-promax-mini',
            'seedance-2-5-promax',
        ]);
    });

    it('白名单外路径(/chat/completions 等)→ 404', async () => {
        for (const [method, path] of [
            ['POST', '/chat/completions'],
            ['POST', '/images/generations'],
            ['GET', '/balance'],
        ] as const) {
            const res = await handleEnterpriseV1(req(method, `/v1${path}`, method === 'GET' ? undefined : {}), path);
            expect(res.status).toBe(404);
        }
    });
});

describe('提交', () => {
    const goodBody = { model: 'seedance2.0-pro-720p', prompt: '一只猫' };

    it('key 无效 → 401 透传 resolve 结果', async () => {
        resolveEnterpriseAuth.mockResolvedValue({
            ok: false,
            status: 401,
            code: 'invalid_api_key',
            message: 'invalid or inactive API key',
        });
        const res = await handleEnterpriseV1(req('POST', '/v1/video/generations', goodBody), '/video/generations');
        expect(res.status).toBe(401);
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('未知模型 → 400,不打上游', async () => {
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'gpt-5.5', prompt: 'x' }),
            '/video/generations',
        );
        expect(res.status).toBe(400);
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('余额不足 → 402,不打上游', async () => {
        db.account.findUnique.mockResolvedValue({ balance_cny: '1.00' });
        estimateEnterpriseCostCny.mockResolvedValue(4.26);
        const res = await handleEnterpriseV1(req('POST', '/v1/video/generations', goodBody), '/video/generations');
        expect(res.status).toBe(402);
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('无 Account 行 = 余额 0 → 402', async () => {
        db.account.findUnique.mockResolvedValue(null);
        const res = await handleEnterpriseV1(req('POST', '/v1/video/generations', goodBody), '/video/generations');
        expect(res.status).toBe(402);
    });

    it('happy:用【客户独立上游 key】直调核心,任务落库 tier=enterprise-portal', async () => {
        submitVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-e1', task_id: 'cgt-e1', status: 'queued' }));
        const res = await handleEnterpriseV1(req('POST', '/v1/video/generations', goodBody), '/video/generations');
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.0-pro-720p' }),
            'Bearer sk-upstream-u1',
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                id: 'cgt-e1',
                user_id: 'u1',
                newapi_user_id: null,
                tier: 'enterprise-portal',
                resolution: '720p',
                has_video: false,
            }),
        });
    });

    it('上游失败 → 状态/体透传,不落任务', async () => {
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ error: { message: '账户余额不足5元' } }, { status: 403 }),
        );
        const res = await handleEnterpriseV1(req('POST', '/v1/video/generations', goodBody), '/video/generations');
        expect(res.status).toBe(403);
        expect(db.seedanceVideoTask.create).not.toHaveBeenCalled();
    });

    it('到达日志:每个提交(含后续 401 的)都记 submit received + client_request_id', async () => {
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        resolveEnterpriseAuth.mockResolvedValue({
            ok: false,
            status: 401,
            code: 'invalid_api_key',
            message: 'invalid or inactive API key',
        });
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { ...goodBody, client_request_id: 'cli-req-42' }),
            '/video/generations',
        );
        expect(res.status).toBe(401);
        expect(logSpy).toHaveBeenCalledWith(
            '[enterprise-proxy] submit received',
            expect.objectContaining({ client_request_id: 'cli-req-42', model: 'seedance2.0-pro-720p' }),
        );
        logSpy.mockRestore();
    });

    it('非 JSON body → 400 invalid_json + 留痕(以前无日志,对账盲区)', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const r = new NextRequest('http://128.241.232.23/v1/video/generations', {
            method: 'POST',
            headers: { authorization: 'Bearer sk-ent-' + 'a'.repeat(48), 'content-type': 'application/json' },
            body: '{broken',
        });
        const res = await handleEnterpriseV1(r, '/video/generations');
        expect(res.status).toBe(400);
        expect(warnSpy).toHaveBeenCalledWith(
            '[enterprise-proxy] submit body not JSON',
            expect.objectContaining({ bytes: 7 }),
        );
        warnSpy.mockRestore();
    });

    it('body 读失败(传输中断)→ 400 + 留痕,不打上游', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const r = req('POST', '/v1/video/generations', goodBody);
        vi.spyOn(r, 'text').mockRejectedValue(new Error('aborted'));
        const res = await handleEnterpriseV1(r, '/video/generations');
        expect(res.status).toBe(400);
        expect(warnSpy).toHaveBeenCalledWith(
            '[enterprise-proxy] submit body read failed(传输中断)',
            expect.objectContaining({ error: 'aborted' }),
        );
        expect(submitVideoWithKey).not.toHaveBeenCalled();
        warnSpy.mockRestore();
    });

    it('任务落库失败 → 503 fail closed(防生成了收不到钱)', async () => {
        submitVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-e2', status: 'queued' }));
        db.seedanceVideoTask.create.mockRejectedValue(new Error('db down'));
        const res = await handleEnterpriseV1(req('POST', '/v1/video/generations', goodBody), '/video/generations');
        expect(res.status).toBe(503);
    });

    it('P3 素材引用:resolveAssetRefs 替换后的 body 才发上游', async () => {
        const substituted = {
            model: 'seedance2.0-pro-720p-ref',
            prompt: '一只猫',
            images: ['https://r2/asset-1.png'],
        };
        resolveAssetRefs.mockResolvedValue(substituted);
        submitVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-e3', status: 'queued' }));
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance2.0-pro-720p-ref',
                prompt: '一只猫',
                images: ['asset-20260719120000-aaaaaa'],
            }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(resolveAssetRefs).toHaveBeenCalledWith(
            expect.objectContaining({ images: ['asset-20260719120000-aaaaaa'] }),
            'u1',
            undefined, // 非 volc:严格模式
        );
        expect(submitVideoWithKey).toHaveBeenCalledWith(substituted, 'Bearer sk-upstream-u1');
    });

    it('P3 素材引用非本人/不存在 → 400,不打上游', async () => {
        resolveAssetRefs.mockRejectedValue(new AssetError('AssetNotFound', '素材不存在: asset-x', 400));
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance2.0-pro-720p-ref', prompt: 'x', images: ['x'] }),
            '/video/generations',
        );
        expect(res.status).toBe(400);
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });
});

describe('归一短名(2026-07-20)', () => {
    beforeEach(() => {
        submitVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-u1', task_id: 'cgt-u1', status: 'queued' }));
    });

    it('seedance-2-0 默认 720p 文生:适配器收长名,任务行与响应回显短名', async () => {
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-u1', task_id: 'cgt-u1', model: 'seedance2.0-pro-720p', status: 'queued' }),
        );
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0', prompt: '一只猫' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.0-pro-720p' }),
            'Bearer sk-upstream-u1',
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ model: 'seedance-2-0', resolution: '720p' }),
        });
        expect(((await res.json()) as { model: string }).model).toBe('seedance-2-0');
    });

    it('global 短名(2026-07-23):鉴权带 region=global,适配器收 global 长名,回显短名', async () => {
        resolveEnterpriseAuth.mockResolvedValue({ ok: true, customer: { ...CUSTOMER, region: 'global' } });
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({
                id: 'cgt-g1',
                task_id: 'cgt-g1',
                model: 'seedance2.0-global-mini-720p',
                status: 'queued',
            }),
        );
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0-global-mini', prompt: '一只猫' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(resolveEnterpriseAuth).toHaveBeenCalledWith(expect.anything(), 'global');
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.0-global-mini-720p' }),
            'Bearer sk-upstream-u1',
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ model: 'seedance-2-0-global-mini', resolution: '720p' }),
        });
        expect(((await res.json()) as { model: string }).model).toBe('seedance-2-0-global-mini');
    });

    it('global 任务轮询:cn key → 403 region_mismatch;global key → pollVideoWithKey 带 global', async () => {
        const gTask = {
            id: 'cgt-g1',
            user_id: 'u1',
            tier: 'enterprise-portal',
            model: 'seedance-2-0-global',
            tokens: null,
            status: 'queued',
        };
        db.seedanceVideoTask.findUnique.mockResolvedValue(gTask);
        // cn key(默认 CUSTOMER)→ 403
        let res = await handleEnterpriseV1(req('GET', '/v1/video/generations/cgt-g1'), '/video/generations/cgt-g1');
        expect(res.status).toBe(403);
        expect(pollVideoWithKey).not.toHaveBeenCalled();
        // global key → 透传轮询,base 走海外
        resolveEnterpriseAuth.mockResolvedValue({ ok: true, customer: { ...CUSTOMER, region: 'global' } });
        pollVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-g1', status: 'in_progress', progress: 50 }));
        res = await handleEnterpriseV1(req('GET', '/v1/video/generations/cgt-g1'), '/video/generations/cgt-g1');
        expect(res.status).toBe(200);
        expect(pollVideoWithKey).toHaveBeenCalledWith('cgt-g1', 'Bearer sk-upstream-u1', 'global');
    });

    it('volc 任务轮询:AK/SK 默认 region=cn 也不误判 region_mismatch,走 pollVolcVideo', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({
            id: 'task_v9',
            user_id: 'u1',
            tier: 'enterprise-portal',
            model: 'doubao-seedance-2.0',
            tokens: null,
            status: 'queued',
        });
        pollVolcVideo.mockResolvedValue(NextResponse.json({ id: 'task_v9', status: 'in_progress', progress: 50 }));
        // CUSTOMER.region = 'cn'(AK/SK 账号级默认),但 volc 任务不应 403
        const res = await handleEnterpriseV1(req('GET', '/v1/video/generations/task_v9'), '/video/generations/task_v9');
        expect(res.status).toBe(200);
        expect(pollVolcVideo).toHaveBeenCalledWith('task_v9', undefined);
        expect(pollVideoWithKey).not.toHaveBeenCalled();
    });

    it('AK/SK 账号级轮询 volc 任务:客户 volc 行是真实 sk-inf- key → 按 volc 补加载并传给 pollVolcVideo(与提交一致)', async () => {
        // 2026-09-23 北京独立系统首日:客户用 AK/SK 提交 volc 任务,提交路径按模型渠道装载了客户的
        // volc 行(真实 sk-inf- key,任务建在客户自己的 service-inference 账号下);轮询路径 AK/SK
        // 的 cust.upstreamKey='' 且原代码只对非 volc 补加载 → 回落平台 env key → 上游 404 Task not found。
        resolveEnterpriseAuth.mockResolvedValue({
            ok: true,
            customer: { ...CUSTOMER, region: 'cn', upstreamKey: '', accountLevel: true },
        });
        getUpstreamKeyForUser.mockResolvedValueOnce('sk-inf-v1-customer-own-account');
        db.seedanceVideoTask.findUnique.mockResolvedValue({
            id: 'task_v10',
            user_id: 'u1',
            tier: 'enterprise-portal',
            model: 'doubao-seedance-2.5',
            tokens: null,
            status: 'queued',
        });
        pollVolcVideo.mockResolvedValue(NextResponse.json({ id: 'task_v10', status: 'in_progress', progress: 50 }));
        const res = await handleEnterpriseV1(
            req('GET', '/v1/video/generations/task_v10'),
            '/video/generations/task_v10',
        );
        expect(res.status).toBe(200);
        expect(getUpstreamKeyForUser).toHaveBeenCalledWith('u1', 'volc');
        expect(pollVolcVideo).toHaveBeenCalledWith('task_v10', 'sk-inf-v1-customer-own-account');
        expect(pollVideoWithKey).not.toHaveBeenCalled();
    });

    it('AK/SK 账号级轮询 volc 任务:客户 volc 行是占位符或缺失 → 仍回落平台 env key(undefined),不 503', async () => {
        resolveEnterpriseAuth.mockResolvedValue({
            ok: true,
            customer: { ...CUSTOMER, region: 'cn', upstreamKey: '', accountLevel: true },
        });
        // 两个不同 task id:轮询有短 TTL 缓存(同任务合流),同 id 第二次不会再打上游
        const cases: Array<[string, string | null]> = [
            ['task_v11', 'platform-shared-key'],
            ['task_v12', null],
        ];
        for (const [id, stored] of cases) {
            db.seedanceVideoTask.findUnique.mockResolvedValue({
                id,
                user_id: 'u1',
                tier: 'enterprise-portal',
                model: 'doubao-seedance-2.5',
                tokens: null,
                status: 'queued',
            });
            pollVolcVideo.mockResolvedValue(NextResponse.json({ id, status: 'in_progress', progress: 50 }));
            getUpstreamKeyForUser.mockResolvedValueOnce(stored);
            pollVolcVideo.mockClear();
            const res = await handleEnterpriseV1(req('GET', `/v1/video/generations/${id}`), `/video/generations/${id}`);
            expect(res.status).toBe(200);
            expect(pollVolcVideo).toHaveBeenCalledWith(id, undefined);
        }
    });

    it('AK/SK 账号级轮询非 volc 任务:无版本门 + 按【任务 region】补加载上游 key(修 #294 回归)', async () => {
        // AK/SK 账号级:accountLevel=true,region 名义 'cn',upstreamKey='' (/api 未装载)
        resolveEnterpriseAuth.mockResolvedValue({
            ok: true,
            customer: { ...CUSTOMER, region: 'cn', upstreamKey: '', accountLevel: true },
        });
        db.seedanceVideoTask.findUnique.mockResolvedValue({
            id: 'cgt-g9',
            user_id: 'u1',
            tier: 'enterprise-portal',
            model: 'seedance-2-0-global', // global 任务
            tokens: null,
            status: 'queued',
        });
        pollVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-g9', status: 'in_progress', progress: 50 }));
        const res = await handleEnterpriseV1(req('GET', '/v1/video/generations/cgt-g9'), '/video/generations/cgt-g9');
        expect(res.status).toBe(200); // 不因 region 名义 cn ≠ global 而 403
        // 按任务 region 'global' 补加载上游 key,而不是用空的 cust.upstreamKey
        expect(getUpstreamKeyForUser).toHaveBeenCalledWith('u1', 'global');
        expect(pollVideoWithKey).toHaveBeenCalledWith('cgt-g9', 'Bearer sk-upstream-by-region', 'global');
    });

    it('promax 短名:鉴权 region=promax,长名 seedance2.0-promax-mini-720p;1080p → 400(仅 720p)', async () => {
        resolveEnterpriseAuth.mockResolvedValue({ ok: true, customer: { ...CUSTOMER, region: 'promax' } });
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-pm1', task_id: 'cgt-pm1', status: 'queued' })),
        );
        let res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0-promax-mini', prompt: '一只猫' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(resolveEnterpriseAuth).toHaveBeenCalledWith(expect.anything(), 'promax');
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.0-promax-mini-720p' }),
            'Bearer sk-upstream-u1',
        );
        // fast/mini 仅 720p:1080p → 400
        res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-0-promax-mini',
                prompt: 'x',
                resolution: '1080p',
            }),
            '/video/generations',
        );
        expect(res.status).toBe(400);
        // promax(pro)4k 放行
        submitVideoWithKey.mockClear();
        res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0-promax', prompt: 'x', resolution: '4k' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.0-promax-4k' }),
            'Bearer sk-upstream-u1',
        );
        // promax(pro)480p → 400 带指引(2026-10-23 换回 artsmcp intl,无 480p),不打上游
        submitVideoWithKey.mockClear();
        res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0-promax', prompt: 'x', resolution: '480p' }),
            '/video/generations',
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { message: string } }).error.message).toContain('无 480p 档');
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('proMax 2.5:720p/1080p → seedance2.5-promax-{res};480p(10-23 关闭)/ 4k → 400', async () => {
        resolveEnterpriseAuth.mockResolvedValue({ ok: true, customer: { ...CUSTOMER, region: 'promax' } });
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-p25', task_id: 'cgt-p25', status: 'queued' })),
        );
        // 720p → seedance2.5-promax-720p
        let res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-5-promax', prompt: 'x', resolution: '720p' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.5-promax-720p' }),
            'Bearer sk-upstream-u1',
        );
        // 1080p → seedance2.5-promax-1080p
        submitVideoWithKey.mockClear();
        res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-5-promax', prompt: 'x', resolution: '1080p' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.5-promax-1080p' }),
            'Bearer sk-upstream-u1',
        );
        // 480p / 4k → 400,不打上游
        submitVideoWithKey.mockClear();
        for (const resolution of ['480p', '4k']) {
            const bad = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model: 'seedance-2-5-promax', prompt: 'x', resolution }),
                '/video/generations',
            );
            expect(bad.status).toBe(400);
        }
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('resolution 参数选档 + 带参考图自动加 -ref:mini@1080p+images → seedance2.0-mini-1080p-ref', async () => {
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-0-mini',
                resolution: '1080p',
                prompt: 'x',
                images: ['https://cdn/x.png'],
            }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.0-mini-1080p-ref' }),
            'Bearer sk-upstream-u1',
        );
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ model: 'seedance-2-0-mini', resolution: '1080p' }),
        });
    });

    it('大小写不敏感(Seedance-2-0-Fast)+ first_frame 也触发 ref', async () => {
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'Seedance-2-0-Fast',
                prompt: 'x',
                first_frame: 'https://cdn/f.png',
            }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.0-fast-720p-ref' }),
            'Bearer sk-upstream-u1',
        );
    });

    it('4k 仅 pro:seedance-2-0@4k 通过,fast/mini@4k → 400 不打上游', async () => {
        let res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0', resolution: '4k', prompt: 'x' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: 'seedance2.0-pro-4k' }),
            'Bearer sk-upstream-u1',
        );
        submitVideoWithKey.mockClear();
        res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0-fast', resolution: '4k', prompt: 'x' }),
            '/video/generations',
        );
        expect(res.status).toBe(400);
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('非法 resolution → 400;旧长名仍兼容', async () => {
        const bad = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0', resolution: '2k', prompt: 'x' }),
            '/video/generations',
        );
        expect(bad.status).toBe(400);
        const legacy = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance2.0-fast-1080p', prompt: 'x' }),
            '/video/generations',
        );
        expect(legacy.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: 'seedance2.0-fast-1080p' }),
            'Bearer sk-upstream-u1',
        );
    });

    it('素材引用(asset→URL)也触发 ref 识别(替换在识别之前)', async () => {
        resolveAssetRefs.mockResolvedValue({
            model: 'seedance-2-0',
            prompt: 'x',
            images: ['https://r2/asset-1.png'],
        });
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-0',
                prompt: 'x',
                images: ['asset-20260719120000-aaaaaa'],
            }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ model: 'seedance2.0-pro-720p-ref' }),
            'Bearer sk-upstream-u1',
        );
    });
});

describe('轮询', () => {
    const task = {
        id: 'cgt-e1',
        user_id: 'u1',
        tier: 'enterprise-portal',
        model: 'seedance-2-0',
        tokens: null,
        status: 'queued',
    };

    it('任务不存在 / 非本人 / 非 enterprise tier → 404(IDOR + 与 seedance-cn 渠道任务隔离)', async () => {
        for (const t of [null, { ...task, user_id: 'other' }, { ...task, tier: 'seedance-cn-enterprise' }]) {
            db.seedanceVideoTask.findUnique.mockResolvedValue(t);
            const res = await handleEnterpriseV1(
                req('GET', '/v1/video/generations/cgt-e1'),
                '/video/generations/cgt-e1',
            );
            expect(res.status).toBe(404);
        }
        expect(pollVideoWithKey).not.toHaveBeenCalled();
    });

    it('完成 → 写 tokens + 幂等扣费,响应透传', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(task);
        pollVideoWithKey.mockResolvedValue(
            NextResponse.json({
                id: 'cgt-e1',
                status: 'completed',
                video_url: 'https://volcvideo.com/x.mp4',
                usage: { completion_tokens: 108872 },
            }),
        );
        chargeEnterpriseVideoTask.mockResolvedValue({ outcome: 'charged', costCny: 4.26 });
        const res = await handleEnterpriseV1(req('GET', '/v1/video/generations/cgt-e1'), '/video/generations/cgt-e1');
        expect(res.status).toBe(200);
        expect(pollVideoWithKey).toHaveBeenCalledWith('cgt-e1', 'Bearer sk-upstream-u1', 'cn');
        expect(db.seedanceVideoTask.update).toHaveBeenCalledWith(
            expect.objectContaining({ data: { tokens: BigInt(108872), status: 'completed' } }),
        );
        expect(chargeEnterpriseVideoTask).toHaveBeenCalledWith('cgt-e1');
        const j = (await res.json()) as { video_url?: string };
        expect(j.video_url).toContain('volcvideo');
    });

    it('未完成 → 不写 tokens 不扣费', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(task);
        pollVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-e1', status: 'in_progress' }));
        const res = await handleEnterpriseV1(req('GET', '/v1/video/generations/cgt-e1'), '/video/generations/cgt-e1');
        expect(res.status).toBe(200);
        expect(chargeEnterpriseVideoTask).not.toHaveBeenCalled();
    });

    it('失败 → 标 failed 不计费', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(task);
        pollVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-e1', status: 'failed', fail_reason: 'sensitive content' }),
        );
        await handleEnterpriseV1(req('GET', '/v1/video/generations/cgt-e1'), '/video/generations/cgt-e1');
        expect(db.seedanceVideoTask.update).toHaveBeenCalledWith(
            expect.objectContaining({ data: { status: 'failed', fail_reason: 'sensitive content' } }),
        );
        expect(chargeEnterpriseVideoTask).not.toHaveBeenCalled();
    });
});

describe('火山渠道(volc)模型档位 —— 四档在售(2026-09-22 换上游 service-inference.ai,实测全落方舟)', () => {
    afterEach(() => vi.unstubAllEnvs());
    beforeEach(() => {
        submitVolcVideo.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-m1', task_id: 'cgt-m1', status: 'queued' })),
        );
    });

    it.each([
        ['doubao-seedance-2.0', 'pro'],
        ['doubao-seedance-2.0-fast', 'fast'],
        ['doubao-seedance-2.0-mini', 'mini'],
        ['doubao-seedance-2.5', '2.5'],
    ])('%s 走 volc 适配器(不走 cn),按对客名落库', async (model) => {
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model, prompt: 'x', resolution: '720p' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVolcVideo).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ clientModel: model, resolution: '720p' }),
        );
        expect(submitVideoWithKey).not.toHaveBeenCalled();
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({ data: expect.objectContaining({ model }) });
    });

    it('分辨率按档位门控:2.5 无 4k → 400 且不打上游', async () => {
        // ⚠️ 2.5 的 1080p 上游 2026-08-18(文档 v1.2)已放开,不再在此列 —— 见下一条用例
        for (const [model, res_] of [
            ['doubao-seedance-2.5', '4k'],
            ['doubao-seedance-2.0-fast', '1080p'], // 新上游 fast/mini 仅 480p/720p(实测 1080p 400)
            ['doubao-seedance-2.0-mini', '1080p'],
        ] as const) {
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model, prompt: 'x', resolution: res_ }),
                '/video/generations',
            );
            expect(res.status).toBe(400);
            expect((await res.json()).error.message).toContain('resolution 仅支持');
        }
        expect(submitVolcVideo).not.toHaveBeenCalled();
    });

    // 下架名单改由 env 控制(ENTERPRISE_VOLC_WITHDRAWN_MODELS,缺省空):上游某档出问题时改 env 即可,不必发版。
    it.each(['doubao-seedance-2.0-fast', 'doubao-seedance-2.0-mini'])(
        'env 下架 %s → 400 model_unavailable,且【不打上游】(不白花钱)',
        async (model) => {
            vi.stubEnv('ENTERPRISE_VOLC_WITHDRAWN_MODELS', 'doubao-seedance-2.0-fast,doubao-seedance-2.0-mini');
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model, prompt: 'x', resolution: '720p' }),
                '/video/generations',
            );
            expect(res.status).toBe(400);
            const j = await res.json();
            expect(j.error.code).toBe('model_unavailable');
            expect(j.error.message).toContain('doubao-seedance-2.5');
            expect(submitVolcVideo).not.toHaveBeenCalled();
            expect(submitVideoWithKey).not.toHaveBeenCalled();
            expect(db.seedanceVideoTask.create).not.toHaveBeenCalled();
        },
    );

    it('下架对火山方舟形(ark)入口同样生效 —— 两个调用面共用同一道闸', async () => {
        vi.stubEnv('ENTERPRISE_VOLC_WITHDRAWN_MODELS', 'doubao-seedance-2.0-mini');
        const res = await handleEnterpriseArkV3(
            req('POST', '/api/v3/contents/generations/tasks', {
                model: 'doubao-seedance-2.0-mini',
                content: [{ type: 'text', text: 'x' }],
                resolution: '720p',
            }),
            '/contents/generations/tasks',
        );
        expect(res.status).toBe(400);
        expect(submitVolcVideo).not.toHaveBeenCalled();
    });

    it('2.5 @1080p 现在放行(上游 v1.2 放开,实测确认)', async () => {
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.5',
                prompt: 'x',
                resolution: '1080p',
                ratio: 'adaptive',
            }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        expect(submitVolcVideo).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ clientModel: 'doubao-seedance-2.5', resolution: '1080p' }),
        );
    });

    it('pro 保留 4k;2.5 时长上限 30(31 → 400 文案含 4-30)', async () => {
        const ok = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'doubao-seedance-2.0', prompt: 'x', resolution: '4k' }),
            '/video/generations',
        );
        expect(ok.status).toBe(200);

        const good = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'doubao-seedance-2.5', prompt: 'x', duration: 30 }),
            '/video/generations',
        );
        expect(good.status).toBe(200);
        expect(submitVolcVideo).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ clientModel: 'doubao-seedance-2.5', duration: 30 }),
        );

        const bad = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'doubao-seedance-2.5', prompt: 'x', duration: 31 }),
            '/video/generations',
        );
        expect(bad.status).toBe(400);
        expect((await bad.json()).error.message).toContain('4-30');
    });

    it('参考素材数量按档位封顶:2.0 系 >9 图 400,2.5 放宽到 30 图', async () => {
        const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://cdn.test/${i}.jpg`);
        const over = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.0',
                prompt: 'x',
                images: urls(10),
            }),
            '/video/generations',
        );
        expect(over.status).toBe(400);
        expect((await over.json()).error.message).toContain('最多 9 张参考图');
        expect(submitVolcVideo).not.toHaveBeenCalled();

        const ok = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'doubao-seedance-2.5', prompt: 'x', images: urls(10) }),
            '/video/generations',
        );
        expect(ok.status).toBe(200);
    });

    it('2.5 首帧/首尾帧任务非 adaptive → 400 前置拦截(上游创建时同步拒)', async () => {
        const bad = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.5',
                prompt: 'x',
                first_frame: 'https://cdn.test/a.jpg',
                ratio: '16:9',
            }),
            '/video/generations',
        );
        expect(bad.status).toBe(400);
        expect((await bad.json()).error.message).toContain('adaptive');
        expect(submitVolcVideo).not.toHaveBeenCalled();

        const ok = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.5',
                prompt: 'x',
                first_frame: 'https://cdn.test/a.jpg',
                ratio: 'adaptive',
            }),
            '/video/generations',
        );
        expect(ok.status).toBe(200);
    });
});

describe('轮询遇上游 4xx —— 终态化 vs 瞬时(2026-08-18,8925 次轮询事故)', () => {
    const task = {
        id: 'cgt-ttc1',
        tier: 'enterprise-portal',
        user_id: 'u1',
        model: 'seedance-2-5',
        resolution: '720p',
        has_video: false,
        status: 'queued',
        tokens: null,
        created_at: new Date('2026-08-17T08:19:22Z'),
        duration: 4,
        ratio: '16:9',
        seed: null,
        generate_audio: true,
        fail_reason: null,
    };
    /** 适配器对上游 4xx 的归一错误体(带 category)。 */
    const adapterErr = (category: string, message: string, status: number) =>
        new NextResponse(JSON.stringify({ error: { code: 'upstream_error', message, category } }), {
            status,
            headers: { 'Content-Type': 'application/json' },
        });

    beforeEach(() => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(task);
        db.seedanceVideoTask.updateMany.mockResolvedValue({ count: 1 });
    });

    it('TaskTypeConstraint(4xx 终态)→ 落库 failed + 返回 status:failed,客户据此停止轮询', async () => {
        pollVideoWithKey.mockResolvedValue(
            adapterErr(
                'task_type_constraint',
                '模型按提示词判定本次为「视频编辑 / 视频延长」任务 —— ratio 必须为 adaptive',
                400,
            ),
        );
        const res = await handleEnterpriseV1(
            req('GET', '/v1/video/generations/cgt-ttc1'),
            '/video/generations/cgt-ttc1',
        );

        // 关键:HTTP 200 + status=failed(不是把 400 抛给客户 —— 那会被脚本当异常然后无限重试)
        expect(res.status).toBe(200);
        const j = (await res.json()) as { status: string; fail_reason: string };
        expect(j.status).toBe('failed');
        expect(j.fail_reason).toContain('adaptive');
        // 且已终态化落库,下次轮询走短路、根本不再打上游
        expect(db.seedanceVideoTask.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'cgt-ttc1' },
                data: expect.objectContaining({ status: 'failed' }),
            }),
        );
    });

    it('内容审核(4xx 终态)同样终态化', async () => {
        pollVideoWithKey.mockResolvedValue(adapterErr('content_safety', '提示词未通过内容安全审核', 400));
        const res = await handleEnterpriseV1(
            req('GET', '/v1/video/generations/cgt-ttc1'),
            '/video/generations/cgt-ttc1',
        );
        expect(res.status).toBe(200);
        expect(((await res.json()) as { status: string }).status).toBe('failed');
        expect(db.seedanceVideoTask.updateMany).toHaveBeenCalled();
    });

    it('502(瞬时)→ 降级返库内状态,【不】落库 failed(任务还在跑,不能误杀)', async () => {
        pollVideoWithKey.mockResolvedValue(adapterErr('upstream_unavailable', '上游暂时不可用,请稍后重试', 502));
        const res = await handleEnterpriseV1(
            req('GET', '/v1/video/generations/cgt-ttc1'),
            '/video/generations/cgt-ttc1',
        );
        // 轮询失败 ≠ 任务失败:给 200 + 库内状态,客户脚本照常轮询而不是当异常中断整条流水线
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Poll-Degraded')).toBe('1');
        expect(((await res.json()) as { status: string }).status).toBe('queued');
        expect(db.seedanceVideoTask.updateMany).not.toHaveBeenCalled();
    });

    it('429(限流)→ 同样降级,不误杀', async () => {
        pollVideoWithKey.mockResolvedValue(adapterErr('rate_limited', '请求过于频繁,请稍后重试', 429));
        const res = await handleEnterpriseV1(
            req('GET', '/v1/video/generations/cgt-ttc1'),
            '/video/generations/cgt-ttc1',
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Poll-Degraded')).toBe('1');
        expect(db.seedanceVideoTask.updateMany).not.toHaveBeenCalled();
    });

    it('降级回显库里的真实进度:in_progress 不会被说成 queued', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...task, status: 'in_progress' });
        pollVideoWithKey.mockResolvedValue(adapterErr('upstream_unavailable', '上游暂时不可用', 503));
        const res = await handleEnterpriseV1(
            req('GET', '/v1/video/generations/cgt-ttc1'),
            '/video/generations/cgt-ttc1',
        );
        const j = (await res.json()) as { status: string; progress: number };
        expect(j.status).toBe('in_progress');
        expect(j.progress).toBe(50);
    });

    it('火山形(ark)降级走官方 status 词表(running),不吐我们的内部词', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({
            ...task,
            status: 'in_progress',
            model: 'doubao-seedance-2.5',
        });
        pollVolcVideo.mockResolvedValue(adapterErr('rate_limited', '请求过于频繁', 429));
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-ttc1'),
            '/contents/generations/tasks/cgt-ttc1',
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Poll-Degraded')).toBe('1');
        expect(((await res.json()) as { status: string }).status).toBe('running');
    });

    it('4xx 的 unknown 仍原样透传 —— 对它降级会造出新的无限轮询', async () => {
        pollVideoWithKey.mockResolvedValue(adapterErr('unknown', '上游拒绝了本次请求 —— 未知原因', 400));
        const res = await handleEnterpriseV1(
            req('GET', '/v1/video/generations/cgt-ttc1'),
            '/video/generations/cgt-ttc1',
        );
        expect(res.status).toBe(400);
        expect(res.headers.get('X-Silkroadai-Poll-Degraded')).toBeNull();
        expect(db.seedanceVideoTask.updateMany).not.toHaveBeenCalled();
    });

    it('已 failed 的任务短路,压根不打上游(终态化后的稳态)', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({
            ...task,
            status: 'failed',
            fail_reason: 'ratio 必须 adaptive',
        });
        const res = await handleEnterpriseV1(
            req('GET', '/v1/video/generations/cgt-ttc1'),
            '/video/generations/cgt-ttc1',
        );
        expect(res.status).toBe(200);
        const j = (await res.json()) as { status: string; fail_reason: string };
        expect(j.status).toBe('failed');
        expect(j.fail_reason).toBe('ratio 必须 adaptive');
        expect(pollVideoWithKey).not.toHaveBeenCalled();
    });
});

describe('vendor_task_id 出口(2026-08-19)', () => {
    const t = {
        id: 'cgt-v1',
        tier: 'enterprise-portal',
        user_id: 'u1',
        model: 'doubao-seedance-2.5',
        resolution: '720p',
        has_video: false,
        status: 'in_progress',
        tokens: null,
        created_at: new Date('2026-08-19T02:00:00Z'),
        duration: 4,
        ratio: 'adaptive',
        seed: null,
        generate_audio: true,
        fail_reason: null,
    };
    const running = (vendor?: string) =>
        NextResponse.json({
            id: 'cgt-v1',
            task_id: 'cgt-v1',
            object: 'video',
            status: 'in_progress',
            progress: 50,
            ...(vendor ? { vendor_task_id: vendor } : {}),
        });

    beforeEach(() => db.seedanceVideoTask.findUnique.mockResolvedValue(t));

    // 2026-08-19 原生化:客户拿到的 `id` 本身就是火山官方任务号(提交时压着等来的),
    // 既不再单出「渠道侧原始 id」响应头,body 也不加键 —— 火山官方两者都没有。
    it.each([
        ['v1 形', handleEnterpriseV1, '/video/generations/cgt-v1'],
        ['火山形(ark)', handleEnterpriseArkV3, '/contents/generations/tasks/cgt-v1'],
    ] as const)('%s:不再有 X-Silkroadai-Vendor-Task-Id 头', async (_label, handler, sub) => {
        pollVolcVideo.mockResolvedValue(running('cgt-20260817125256-tfv79'));
        const res = await handler(req('GET', `/api/v3${sub}`), sub);
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Silkroadai-Vendor-Task-Id')).toBeNull();
    });

    // 2026-08-26 客户报障:提交 duration=-1(智能时长),响应一直回显 -1。
    // 库里存的就是提交参数,而上游在完成时会给出模型真正选的秒数 —— 该以上游为准。
    it('ark 回显优先用上游【已推导】的 duration / ratio,而不是库里的提交参数', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...t, duration: -1, ratio: '16:9' });
        pollVolcVideo.mockResolvedValue(
            NextResponse.json({
                id: 'cgt-v1',
                task_id: 'cgt-v1',
                object: 'video',
                status: 'completed',
                progress: 100,
                video_url: 'https://v/1.mp4',
                usage: { completion_tokens: 100, total_tokens: 100 },
                duration: 5,
                ratio: 'adaptive',
            }),
        );
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-v1'),
            '/contents/generations/tasks/cgt-v1',
        );
        const body = (await res.json()) as Record<string, unknown>;
        expect(body.duration).toBe(5);
        expect(body.ratio).toBe('adaptive');
    });

    it('上游没给(running 期 / 其它渠道适配器)→ 回落库里的值,行为不变', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...t, duration: 8, ratio: '9:16' });
        pollVolcVideo.mockResolvedValue(
            NextResponse.json({ id: 'cgt-v1', task_id: 'cgt-v1', object: 'video', status: 'in_progress' }),
        );
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-v1'),
            '/contents/generations/tasks/cgt-v1',
        );
        const body = (await res.json()) as Record<string, unknown>;
        expect(body.duration).toBe(8);
        expect(body.ratio).toBe('9:16');
    });

    // 2026-08-27 客户契约测试报障:volc 的 ark 响应缺 5 个火山官方字段。
    // 基准(客户给的):framespersecond=24 / generate_audio=true / draft=false /
    //                service_tier='default' / execution_expires_after=172800
    it('volc:火山官方字段集要出齐,值取【上游真值】', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...t, duration: 4, ratio: '16:9' });
        pollVolcVideo.mockResolvedValue(
            NextResponse.json({
                id: 'cgt-v1',
                task_id: 'cgt-v1',
                object: 'video',
                status: 'completed',
                video_url: 'https://v/1.mp4',
                usage: { completion_tokens: 40594, total_tokens: 40594 },
                duration: 4,
                ratio: '16:9',
                resolution: '480p',
                framespersecond: 24,
                generate_audio: true,
                execution_expires_after: 172800,
                seed: 26206,
                tools: [],
            }),
        );
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-v1'),
            '/contents/generations/tasks/cgt-v1',
        );
        const b = (await res.json()) as Record<string, unknown>;
        expect(b.framespersecond).toBe(24);
        expect(b.generate_audio).toBe(true);
        expect(b.execution_expires_after).toBe(172800);
        expect(b.draft).toBe(false);
        expect(b.service_tier).toBe('default');
        expect(b.seed).toBe(26206);
        expect(b.tools).toEqual([]);
        // 客户基准里已匹配的三项不能回归
        expect(b.resolution).toBe('480p');
        expect(b.ratio).toBe('16:9');
        expect(b.duration).toBe(4);
    });

    // 2026-08-31 海外版(global)上 2.5:同上游 SKU,费率与 promax-2.5 同价(operator 拍板)。
    describe('seedance-2-5-global(海外版 2.5)', () => {
        beforeEach(() => {
            submitVideoWithKey.mockResolvedValue(
                new Response(JSON.stringify({ task_id: 'cgt-g25', status: 'queued' }), { status: 200 }),
            );
        });

        it('720p 解析成 seedance2.5-global-720p,region=global(走客户 global key)', async () => {
            const res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model: 'seedance-2-5-global', prompt: 'x', resolution: '720p' }),
                '/video/generations',
            );
            expect(res.status).toBe(200);
            expect(submitVideoWithKey).toHaveBeenCalledWith(
                expect.objectContaining({ model: 'seedance2.5-global-720p' }),
                expect.anything(),
            );
        });

        it('480p → seedance2.5-global-480p(2026-10-17 开放);4k → seedance2.5-global-4k(2026-11-25 开档)', async () => {
            let res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', { model: 'seedance-2-5-global', prompt: 'x', resolution: '480p' }),
                '/video/generations',
            );
            expect(res.status).toBe(200);
            expect(submitVideoWithKey).toHaveBeenCalledWith(
                expect.objectContaining({ model: 'seedance2.5-global-480p' }),
                expect.anything(),
            );
            submitVideoWithKey.mockClear();
            // beforeEach 的 mockResolvedValue 是同一个 Response,body 只能读一次 → 第二次提交给新的
            submitVideoWithKey.mockResolvedValue(
                new Response(JSON.stringify({ task_id: 'cgt-g25-4k', status: 'queued' }), { status: 200 }),
            );
            res = await handleEnterpriseV1(
                req('POST', '/v1/video/generations', {
                    model: 'seedance-2-5-global',
                    prompt: 'x',
                    resolution: '4k',
                    images: ['https://cdn/a.jpg'],
                }),
                '/video/generations',
            );
            expect(res.status).toBe(200);
            expect(submitVideoWithKey).toHaveBeenCalledWith(
                expect.objectContaining({ model: 'seedance2.5-global-4k-ref' }),
                expect.anything(),
            );
        });
    });

    // 2026-08-27 客户契约脚本:从查询响应读 upstream_id,用 ^cgt-\d{14}-[A-Za-z0-9]+$ 校验,
    // 缺了就判整轮失败。值 = 我们的对客 id(#398 起它本身就是火山官方任务号)。
    // 2026-08-28 客户契约脚本 04 暴露的 #398 回归:对客素材号换成火山形后,
    // 生成请求里的 asset:// 引用没跟着翻回上游号 → 上游 failed「asset … is not found」。
    // A/B 实测:火山号 failed、上游号 succeeded。
    it('volc:asset:// 引用翻回上游素材号再发上游(深走 content 与顶层别名)', async () => {
        vi.mocked(toUpstreamId).mockImplementation(async (id: string) =>
            id === 'asset-20260828014656-n7mc9' ? '193477566093328454' : id,
        );
        submitVolcVideo.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-x', task_id: 'cgt-x', status: 'queued' })),
        );
        await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.5',
                resolution: '720p',
                content: [
                    { type: 'text', text: 'x' },
                    {
                        type: 'image_url',
                        image_url: { url: 'asset://asset-20260828014656-n7mc9' },
                        role: 'reference_image',
                    },
                ],
            }),
            '/video/generations',
        );
        const sent = submitVolcVideo.mock.calls[0][0] as { content: Array<Record<string, never>> };
        expect(JSON.stringify(sent)).toContain('asset://193477566093328454');
        expect(JSON.stringify(sent)).not.toContain('asset-20260828014656-n7mc9');
    });

    it('volc:客户传大写 Asset:// 也认 —— 翻回上游号并归一成小写 asset://', async () => {
        vi.mocked(toUpstreamId).mockImplementation(async (id: string) =>
            id === 'asset-20260828014656-n7mc9' ? '193477566093328454' : id,
        );
        submitVolcVideo.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-x', task_id: 'cgt-x', status: 'queued' })),
        );
        await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.5',
                resolution: '720p',
                content: [
                    { type: 'text', text: 'x' },
                    {
                        type: 'image_url',
                        image_url: { url: 'Asset://asset-20260828014656-n7mc9' },
                        role: 'reference_image',
                    },
                ],
            }),
            '/video/generations',
        );
        const sent = JSON.stringify(submitVolcVideo.mock.calls[0][0]);
        expect(sent).toContain('asset://193477566093328454'); // 归一小写 + 翻上游号
        expect(sent).not.toContain('Asset://'); // 大写前缀不再残留
    });

    // 2026-08-28 客户列为「明确不兼容项」:上游对 content[].*_url.url 有 4000 字符硬上限
    // (实测原文 `is too long (6118 chars, max 4000)`),真实图片的 base64 根本进不去。
    // cn 渠道早就替客户把 data URL 转存 R2,volc 之前没做 —— 同平台两条渠道能力不一致。
    it('volc:内联 base64 转存 R2 后再发上游(上游 url 有 4000 字符硬上限)', async () => {
        vi.mocked(toUpstreamId).mockImplementation(async (id: string) => id);
        submitVolcVideo.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-x', task_id: 'cgt-x', status: 'queued' })),
        );
        const big = 'data:image/png;base64,' + 'A'.repeat(8000);
        await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.5',
                resolution: '720p',
                content: [
                    { type: 'text', text: 'x' },
                    { type: 'image_url', image_url: { url: big }, role: 'reference_image' },
                ],
            }),
            '/video/generations',
        );
        const sent = JSON.stringify(submitVolcVideo.mock.calls[0][0]);
        expect(sent).not.toContain('data:image/png;base64');
        expect(sent).toContain('https://images.silkroadai.io/seedance-volc-ref/');
        expect(uploadImage).toHaveBeenCalled();
    });

    // 2026-10-09 智象未来 conformance 报告 A12-FMT-BMP / A12-FMT-HEIF:上游按字节拒收 40 字节头 bmp(识别成
    // `BMP3`)和 major_brand 未注册的 heif。volc 面的内联 base64 同样经 normalizeReferenceImage 归一后再转存。
    it('volc:内联 base64 是 bmp 字节 → 转存 R2 的是 png(image/png)', async () => {
        vi.mocked(toUpstreamId).mockImplementation(async (id: string) => id);
        submitVolcVideo.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-x', task_id: 'cgt-x', status: 'queued' })),
        );
        const bmp =
            'data:image/bmp;base64,Qk2GAAAAAAAAADYAAAAoAAAABgAAAAQAAAABABgAAAAAAFAAAAAAAAAAAAAAAAAAAAAAAAAA/wAA/wAA/wAA/wAA/wAA/wAAAACqAFWqAFWqAFWqAFWqAFWqAFUAAFUAqlUAqlUAqlUAqlUAqlUAqgAAAAD/AAD/AAD/AAD/AAD/AAD/AAA=';
        await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.5',
                resolution: '720p',
                content: [
                    { type: 'text', text: 'x' },
                    { type: 'image_url', image_url: { url: bmp }, role: 'first_frame' },
                ],
            }),
            '/video/generations',
        );
        expect(uploadImage).toHaveBeenCalledTimes(1);
        const [key, body, ct] = uploadImage.mock.calls[0] as unknown as [string, Buffer, string];
        expect(key).toMatch(/^seedance-volc-ref\//);
        expect(ct).toBe('image/png');
        expect(body.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    });

    it('volc:内联 base64 超 20MB → 400,给可操作提示(不静默塞给上游)', async () => {
        vi.mocked(toUpstreamId).mockImplementation(async (id: string) => id);
        const huge = 'data:image/png;base64,' + 'A'.repeat(30 * 1024 * 1024);
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.5',
                resolution: '720p',
                content: [
                    { type: 'text', text: 'x' },
                    { type: 'image_url', image_url: { url: huge }, role: 'reference_image' },
                ],
            }),
            '/video/generations',
        );
        expect(res.status).toBe(400);
        expect((await res.json()).error.message).toContain('20MB');
    });

    it('volc:映射查不到的引用原样透传(存量客户手里的上游号继续能用)', async () => {
        vi.mocked(toUpstreamId).mockImplementation(async (id: string) => id);
        submitVolcVideo.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-x', task_id: 'cgt-x', status: 'queued' })),
        );
        await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'doubao-seedance-2.5',
                resolution: '720p',
                content: [
                    { type: 'text', text: 'x' },
                    { type: 'video_url', video_url: { url: 'asset://193477566093328454' }, role: 'reference_video' },
                ],
            }),
            '/video/generations',
        );
        expect(JSON.stringify(submitVolcVideo.mock.calls[0][0])).toContain('asset://193477566093328454');
    });

    it('volc:查询响应带 upstream_id,且等于对客 id(客户脚本正则要求)', async () => {
        pollVolcVideo.mockResolvedValue(
            NextResponse.json({ id: 'cgt-v1', task_id: 'cgt-v1', object: 'video', status: 'in_progress' }),
        );
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-v1'),
            '/contents/generations/tasks/cgt-v1',
        );
        const b = (await res.json()) as Record<string, unknown>;
        expect(b.upstream_id).toBe(b.id);
        expect(b.upstream_id).toBe('cgt-v1');
    });

    it('volc:upstream_id 绝不是上游的 vendor_task_id(落非方舟时那是 tsk-,会泄露中间层)', async () => {
        pollVolcVideo.mockResolvedValue(
            NextResponse.json({
                id: 'cgt-v1',
                task_id: 'cgt-v1',
                object: 'video',
                status: 'in_progress',
                vendor_task_id: 'tsk-ghuya22ne4tyq74q',
            }),
        );
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-v1'),
            '/contents/generations/tasks/cgt-v1',
        );
        const body = await res.text();
        expect(JSON.parse(body).upstream_id).toBe('cgt-v1');
        expect(body).not.toContain('tsk-ghuya22ne4tyq74q');
    });

    it('volc:时间戳以上游为准(updated_at 不再是每查一次就变的 Date.now())', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...t, created_at: new Date(1700000000000) });
        pollVolcVideo.mockResolvedValue(
            NextResponse.json({
                id: 'cgt-v1',
                task_id: 'cgt-v1',
                object: 'video',
                status: 'completed',
                video_url: 'https://v/1.mp4',
                usage: { completion_tokens: 1, total_tokens: 1 },
                upstream_created_at: 1787763028,
                upstream_updated_at: 1787763201,
                last_frame_url: '',
            }),
        );
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-v1'),
            '/contents/generations/tasks/cgt-v1',
        );
        const b = (await res.json()) as Record<string, unknown>;
        expect(b.created_at).toBe(1787763028);
        expect(b.updated_at).toBe(1787763201);
        // 无尾帧时键要在、值为空串
        expect((b.content as Record<string, unknown>).last_frame_url).toBe('');
    });

    it('volc:上游未受理(时间戳为 0)→ 回落我们的库值,不给客户 0', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...t, created_at: new Date(1700000000000) });
        pollVolcVideo.mockResolvedValue(
            NextResponse.json({
                id: 'cgt-v1',
                task_id: 'cgt-v1',
                object: 'video',
                status: 'in_progress',
                upstream_created_at: 0,
                upstream_updated_at: 0,
            }),
        );
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-v1'),
            '/contents/generations/tasks/cgt-v1',
        );
        const b = (await res.json()) as Record<string, unknown>;
        expect(b.created_at).toBe(1700000000);
        expect(b.updated_at).not.toBe(0);
    });

    it('volc:上游还没给(running / 降级)→ 字段仍恒在,走火山官方默认值', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...t, status: 'in_progress' });
        pollVolcVideo.mockResolvedValue(
            NextResponse.json({ id: 'cgt-v1', task_id: 'cgt-v1', object: 'video', status: 'in_progress' }),
        );
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-v1'),
            '/contents/generations/tasks/cgt-v1',
        );
        const b = (await res.json()) as Record<string, unknown>;
        expect(b.framespersecond).toBe(24);
        expect(b.execution_expires_after).toBe(172800);
        expect(b.service_tier).toBe('default');
        expect(b.draft).toBe(false);
    });

    it('火山形(ark)body 仍是官方字段集(#326 严格白名单)', async () => {
        pollVolcVideo.mockResolvedValue(running('cgt-20260817125256-tfv79'));
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-v1'),
            '/contents/generations/tasks/cgt-v1',
        );
        const body = (await res.json()) as Record<string, unknown>;
        expect(body).not.toHaveProperty('vendor_task_id');
        expect(body.status).toBe('running');
    });
});

describe('请求日志落库(2026-09-03)', () => {
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const reqlogRows = () =>
        (db.enterpriseRequestLog.create.mock.calls as unknown as Array<[{ data: Record<string, unknown> }]>).map(
            (c) => c[0].data,
        );

    it('submit happy → 全量落行(归属/渠道/任务/上游/入参)', async () => {
        submitVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-e1', task_id: 'cgt-e1', status: 'queued' }));
        await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-0',
                prompt: '一只猫',
                client_request_id: 'cli-7',
            }),
            '/video/generations',
        );
        await flush();
        const rows = reqlogRows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            kind: 'submit',
            format: 'v1',
            user_id: 'u1',
            key_id: 'k1',
            region: 'cn',
            model: 'seedance-2-0',
            task_id: 'cgt-e1',
            client_request_id: 'cli-7',
            http_status: 200,
            upstream_status: 200,
        });
        expect(String(rows[0].request_body)).toContain('一只猫');
        expect(typeof rows[0].duration_ms).toBe('number');
        expect(typeof rows[0].upstream_ms).toBe('number');
    });

    it('submit 被拒(401,没打上游)也落行:user 空 + error_code 是客户看到的', async () => {
        resolveEnterpriseAuth.mockResolvedValue({
            ok: false,
            status: 401,
            code: 'invalid_api_key',
            message: 'invalid or inactive API key',
        });
        await handleEnterpriseV1(req('POST', '/v1/video/generations', { model: 'seedance-2-0' }), '/video/generations');
        await flush();
        const rows = reqlogRows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            kind: 'submit',
            user_id: null,
            http_status: 401,
            upstream_status: null,
            error_code: 'invalid_api_key',
        });
    });

    it('submit 入参里的 base64 data URL 脱媒后落库(不存媒体字节)', async () => {
        submitVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-e2', status: 'queued' }));
        resolveAssetRefs.mockImplementation(async (b: Record<string, unknown>) => b);
        await handleEnterpriseV1(
            req('POST', '/v1/video/generations', {
                model: 'seedance-2-0',
                prompt: 'x',
                image: `data:image/png;base64,${'Z'.repeat(50_000)}`,
            }),
            '/video/generations',
        );
        await flush();
        const body = String(reqlogRows()[0].request_body);
        expect(body).not.toContain('ZZZZ');
        expect(body).toContain('[data-url image/png');
    });

    it('poll 例行(in_progress,状态没变)→ 不落行', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({
            id: 'cgt-e1',
            user_id: 'u1',
            tier: 'enterprise-portal',
            model: 'seedance-2-0',
            tokens: null,
            status: 'queued',
        });
        pollVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-e1', status: 'in_progress' }));
        const res = await handleEnterpriseV1(req('GET', '/v1/video/generations/cgt-e1'), '/video/generations/cgt-e1');
        expect(res.status).toBe(200);
        await flush();
        expect(db.enterpriseRequestLog.create).not.toHaveBeenCalled();
    });

    it('poll 首次完成(queued→completed)→ 落行,outcome=completed + 上游 usage 原文', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({
            id: 'cgt-e1',
            user_id: 'u1',
            tier: 'enterprise-portal',
            model: 'seedance-2-0',
            tokens: null,
            status: 'queued',
        });
        pollVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-e1', status: 'completed', usage: { completion_tokens: 108872 } }),
        );
        chargeEnterpriseVideoTask.mockResolvedValue({ outcome: 'charged', costCny: 4.26 });
        await handleEnterpriseV1(req('GET', '/v1/video/generations/cgt-e1'), '/video/generations/cgt-e1');
        await flush();
        const rows = reqlogRows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            kind: 'poll',
            user_id: 'u1',
            task_id: 'cgt-e1',
            region: 'cn',
            outcome: 'completed',
            http_status: 200,
            upstream_status: 200,
        });
        expect(String(rows[0].upstream_body)).toContain('108872');
    });

    it('poll 任务不存在(404,没打上游)→ 落行', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(null);
        await handleEnterpriseV1(req('GET', '/v1/video/generations/cgt-nope'), '/video/generations/cgt-nope');
        await flush();
        const rows = reqlogRows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            kind: 'poll',
            task_id: 'cgt-nope',
            http_status: 404,
            error_code: 'not_found',
            upstream_status: null,
        });
    });

    it('日志写失败不影响客户响应(fire-and-forget)', async () => {
        db.enterpriseRequestLog.create.mockRejectedValue(new Error('db down'));
        submitVideoWithKey.mockResolvedValue(NextResponse.json({ id: 'cgt-e3', status: 'queued' }));
        const res = await handleEnterpriseV1(
            req('POST', '/v1/video/generations', { model: 'seedance-2-0', prompt: 'x' }),
            '/video/generations',
        );
        expect(res.status).toBe(200);
        await flush();
    });
});

/**
 * 2026-09-23:火山官方「查询视频生成任务」响应新增 execution_expires_after / frames / framespersecond /
 * generate_audio / output_format / safety_identifier / seed / service_tier / tools。
 * 国内版此前按旧文档只出 11 个字段;safety_identifier / output_format / tools 上游(xinhankr)不回显 →
 * 提交时落库再回显;`tools` 此前还被 ark 提交白名单 400 挡在门外。
 */
describe('火山官方查询响应新字段(2026-09-23)', () => {
    const cnTask = {
        id: 'cgt-nf1',
        tier: 'enterprise-portal',
        user_id: 'u1',
        model: 'seedance-2-5',
        resolution: '480p',
        status: 'in_progress',
        tokens: null,
        created_at: new Date('2026-09-23T02:00:00Z'),
        duration: 4,
        ratio: '16:9',
        seed: BigInt(7),
        generate_audio: false,
        fail_reason: null,
        safety_identifier: 'end-user-99',
        output_format: 'mov',
        tools: [{ type: 'web_search' }],
    };

    it('ark 提交:safety_identifier / output_format / tools 落库,且 tools 不再被白名单 400', async () => {
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-nf0', task_id: 'cgt-nf0', status: 'queued' }),
        );
        const res = await handleEnterpriseArkV3(
            req('POST', '/api/v3/contents/generations/tasks', {
                model: 'doubao-seedance-2-5-260628',
                content: [{ type: 'text', text: 'x' }],
                resolution: '480p',
                safety_identifier: 'end-user-99',
                output_format: 'MOV',
                tools: [{ type: 'web_search' }],
            }),
            '/contents/generations/tasks',
        );
        expect(res.status).toBe(200);
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                safety_identifier: 'end-user-99',
                output_format: 'mov',
                tools: [{ type: 'web_search' }],
            }),
        });
        // tools 也透传到了适配器(反向白名单)
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ tools: [{ type: 'web_search' }] }),
            expect.any(String),
        );
    });

    it('ark 提交:execution_expires_after / bitrate_mode / moderation_options 不再 400(客户 2026-09-23 实测被拒);expires 落库并在查询回显', async () => {
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-nf2', task_id: 'cgt-nf2', status: 'queued' }),
        );
        const res = await handleEnterpriseArkV3(
            req('POST', '/api/v3/contents/generations/tasks', {
                model: 'seedance-2-5',
                content: [{ type: 'text', text: '清晨城市公园' }],
                resolution: '720p',
                duration: 4,
                ratio: '16:9',
                execution_expires_after: 3600,
                bitrate_mode: 'vbr',
                moderation_options: { ips: ['ip-1'] },
            }),
            '/contents/generations/tasks',
        );
        expect(res.status).toBe(200);
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ execution_expires_after: 3600 }),
        });
        // 透传到适配器(cn-adapter 反向白名单再转上游)
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ execution_expires_after: 3600, bitrate_mode: 'vbr' }),
            expect.any(String),
        );
        // 查询回显客户传的阈值,而不是官方默认 172800
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...cnTask, id: 'cgt-nf2', execution_expires_after: 3600 });
        pollVideoWithKey.mockResolvedValue(
            NextResponse.json({
                id: 'cgt-nf2',
                task_id: 'cgt-nf2',
                object: 'video',
                status: 'in_progress',
                progress: 50,
            }),
        );
        const q = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-nf2'),
            '/contents/generations/tasks/cgt-nf2',
        );
        expect(((await q.json()) as Record<string, unknown>).execution_expires_after).toBe(3600);
    });

    it('ark 提交:draft(样片模式)不再 400(客户 2026-10-08 国内版 2.5 实测被拒),原样透传到适配器', async () => {
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-draft1', task_id: 'cgt-draft1', status: 'queued' }),
        );
        const res = await handleEnterpriseArkV3(
            req('POST', '/api/v3/contents/generations/tasks', {
                model: 'doubao-seedance-2-5',
                content: [{ type: 'text', text: '雏菊花田,镜头拉近到花瓣露珠特写' }],
                resolution: '480p',
                generate_audio: true,
                ratio: '16:9',
                duration: 5,
                watermark: false,
                draft: true,
            }),
            '/contents/generations/tasks',
        );
        expect(res.status).toBe(200);
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({ draft: true, watermark: false }),
            expect.any(String),
        );
    });

    it('ark 提交:没传这三项 → 落库 null / 省略(存量语义不变)', async () => {
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-nf0', task_id: 'cgt-nf0', status: 'queued' }),
        );
        await handleEnterpriseArkV3(
            req('POST', '/api/v3/contents/generations/tasks', {
                model: 'doubao-seedance-2-5-260628',
                content: [{ type: 'text', text: 'x' }],
                resolution: '720p',
            }),
            '/contents/generations/tasks',
        );
        const data = (db.seedanceVideoTask.create.mock.calls[0][0] as { data: Record<string, unknown> }).data;
        expect(data.safety_identifier).toBeNull();
        expect(data.output_format).toBeNull();
        expect(data.tools).toBeUndefined();
        expect(data.execution_expires_after).toBeNull();
    });

    it('cn 查询(xinhankr 线,适配器不回显任何元数据)→ 新字段全部从落库值 / 官方默认值合成', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(cnTask);
        pollVideoWithKey.mockResolvedValue(
            NextResponse.json({
                id: 'cgt-nf1',
                task_id: 'cgt-nf1',
                object: 'video',
                status: 'in_progress',
                progress: 50,
            }),
        );
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-nf1'),
            '/contents/generations/tasks/cgt-nf1',
        );
        const body = (await res.json()) as Record<string, unknown>;
        expect(body.status).toBe('running');
        expect(body.safety_identifier).toBe('end-user-99');
        expect(body.output_format).toBe('mov');
        expect(body.tools).toEqual([{ type: 'web_search' }]);
        expect(body.service_tier).toBe('default');
        expect(body.framespersecond).toBe(24);
        expect(body.execution_expires_after).toBe(172800);
        expect(body.generate_audio).toBe(false);
        expect(body.seed).toBe(7);
        expect(body.frames).toBe(24 * 4 + 1);
        expect(body.draft).toBe(false); // 2026-10-08 起 cn 形也出 draft(官方 SDK 字段),非正片不出 draft_task_id
        expect('draft_task_id' in body).toBe(false);
        expect('upstream_id' in body).toBe(false);
    });

    it('cn 查询(2.5 480p 走 service-inference.ai,适配器带方舟元数据)→ 上游真值优先于落库值', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...cnTask, status: 'completed', tokens: BigInt(38830) });
        chargeEnterpriseVideoTask.mockResolvedValue({ outcome: 'already_billed', costCny: 0 });
        pollVideoWithKey.mockResolvedValue(
            NextResponse.json({
                id: 'cgt-nf1',
                task_id: 'cgt-nf1',
                object: 'video',
                status: 'completed',
                progress: 100,
                video_url: 'https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/x.mp4',
                usage: { completion_tokens: 38830, total_tokens: 38830 },
                duration: 4,
                ratio: '16:9',
                resolution: '480p',
                framespersecond: 24,
                generate_audio: false,
                execution_expires_after: 172800,
                seed: 53041,
                upstream_created_at: 1790091874,
                upstream_updated_at: 1790092007,
                last_frame_url: '',
                output_format: 'mp4',
                safety_identifier: 'upstream-echo',
                service_tier: 'default',
            }),
        );
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-nf1'),
            '/contents/generations/tasks/cgt-nf1',
        );
        const body = (await res.json()) as Record<string, unknown>;
        expect(body.status).toBe('succeeded');
        expect(body.safety_identifier).toBe('upstream-echo');
        expect(body.output_format).toBe('mp4');
        expect(body.seed).toBe(53041);
        expect(body.created_at).toBe(1790091874);
        expect(body.updated_at).toBe(1790092007);
        expect(body.frames).toBe(97);
        expect((body.content as Record<string, unknown>).last_frame_url).toBe('');
        expect((body.content as Record<string, unknown>).video_url).toContain('volces.com');
    });

    it('已 failed 短路 / 降级两条路也带新字段(客户契约校验不分状态)', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...cnTask, status: 'failed', fail_reason: '审核未通过' });
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-nf1'),
            '/contents/generations/tasks/cgt-nf1',
        );
        const body = (await res.json()) as Record<string, unknown>;
        expect(body.status).toBe('failed');
        expect(body.output_format).toBe('mov');
        expect(body.safety_identifier).toBe('end-user-99');
        expect(body.service_tier).toBe('default');
    });
});

// 2026-09-29 客户测试报告(国内版 seedance 2.5):
//  ① body 没传 duration、提示词里写 `--duration 25` → 官方出 25s,我们硬填 5s 出片;
//  ② duration=-1 / 不传 ratio → 查询响应回显的是提交参数(-1 / 16:9),不是成片真值(10s / 9:16)。
// 2026-10-13 智象未来 conformance 报告(国内 fast/mini + 海外 promax-fast/mini):
//  ① service_tier=flex / priority=-1 / priority=10 被 200 受理 —— 上游异步拒(failed,不计费),客户以为受理并计费;
//  ② 缺 model / 别名模型 / body 非对象 对海外 key 先吃 403 region_mismatch,期望 400。
describe('提交入口同步校验(2026-10-13 conformance)', () => {
    const submit = (body: unknown) =>
        handleEnterpriseArkV3(req('POST', '/api/v3/contents/generations/tasks', body), '/contents/generations/tasks');
    const text = (t: string) => [{ type: 'text', text: t }];
    const code = async (r: Response) => ((await r.json()) as { error?: { code?: string } }).error?.code;

    beforeEach(() => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-sv1', task_id: 'cgt-sv1', status: 'queued' })),
        );
    });

    it('service_tier=flex → 400,不打上游', async () => {
        const r = await submit({
            model: 'seedance-2-0-fast',
            content: text('x'),
            resolution: '480p',
            duration: 4,
            service_tier: 'flex',
        });
        expect(r.status).toBe(400);
        expect(await code(r)).toBe('invalid_request');
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('service_tier=default → 200,且不转发给上游(上游要求为空)', async () => {
        const r = await submit({
            model: 'seedance-2-0-fast',
            content: text('x'),
            resolution: '480p',
            duration: 4,
            service_tier: 'default',
        });
        expect(r.status).toBe(200);
        const sent = submitVideoWithKey.mock.calls[0][0] as Record<string, unknown>;
        expect('service_tier' in sent).toBe(false);
    });

    it('priority=-1 / 10 / 非整数 → 400;0 / 9 → 200', async () => {
        for (const bad of [-1, 10, 1.5, '3']) {
            const r = await submit({
                model: 'seedance-2-0-mini',
                content: text('x'),
                resolution: '480p',
                duration: 4,
                priority: bad,
            });
            expect(r.status, `priority=${String(bad)}`).toBe(400);
        }
        expect(submitVideoWithKey).not.toHaveBeenCalled();
        for (const ok of [0, 9]) {
            const r = await submit({
                model: 'seedance-2-0-mini',
                content: text('x'),
                resolution: '480p',
                duration: 4,
                priority: ok,
            });
            expect(r.status, `priority=${ok}`).toBe(200);
        }
    });

    it('缺 model / 未知模型名 / body 为数组 → 400,先于版本门(不触发鉴权,不再 403 region_mismatch)', async () => {
        resolveEnterpriseAuth.mockResolvedValue({ ok: false, status: 403, code: 'region_mismatch', message: 'x' });
        const missing = await submit({ content: text('x') });
        expect(missing.status).toBe(400);
        expect(await code(missing)).toBe('invalid_request');
        const alias = await submit({ model: 'dreamina-seedance-2-0', content: text('x') });
        expect(alias.status).toBe(400);
        expect(await code(alias)).toBe('model_not_found');
        const arr = await submit([{ model: 'seedance-2-0' }]);
        expect(arr.status).toBe(400);
        expect(resolveEnterpriseAuth).not.toHaveBeenCalled();
    });
});

describe('duration 内联指令 + 成片真值回显(2026-09-29)', () => {
    const submit = (body: Record<string, unknown>) =>
        handleEnterpriseArkV3(req('POST', '/api/v3/contents/generations/tasks', body), '/contents/generations/tasks');
    const text = (t: string) => [{ type: 'text', text: t }];

    beforeEach(() => {
        submitVideoWithKey.mockImplementation(() =>
            Promise.resolve(NextResponse.json({ id: 'cgt-in1', task_id: 'cgt-in1', status: 'queued' })),
        );
    });

    it('body 没传 duration + 文本 `--duration 25` → 按 25s 估价并落库', async () => {
        const res = await submit({
            model: 'doubao-seedance-2-5-260628',
            resolution: '720p',
            content: text('森林里雾气缓缓流动 --duration 25'),
        });
        expect(res.status).toBe(200);
        expect(estimateEnterpriseCostCny).toHaveBeenCalledWith('u1', '720p', 25, false, '2.5', 'cn');
        expect(db.seedanceVideoTask.create).toHaveBeenLastCalledWith({
            data: expect.objectContaining({ duration: 25 }),
        });
    });

    it('body 传了 duration → body 胜出(文本指令不生效)', async () => {
        await submit({
            model: 'doubao-seedance-2-5-260628',
            resolution: '720p',
            duration: 6,
            content: text('x --duration 25'),
        });
        expect(db.seedanceVideoTask.create).toHaveBeenLastCalledWith({
            data: expect.objectContaining({ duration: 6 }),
        });
    });

    it('内联值不合法(弱校验:越界 / 2.0 系超 15s)→ 当没写,缺省 5,不 400', async () => {
        const a = await submit({ model: 'doubao-seedance-2-5-260628', content: text('x --duration 31') });
        expect(a.status).toBe(200);
        expect(db.seedanceVideoTask.create).toHaveBeenLastCalledWith({
            data: expect.objectContaining({ duration: 5 }),
        });
        const b = await submit({ model: 'doubao-seedance-2-0-260128', content: text('x --dur 25') });
        expect(b.status).toBe(200);
        expect(db.seedanceVideoTask.create).toHaveBeenLastCalledWith({
            data: expect.objectContaining({ duration: 5 }),
        });
    });

    it('ratio 没传 → 落库 NULL(模型自选),不再落 16:9;传了照存', async () => {
        await submit({ model: 'doubao-seedance-2-5-260628', content: text('x') });
        expect(db.seedanceVideoTask.create).toHaveBeenLastCalledWith({
            data: expect.objectContaining({ ratio: null }),
        });
        await submit({ model: 'doubao-seedance-2-5-260628', ratio: '9:16', content: text('x') });
        expect(db.seedanceVideoTask.create).toHaveBeenLastCalledWith({
            data: expect.objectContaining({ ratio: '9:16' }),
        });
    });

    const task = {
        id: 'cgt-p3',
        tier: 'enterprise-portal',
        user_id: 'u1',
        model: 'seedance-2-5',
        resolution: '720p',
        has_video: false,
        status: 'in_progress',
        tokens: null,
        created_at: new Date('2026-09-29T16:58:37Z'),
        duration: -1,
        ratio: null,
        seed: null,
        generate_audio: true,
        fail_reason: null,
    };
    // 国内版 xinhankr 线的完成态:只有 url + usage,不带 duration / ratio
    const completed = () =>
        NextResponse.json({
            id: 'cgt-p3',
            task_id: 'cgt-p3',
            object: 'video',
            status: 'completed',
            progress: 100,
            video_url: 'https://vod/p3.mp4',
            usage: { completion_tokens: 207421, total_tokens: 207421 },
        });
    const poll = async () => {
        const res = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-p3'),
            '/contents/generations/tasks/cgt-p3',
        );
        return (await res.json()) as Record<string, unknown>;
    };

    it('duration=-1 + 上游不回显 → 回显成片实测值(10.101s → 10、720×1280 → 9:16)并回填任务行', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(task);
        chargeEnterpriseVideoTask.mockResolvedValue({ outcome: 'charged', costCny: 14.52 });
        pollVideoWithKey.mockResolvedValue(completed());
        probeVideoMeta.mockResolvedValue({ durationSec: 10.101, width: 720, height: 1280 });
        const body = await poll();
        expect(probeVideoMeta).toHaveBeenCalledWith('https://vod/p3.mp4');
        expect(body.duration).toBe(10);
        expect(body.ratio).toBe('9:16');
        expect(body.frames).toBe(241);
        expect(db.seedanceVideoTask.update).toHaveBeenCalledWith({
            where: { id: 'cgt-p3' },
            data: { duration: 10, ratio: '9:16' },
        });
    });

    it('探测失败 → 无输入视频按 token 反推整数秒(仅回显不落库);ratio 回落缺省', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(task);
        chargeEnterpriseVideoTask.mockResolvedValue({ outcome: 'charged', costCny: 14.52 });
        pollVideoWithKey.mockResolvedValue(completed());
        const body = await poll();
        expect(body.duration).toBe(10);
        expect(db.seedanceVideoTask.update).not.toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ duration: expect.anything() }) }),
        );
    });

    it('探测失败 + 含输入视频 → token 混了输入时长反推不出,保持 -1', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...task, has_video: true });
        chargeEnterpriseVideoTask.mockResolvedValue({ outcome: 'charged', costCny: 14.52 });
        pollVideoWithKey.mockResolvedValue(completed());
        const body = await poll();
        expect(body.duration).toBe(-1);
    });

    it('提交参数已确定(duration=5 / ratio=16:9)→ 不探测,原样回显', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...task, duration: 5, ratio: '16:9' });
        chargeEnterpriseVideoTask.mockResolvedValue({ outcome: 'charged', costCny: 7.29 });
        pollVideoWithKey.mockResolvedValue(completed());
        const body = await poll();
        expect(probeVideoMeta).not.toHaveBeenCalled();
        expect(body.duration).toBe(5);
        expect(body.ratio).toBe('16:9');
    });

    it('未完成 → 不探测', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(task);
        pollVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-p3', task_id: 'cgt-p3', object: 'video', status: 'in_progress' }),
        );
        const body = await poll();
        expect(probeVideoMeta).not.toHaveBeenCalled();
        expect(body.duration).toBe(-1);
    });
});

/**
 * 2026-10-08 样片模式第二步(火山官方 draft_task):content 里引用客户样片任务号出正片。
 * proxy 只做归属 / 完成态 / 渠道校验 + 估价落库口径沿用样片行;号的翻译(→ 方舟真号)在适配器。
 */
describe('样片出正片(draft_task,2026-10-08)', () => {
    const draftRow = {
        id: 'cgt-draft1',
        tier: 'enterprise-portal',
        user_id: 'u1',
        model: 'seedance-2-5',
        resolution: '480p',
        status: 'completed',
        tokens: BigInt(38830),
        created_at: new Date('2026-10-08T02:00:00Z'),
        duration: 10,
        ratio: '9:16',
        seed: null,
        generate_audio: false,
        has_video: true,
        fail_reason: null,
        draft: true,
        draft_task_id: null,
    };
    const finalBody = {
        model: 'doubao-seedance-2-5-260628',
        content: [{ type: 'draft_task', draft_task: { id: 'cgt-draft1' } }],
        resolution: '1080p',
    };

    it('本人已完成的样片 → 200;draft_task 原样交适配器;时长/含视频/比例/音频沿用样片行;落库 draft_task_id', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValueOnce(draftRow);
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-final1', task_id: 'cgt-final1', status: 'queued' }),
        );
        const res = await handleEnterpriseArkV3(
            req('POST', '/api/v3/contents/generations/tasks', finalBody),
            '/contents/generations/tasks',
        );
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ id: 'cgt-final1' });
        expect(submitVideoWithKey).toHaveBeenCalledWith(
            expect.objectContaining({
                content: [{ type: 'draft_task', draft_task: { id: 'cgt-draft1' } }],
                resolution: '1080p',
            }),
            expect.any(String),
        );
        // 估价:时长取样片行 10s(客户没传)、含视频沿用样片(true)、正片分辨率 1080p
        expect(estimateEnterpriseCostCny).toHaveBeenCalledWith('u1', '1080p', 10, true, '2.5', 'cn');
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                id: 'cgt-final1',
                resolution: '1080p',
                duration: 10,
                has_video: true,
                ratio: '9:16',
                generate_audio: false,
                draft: null,
                draft_task_id: 'cgt-draft1',
            }),
        });
    });

    it('客户显式传了 duration / generate_audio → 以客户值为准(由上游判)', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValueOnce(draftRow);
        submitVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-final2', task_id: 'cgt-final2', status: 'queued' }),
        );
        const res = await handleEnterpriseArkV3(
            req('POST', '/api/v3/contents/generations/tasks', { ...finalBody, duration: 4, generate_audio: true }),
            '/contents/generations/tasks',
        );
        expect(res.status).toBe(200);
        expect(estimateEnterpriseCostCny).toHaveBeenCalledWith('u1', '1080p', 4, true, '2.5', 'cn');
        expect(db.seedanceVideoTask.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ duration: 4, generate_audio: true, draft_task_id: 'cgt-draft1' }),
        });
    });

    it('别人的样片号 / 不存在 → 400 且不打上游(IDOR)', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValueOnce({ ...draftRow, user_id: 'someone-else' });
        const res = await handleEnterpriseArkV3(
            req('POST', '/api/v3/contents/generations/tasks', finalBody),
            '/contents/generations/tasks',
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { message: string } }).error.message).toContain('不是你名下');
        expect(submitVideoWithKey).not.toHaveBeenCalled();

        db.seedanceVideoTask.findUnique.mockResolvedValueOnce(null);
        const res2 = await handleEnterpriseArkV3(
            req('POST', '/api/v3/contents/generations/tasks', finalBody),
            '/contents/generations/tasks',
        );
        expect(res2.status).toBe(400);
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('样片尚未完成 → 400(文案带火山态);draft_task 缺 id → 400', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValueOnce({ ...draftRow, status: 'queued' });
        const res = await handleEnterpriseArkV3(
            req('POST', '/api/v3/contents/generations/tasks', finalBody),
            '/contents/generations/tasks',
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { message: string } }).error.message).toContain('尚未完成');

        const bad = await handleEnterpriseArkV3(
            req('POST', '/api/v3/contents/generations/tasks', {
                ...finalBody,
                content: [{ type: 'draft_task', draft_task: {} }],
            }),
            '/contents/generations/tasks',
        );
        expect(bad.status).toBe(400);
        expect(submitVideoWithKey).not.toHaveBeenCalled();
    });

    it('查询:正片任务回显 draft_task_id(客户样片号)+ draft=false;样片任务 draft=true', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({
            ...draftRow,
            id: 'cgt-final1',
            resolution: '1080p',
            status: 'in_progress',
            tokens: null,
            draft: null,
            draft_task_id: 'cgt-draft1',
        });
        pollVideoWithKey.mockResolvedValue(
            NextResponse.json({ id: 'cgt-final1', task_id: 'cgt-final1', object: 'video', status: 'in_progress' }),
        );
        const q = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-final1'),
            '/contents/generations/tasks/cgt-final1',
        );
        const b = (await q.json()) as Record<string, unknown>;
        expect(b.draft).toBe(false);
        expect(b.draft_task_id).toBe('cgt-draft1');

        __resetPollCache();
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...draftRow, status: 'in_progress', tokens: null });
        pollVideoWithKey.mockResolvedValue(
            NextResponse.json({
                id: 'cgt-draft1',
                task_id: 'cgt-draft1',
                object: 'video',
                status: 'in_progress',
                draft: true,
            }),
        );
        const q2 = await handleEnterpriseArkV3(
            req('GET', '/api/v3/contents/generations/tasks/cgt-draft1'),
            '/contents/generations/tasks/cgt-draft1',
        );
        const b2 = (await q2.json()) as Record<string, unknown>;
        expect(b2.draft).toBe(true);
        expect('draft_task_id' in b2).toBe(false);
    });
});

describe('DELETE 任务 → 请求日志落行(2026-11-18)', () => {
    // 删除会抹掉任务行,之后轮询一律 404;不记 DELETE,后台时间线上任务像凭空消失
    // (jingdong cgt-20261118073737-n96ws:提交 4 分半后客户自己 DELETE,随后轮询 2 小时 404)。
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const reqlogRows = () =>
        (db.enterpriseRequestLog.create.mock.calls as unknown as Array<[{ data: Record<string, unknown> }]>).map(
            (c) => c[0].data,
        );
    const del = (id: string) =>
        handleEnterpriseArkV3(
            req('DELETE', `/api/v3/contents/generations/tasks/${id}`),
            `/contents/generations/tasks/${id}`,
        );
    // 前面的用例把 create 设成过 reject(clearAllMocks 不清实现)—— 这里恢复成写入成功。
    beforeEach(() => {
        db.enterpriseRequestLog.create.mockResolvedValue({});
    });
    const taskRow = (status: string) => ({
        id: 'cgt-d1',
        user_id: 'u1',
        tier: 'enterprise-portal',
        model: 'seedance-2-0',
        status,
    });

    it('排队中任务 → 204,取消上游 + 删行,落 kind=delete / outcome=cancelled', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(taskRow('queued'));
        const res = await del('cgt-d1');
        expect(res.status).toBe(204);
        expect(cancelVideoWithKey).toHaveBeenCalledTimes(1);
        expect(db.seedanceVideoTask.delete).toHaveBeenCalledWith({ where: { id: 'cgt-d1' } });
        await flush();
        const rows = reqlogRows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            kind: 'delete',
            format: 'ark',
            user_id: 'u1',
            key_id: 'k1',
            region: 'cn',
            model: 'seedance-2-0',
            task_id: 'cgt-d1',
            http_status: 204,
            outcome: 'cancelled',
            error_code: null,
        });
    });

    it('终态任务 → 204,不打上游,outcome=deleted', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(taskRow('completed'));
        const res = await del('cgt-d1');
        expect(res.status).toBe(204);
        expect(cancelVideoWithKey).not.toHaveBeenCalled();
        await flush();
        expect(reqlogRows()[0]).toMatchObject({ kind: 'delete', http_status: 204, outcome: 'deleted' });
    });

    it('任务不存在 / 非本人 → 404 也落行(error_code=not_found,无 outcome),不删库', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue({ ...taskRow('queued'), user_id: 'someone-else' });
        const res = await del('cgt-d1');
        expect(res.status).toBe(404);
        expect(db.seedanceVideoTask.delete).not.toHaveBeenCalled();
        await flush();
        expect(reqlogRows()[0]).toMatchObject({
            kind: 'delete',
            task_id: 'cgt-d1',
            user_id: 'u1',
            http_status: 404,
            error_code: 'not_found',
            outcome: null,
        });
    });

    it('日志写失败不影响删除(fire-and-forget)', async () => {
        db.seedanceVideoTask.findUnique.mockResolvedValue(taskRow('completed'));
        db.enterpriseRequestLog.create.mockRejectedValue(new Error('db down'));
        const res = await del('cgt-d1');
        expect(res.status).toBe(204);
        await flush();
    });
});
