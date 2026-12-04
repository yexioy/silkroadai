/**
 * gpt-image-2.6 GIF 规则。帧数 / 帧时长 / 拼图报错的 ground truth 来自 2026-11-06 ztyunjuan 透出的官方错误原文,
 * 放大尺寸对照 ztyunjuan 实测(512×512 → 816×816、512×768 → 672×992)。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { handleAdapter25Image, imageDimensions, sniffOutputFormat } from '@/lib/image-adapter25/adapter';
import {
    gifDeliveryProblem,
    gifDimensions,
    gifFrameCount,
    gifFrameCountOf,
    gifSheetDims,
    gifSheetError,
    gifUpstreamDims,
    gpt26ParamError,
    pickFrameIndices,
    pruneGpt26Extras,
    resizeGifB64,
    retimeGifB64,
    takeEditsGifFrameParams,
} from '@/lib/image-adapter25/gif';
import { resolveOutputBackground } from '@/lib/image/opacity';

async function animatedGif(size: number, frames: number, delayMs: number): Promise<Buffer> {
    const pages = await Promise.all(
        Array.from({ length: frames }, (_, i) =>
            sharp({ create: { width: size, height: size, channels: 3, background: { r: 25 * i, g: 80, b: 120 } } })
                .png()
                .toBuffer(),
        ),
    );
    return sharp(pages, { join: { animated: true } })
        .gif({ delay: Array.from({ length: frames }, () => delayMs) })
        .toBuffer();
}

const framesOf = async (b64: string) => {
    const m = await sharp(Buffer.from(b64, 'base64'), { animated: true }).metadata();
    return { pages: m.pages, delay: m.delay, w: m.width, h: m.pageHeight };
};

describe('gifSheetDims / gifFrameCount', () => {
    it.each([
        [512, 512, 2, 2048, 1024],
        [512, 512, 8, 2048, 1024],
        [512, 512, 9, 1536, 1536],
        [512, 512, 10, 2048, 1536],
        [512, 512, 13, 2048, 2048],
        [768, 512, 2, 1536, 2048],
        [512, 768, 2, 2048, 1536],
        [768, 512, 12, 2304, 2048],
    ])('%dx%d %d 帧 → %dx%d', (w, h, frames, sw, sh) => {
        expect(gifSheetDims(w, h, frames)).toEqual({ w: sw, h: sh });
    });

    it('frame_count 缺省按 9 帧', () => {
        expect(gifFrameCount({})).toBe(9);
        expect(gifFrameCount({ frame_count: '4' })).toBe(4);
    });
});

describe('gifUpstreamDims', () => {
    it.each([
        [512, 512, 816, 816],
        [512, 768, 672, 992],
        [256, 256, 816, 816],
    ])('%dx%d 低于下限 → 同比放大到 %dx%d', (w, h, upW, upH) => {
        expect(gifUpstreamDims({ w, h })).toEqual({ w: upW, h: upH });
    });
    it('达到下限的尺寸原样发', () => {
        expect(gifUpstreamDims({ w: 816, h: 816 })).toEqual({ w: 816, h: 816 });
    });
});

describe('gpt26ParamError', () => {
    const gif = (extra: Record<string, string>) => gpt26ParamError({ output_format: 'gif', ...extra }, false);

    it('svg 立即拒,param 指向 output_format', () => {
        expect(gpt26ParamError({ output_format: 'SVG' }, false)).toMatchObject({
            param: 'output_format',
            code: 'invalid_value',
        });
    });
    it.each([
        [{ frame_count: '1' }, 'frame_count'],
        [{ frame_count: '17' }, 'frame_count'],
        [{ frame_count: '2.5' }, 'frame_count'],
        [{ frame_duration_ms: '10' }, 'frame_duration_ms'],
        [{ output_compression: '50' }, 'output_compression'],
        [{ background: 'transparent' }, 'background'],
        [{ complexity: 'bogus' }, 'complexity'],
    ])('%j → 400 param=%s', (extra, param) => {
        expect(gif(extra)?.param).toBe(param);
    });
    it('GIF 不收蒙版', () => {
        expect(gpt26ParamError({ output_format: 'gif' }, true)?.param).toBe('mask');
    });
    it('改图出 GIF:frame_count 2-9、frame_duration_ms 放行(本地处理),10-16 说明改图上限', () => {
        expect(gpt26ParamError({ output_format: 'gif', frame_count: '3' }, false, true)).toBeNull();
        expect(gpt26ParamError({ output_format: 'gif', frame_count: '9' }, false, true)).toBeNull();
        expect(gpt26ParamError({ output_format: 'gif', frame_duration_ms: '100' }, false, true)).toBeNull();
        expect(gpt26ParamError({ output_format: 'gif' }, false, true)).toBeNull();
        expect(gpt26ParamError({ output_format: 'gif', frame_count: '12' }, false, true)).toEqual({
            detail: "Invalid 'frame_count' for GIF output from image edits. Received 12. Use an integer from 2 to 9, or omit 'frame_count' to use 9.",
            param: 'frame_count',
            code: 'invalid_value',
        });
        // 文生图不受改图上限影响;越过官方 2-16 仍是官方文案
        expect(gpt26ParamError({ output_format: 'gif', frame_count: '12' }, false, false)).toBeNull();
        expect(gpt26ParamError({ output_format: 'gif', frame_count: '17' }, false, true)?.detail).toMatch(
            /^Invalid 'frame_count' for GIF output\. Received 17/,
        );
        expect(gpt26ParamError({ output_format: 'gif', frame_duration_ms: '10' }, false, true)?.code).toBe(
            'integer_below_min_value',
        );
    });
    it('合法组合放行;帧时长没有上限(上游实测 3000ms 通过)', () => {
        expect(gif({ frame_count: '16', frame_duration_ms: '3000', complexity: 'low' })).toBeNull();
    });
    it('非 GIF 的 compression / 透明背景不归这里管', () => {
        expect(gpt26ParamError({ output_format: 'webp', output_compression: '50' }, false)).toBeNull();
        expect(gpt26ParamError({ background: 'transparent' }, false)).toBeNull();
    });
});

describe('pruneGpt26Extras', () => {
    const extras = { output_format: 'gif', frame_count: '4', frame_duration_ms: '100', complexity: 'low' };
    it('2.6 GIF 全留', () => {
        expect(pruneGpt26Extras(extras, true)).toEqual(extras);
    });
    it('2.6 非 GIF 去掉帧参数,保留 complexity', () => {
        expect(pruneGpt26Extras({ ...extras, output_format: 'png' }, true)).toEqual({
            output_format: 'png',
            complexity: 'low',
        });
    });
    it('非 2.6 模型一个都不发上游', () => {
        expect(pruneGpt26Extras(extras, false)).toEqual({ output_format: 'gif' });
    });
});

describe('改图 GIF 帧参数本地处理', () => {
    it('takeEditsGifFrameParams:帧参数不发上游,交给本地', () => {
        const extras = { output_format: 'gif', frame_count: '3', frame_duration_ms: '100', complexity: 'low' };
        expect(takeEditsGifFrameParams(extras)).toEqual({
            upstreamExtras: { output_format: 'gif', complexity: 'low' },
            retime: { frames: 3, durationMs: 100 },
        });
        expect(takeEditsGifFrameParams({ output_format: 'gif', frame_duration_ms: '50' }).retime).toEqual({
            frames: null,
            durationMs: 50,
        });
        const none = { output_format: 'gif' };
        expect(takeEditsGifFrameParams(none)).toEqual({ upstreamExtras: none, retime: null });
    });
    it.each([
        [9, 3, [0, 3, 6]],
        [9, 2, [0, 4]],
        [9, 4, [0, 2, 4, 6]],
        [9, 9, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
        [9, 12, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
    ])('pickFrameIndices(%i, %i) = %j', (total, n, want) => {
        expect(pickFrameIndices(total, n)).toEqual(want);
    });
    it('retimeGifB64 抽帧 + 改时长:9 帧取 3 帧,取的是第 0/3/6 帧', async () => {
        const b64 = (await animatedGif(32, 9, 200)).toString('base64');
        const out = await retimeGifB64(b64, { frames: 3, durationMs: 100 });
        expect(await framesOf(out)).toEqual({ pages: 3, delay: [100, 100, 100], w: 32, h: 32 });
        const reds = await Promise.all(
            [0, 1, 2].map(async (page) => {
                const { data } = await sharp(Buffer.from(out, 'base64'), { page })
                    .raw()
                    .toBuffer({ resolveWithObject: true });
                return data[0];
            }),
        );
        // animatedGif 第 i 帧 r = 25·i → 0 / 75 / 150(GIF 调色板量化允许小误差)
        reds.forEach((r, k) => expect(Math.abs(r - [0, 75, 150][k])).toBeLessThanOrEqual(8));
    });
    it('只改时长:帧数不变;只抽帧:时长取官方默认 200', async () => {
        const b64 = (await animatedGif(32, 9, 200)).toString('base64');
        expect(await framesOf(await retimeGifB64(b64, { frames: null, durationMs: 50 }))).toMatchObject({
            pages: 9,
            delay: Array(9).fill(50),
        });
        expect(await framesOf(await retimeGifB64(b64, { frames: 4, durationMs: null }))).toMatchObject({
            pages: 4,
            delay: [200, 200, 200, 200],
        });
    });
    it('不是 GIF / 单帧 → 原样', async () => {
        expect(await retimeGifB64('iVBORw0KGgo=', { frames: 3, durationMs: 100 })).toBe('iVBORw0KGgo=');
        const single = (
            await sharp({ create: { width: 8, height: 8, channels: 3, background: '#f00' } })
                .gif()
                .toBuffer()
        ).toString('base64');
        expect(await retimeGifB64(single, { frames: 3, durationMs: 100 })).toBe(single);
    });
});

describe('GIF 字节', () => {
    it('imageDimensions / sniffOutputFormat 认 GIF', async () => {
        const buf = await animatedGif(32, 2, 100);
        expect(gifDimensions(buf)).toEqual({ w: 32, h: 32 });
        expect(imageDimensions(buf)).toEqual({ w: 32, h: 32 });
        expect(sniffOutputFormat(buf)).toBe('gif');
    });
    it('resizeGifB64 缩到目标尺寸,帧数和帧时长不变', async () => {
        const b64 = (await animatedGif(64, 4, 100)).toString('base64');
        const out = await resizeGifB64(b64, { w: 32, h: 32 });
        expect(await framesOf(out)).toEqual({ pages: 4, delay: [100, 100, 100, 100], w: 32, h: 32 });
    });
    it('已是目标尺寸 / 不是 GIF → 原样', async () => {
        const b64 = (await animatedGif(32, 2, 100)).toString('base64');
        expect(await resizeGifB64(b64, { w: 32, h: 32 })).toBe(b64);
        expect(await resizeGifB64('iVBORw0KGgo=', { w: 32, h: 32 })).toBe('iVBORw0KGgo=');
    });
    it('background=opaque 不压平动图', async () => {
        const b64 = (await animatedGif(32, 3, 100)).toString('base64');
        expect(await resolveOutputBackground(b64, 'opaque')).toEqual({ b64, background: 'opaque' });
    });
});

describe('适配器 GIF 全流程', () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => vi.unstubAllGlobals());

    const post = (provider: string, model: string, body: Record<string, unknown>) =>
        handleAdapter25Image(
            new NextRequest(`http://portal.test/image-adapter25/${provider}/v1/images/generations`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: 'Bearer sk-upstream-test' },
                body: JSON.stringify({ model, prompt: 'x', output_format: 'gif', quality: 'low', ...body }),
            }),
            'generations',
            provider,
        );
    const upstreamReturns = (b64: string) =>
        fetchMock.mockImplementation(
            async () =>
                new Response(JSON.stringify({ created: 1, data: [{ b64_json: b64 }] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }),
        );
    const sent = () => JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as Record<string, unknown>;

    it('帧参数以整数发上游,512×512 放大发出、缩回交付,回显 gif 并按交付尺寸计费', async () => {
        upstreamReturns((await animatedGif(816, 4, 100)).toString('base64'));
        const res = await post('ztyunjuan26', 'gpt-image-2.6-flare', {
            size: '512x512',
            frame_count: 4,
            frame_duration_ms: 100,
            complexity: 'low',
        });
        expect(res.status).toBe(200);
        expect(sent()).toMatchObject({
            size: '816x816',
            frame_count: 4,
            frame_duration_ms: 100,
            complexity: 'low',
            output_format: 'gif',
        });
        const j = (await res.json()) as {
            size: string;
            output_format: string;
            background: string;
            data: Array<{ b64_json: string }>;
        };
        expect(j).toMatchObject({ size: '512x512', output_format: 'gif', background: 'opaque' });
        expect(await framesOf(j.data[0].b64_json)).toMatchObject({ pages: 4, w: 512, h: 512 });
    });

    it('we-token 2.6(无 gif 能力声明)忽略 frame_count 交 9 帧 → 抽回请求的 2 帧(2026-11-19 客户反馈)', async () => {
        upstreamReturns((await animatedGif(816, 9, 200)).toString('base64'));
        const res = await post('ztyunjuan26', 'gpt-image-2.6-flare', { frame_count: 2 });
        expect(res.status).toBe(200);
        expect(sent()).toMatchObject({ frame_count: 2 });
        const j = (await res.json()) as { data: Array<{ b64_json: string }> };
        expect(await framesOf(j.data[0].b64_json)).toMatchObject({ pages: 2, w: 512, h: 512 });
    });

    it('缺省 size 按 512×512:上游收 816×816(不把 1024² 的 auto 发上游)', async () => {
        upstreamReturns((await animatedGif(816, 2, 200)).toString('base64'));
        const res = await post('ztyunjuan26', 'gpt-image-2.6-flare', {});
        expect(res.status).toBe(200);
        expect(sent().size).toBe('816x816');
        expect(((await res.json()) as { size: string }).size).toBe('512x512');
    });

    it('上游拼图放不下 → 终态 400,param=size,不 failover', async () => {
        fetchMock.mockImplementation(
            async () =>
                new Response(
                    JSON.stringify({
                        error: {
                            message:
                                "Bad request to openai: No supported sheet fits 4 GIF frames at size '1024x1024'. Invalid size '4096x2048'.",
                            type: 'invalid_request_error',
                        },
                    }),
                    { status: 400, headers: { 'content-type': 'application/json' } },
                ),
        );
        const res = await post('ztyunjuan26', 'gpt-image-2.6-flare', { size: '1024x1024', frame_count: 4 });
        expect(res.status).toBe(400);
        const { error } = (await res.json()) as { error: { message: string; param: string } };
        expect(error.param).toBe('size');
        expect(error.message).toBe('No supported sheet fits 4 GIF frames at the requested size.');
    });

    const postEdit = async (provider: string, fields: Record<string, string>) => {
        const form = new FormData();
        for (const [k, v] of Object.entries({
            model: 'gpt-image-2.6-flare',
            prompt: 'x',
            output_format: 'gif',
            quality: 'low',
            ...fields,
        }))
            form.append(k, v);
        const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#c33' } })
            .png()
            .toBuffer();
        form.append('image', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'i.png');
        return handleAdapter25Image(
            new NextRequest(`http://portal.test/image-adapter25/${provider}/v1/images/edits`, {
                method: 'POST',
                headers: { authorization: 'Bearer sk-upstream-test' },
                body: form,
            }),
            'edits',
            provider,
        );
    };

    it.each(['ztyunjuan26'])('%s 改图 GIF:帧参数不发上游,本地抽成 3 帧 100ms,按 3 帧拼图计费', async (provider) => {
        upstreamReturns((await animatedGif(816, 9, 200)).toString('base64'));
        const res = await postEdit(provider, { size: '512x512', frame_count: '3', frame_duration_ms: '100' });
        expect(res.status).toBe(200);
        const f = fetchMock.mock.calls[0][1]?.body as FormData;
        expect(f.get('frame_count')).toBeNull();
        expect(f.get('frame_duration_ms')).toBeNull();
        expect(f.get('output_format')).toBe('gif');
        expect(f.get('size')).toBe('816x816');
        const j = (await res.json()) as {
            size: string;
            output_format: string;
            usage: { output_tokens: number };
            data: Array<{ b64_json: string }>;
        };
        expect(j).toMatchObject({ size: '512x512', output_format: 'gif' });
        expect(await framesOf(j.data[0].b64_json)).toEqual({ pages: 3, delay: [100, 100, 100], w: 512, h: 512 });
        expect(j.usage.output_tokens).toBe(555); // 512² low,2-8 帧拼 4×2,与官方一致
    });

    it('改图 GIF 不带帧参数:上游的 9 帧原样交付', async () => {
        upstreamReturns((await animatedGif(816, 9, 200)).toString('base64'));
        const res = await postEdit('ztyunjuan26', { size: '816x816' });
        const j = (await res.json()) as { data: Array<{ b64_json: string }> };
        expect(await framesOf(j.data[0].b64_json)).toMatchObject({ pages: 9, w: 816, h: 816 });
    });

    describe.each(['wetokenasia26', 'ztyunjuan26k'])('%s(官k组,nativeOnly):GIF 只交上游原件', (provider) => {
        it('要本地改才给得出的请求 → 503 让路不打上游;17 帧仍 400', async () => {
            const yields = [
                await post(provider, 'gpt-image-2.6-flare', { output_format: 'gif' }), // auto
                await post(provider, 'gpt-image-2.6-flare', { output_format: 'gif', size: '512x512' }),
                await post(provider, 'gpt-image-2.6-flare', { output_format: 'gif', size: '512x512', frame_count: 16 }),
                await postEdit(provider, { size: '512x512' }),
                await postEdit(provider, { size: '832x832', frame_count: '4' }),
                await postEdit(provider, { size: '832x832', frame_count: '16' }),
                await postEdit(provider, { size: '832x832', frame_duration_ms: '100' }),
            ];
            for (const res of yields) {
                expect(res.status).toBe(503);
                expect(((await res.json()) as { error: { code: string } }).error.code).toBe('upstream_unavailable');
            }
            const over = await postEdit(provider, { size: '832x832', frame_count: '17' });
            expect(over.status).toBe(400);
            expect(((await over.json()) as { error: { message: string } }).error.message).toContain('from 2 to 16');
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('svg → 503 让路给同组直连渠道(不回 400,免得代理层去走本组跑不通的两步流程)', async () => {
            const res = await post(provider, 'gpt-image-2.6-sunburst', {
                output_format: 'svg',
                size: '1024x1024',
                svg: { model: 'gpt-6.1-sol' },
            });
            expect(res.status).toBe(503);
            expect(((await res.json()) as { error: { code: string } }).error.code).toBe('upstream_unavailable');
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('原生给得出的 → 尺寸与帧参数原样发上游,交付字节与上游原件一致', async () => {
            const gif = (await animatedGif(832, 4, 100)).toString('base64');
            upstreamReturns(gif);
            const res = await post(provider, 'gpt-image-2.6-flare', {
                output_format: 'gif',
                size: '832x832',
                frame_count: 4,
                frame_duration_ms: 100,
            });
            expect(res.status).toBe(200);
            expect(sent()).toMatchObject({ size: '832x832', frame_count: 4, frame_duration_ms: 100 });
            const j = (await res.json()) as { data: Array<{ b64_json: string }>; size: string };
            expect(j.data[0].b64_json).toBe(gif);
            expect(j.size).toBe('832x832');
        });

        it('改图不带帧参数 → 9 帧原件原样交付', async () => {
            const gif = (await animatedGif(832, 9, 200)).toString('base64');
            upstreamReturns(gif);
            const res = await postEdit(provider, { size: '832x832' });
            expect(res.status).toBe(200);
            expect(((await res.json()) as { data: Array<{ b64_json: string }> }).data[0].b64_json).toBe(gif);
        });

        it.each([
            ['尺寸不符', 816, 4, 100],
            ['帧数不符', 832, 9, 100],
            ['帧时长不符', 832, 4, 200],
        ])('上游交付%s → 503 让路,不本地改', async (_name, size, frames, delay) => {
            upstreamReturns((await animatedGif(size, frames, delay)).toString('base64'));
            const res = await post(provider, 'gpt-image-2.6-flare', {
                output_format: 'gif',
                size: '832x832',
                frame_count: 4,
                frame_duration_ms: 100,
            });
            expect(res.status).toBe(503);
            expect(((await res.json()) as { error: { code: string } }).error.code).toBe('upstream_unavailable');
        });
    });

    it('改图 GIF frame_count=12 → 400 说明改图上限 9,不打上游', async () => {
        const res = await postEdit('ztyunjuan26', { size: '512x512', frame_count: '12' });
        expect(res.status).toBe(400);
        const { error } = (await res.json()) as { error: { message: string; param: string } };
        expect(error.param).toBe('frame_count');
        expect(error.message).toContain('from 2 to 9');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('svg 立即 400,不打上游', async () => {
        const res = await post('ztyunjuan26', 'gpt-image-2.6-flare', { output_format: 'svg', size: '1024x1024' });
        expect(res.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('2.5 模型不带 2.6 字段,尺寸也不改', async () => {
        upstreamReturns((await animatedGif(1024, 2, 200)).toString('base64'));
        await post('wetokenasia25', 'gpt-image-2.5-flare', { size: '1024x1024', frame_count: 4, complexity: 'low' });
        const body = sent();
        expect(body.frame_count).toBeUndefined();
        expect(body.complexity).toBeUndefined();
        expect(body.size).toBe('1024x1024');
    });
});

describe('monkeycoding26:GIF 毛病由适配器兜', () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => vi.unstubAllGlobals());

    const P = 'monkeycoding26';
    const jsonRes = (b64: string) =>
        new Response(JSON.stringify({ created: 1, data: [{ b64_json: b64 }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    const post = (body: Record<string, unknown>) =>
        handleAdapter25Image(
            new NextRequest(`http://portal.test/image-adapter25/${P}/v1/images/generations`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: 'Bearer sk-upstream-test' },
                body: JSON.stringify({
                    model: 'gpt-image-2.6-flare',
                    prompt: 'x',
                    output_format: 'gif',
                    quality: 'low',
                    ...body,
                }),
            }),
            'generations',
            P,
        );
    const pngB64 = async () =>
        (
            await sharp({ create: { width: 816, height: 816, channels: 3, background: '#39c' } })
                .png()
                .toBuffer()
        ).toString('base64');

    // 2026-11-12 官方 API 源实测的通过 / 拒绝边界
    it.each([
        [512, 512, 9, true],
        [816, 816, 9, true],
        [816, 816, 4, true],
        [1280, 720, 9, true],
        [1344, 768, 2, true],
        [1024, 576, 4, true],
        [512, 512, 16, true],
        [816, 816, 16, false],
        [1024, 1024, 9, false],
        [1024, 1024, 2, false],
        [1536, 1024, 4, false],
        [1344, 768, 9, false],
        [2048, 2048, 2, false],
        [3840, 2160, 9, false],
    ])('gifSheetError %dx%d %d 帧 → 放得进=%s', (w, h, frames, fits) => {
        expect(gifSheetError({ w, h }, frames) === null).toBe(fits);
    });

    it('gifFrameCountOf 数帧;非 GIF → 0', async () => {
        expect(gifFrameCountOf(await animatedGif(64, 9, 200))).toBe(9);
        expect(gifFrameCountOf(await animatedGif(64, 4, 100))).toBe(4);
        expect(gifFrameCountOf(Buffer.from(await pngB64(), 'base64'))).toBe(0);
    });

    it('gifDeliveryProblem:PNG / 帧数少 / 没给透明 都判不合格', async () => {
        const gif = (await animatedGif(64, 4, 200)).toString('base64');
        expect(await gifDeliveryProblem(await pngB64(), { minFrames: 4, transparent: false })).toBe('not_gif');
        expect(await gifDeliveryProblem(gif, { minFrames: 9, transparent: false })).toBe('too_few_frames');
        expect(await gifDeliveryProblem(gif, { minFrames: 4, transparent: true })).toBe('not_transparent');
        expect(await gifDeliveryProblem(gif, { minFrames: 4, transparent: false })).toBeNull();
    });

    it('上游放不进拼图的尺寸不打上游,直接 400', async () => {
        const res = await post({ size: '1024x1024' });
        expect(res.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(JSON.stringify(await res.json())).toMatch(/No supported sheet fits 9 GIF frames/);
    });

    it('上游交小图(412²)→ 放大到请求的 816²,帧数不变,按请求尺寸的拼图计费', async () => {
        fetchMock.mockImplementation(async () => jsonRes((await animatedGif(412, 9, 200)).toString('base64')));
        const res = await post({ size: '816x816' });
        expect(res.status).toBe(200);
        const j = await res.json();
        expect(j.size).toBe('816x816');
        expect(j.output_format).toBe('gif');
        expect(await framesOf(j.data[0].b64_json)).toMatchObject({ pages: 9, w: 816, h: 816 });
        expect(j.usage.output_tokens).toBe(2151); // 官方 816² 9 帧
    });

    it('宽高比不对的小图居中裁切到请求尺寸', async () => {
        const tall = await sharp(await animatedGif(96, 2, 200), { animated: true })
            .resize(82, 94, { fit: 'fill' })
            .gif()
            .toBuffer();
        const out = await resizeGifB64(tall.toString('base64'), { w: 1344, h: 768 });
        expect(await framesOf(out)).toMatchObject({ pages: 2, w: 1344, h: 768 });
    });

    it('上游把 GIF 交成 PNG → 原地重打,第二次是 GIF 就交付', async () => {
        const png = await pngB64();
        const gif = (await animatedGif(412, 9, 200)).toString('base64');
        fetchMock.mockImplementationOnce(async () => jsonRes(png)).mockImplementation(async () => jsonRes(gif));
        const res = await post({ size: '816x816' });
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect((await res.json()).output_format).toBe('gif');
    });

    it('三次都交 PNG → 503 让路,不把 PNG 当 GIF 交付', async () => {
        const png = await pngB64();
        fetchMock.mockImplementation(async () => jsonRes(png));
        const res = await post({ size: '816x816' });
        expect(res.status).toBe(503);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('上游多给帧 → 抽回请求的 4 帧,帧时长按请求', async () => {
        fetchMock.mockImplementation(async () => jsonRes((await animatedGif(412, 9, 200)).toString('base64')));
        const res = await post({ size: '816x816', frame_count: 4, frame_duration_ms: 100 });
        expect(res.status).toBe(200);
        const f = await framesOf((await res.json()).data[0].b64_json);
        expect(f.pages).toBe(4);
        expect(f.delay).toEqual([100, 100, 100, 100]);
    });

    it('透明 GIF 放行并发给上游;其它 2.6 线仍 400', async () => {
        fetchMock.mockImplementation(async () => jsonRes((await animatedGif(412, 4, 200)).toString('base64')));
        const res = await post({ size: '816x816', frame_count: 4, background: 'transparent' });
        // 测试用的不透明 GIF 过不了透明校验 → 重打后让路,说明请求确实发给了上游
        expect(res.status).toBe(503);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).background).toBe('transparent');
        expect(gpt26ParamError({ output_format: 'gif', background: 'transparent' }, false)?.param).toBe('background');
    });

    it('SVG 照常立即 400(代理层据此走两步作者流程)', async () => {
        const res = await post({ output_format: 'svg' });
        expect(res.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(JSON.stringify(await res.json())).toMatch(/Invalid value: 'svg'/);
    });

    it('改图 GIF:帧参数原样发上游(超过 9 帧也收)', async () => {
        fetchMock.mockImplementation(async () => jsonRes((await animatedGif(307, 10, 150)).toString('base64')));
        const form = new FormData();
        for (const [k, v] of Object.entries({
            model: 'gpt-image-2.6-flare',
            prompt: 'x',
            output_format: 'gif',
            quality: 'low',
            size: '512x512',
            frame_count: '10',
            frame_duration_ms: '150',
        }))
            form.append(k, v);
        const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#c33' } })
            .png()
            .toBuffer();
        form.append('image', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'i.png');
        const res = await handleAdapter25Image(
            new NextRequest(`http://portal.test/image-adapter25/${P}/v1/images/edits`, {
                method: 'POST',
                headers: { authorization: 'Bearer sk-upstream-test' },
                body: form,
            }),
            'edits',
            P,
        );
        expect(res.status).toBe(200);
        const sent = fetchMock.mock.calls[0][1].body as FormData;
        expect(sent.get('frame_count')).toBe('10');
        expect(sent.get('frame_duration_ms')).toBe('150');
        expect(await framesOf((await res.json()).data[0].b64_json)).toMatchObject({ pages: 10, w: 512, h: 512 });
    });
});

describe('yobox26:只用 b64、缺档与忽略的参数由适配器补', () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => vi.unstubAllGlobals());

    const P = 'yobox26';
    const jsonRes = (b64: string) =>
        new Response(JSON.stringify({ created: 1, data: [{ b64_json: b64 }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    const png = async (size = 1024) =>
        (
            await sharp({ create: { width: size, height: size, channels: 3, background: '#39c' } })
                .png()
                .toBuffer()
        ).toString('base64');
    const gen = (body: Record<string, unknown>) =>
        handleAdapter25Image(
            new NextRequest(`http://portal.test/image-adapter25/${P}/v1/images/generations`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: 'Bearer sk-upstream-test' },
                body: JSON.stringify({ model: 'gpt-image-2.6-flare', prompt: 'x', ...body }),
            }),
            'generations',
            P,
        );
    const edit = async (fields: Record<string, string>, withMask = false) => {
        const f = new FormData();
        for (const [k, v] of Object.entries({ model: 'gpt-image-2.6-flare', prompt: 'x', ...fields })) f.append(k, v);
        const input = Buffer.from(await png(), 'base64');
        f.append('image', new Blob([new Uint8Array(input)], { type: 'image/png' }), 'in.png');
        if (withMask) f.append('mask', new Blob([new Uint8Array(input)], { type: 'image/png' }), 'mask.png');
        return handleAdapter25Image(
            new NextRequest(`http://portal.test/image-adapter25/${P}/v1/images/edits`, {
                method: 'POST',
                headers: { authorization: 'Bearer sk-upstream-test' },
                body: f,
            }),
            'edits',
            P,
        );
    };
    const sentJson = (i = 0) => JSON.parse(String(fetchMock.mock.calls[i][1]?.body)) as Record<string, unknown>;
    const sentForm = (i = 0) => fetchMock.mock.calls[i][1]?.body as FormData;

    it.each([
        ['xhigh', 3122],
        ['max', 7024],
    ] as const)('%s 发 high 出图,回显与 usage 按请求档;上游只要 b64', async (q, tokens) => {
        fetchMock.mockImplementation(async () => jsonRes(await png()));
        const res = await gen({ size: '1024x1024', quality: q });
        expect(res.status).toBe(200);
        expect(String(fetchMock.mock.calls[0][0])).toBe('https://max.yoboxai.com/v1/images/generations');
        expect(sentJson().quality).toBe('high');
        expect(sentJson().model).toBe('gpt-image-2.6-flare');
        expect(sentJson().response_format).toBe('b64_json');
        const j = (await res.json()) as { quality: string; usage: { output_tokens: number } };
        expect(j.quality).toBe(q);
        expect(j.usage.output_tokens).toBe(tokens);
    });

    it.each([[{ quality: 'auto' }], [{}]])('quality=auto / 不传(上游都 503)→ 发 low,按 low 计', async (extra) => {
        fetchMock.mockImplementation(async () => jsonRes(await png()));
        const res = await gen({ size: '1024x1024', ...extra });
        expect(res.status).toBe(200);
        expect(sentJson().quality).toBe('low');
        const j = (await res.json()) as { quality: string; usage: { output_tokens: number } };
        expect(j.quality).toBe('low');
        expect(j.usage.output_tokens).toBe(824);
    });

    it('别的上游不受影响:不发 response_format,auto 原样', async () => {
        fetchMock.mockImplementation(async () => jsonRes(await png()));
        const res = await handleAdapter25Image(
            new NextRequest('http://portal.test/image-adapter25/wetokenasia26/v1/images/generations', {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: 'Bearer sk-upstream-test' },
                body: JSON.stringify({ model: 'gpt-image-2.6-flare', prompt: 'x', size: '1024x1024', quality: 'auto' }),
            }),
            'generations',
            'wetokenasia26',
        );
        expect(res.status).toBe(200);
        expect(sentJson().response_format).toBeUndefined();
        expect(sentJson().quality).toBe('auto');
    });

    it('n=2:上游一次只回 1 张 → 扇出两次单图请求', async () => {
        fetchMock.mockImplementation(async () => jsonRes(await png()));
        const res = await gen({ size: '1024x1024', quality: 'low', n: 2 });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(sentJson().n).toBeUndefined();
        expect(((await res.json()) as { data: unknown[] }).data).toHaveLength(2);
    });

    it('改图:multipart 带 b64 与归一档;max 发 high', async () => {
        fetchMock.mockImplementation(async () => jsonRes(await png()));
        const res = await edit({ size: '1024x1024', quality: 'max' });
        expect(res.status).toBe(200);
        expect(sentForm().get('response_format')).toBe('b64_json');
        expect(sentForm().get('quality')).toBe('high');
        expect(((await res.json()) as { quality: string }).quality).toBe('max');
    });

    it('带 mask 的改图:上游不支持 → 503 让路,不打上游', async () => {
        const res = await edit({ size: '1024x1024', quality: 'low' }, true);
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('svg:适配器 400(交给代理层两步流程),不打上游', async () => {
        const res = await gen({ size: '1024x1024', quality: 'low', output_format: 'svg', svg: { model: 'gpt-5.5' } });
        expect(res.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('GIF 文生图:帧参数不发上游,收到 9 帧 200ms 后本地抽成 4 帧 100ms,按请求帧数计费', async () => {
        fetchMock.mockImplementation(async () => jsonRes((await animatedGif(816, 9, 200)).toString('base64')));
        const res = await gen({
            size: '816x816',
            quality: 'low',
            output_format: 'gif',
            frame_count: 4,
            frame_duration_ms: 100,
        });
        expect(res.status).toBe(200);
        expect(sentJson().frame_count).toBeUndefined();
        expect(sentJson().frame_duration_ms).toBeUndefined();
        expect(sentJson().response_format).toBe('b64_json');
        const j = (await res.json()) as { data: Array<{ b64_json: string }>; output_format: string };
        expect(j.output_format).toBe('gif');
        const m = await framesOf(j.data[0].b64_json);
        expect(m).toMatchObject({ pages: 4, w: 816, h: 816 });
        expect(m.delay).toEqual([100, 100, 100, 100]);
    });

    it('GIF 文生图 >9 帧:本线给不出 → 503 让路,不打上游', async () => {
        const res = await gen({ size: '512x512', quality: 'low', output_format: 'gif', frame_count: 12 });
        expect(res.status).toBe(503);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('GIF 512²:上游原生出小尺寸 → 原样发 512x512,交付字节不动(保住签名)', async () => {
        const up = (await animatedGif(512, 9, 200)).toString('base64');
        fetchMock.mockImplementation(async () => jsonRes(up));
        const res = await gen({ size: '512x512', quality: 'low', output_format: 'gif' });
        expect(sentJson().size).toBe('512x512');
        expect(((await res.json()) as { data: Array<{ b64_json: string }> }).data[0].b64_json).toBe(up);
    });

    it('GIF 1024²:放不进拼图 → 400,不打上游', async () => {
        const res = await gen({ size: '1024x1024', quality: 'low', output_format: 'gif' });
        expect(res.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('GIF 被交成 PNG → 原地重打一次', async () => {
        const gif = (await animatedGif(816, 9, 200)).toString('base64');
        fetchMock.mockImplementationOnce(async () => jsonRes(await png(816)));
        fetchMock.mockImplementationOnce(async () => jsonRes(gif));
        const res = await gen({ size: '816x816', quality: 'low', output_format: 'gif' });
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('GIF 改图:帧参数本地处理,10 帧以上 400', async () => {
        fetchMock.mockImplementation(async () => jsonRes((await animatedGif(816, 9, 200)).toString('base64')));
        const ok = await edit({ size: '816x816', quality: 'low', output_format: 'gif', frame_count: '3' });
        expect(ok.status).toBe(200);
        expect(sentForm().get('frame_count')).toBeNull();
        const j = (await ok.json()) as { data: Array<{ b64_json: string }> };
        expect((await framesOf(j.data[0].b64_json)).pages).toBe(3);
        const tooMany = await edit({ size: '816x816', quality: 'low', output_format: 'gif', frame_count: '10' });
        expect(tooMany.status).toBe(400);
    });

    it('错误体脱敏:one_hub / 图床域不外泄', async () => {
        const p = (await import('@/lib/image-adapter25/providers')).IMAGE_PROVIDERS_25.yobox26;
        expect('YoBoxAI one_hub_error img5.kjlw.uk'.replace(p.brand, '*')).toBe('* * img5.*.uk');
    });
});
