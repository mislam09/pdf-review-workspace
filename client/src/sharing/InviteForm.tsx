import { useId, useState } from 'react';
import { invitationUrl } from '../api/client';
import type { InvitationDto } from '../api/contract';
import { requestMessage } from '../app/requestMessage';
import { useServices } from '../app/services';
import { Button } from '../ui/Button';
import { formatDateTime } from '../ui/format';
import { Notice } from '../ui/Notice';
import { CopyField } from './CopyField';
import styles from './InviteForm.module.css';

type InvitedRole = InvitationDto['role'];

const ROLES: Record<InvitedRole, { readonly label: string; readonly description: string }> = {
  reviewer: { label: 'Reviewer', description: 'Can add marks and replies, and change or delete their own.' },
  viewer: { label: 'Viewer', description: 'Can read and export the document and its comments.' },
};

/** The link of a new invitation. The server keeps no copy of it, so it can be shown only until the dialog closes. */
export interface CreatedLink {
  readonly url: string;
  readonly invitation: InvitationDto;
}

interface InviteFormProps {
  readonly documentId: string;
  /** Whether the server can be asked now. If not, the dialog says why. */
  readonly canChange: boolean;
  readonly link: CreatedLink | null;
  readonly onCreated: (link: CreatedLink) => void;
}

export function InviteForm({ documentId, canChange, link, onCreated }: InviteFormProps) {
  const { online } = useServices();
  const roleId = useId();
  const [role, setRole] = useState<InvitedRole>('reviewer');
  const [problem, setProblem] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  async function create() {
    if (!online) return;
    setIsCreating(true);
    setProblem(null);
    try {
      const { invitation, token } = await online.api.createInvitation(documentId, role);
      onCreated({ url: invitationUrl(token, location.origin), invitation });
    } catch (error) {
      setProblem(requestMessage(error));
    }
    setIsCreating(false);
  }

  return (
    <section className={styles.form} aria-labelledby={`${roleId}-heading`}>
      <h3 id={`${roleId}-heading`}>Invite somebody</h3>
      <div className={styles.controls}>
        <label htmlFor={roleId}>Role</label>
        <select id={roleId} value={role} aria-describedby={`${roleId}-note`} onChange={(event) => setRole(event.target.value as InvitedRole)}>
          {Object.entries(ROLES).map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <Button onClick={() => void create()} busy={isCreating} disabled={!canChange}>
          Create invitation link
        </Button>
      </div>
      <p id={`${roleId}-note`} className={styles.note}>
        {ROLES[role].description} The link works once and expires after seven days.
      </p>
      {problem && (
        <Notice tone="error" live>
          {problem}
        </Notice>
      )}
      {link && (
        <CopyField
          key={link.invitation.id}
          label="Invitation link"
          value={link.url}
          copyLabel="Copy link"
          hint={`For one ${ROLES[link.invitation.role].label.toLowerCase()}, until ${formatDateTime(link.invitation.expiresAt)}. Send it yourself; the application sends no email. It is shown only now.`}
        />
      )}
    </section>
  );
}
