import { useState, type ChangeEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { documentHref, navigate } from '../app/routes';
import { useServices } from '../app/services';
import { inspectPdf } from '../pdf/engine';
import { errorMessage } from '../ui/errorMessage';

export function LibraryPage() {
  const { local } = useServices();
  const entries = useLiveQuery(() => local.listDocuments(), [local]);
  const [problem, setProblem] = useState<string | null>(null);

  async function open(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const inspection = await inspectPdf(new Uint8Array(await file.arrayBuffer()));
      if (!inspection.ok) return setProblem(inspection.message);
      const document = await local.importDocument({
        file,
        originalName: file.name,
        pageCount: inspection.pageCount,
      });
      navigate(documentHref(document.id));
    } catch (error) {
      setProblem(errorMessage(error));
    }
  }

  return (
    <main>
      <h1>PDF Review Workspace</h1>
      <label>
        Open PDF <input type="file" accept="application/pdf,.pdf" onChange={(event) => void open(event)} />
      </label>
      {problem && <p role="alert">{problem}</p>}
      <ul>
        {entries?.map(({ document }) => (
          <li key={document.id}>
            <a href={documentHref(document.id)}>{document.title}</a>, {document.pageCount} pages
          </li>
        ))}
      </ul>
    </main>
  );
}
