import { useSyncExternalStore } from 'react';
import { formKey, type FormDraft, type FormKind } from './drafts';
import { useReview } from './reviewContext';

/** The open form about one mark or reply, or null. Follows only that form, not every keystroke elsewhere. */
export function useForm(kind: FormKind, targetId: string): FormDraft | null {
  const { drafts } = useReview();
  return useSyncExternalStore(drafts.subscribe, () => drafts.getState().forms.get(formKey(kind, targetId)) ?? null);
}
