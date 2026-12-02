import { NextRequest } from 'next/server';

import { noCache } from '@/lib/api-response';
import { setSetting } from '@/lib/repositories/settingsRepository';
import { canManageSettings, resolveRole } from '@/lib/roles';
import { getAuthUser } from '@/lib/supabase-auth';
import { agentAvailable, autoAiEnabled } from '@/tenancy/comments/ai-runner';
import { AUTO_AI_SETTING } from '@/tenancy/comments/types';

export const dynamic = 'force-dynamic';

/** GET → { autoAi, agentAvailable } · PUT { autoAi: boolean } (owners, admins, designers) */
export async function GET() {
  const auth = await getAuthUser();
  if (!auth) return noCache({ error: 'Not signed in' }, 401);
  const [autoAi, available] = await Promise.all([autoAiEnabled(), agentAvailable(auth.user.id)]);
  return noCache({ data: { autoAi, agentAvailable: available } });
}

export async function PUT(request: NextRequest) {
  const auth = await getAuthUser();
  if (!auth) return noCache({ error: 'Not signed in' }, 401);
  if (!canManageSettings(resolveRole(auth.user.app_metadata?.role as string))) {
    return noCache({ error: 'Not allowed' }, 403);
  }
  const { autoAi } = await request.json();
  await setSetting(AUTO_AI_SETTING, autoAi === true);
  return noCache({ data: { autoAi: autoAi === true } });
}
