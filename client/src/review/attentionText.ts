import type { Annotation, AnnotationKind, Reply } from '../domain/model';
import { MARK_COLORS } from '../pdf/markLayout';
import type { DocumentRecord } from '../storage/records';
import type { Viewer } from '../sync/permissions';
import type { AttentionItem, AttentionOptions } from '../sync/project';
import { count } from '../ui/format';

/**
 * Puts a refused change into words: what happened, what each side has, and what every choice
 * does. A decision can delete somebody's text for good, so the sentences are exact about it.
 */
export interface AttentionDescription {
  readonly heading: string;
  readonly explanation: string;
  readonly mine: Version;
  readonly server: Version & { readonly changedBy: string | null; readonly changedAt: string | null };
  /** Replies that cannot be sent before this change is settled. */
  readonly waitingReplies: readonly string[];
  readonly choices: readonly Choice[];
}

/** One side of the comparison. `text` is null where the comment is not what the change is about. */
export interface Version {
  readonly text: string | null;
  readonly details: string;
}

export interface Choice {
  readonly option: keyof AttentionOptions;
  readonly label: string;
  readonly consequence: string;
}

export type AttentionDocument = Pick<DocumentRecord, 'ownerId' | 'ownerName'>;

const KIND_NAMES: Record<AnnotationKind, string> = { highlight: 'Highlight', area: 'Area', note: 'Note' };

const isMark = (entity: Annotation | Reply): entity is Annotation => 'kind' in entity;

/** Which parts of a mark or reply the refused change and the edits after it would replace. */
function touchedParts({ op, mine, dependents }: AttentionItem): { text: boolean; status: boolean } {
  const chain = [op, ...dependents].filter(({ entityId }) => entityId === op.entityId);
  const isCreation = op.type === 'annotation.create' || op.type === 'reply.create';
  return {
    text: isCreation || chain.some(({ type }) => type === 'annotation.update' || type === 'reply.update'),
    status: chain.some(({ type }) => type === 'annotation.setResolved') && mine !== null && isMark(mine),
  };
}

const sentenceCase = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const statusName = (mark: Annotation): string => (mark.resolved ? 'resolved' : 'open');

function describeMine(item: AttentionItem): Version {
  const { mine, entityType } = item;
  if (mine === null) return { text: null, details: entityType === 'reply' ? 'Delete the reply' : 'Delete the mark' };
  const touched = touchedParts(item);
  const details = isMark(mine)
    ? [touched.text && MARK_COLORS[mine.color].label, touched.status && statusName(mine)].filter((part) => part !== false)
    : [];
  return { text: touched.text ? mine.body : null, details: sentenceCase(details.join(', ')) };
}

function describeServer(
  item: AttentionItem,
  document: AttentionDocument,
  viewer: Pick<Viewer, 'userId'>,
): AttentionDescription['server'] {
  const { remote } = item;
  if (remote === null) return { text: null, details: 'Not on the server', changedBy: null, changedAt: null };
  if (remote.deleted && isParentGone(item)) {
    return { text: null, details: 'Deleted together with its mark', changedBy: null, changedAt: null };
  }
  const changedBy = `${remote.deleted ? 'Deleted' : 'Changed'} by ${whoChanged(item, remote, document, viewer)}`;
  const { updatedAt: changedAt } = remote;
  if (remote.deleted) return { text: null, details: 'Deleted', changedBy, changedAt };
  const details = isMark(remote) ? `${MARK_COLORS[remote.color].label}, ${statusName(remote)}` : '';
  return { text: remote.body, details, changedBy, changedAt };
}

/** A reply has a page only while its mark exists. */
const isParentGone = (item: AttentionItem): boolean => item.entityType === 'reply' && item.pageIndex === null;

/**
 * The server does not say who made a change, but the roles do: only its author can rewrite a
 * text, while deleting and resolving is also open to the owner of the document.
 */
function whoChanged(
  { op }: AttentionItem,
  remote: Annotation | Reply,
  { ownerId, ownerName }: AttentionDocument,
  { userId }: Pick<Viewer, 'userId'>,
): string {
  const { base } = op;
  const isTextChanged =
    base === null || base.body !== remote.body || (isMark(base) && isMark(remote) && base.color !== remote.color);
  const isAuthorCertain = !remote.deleted && isTextChanged;
  const nameOf = (id: string | null, name: string) => (id === userId ? 'you on another device' : name);
  const author = nameOf(remote.authorId, remote.authorName);
  if (isAuthorCertain || ownerId === null || ownerId === remote.authorId) return author;
  return `${author}, or by ${nameOf(ownerId, ownerName ?? 'the owner')}`;
}

function describeHeading({ op, mine, remote, entityType, pageIndex }: AttentionItem, markNumber: number | null): string {
  const page = pageIndex === null ? '' : `, page ${pageIndex + 1}`;
  if (entityType === 'reply') return markNumber === null ? 'Reply to a deleted mark' : `Reply to mark ${markNumber}${page}`;
  if (markNumber !== null) return `Mark ${markNumber}${page}`;
  const mark = mine ?? op.base ?? remote;
  return `${mark && isMark(mark) ? KIND_NAMES[mark.kind] : 'Mark'}${page}`;
}

/** My own reply that was refused because this mark had been deleted. */
const isRefusedReplyTo = (mark: AttentionItem, { op }: AttentionItem): boolean =>
  op.type === 'reply.create' && op.parentId === mark.op.entityId;

function describeReason(item: AttentionItem, all: readonly AttentionItem[]): string {
  const { kind, op, mine, remote, entityType } = item;
  const noun = entityType === 'reply' ? 'reply' : 'mark';
  if (kind === 'conflict') {
    if (remote === null || remote.deleted) return `This ${noun} was deleted before your change reached the server.`;
    if (mine === null) return `This ${noun} was changed after you last saw it, so it was not deleted.`;
    return `This ${noun} was changed in another place before your change reached the server.`;
  }
  switch (op.code) {
    case 'parent_deleted':
    case 'parent_not_found': {
      const reason = 'The mark was deleted before your reply reached the server.';
      const isRestorable = all.some((other) => other.options.restoreAsNew && isRefusedReplyTo(other, item));
      return isRestorable ? `${reason} If you restore the mark as a new one, this reply comes with it.` : reason;
    }
    case 'not_permitted':
      return 'Your role in this document does not allow this change any more.';
    case 'entity_limit_reached':
      return 'The document already has as many marks and replies as it can hold.';
    case 'entity_not_found':
      return `The server does not have this ${noun}.`;
    default:
      return op.message ?? 'The server did not accept this change.';
  }
}

const andReplies = (replies: number): string => (replies > 0 ? ` and ${count(replies, 'reply', 'replies')} to it` : '');

function describeChoices(item: AttentionItem, waitingReplies: number, refusedReplies: number): Choice[] {
  const { options, mine, entityType } = item;
  const isReply = entityType === 'reply';
  const touched = touchedParts(item);

  const reapply = (): string => {
    if (mine === null) return `Deletes the ${isReply ? 'reply' : 'mark'} for everyone, with what the server has now.`;
    if (isReply) return 'Replaces the text on the server for everyone.';
    const status = isMark(mine) ? statusName(mine) : '';
    if (!touched.text) return `Sets the mark to ${status} for everyone. The comment on the server stays.`;
    return `Replaces the comment and color on the server for everyone${touched.status ? `, and sets the mark to ${status}` : ''}.`;
  };

  const choices: readonly Choice[] = [
    {
      option: 'keepServer',
      label: 'Keep the server version',
      consequence: mine === null ? `The ${isReply ? 'reply' : 'mark'} is not deleted.` : 'Deletes your version from this device.',
    },
    { option: 'reapply', label: 'Use my version', consequence: reapply() },
    {
      option: 'restoreAsNew',
      label: isReply ? 'Restore as a new reply' : 'Restore as a new mark',
      consequence: isReply
        ? 'Adds your text as a new reply. The deleted one stays deleted.'
        : `Adds your version${andReplies(waitingReplies + refusedReplies)} as a new mark with its own number. The deleted one stays deleted.`,
    },
    { option: 'retry', label: 'Try again', consequence: 'Sends your change to the server once more.' },
    {
      option: 'discard',
      label: 'Discard my change',
      consequence: mine === null ? 'Nothing is lost.' : `Deletes your version${andReplies(waitingReplies)} from this device for good.`,
    },
  ];
  return choices.filter(({ option }) => options[option]);
}

export function describeAttention(
  item: AttentionItem,
  /** Number of the mark this is about, or that the reply belongs to; null when it is not on the page. */
  markNumber: number | null,
  document: AttentionDocument,
  viewer: Pick<Viewer, 'userId'>,
  /** Every change that needs attention, because one decision can take another along. */
  all: readonly AttentionItem[],
): AttentionDescription {
  const waitingReplies = item.dependents.flatMap((operation) =>
    operation.type === 'reply.create' && operation.entityId !== item.op.entityId ? [operation.payload.body] : [],
  );
  return {
    heading: describeHeading(item, markNumber),
    explanation: describeReason(item, all),
    mine: describeMine(item),
    server: describeServer(item, document, viewer),
    waitingReplies,
    choices: describeChoices(item, waitingReplies.length, all.filter((other) => isRefusedReplyTo(item, other)).length),
  };
}
