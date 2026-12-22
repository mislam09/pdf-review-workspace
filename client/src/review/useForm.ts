import { formKey, useDrafts, type FormDraft, type FormKind } from './drafts';
import { useReview } from './reviewContext';

/** The open form about one mark or reply, or null. */
export function useForm(kind: FormKind, targetId: string): FormDraft | null {
  const { drafts } = useReview();
  return useDrafts(drafts, ({ getState }) => getState().forms.get(formKey(kind, targetId)) ?? null);
}
