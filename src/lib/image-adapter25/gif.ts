/**
 * gpt-image-2.6 GIF(官方 `output_format: "gif"`)的适配器规则,2026-11-06 对照官方文档 + 两家上游实测。
 *
 * 官方示例是 512×512,但两家上游都卡 gpt-image 的最低像素(655,360):we-token 直接 400,ztyunjuan 静默放大
 * (512×512 → 816×816、512×768 → 672×992)。所以低于下限的尺寸按同比放大发上游,收图后用 sharp 缩回客户要的尺寸。
 * size=auto / 缺省按官方示例取 512×512:ztyunjuan 的 auto 走 1024²,任何帧数都放不进拼图(`No supported sheet fits`)。
 *
 * 帧数 / 帧时长 / 压缩的规则与上游原文一致(ztyunjuan 透出的官方错误):frame_count 2-16、frame_duration_ms ≥ 20、
 * GIF 不收 output_compression。提前拦截省一次 25s 的上游往返。流式 GIF 官方不支持,在代理层拦(适配器看不到 stream)。
 * 改图出 GIF:两家上游带任一帧参数都出不了图(ztyunjuan 恒 503 `Unknown internal error`,we-token 408 限流 / 超时;
 * 2026-11-06 与 11-08 multipart / JSON 复测一致),不带才出图(9 帧 200ms)。官方改图端点支持这两个参数(11-07 官 key 实测),
 * 所以改图请求不把帧参数发上游,收图后本地改:frame_duration_ms 改写每帧时长(与官方一致);frame_count 2-9 从 9 帧里
 * 均匀抽帧(动作相同、节奏更粗;官方是直接生成 N 帧);10-16 上游给不出,400 说明上限,不复制帧凑数。
 */
import { loadSharp } from '@/lib/image/transcode';

const GPT_IMAGE_MIN_PIXELS = 655_360;
const SIZE_STEP = 16;
const MIN_FRAME_COUNT = 2;
const MAX_FRAME_COUNT = 16;
const MIN_FRAME_DURATION_MS = 20;
const COMPLEXITY_VALUES = ['low', 'medium', 'high'];

/** 只对 2.6 透传的字段:其余上游不认,留着可能被拒。 */
export const GPT_IMAGE_26_EXTRAS = ['frame_count', 'frame_duration_ms', 'complexity'] as const;
const GIF_ONLY_EXTRAS = ['frame_count', 'frame_duration_ms'] as const;

export const GIF_DEFAULT_DIMS = { w: 512, h: 512 };
const GIF_DEFAULT_FRAME_COUNT = 9;
const GIF_DEFAULT_FRAME_DURATION_MS = 200;
/** 改图出 GIF 本地抽帧的上限 = 上游默认帧数。 */
export const EDITS_GIF_MAX_FRAME_COUNT = GIF_DEFAULT_FRAME_COUNT;

/** 官方单次请求的像素预算与最长边(= 3840×2160);GIF 按整张拼图算。 */
const GIF_SHEET_MAX_PIXELS = 3840 * 2160;
const GIF_SHEET_MAX_EDGE = 3840;
/** 透明 GIF 校验:首帧透明像素占比低于此值视为没给透明。 */
const GIF_TRANSPARENT_MIN_RATIO = 0.005;
/** 交付帧与目标宽高比相差超过此值 → 居中裁切而不是拉伸。 */
const GIF_ASPECT_TOLERANCE = 0.02;

/** 上游的 GIF 能力差异(providers.ts `gif`)。缺省 = we-token / ztyunjuan 的行为:上游自己校验拼图、
 *  出不了透明 GIF、改图带帧参数出不了图。 */
export interface GifProviderCaps {
    /** 上游不校验拼图预算(什么尺寸都收,交一张小图)→ 适配器按官方规则先拦。 */
    checkSheet?: boolean;
    /** 上游真能出透明 GIF(交付前逐张验透明像素)。 */
    transparent?: boolean;
    /** 改图端点原生支持 frame_count / frame_duration_ms,不用本地抽帧。 */
    nativeEditsFrames?: boolean;
    /** 上游偶发把 GIF 请求交成 PNG、帧数给少:校验不过时原地重打的次数,仍不过 → 让路。 */
    verifyRetries?: number;
    /** 上游两个端点都忽略 frame_count / frame_duration_ms(恒 9 帧 200ms,yobox26)→ 文生图也不发帧参数,
     *  收图后本地抽帧 / 改时长(同改图的做法);文生图超过 9 帧给不出,由适配器让路给别的渠道。 */
    localFrames?: boolean;
    /** 上游对低于 gpt-image 最低像素的 GIF 尺寸如实出图(yobox26:512² / 512×768)→ 不放大,原生交付保住签名。 */
    nativeSmallSizes?: boolean;
    /** 交付的 GIF 必须是上游原件(带官方 C2PA),适配器一律不放大缩回 / 不抽帧 / 不改帧时长:凡是要靠本地改才给得出的
     *  请求(尺寸 auto 或低于最低像素、改图带任一帧参数)503 让路不打上游;收图后尺寸 / 帧数 / 帧时长与请求不符的也让路。
     *  2026-11-30 两家上游直探:单帧 ≥ 655,360 像素的显式尺寸原生出图且带签名(832² 4 帧、816² 12 帧、1280×720 9 帧、
     *  frame_duration_ms=100 如实);512² we-token 400、ztyunjuan 静默交 816²;auto ztyunjuan 交 960²。
     *  只给【同组有直连兜底渠道】的上游开(oai高价官k渠道 → ch340),否则只是把能出的图变成 503。 */
    nativeOnly?: boolean;
}

export interface Gpt26ParamError {
    detail: string;
    param: string;
    code: string;
}

function isGifBytes(buf: Buffer): boolean {
    return buf.length >= 10 && buf.toString('latin1', 0, 4) === 'GIF8';
}

/** GIF 逻辑屏尺寸(文件头 6-9 字节,小端),不是 GIF → null。 */
export function gifDimensions(buf: Buffer): { w: number; h: number } | null {
    if (!isGifBytes(buf)) return null;
    const w = buf.readUInt16LE(6);
    const h = buf.readUInt16LE(8);
    return w > 0 && h > 0 ? { w, h } : null;
}

export function requestedOutputFormat(extras: Record<string, string>): string {
    return (extras.output_format ?? '').trim().toLowerCase();
}

/** 只留 2.6 / GIF 该有的字段:非 2.6 模型全删,非 GIF 请求删帧参数。 */
export function pruneGpt26Extras(extras: Record<string, string>, isGpt26: boolean): Record<string, string> {
    const out = { ...extras };
    const drop = isGpt26 ? (requestedOutputFormat(extras) === 'gif' ? [] : GIF_ONLY_EXTRAS) : GPT_IMAGE_26_EXTRAS;
    for (const k of drop) delete out[k];
    return out;
}

function intError(raw: string, param: string): Gpt26ParamError | null {
    if (/^\d+$/.test(raw.trim())) return null;
    return {
        detail: `Invalid type for '${param}': expected an integer.`,
        param,
        code: 'invalid_type',
    };
}

/** 2.6 入参校验,都是换渠道也过不去的确定性错误。适配器这两家上游出不了 svg,立即拒,不空跑 failover
 *  (官 key 分组不走适配器,SVG 可用)。 */
export function gpt26ParamError(
    extras: Record<string, string>,
    hasMask: boolean,
    isEdits = false,
    caps: GifProviderCaps = {},
): Gpt26ParamError | null {
    const format = requestedOutputFormat(extras);
    if (format === 'svg')
        return {
            detail: "Invalid value: 'svg'. Supported values are: 'png', 'jpeg', 'webp', and 'gif'.",
            param: 'output_format',
            code: 'invalid_value',
        };
    const complexity = (extras.complexity ?? '').trim().toLowerCase();
    if (complexity && !COMPLEXITY_VALUES.includes(complexity))
        return {
            detail: `Invalid value: '${extras.complexity}'. Supported values are: 'low', 'medium', and 'high'.`,
            param: 'complexity',
            code: 'invalid_value',
        };
    if (format !== 'gif') return null;
    if (extras.frame_count !== undefined) {
        const err = intError(extras.frame_count, 'frame_count');
        if (err) return err;
        const v = Number(extras.frame_count);
        if (v < MIN_FRAME_COUNT || v > MAX_FRAME_COUNT)
            return {
                detail: `Invalid 'frame_count' for GIF output. Received ${v}. Use an integer from ${MIN_FRAME_COUNT} to ${MAX_FRAME_COUNT}, or omit 'frame_count' to use ${GIF_DEFAULT_FRAME_COUNT}.`,
                param: 'frame_count',
                code: 'invalid_value',
            };
        if (isEdits && !caps.nativeEditsFrames && !caps.nativeOnly && v > EDITS_GIF_MAX_FRAME_COUNT)
            return {
                detail: `Invalid 'frame_count' for GIF output from image edits. Received ${v}. Use an integer from ${MIN_FRAME_COUNT} to ${EDITS_GIF_MAX_FRAME_COUNT}, or omit 'frame_count' to use ${GIF_DEFAULT_FRAME_COUNT}.`,
                param: 'frame_count',
                code: 'invalid_value',
            };
    }
    if (extras.frame_duration_ms !== undefined) {
        const err = intError(extras.frame_duration_ms, 'frame_duration_ms');
        if (err) return err;
        const v = Number(extras.frame_duration_ms);
        if (v < MIN_FRAME_DURATION_MS)
            return {
                detail: `Invalid 'frame_duration_ms': integer below minimum value. Expected a value >= ${MIN_FRAME_DURATION_MS}, but got ${v} instead.`,
                param: 'frame_duration_ms',
                code: 'integer_below_min_value',
            };
    }
    if (extras.output_compression !== undefined)
        return {
            detail: "'output_compression' is not supported for GIF output.",
            param: 'output_compression',
            code: 'invalid_value',
        };
    if (!caps.transparent && (extras.background ?? '').trim().toLowerCase() === 'transparent')
        return {
            detail: "Transparent background requires output_format 'png' or 'webp'.",
            param: 'background',
            code: 'invalid_value',
        };
    if (hasMask) return { detail: 'Masks are not supported for GIF output.', param: 'mask', code: 'invalid_value' };
    return null;
}

/** 计费帧数按请求值,不传取默认 9;官方实际交付的帧数偶尔比请求多,不影响计费。 */
export function gifFrameCount(extras: Record<string, string>): number {
    return extras.frame_count === undefined ? GIF_DEFAULT_FRAME_COUNT : Number(extras.frame_count);
}

/** 官方把 GIF 帧排进一张拼图出图,按拼图尺寸计 token。2026-11-07 官 key 全帧数实测:2-8 帧 4×2、9 帧 3×3、
 *  10-12 帧 4×3、13-16 帧 4×4,行列方向取拼图更接近正方形的一种(768×512 的 2 帧是 1536×2048,不是 3072×1024)。 */
export function gifSheetDims(w: number, h: number, frames: number): { w: number; h: number } {
    const [a, b] = frames <= 8 ? [4, 2] : frames === 9 ? [3, 3] : frames <= 12 ? [4, 3] : [4, 4];
    const wide = { w: w * a, h: h * b };
    const tall = { w: w * b, h: h * a };
    const aspect = (d: { w: number; h: number }) => Math.max(d.w, d.h) / Math.min(d.w, d.h);
    return aspect(wide) <= aspect(tall) ? wide : tall;
}

/** 官方规则:整张拼图要放得进单次请求的像素预算和最长边,放不进 → 400(2026-11-12 官方 API 源实测:
 *  1024² 任何帧数、816² 16 帧、1344×768 9 帧被拒;1344×768 2 帧、1280×720 9 帧、1024×576 4 帧通过)。 */
export function gifSheetError(target: { w: number; h: number }, frames: number): Gpt26ParamError | null {
    const sheet = gifSheetDims(target.w, target.h, frames);
    if (Math.max(sheet.w, sheet.h) <= GIF_SHEET_MAX_EDGE && sheet.w * sheet.h <= GIF_SHEET_MAX_PIXELS) return null;
    return {
        detail: `No supported sheet fits ${frames} GIF frames at the requested size. Reduce the frame size or frame_count.`,
        param: 'size',
        code: 'invalid_value',
    };
}

/** GIF 的图像帧数(数 Image Descriptor 块);不是 GIF / 结构读不下去 → 0。 */
export function gifFrameCountOf(buf: Buffer): number {
    if (!isGifBytes(buf) || buf.length < 13) return 0;
    const colorTable = (packed: number) => (packed & 0x80 ? 3 * (2 << (packed & 7)) : 0);
    const skipSubBlocks = (at: number) => {
        let q = at;
        while (q < buf.length && buf[q] !== 0) q += buf[q] + 1;
        return q + 1;
    };
    let p = 13 + colorTable(buf[10]);
    let frames = 0;
    while (p < buf.length) {
        const block = buf[p];
        if (block === 0x2c) {
            if (p + 10 > buf.length) break;
            frames++;
            p = skipSubBlocks(p + 10 + colorTable(buf[p + 9]) + 1);
        } else if (block === 0x21) p = skipSubBlocks(p + 2);
        else break;
    }
    return frames;
}

/** 首帧的帧时长(毫秒,Graphic Control Extension 的 delay × 10);没有 / 读不出 → null。 */
export function gifFirstFrameDelayMs(buf: Buffer): number | null {
    if (!isGifBytes(buf) || buf.length < 13) return null;
    const colorTable = (packed: number) => (packed & 0x80 ? 3 * (2 << (packed & 7)) : 0);
    let p = 13 + colorTable(buf[10]);
    while (p + 8 <= buf.length && buf[p] === 0x21) {
        if (buf[p + 1] === 0xf9 && buf[p + 2] === 4) return buf.readUInt16LE(p + 4) * 10;
        p += 2;
        while (p < buf.length && buf[p] !== 0) p += buf[p] + 1;
        p++;
    }
    return null;
}

/** nativeOnly 上游【不本地改】时,哪些 GIF 请求给不出原件:返回原因,给得出 → null。 */
export function gifNativeUnserved(
    explicitDims: { w: number; h: number } | null,
    isEdits: boolean,
    extras: Record<string, string>,
): string | null {
    if (!explicitDims) return 'size_auto';
    if (explicitDims.w * explicitDims.h < GPT_IMAGE_MIN_PIXELS) return 'size_below_min_pixels';
    if (isEdits && GIF_ONLY_EXTRAS.some((k) => extras[k] !== undefined)) return 'edits_frame_params';
    return null;
}

/** 帧时长容差:GIF 以 10ms 为单位存。 */
const GIF_DELAY_TOLERANCE_MS = 10;

/** nativeOnly 交付校验:原件必须正好是请求的尺寸 / 帧数 / 帧时长(没指定时长不查)。返回不合格原因,合格 → null。 */
export function gifNativeProblem(
    b64: string,
    expect: { w: number; h: number; frames: number; durationMs: number | null },
): string | null {
    const buf = Buffer.from(b64, 'base64');
    const dims = gifDimensions(buf);
    if (!dims) return 'not_gif';
    if (dims.w !== expect.w || dims.h !== expect.h) return `size_${dims.w}x${dims.h}`;
    const frames = gifFrameCountOf(buf);
    if (frames !== expect.frames) return `frames_${frames}`;
    if (expect.durationMs !== null) {
        const delay = gifFirstFrameDelayMs(buf);
        if (delay === null || Math.abs(delay - expect.durationMs) >= GIF_DELAY_TOLERANCE_MS) return `delay_${delay}`;
    }
    return null;
}

/** 首帧是否真有透明像素;读不出 → null(存疑放行)。 */
export async function gifHasTransparency(buf: Buffer): Promise<boolean | null> {
    const sharp = await loadSharp();
    if (!sharp) return null;
    try {
        const { data } = await sharp(buf, { page: 0 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        let clear = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] < 128) clear++;
        return clear / (data.length / 4) >= GIF_TRANSPARENT_MIN_RATIO;
    } catch {
        return null;
    }
}

export interface GifExpectation {
    /** 至少要有的帧数;null = 不查(改图本地抽帧的路径)。 */
    minFrames: number | null;
    transparent: boolean;
}

/** 交付校验:是 GIF、帧数够、要透明的真透明。返回不合格原因,合格 → null。 */
export async function gifDeliveryProblem(b64: string, expect: GifExpectation): Promise<string | null> {
    const buf = Buffer.from(b64, 'base64');
    if (!isGifBytes(buf)) return 'not_gif';
    if (expect.minFrames !== null && gifFrameCountOf(buf) < expect.minFrames) return 'too_few_frames';
    if (expect.transparent && (await gifHasTransparency(buf)) === false) return 'not_transparent';
    return null;
}

/** 发给上游的尺寸:不低于最低像素的原样;低于的同比放大并对齐 16 倍数(与 ztyunjuan 的放大结果一致)。 */
export function gifUpstreamDims(target: { w: number; h: number }): { w: number; h: number } {
    if (target.w * target.h >= GPT_IMAGE_MIN_PIXELS) return target;
    const scale = Math.sqrt(GPT_IMAGE_MIN_PIXELS / (target.w * target.h));
    let w = Math.ceil((target.w * scale) / SIZE_STEP) * SIZE_STEP;
    let h = Math.ceil((target.h * scale) / SIZE_STEP) * SIZE_STEP;
    while (w * h < GPT_IMAGE_MIN_PIXELS) {
        if (w <= h) w += SIZE_STEP;
        else h += SIZE_STEP;
    }
    return { w, h };
}

/** 动图缩到目标尺寸,保留帧数和帧时长。已是目标尺寸 / 不是 GIF → 原样;失败回退原图(按实际尺寸计费),永不抛。
 *  上游给的宽高比和目标不一致时居中裁切(monkeycoding 请求 1344×768 交 824×944),一致时直接缩放。 */
export async function resizeGifB64(b64: string, target: { w: number; h: number }): Promise<string> {
    const buf = Buffer.from(b64, 'base64');
    const dims = gifDimensions(buf);
    if (!dims || (dims.w === target.w && dims.h === target.h)) return b64;
    const sharp = await loadSharp();
    if (!sharp) return b64;
    try {
        const sameAspect = Math.abs((dims.w * target.h) / (dims.h * target.w) - 1) <= GIF_ASPECT_TOLERANCE;
        const out = await sharp(buf, { animated: true })
            .resize(target.w, target.h, { fit: sameAspect ? 'fill' : 'cover' })
            .gif()
            .toBuffer();
        return out.toString('base64');
    } catch (e) {
        console.warn('[image-adapter25] gif resize failed', e instanceof Error ? e.message : e);
        return b64;
    }
}

export interface GifRetime {
    /** 目标帧数;null = 不抽帧。 */
    frames: number | null;
    /** 每帧毫秒;null = 官方默认 200。 */
    durationMs: number | null;
}

/** 改图出 GIF:帧参数从发上游的字段里拿掉(上游带了出不了图),交给 retimeGifB64 本地处理。没传帧参数 → retime 为 null。 */
export function takeEditsGifFrameParams(extras: Record<string, string>): {
    upstreamExtras: Record<string, string>;
    retime: GifRetime | null;
} {
    const fc = extras.frame_count;
    const fd = extras.frame_duration_ms;
    if (fc === undefined && fd === undefined) return { upstreamExtras: extras, retime: null };
    const upstreamExtras = { ...extras };
    for (const k of GIF_ONLY_EXTRAS) delete upstreamExtras[k];
    return {
        upstreamExtras,
        retime: { frames: fc === undefined ? null : Number(fc), durationMs: fd === undefined ? null : Number(fd) },
    };
}

/** 从 total 帧里均匀取 n 帧(按循环等分,不重复首尾):9 取 3 → 0、3、6。 */
export function pickFrameIndices(total: number, n: number): number[] {
    if (n >= total) return Array.from({ length: total }, (_, i) => i);
    return Array.from({ length: n }, (_, i) => Math.floor((i * total) / n));
}

/** 动图按 retime 抽帧 + 改每帧时长。不是动图 / sharp 不可用 / 失败 → 原样返回(打 warn),永不抛。 */
export async function retimeGifB64(b64: string, retime: GifRetime): Promise<string> {
    const buf = Buffer.from(b64, 'base64');
    if (!isGifBytes(buf)) return b64;
    const sharp = await loadSharp();
    if (!sharp) return b64;
    try {
        const meta = await sharp(buf, { animated: true }).metadata();
        const pages = meta.pages ?? 1;
        const w = meta.width ?? 0;
        const ph = meta.pageHeight ?? meta.height ?? 0;
        if (pages < 2 || !w || !ph) return b64;
        const idx = pickFrameIndices(pages, retime.frames ?? pages);
        const delay = retime.durationMs ?? GIF_DEFAULT_FRAME_DURATION_MS;
        // 合成后的整帧(处理掉 disposal / 局部矩形),再按选中的帧重编码
        const { data } = await sharp(buf, { animated: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const frameBytes = w * ph * 4;
        const frames = Buffer.concat(idx.map((i) => data.subarray(i * frameBytes, (i + 1) * frameBytes)));
        const out = await sharp(frames, { raw: { width: w, height: ph * idx.length, channels: 4, pageHeight: ph } })
            .gif({ delay: idx.map(() => delay), loop: meta.loop ?? 0 })
            .toBuffer();
        return out.toString('base64');
    } catch (e) {
        console.warn('[image-adapter25] gif retime failed', e instanceof Error ? e.message : e);
        return b64;
    }
}
