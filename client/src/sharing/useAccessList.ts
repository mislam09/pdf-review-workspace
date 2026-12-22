import { useCallback, useEffect, useState } from 'react';
import type { InvitationDto, MemberDto } from '../api/contract';
import { requestMessage } from '../app/requestMessage';
import { useServices } from '../app/services';

export interface AccessList {
  readonly members: readonly MemberDto[];
  /** Only the owner may see these; empty for everyone else. */
  readonly invitations: readonly InvitationDto[];
}

/**
 * The people and invitations of a document, as the server lists them now. Read again whenever
 * the window receives the focus: somebody may have accepted an invitation in the meantime.
 * `canAsk` is false while there is no session or no connection.
 */
export function useAccessList(documentId: string, isOwner: boolean, canAsk: boolean) {
  const { online } = useServices();
  const [access, setAccess] = useState<AccessList | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((previous) => previous + 1), []);

  useEffect(() => {
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);

  useEffect(() => {
    if (!online || !canAsk) return;
    const { api } = online;
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([
      api.listMembers(documentId, { signal }),
      isOwner ? api.listInvitations(documentId, { signal }) : [],
    ]).then(
      ([members, invitations]) => {
        if (signal.aborted) return;
        setAccess({ members, invitations });
        setProblem(null);
      },
      (error: unknown) => {
        if (!signal.aborted) setProblem(requestMessage(error));
      },
    );
    return () => controller.abort();
  }, [online, documentId, isOwner, canAsk, version]);

  return { access, problem, reload };
}
