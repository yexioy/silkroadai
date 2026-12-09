import { describe, expect, it } from 'vitest';
import { fromUrlEligible, isFromUrlFlag, stripFromUrlTag, tagFromUrl, takeFromUrl } from '../fromurl';
import { tagPartialFrames, takePartialFrames } from '../partial-billing';

describe('fromurl 直链透传标记', () => {
    it('isFromUrlFlag:true / "true" / "1" / 1 才算', () => {
        for (const v of [true, 'true', 'TRUE', ' 1 ', 1]) expect(isFromUrlFlag(v)).toBe(true);
        for (const v of [false, 'false', '', '0', null, undefined, 0, {}]) expect(isFromUrlFlag(v)).toBe(false);
    });

    it('fromUrlEligible:png / 缺省输出 + background 缺省 / auto 才透传', () => {
        expect(fromUrlEligible(undefined, undefined)).toBe(true);
        expect(fromUrlEligible('PNG', 'auto')).toBe(true);
        for (const of of ['jpeg', 'webp', 'gif', 'svg']) expect(fromUrlEligible(of, '')).toBe(false);
        for (const bg of ['transparent', 'opaque']) expect(fromUrlEligible('', bg)).toBe(false);
    });

    it('tag 幂等,strip 剥净(含客户伪造的重复标记)', () => {
        expect(tagFromUrl('')).toBe(';sr-fromurl=1');
        expect(tagFromUrl('u1;sr-fromurl=1')).toBe('u1;sr-fromurl=1');
        expect(stripFromUrlTag('u1;sr-fromurl=1;sr-fromurl=1')).toBe('u1');
        expect(stripFromUrlTag('u1')).toBe('u1');
    });

    it('take:还原 user,空则删字段;无标记 → false 且不动', () => {
        const a: Record<string, string> = { user: 'u1;sr-fromurl=1' };
        expect(takeFromUrl(a)).toBe(true);
        expect(a.user).toBe('u1');
        const b: Record<string, string> = { user: ';sr-fromurl=1' };
        expect(takeFromUrl(b)).toBe(true);
        expect('user' in b).toBe(false);
        const c: Record<string, string> = { user: 'u1' };
        expect(takeFromUrl(c)).toBe(false);
        expect(c.user).toBe('u1');
        expect(takeFromUrl({})).toBe(false);
    });

    it('与 partial 标记共存:fromurl 在前、partial 在后,适配器先取 partial 再取 fromurl', () => {
        const extras: Record<string, string> = { user: tagPartialFrames(tagFromUrl('u1'), 2) };
        expect(extras.user).toBe('u1;sr-fromurl=1;sr-partial=2');
        expect(takePartialFrames(extras)).toBe(2);
        expect(takeFromUrl(extras)).toBe(true);
        expect(extras.user).toBe('u1');
    });
});
