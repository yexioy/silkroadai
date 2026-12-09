/**
 * `fromurl` 直链透传(2026-12-09,operator 决定兼容上游 monkeycoding 的同名参数)。
 *
 * 客户传 `fromurl: true` → 不返 base64,`data[].url` / `data[].response_url` 直接给【上游自己的图片外链】,
 * 不拉回、不走我们的图床。只有声明了 `fromUrl` 的适配器 provider 兑现;其余渠道照旧回 b64,由 /v1 代理
 * 存图床兜底成 url(客户拿到的字段形态一致)。
 *
 * 代理 → 适配器的通道与 partial 帧计费相同:`user` 字段尾部的内部标记(见 ./partial-billing 的说明 ——
 * 独立 body 字段经 new-api 落到直连官 key 渠道有被拒风险)。顺序约定:fromurl 标记在前、partial 标记在后
 * (`<user>;sr-fromurl=1;sr-partial=N`),适配器先 takePartialFrames 再 takeFromUrl。
 */

const TAG = ';sr-fromurl=1';

/** 客户侧 `fromurl` 取值:true / "true" / "1"(multipart 是字符串)。 */
export function isFromUrlFlag(v: unknown): boolean {
    if (v === true || v === 1) return true;
    if (typeof v !== 'string') return false;
    const s = v.trim().toLowerCase();
    return s === 'true' || s === '1';
}

/** 直链透传只在【不需要图字节】的请求上兑现:png(或缺省)输出,且 background 缺省 / auto。
 *  jpeg / webp 要服务端转码、gif / svg 要后处理、transparent 要校验 alpha、显式 opaque 要按像素压平 → 这些照旧走 b64。
 *  代理(决定打不打标记)与两个适配器(二次把关)共用同一判定。 */
export function fromUrlEligible(outputFormat: unknown, background: unknown): boolean {
    const of = String(outputFormat ?? '')
        .trim()
        .toLowerCase();
    const bg = String(background ?? '')
        .trim()
        .toLowerCase();
    return (of === '' || of === 'png') && (bg === '' || bg === 'auto');
}

/** 去掉 user 尾部的标记(客户自己塞的也剥)。 */
export function stripFromUrlTag(user: string): string {
    let u = user;
    while (u.endsWith(TAG)) u = u.slice(0, -TAG.length);
    return u;
}

/** 代理层:给 user 打标记(幂等)。 */
export function tagFromUrl(user: string): string {
    return `${stripFromUrlTag(user)}${TAG}`;
}

/** 适配器层:取出标记并把 extras.user 还原(还原后为空 → 删掉该字段,不发上游)。须在 takePartialFrames 之后调。 */
export function takeFromUrl(extras: Record<string, string>): boolean {
    const user = extras.user;
    if (typeof user !== 'string' || !user.endsWith(TAG)) return false;
    const rest = stripFromUrlTag(user);
    if (rest) extras.user = rest;
    else delete extras.user;
    return true;
}
