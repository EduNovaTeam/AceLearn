/** /api/profile 管理面（单用户）：画像载荷、片段删除、槽位改值/恢复、证据读删。 */
import type { Hono } from 'hono';
import type { AppBindings, AppContext } from '@/server/app';
import { readJsonObject } from '@/server/http/request';
import { fail, ok } from '@/server/http/respond';
import { LOCAL_ROOT_NAMESPACE } from './namespaces';
import {
  ProfileAdminError, deleteMemoryChunk, deleteProfileFactEvidence, getProfileSlotEvidence,
  readLearnerProfile, restoreProfileSlotValue, updateProfileSlot,
} from './profile-admin';

function profileFlags(context: AppContext): { memory: boolean; personalization: boolean } {
  const capabilities = context.settings.get().capabilities;
  return { memory: capabilities.memory, personalization: capabilities.personalization };
}

function guarded(work: () => Response): Response {
  try {
    return work();
  } catch (error) {
    if (error instanceof ProfileAdminError) return fail(error.message, error.status);
    throw error;
  }
}

export function registerProfileRoutes(app: Hono<AppBindings>, context: AppContext): void {
  const db = context.db;
  const root = LOCAL_ROOT_NAMESPACE;

  app.get('/api/profile', () => ok({ data: readLearnerProfile(db, root, profileFlags(context)) }));

  app.delete('/api/profile/memory-chunks/:chunkId', (c) => guarded(() => {
    const chunkId = String(c.req.param('chunkId') ?? '').trim();
    if (!chunkId) return fail('memory_chunk_not_found', 404);
    const data = db.transaction(() => deleteMemoryChunk(db, root, chunkId));
    return ok({ data });
  }));

  app.patch('/api/profile/profile-slots/:factId', async (c) => {
    const body = (await readJsonObject(c.req.raw)) ?? {};
    let confidenceDelta: number | null = null;
    const rawDelta = body['confidence_delta'];
    if (rawDelta !== null && rawDelta !== undefined && rawDelta !== '') {
      const parsed = Number(rawDelta);
      if (!Number.isFinite(parsed)) return fail('invalid_confidence_delta', 400);
      confidenceDelta = parsed;
    }
    const factId = String(c.req.param('factId'));
    return guarded(() => ok({
      data: db.transaction(() => updateProfileSlot(db, root, factId, {
        value: typeof body['value'] === 'string' ? body['value'] : null,
        status: typeof body['status'] === 'string' && body['status'] ? body['status'] : null,
        confidenceDelta,
      })),
    }));
  });

  app.post('/api/profile/profile-slots/:factId/restore', async (c) => {
    const body = (await readJsonObject(c.req.raw)) ?? {};
    const raw = body['index'];
    const index = typeof raw === 'number' ? raw
      : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : Number.NaN;
    if (!Number.isInteger(index)) return fail('invalid_history_index', 400);
    const factId = String(c.req.param('factId'));
    return guarded(() => ok({
      data: db.transaction(() => restoreProfileSlotValue(db, root, factId, index, body['evidence_version'])),
    }));
  });

  app.get('/api/profile/profile-slots/:factId/evidence', (c) => guarded(() => ok({
    data: getProfileSlotEvidence(db, root, String(c.req.param('factId'))),
  })));

  app.delete('/api/profile/profile-slots/:factId/evidence', async (c) => {
    const body = (await readJsonObject(c.req.raw)) ?? {};
    const ref = typeof body['ref'] === 'string' ? body['ref'] : '';
    const factId = String(c.req.param('factId'));
    return guarded(() => ok({
      data: db.transaction(() => deleteProfileFactEvidence(db, root, factId, ref, body['evidence_version'])),
    }));
  });
}
