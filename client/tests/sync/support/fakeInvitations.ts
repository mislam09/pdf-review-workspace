import { randomBytes, randomUUID } from 'node:crypto';
import type { InvitationDto, InvitationPreviewDto } from '../../../src/api/contract';
import type { DocumentRole } from '../../../src/domain/model';
import { HttpProblem } from './httpProblem';

type InvitedRole = InvitationDto['role'];

const LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

interface Invitation {
  readonly id: string;
  readonly documentId: string;
  readonly role: InvitedRole;
  readonly token: string;
  readonly createdAt: string;
  expiresAt: string;
  revoked: boolean;
  acceptedBy: { readonly id: string; readonly displayName: string } | null;
}

/** The parts of a document and its server that invitations depend on. */
export interface InvitedDocument {
  readonly id: string;
  readonly title: string;
  readonly ownerName: string;
  readonly members: Map<string, DocumentRole>;
}

/** Invitations with the rules of the real server: one use, seven days, revocable until used. */
export class FakeInvitations {
  private readonly all: Invitation[] = [];

  constructor(private readonly now: () => string) {}

  create(documentId: string, role: InvitedRole): { invitation: InvitationDto; token: string } {
    const createdAt = this.now();
    const invitation: Invitation = {
      id: randomUUID(),
      documentId,
      role,
      token: randomBytes(32).toString('base64url'),
      createdAt,
      expiresAt: new Date(Date.parse(createdAt) + LIFETIME_MS).toISOString(),
      revoked: false,
      acceptedBy: null,
    };
    this.all.push(invitation);
    return { invitation: this.describe(invitation), token: invitation.token };
  }

  list(documentId: string): InvitationDto[] {
    const ofDocument = this.all.filter((invitation) => invitation.documentId === documentId);
    return ofDocument.reverse().map((invitation) => this.describe(invitation));
  }

  revoke(documentId: string, invitationId: string): void {
    const invitation = this.all.find(({ id, documentId: owner }) => id === invitationId && owner === documentId);
    if (!invitation) throw new HttpProblem(404, 'invitation_invalid');
    if (invitation.acceptedBy) throw new HttpProblem(409, 'invitation_not_pending');
    invitation.revoked = true;
  }

  /** Lets the time of an invitation run out. */
  expire(token: string): void {
    this.find(token).expiresAt = this.now();
  }

  documentIdOf(token: string): string {
    return this.find(token).documentId;
  }

  preview(token: string, document: InvitedDocument, userId: string): InvitationPreviewDto {
    const invitation = this.find(token);
    const alreadyMember = document.members.has(userId);
    this.requireUsable(invitation, userId, alreadyMember);
    return {
      documentId: alreadyMember ? document.id : null,
      documentTitle: document.title,
      ownerName: document.ownerName,
      role: invitation.role,
      expiresAt: invitation.expiresAt,
      alreadyMember,
    };
  }

  /** Makes the user a member. Returns whether they were one before, which leaves the link unused. */
  accept(token: string, document: InvitedDocument, user: { readonly id: string; readonly displayName: string }): boolean {
    const invitation = this.find(token);
    const alreadyMember = document.members.has(user.id);
    this.requireUsable(invitation, user.id, alreadyMember);
    if (!alreadyMember) {
      invitation.acceptedBy = user;
      document.members.set(user.id, invitation.role);
    }
    return alreadyMember;
  }

  private find(token: string): Invitation {
    const invitation = this.all.find((candidate) => candidate.token === token);
    if (!invitation) throw new HttpProblem(404, 'invitation_invalid');
    return invitation;
  }

  /** People do click links twice, so a used link keeps working for the member who used it. */
  private requireUsable(invitation: Invitation, userId: string, isMember: boolean): void {
    const status = this.statusOf(invitation);
    if (status === 'pending' || (status === 'accepted' && invitation.acceptedBy?.id === userId && isMember)) return;
    throw new HttpProblem(410, status === 'accepted' ? 'invitation_used' : `invitation_${status}`);
  }

  private statusOf({ acceptedBy, revoked, expiresAt }: Invitation): InvitationDto['status'] {
    if (acceptedBy) return 'accepted';
    if (revoked) return 'revoked';
    return expiresAt <= this.now() ? 'expired' : 'pending';
  }

  private describe(invitation: Invitation): InvitationDto {
    const { id, role, createdAt, expiresAt, acceptedBy } = invitation;
    return { id, role, status: this.statusOf(invitation), createdAt, expiresAt, acceptedByName: acceptedBy?.displayName ?? null };
  }
}
