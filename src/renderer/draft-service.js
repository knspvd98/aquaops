import { getSessionToken } from './auth-service.js';
import { deleteServerIntakeDraft, getServerIntakeDraft, saveServerIntakeDraft } from './data-store.js';
import { createDraftManagerCore } from './draft-core.js';

export function createDraftManager({ getSession, onStatusChange, ...overrides }) {
  return createDraftManagerCore({
    getSession,
    onStatusChange,
    hasToken: () => Boolean(getSessionToken()),
    serverApi: {
      get: getServerIntakeDraft,
      save: saveServerIntakeDraft,
      remove: deleteServerIntakeDraft
    },
    ...overrides
  });
}
