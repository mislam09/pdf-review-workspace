import { ReviewWorkspace } from '../review/ReviewWorkspace';
import { useServices } from './services';

export function DocumentPage({ documentId }: { readonly documentId: string }) {
  const { local } = useServices();
  return <ReviewWorkspace store={local} documentId={documentId} onShare={null} onSignIn={null} notices={null} />;
}
