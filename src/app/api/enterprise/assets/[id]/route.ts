import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireEnterpriseUser } from '@/lib/enterprise/session';
import { AssetError, deleteAsset, updateAssetInfo } from '@/lib/enterprise/assets';

export const runtime = 'nodejs';

/**
 * P3 dashboard 素材单条操作(cookie 会话):PATCH 改名/换组,DELETE 删除(R2+行)。
 * IDOR:一律 WHERE (id, user_id),别人的 id → 404。
 */
const patchSchema = z.object({
    name: z.string().trim().min(1).max(100).optional(),
    group_id: z.string().trim().max(60).nullable().optional(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const user = await requireEnterpriseUser(req);
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    const { id } = await params;

    let body: unknown;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    }
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });

    try {
        const r = await updateAssetInfo(user.id, id, parsed.data);
        if (!r.count) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    } catch (e) {
        if (e instanceof AssetError)
            return NextResponse.json(
                { error: e.status === 404 ? 'group_not_found' : 'invalid_input', detail: e.message },
                { status: e.status },
            );
        throw e;
    }
    return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const user = await requireEnterpriseUser(req);
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    const { id } = await params;
    const done = await deleteAsset(user.id, id);
    if (!done) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    return NextResponse.json({ ok: true });
}
