import { Check, Highlighter, MapPin, MousePointer2, SquareDashed, TextSelect, type LucideIcon } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { ANNOTATION_COLORS, type AnnotationColor } from '../domain/model';
import { MARK_COLORS } from '../pdf/markLayout';
import type { ReviewTool } from '../pdf/PdfPageView';
import { Button } from '../ui/Button';
import { Popover } from '../ui/Popover';
import { RadioGroup } from '../ui/RadioGroup';
import { ColorSample } from './ColorSample';
import styles from './MarkTools.module.css';

const TOOLS: readonly { value: ReviewTool; label: string; text: string; icon: LucideIcon }[] = [
  { value: 'select', label: 'Select', text: 'Select', icon: MousePointer2 },
  { value: 'highlight', label: 'Highlight text', text: 'Text', icon: Highlighter },
  { value: 'area', label: 'Highlight area', text: 'Area', icon: SquareDashed },
  { value: 'note', label: 'Add note', text: 'Note', icon: MapPin },
];

interface MarkToolsProps {
  readonly tool: ReviewTool;
  readonly color: AnnotationColor;
  /** Puts the colors behind a button that shows the current one. */
  readonly compact: boolean;
  readonly onToolChange: (tool: ReviewTool) => void;
  readonly onColorChange: (color: AnnotationColor) => void;
  readonly onHighlightSelection: () => void;
  /** Moves the keyboard from the chosen tool or color to the page. */
  readonly onEnterPage: () => void;
}

export function MarkTools({
  tool,
  color,
  compact,
  onToolChange,
  onColorChange,
  onHighlightSelection,
  onEnterPage,
}: MarkToolsProps) {
  const enterPage = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    onEnterPage();
  };
  return (
    <div className={styles.tools}>
      <RadioGroup
        label="Tool"
        value={tool}
        onChange={onToolChange}
        onKeyDown={enterPage}
        options={TOOLS.map(({ value, label, text, icon: Icon }) => ({
          value,
          label,
          content: (
            <>
              <Icon size={17} aria-hidden="true" />
              <span className={styles.text}>{text}</span>
            </>
          ),
        }))}
      />
      {compact ? (
        <Popover
          side="above"
          trigger={(props) => (
            <Button className={styles.colorTrigger} aria-label={`Color, ${MARK_COLORS[color].label}`} {...props}>
              <ColorSample color={color} />
              <span className={styles.text}>Color</span>
            </Button>
          )}
        >
          {(close) => (
            <ColorChoice
              color={color}
              onChange={onColorChange}
              onKeyDown={(event) => {
                enterPage(event);
                if (event.key === 'Enter') close();
              }}
            />
          )}
        </Popover>
      ) : (
        <ColorChoice color={color} onChange={onColorChange} onKeyDown={enterPage} />
      )}
      <Button
        icon={TextSelect}
        className={styles.fromSelection}
        aria-label="Highlight selection"
        title="Highlight selection"
        // Pressing a button would normally take the selection away from the page.
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onHighlightSelection}
      >
        <span className={`${styles.text} ${styles.long}`}>Highlight selection</span>
        <span className={`${styles.text} ${styles.short}`}>Selection</span>
      </Button>
    </div>
  );
}

function ColorChoice({
  color,
  onChange,
  onKeyDown,
}: {
  color: AnnotationColor;
  onChange: (color: AnnotationColor) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  return (
    <RadioGroup
      label="Color"
      className={styles.colors}
      value={color}
      onChange={onChange}
      onKeyDown={onKeyDown}
      options={ANNOTATION_COLORS.map((value) => ({
        value,
        label: MARK_COLORS[value].label,
        content: (
          <ColorSample color={value}>
            {value === color && <Check size={13} strokeWidth={3} aria-hidden="true" />}
          </ColorSample>
        ),
      }))}
    />
  );
}
