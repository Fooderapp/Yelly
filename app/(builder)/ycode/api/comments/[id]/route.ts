import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { canManageMembers, resolveRole } from '@/lib/roles';
import { getAuthUser } from '@/lib/supabase-auth';
import { CommentError, deleteComment, moveComment, setStatus } from '@/tenancy/comments/repository';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

/**
 * PATCH { status: 'open' | 'resolved' } or { anchor, layer_id, layer_snapshot } (move the pin)
 * DELETE (own comments; owners/admins any)
 */
export async function PATCH(request: NextRequest, { params }: Context) {
  try {
    const auth = await getAuthUser();
    if (!auth) return noCache({ error: 'Not signed in' }, 401);
    const { id } = await params;
    const body = await request.json();
    if (body.anchor) {
      const role = resolveRole(auth.user.app_metadata?.role as string);
      const moved = await moveComment(
        id,
        { layerId: body.layer_id ?? null, anchor: body.anchor, snapshot: body.layer_snapshot },
        { userId: auth.user.id, canManage: canManageMembers(role) },
      );
      return noCache({ data: moved });
    }
    const { status } = body;
    if (status !== 'open' && status !== 'resolved') return noCache({ error: 'Invalid status' }, 400);
    const comment = await setStatus(id, status, auth.user.email ?? 'User');
    return noCache({ data: comment });
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const auth = await getAuthUser();
    if (!auth) return noCache({ error: 'Not signed in' }, 401);
    const { id } = await params;
    const role = resolveRole(auth.user.app_metadata?.role as string);
    await deleteComment(id, { userId: auth.user.id, canManage: canManageMembers(role) });
    return noCache({ data: { id } });
  } catch (error) {
    return failure(error);
  }
}

function failure(error: unknown) {
  if (error instanceof CommentError) return noCache({ error: error.message }, error.status);
  console.error('[comments]', error);
  return noCache({ error: 'Unexpected error' }, 500);
}
