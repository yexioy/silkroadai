import { NextRequest, NextResponse } from 'next/server';
import { AssetError, deleteAssetGroup } from '@/lib/enterprise/assets';
import { requireEnterpriseUser } from '@/lib/enterprise/session';

export const runtime = 'nodejs';

/** 控制台旧入口不隐式删除成员，级联组需显式确认。 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const user = await requireEnterpriseUser(req);
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    const { id } = await params;
    try {
        await deleteAssetGroup(user.id, id, req.nextUrl.searchParams.get('deleteAssets') === 'true');
    } catch (e) {
        if (e instanceof AssetError)
            return NextResponse.json(
                { error: e.status === 404 ? 'not_found' : 'cascade_group', detail: e.message },
                { status: e.status },
            );
        throw e;
    }
    return NextResponse.json({ ok: true });
}
