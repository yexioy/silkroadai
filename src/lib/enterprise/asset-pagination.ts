import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AssetError } from './assets';
import { decryptSecret, encryptSecret } from './crypto';

const size = z.number().int().min(1).max(100);
export const paginationFields = {
    PageNumber: z.number().int().min(1).optional(),
    PageSize: size.optional(),
    MaxResults: size.optional(),
    NextToken: z.string().trim().min(1).max(2048).optional(),
    ProjectName: z.string().optional(),
};
type PageInput = z.infer<z.ZodObject<typeof paginationFields>>;
type Row = { created_at: Date; id: string };
const cursorSchema = z.object({ scope: z.string(), time: z.number().int(), id: z.string().min(1) });

/** 创建时间相同时按 id 保持稳定顺序。游标携带边界值，上一页的末行被删仍可继续。 */
export function assetPage(action: string, userId: string, input: PageInput, strict: boolean) {
    const { PageNumber, PageSize, MaxResults, NextToken, ProjectName, ...filter } = input;
    const numbered = PageNumber !== undefined || PageSize !== undefined;
    const token = MaxResults !== undefined || NextToken !== undefined;
    if (numbered && token)
        throw new AssetError('InvalidParameter', 'MaxResults / NextToken 与 PageNumber / PageSize 不能混用');
    if (strict && numbered && (PageNumber === undefined || PageSize === undefined))
        throw new AssetError('InvalidParameter', 'PageNumber 与 PageSize 必须同时传入');
    const useCursor = token || (strict && !numbered);
    const page = PageNumber ?? 1;
    const limit = useCursor ? (MaxResults ?? 10) : (PageSize ?? 20);
    if (!useCursor && page * limit > (strict ? 20000 : 2147483647))
        throw new AssetError('InvalidParameter', '分页范围过大，请改用 NextToken');
    // 只对校验过的筛选项做摘要。认证加密保证翻页凭证不可改写，查询仍独立限定 user_id。
    const scope = createHash('sha256')
        .update(JSON.stringify(['asset-page-v1', action, userId, ProjectName ?? 'default', filter]))
        .digest('base64url');
    let boundary: Row | undefined;
    if (NextToken) {
        try {
            const cursor = cursorSchema.parse(JSON.parse(decryptSecret(NextToken)));
            if (cursor.scope !== scope) throw new Error('scope mismatch');
            boundary = { created_at: new Date(cursor.time), id: cursor.id };
        } catch {
            throw new AssetError('InvalidParameter', 'NextToken 无效或与当前查询不匹配');
        }
    }
    const after = boundary
        ? {
              AND: [
                  {
                      OR: [
                          { created_at: { lt: boundary.created_at } },
                          { created_at: boundary.created_at, id: { lt: boundary.id } },
                      ],
                  },
              ],
          }
        : {};
    const query = {
        orderBy: [{ created_at: 'desc' as const }, { id: 'desc' as const }],
        skip: useCursor ? 0 : (page - 1) * limit,
        take: useCursor ? limit + 1 : limit,
    };
    function result<T extends Row>(rows: T[], total: number, present: (row: T) => unknown) {
        const Items = rows.slice(0, limit).map(present);
        if (!useCursor)
            return { Items, TotalCount: total, ...(!strict && { Total: total }), PageNumber: page, PageSize: limit };
        if (rows.length <= limit) return { Items };
        const last = rows[limit - 1];
        const cursor = JSON.stringify({ scope, time: last.created_at.getTime(), id: last.id });
        return { Items, NextToken: Buffer.from(encryptSecret(cursor), 'base64').toString('base64url') };
    }
    return { after, query, result, useCursor };
}
