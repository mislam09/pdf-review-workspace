import { ANNOTATION_COLORS, type HighlightGeometry, type Quad } from '../client/src/domain/model';
import type { VisibleMark } from '../client/src/sync/project';
import type { NewMark } from '../client/src/storage/reviewCommands';
import type { Participant } from './participant';
import { between, pick, type Random } from './random';
import { sampleComment, sampleText } from './sampleText';

export type EditKind = 'create' | 'edit comment' | 'resolve' | 'reply' | 'delete';

/** How often each kind of edit occurs, in percent. */
export type EditMix = Readonly<Record<EditKind, number>>;

export const REVIEW_MIX: EditMix = { create: 40, 'edit comment': 25, resolve: 15, reply: 15, delete: 5 };

/** Hardly any new marks, so that people keep changing the ones that are there. */
export const CONTESTED_MIX: EditMix = { create: 10, 'edit comment': 40, resolve: 30, reply: 10, delete: 10 };

export interface EditOptions {
  /**
   * Leaves marks alone that have edits waiting. The client merges edits of the same mark, and sends
   * a reply only after its mark has arrived, so otherwise the number of operations would vary.
   */
  readonly independent?: boolean;
}

const LINE_HEIGHT = 14;
const TEXT_LEFT = 72;
const TEXT_WIDTH = 468;
const LETTERS_PER_LINE = 80;

/** Coordinates come out of the client's geometry module with up to three decimals. */
const coordinate = (value: number): number => Math.round(value * 1000) / 1000;

function rectangle(left: number, top: number, right: number, bottom: number): Quad {
  const x0 = coordinate(left);
  const x1 = coordinate(right);
  const y0 = coordinate(bottom);
  const y1 = coordinate(top);
  return [x0, y1, x1, y1, x1, y0, x0, y0];
}

/** Decides what the participants do. The seed fixes every decision. */
export class Workload {
  constructor(
    private readonly random: Random,
    private readonly mix: EditMix,
  ) {}

  /** Two thirds are text highlights with their quote, the rest areas and notes. */
  newMark(pageCount: number): NewMark {
    const { random } = this;
    const common = {
      pageIndex: between(random, 0, pageCount - 1),
      color: pick(random, ANNOTATION_COLORS),
      body: random() < 0.2 ? '' : sampleComment(random),
    };
    const chance = random();
    if (chance < 0.66) return { ...common, ...this.highlight() };
    const left = 90 + random() * 200;
    const top = 640 - random() * 300;
    if (chance < 0.83) return { ...common, kind: 'area', geometry: { quad: rectangle(left, top, left + 180, top - 90) }, quote: null };
    return { ...common, kind: 'note', geometry: { point: [coordinate(left), coordinate(top)] }, quote: null };
  }

  /** Makes one random edit on this participant's device. Nothing is sent yet. */
  async edit(participant: Participant, documentId: string, { independent = false }: EditOptions = {}): Promise<EditKind> {
    const { commands } = participant;
    const { marks, document } = await participant.review(documentId);
    const kind = this.nextKind();
    const mark = this.target(kind, independent ? marks.filter(({ pending }) => !pending) : marks);
    if (!mark) {
      await commands.createMark(documentId, this.newMark(document.pageCount));
      return 'create';
    }
    switch (kind) {
      case 'edit comment':
        await commands.updateMark(documentId, mark.id, { body: this.differentComment(mark.body) }, mark.revision);
        break;
      case 'resolve':
        await commands.setResolved(documentId, mark.id, !mark.resolved, mark.revision);
        break;
      case 'reply':
        await this.reply(participant, documentId, mark.id);
        break;
      case 'delete':
        await commands.deleteMark(documentId, mark.id, mark.revision);
        break;
    }
    return kind;
  }

  async reply({ commands }: Participant, documentId: string, markId: string): Promise<void> {
    await commands.createReply(documentId, markId, sampleComment(this.random));
  }

  private nextKind(): EditKind {
    let roll = this.random() * 100;
    for (const [kind, percent] of Object.entries(this.mix) as [EditKind, number][]) {
      roll -= percent;
      if (roll < 0) return kind;
    }
    return 'create';
  }

  /** A mark this participant may change in the given way, or null when a new one has to be made. */
  private target(kind: EditKind, marks: readonly VisibleMark[]): VisibleMark | null {
    if (kind === 'create') return null;
    const permission = ({ 'edit comment': 'edit', resolve: 'resolve', reply: 'reply', delete: 'delete' } as const)[kind];
    // A mark with a conflict can only be edited again after somebody has decided about it.
    const candidates = marks.filter((mark) => mark.permissions[permission] && !mark.needsAttention);
    return candidates.length > 0 ? pick(this.random, candidates) : null;
  }

  /** One to four lines, the first and last of them only in part. */
  private highlight(): { kind: 'highlight'; geometry: HighlightGeometry; quote: string } {
    const { random } = this;
    const lineCount = between(random, 1, 4);
    const firstTop = 700 - between(random, 0, 20) * LINE_HEIGHT - random();
    const start = random() * 0.5;
    const end = start + 0.2 + random() * (0.8 - start);
    const quads = Array.from({ length: lineCount }, (_, line) => {
      const left = TEXT_LEFT + (line === 0 ? start * TEXT_WIDTH : 0);
      const right = TEXT_LEFT + (line === lineCount - 1 ? end * TEXT_WIDTH : TEXT_WIDTH);
      const top = firstTop - line * LINE_HEIGHT;
      return rectangle(left, top, right, top - LINE_HEIGHT + 1);
    });
    const letters = Math.round((lineCount - 1 + end - start) * LETTERS_PER_LINE);
    return { kind: 'highlight', geometry: { quads }, quote: sampleText(random, letters) };
  }

  private differentComment(current: string): string {
    for (;;) {
      const comment = sampleComment(this.random);
      if (comment !== current) return comment;
    }
  }
}
