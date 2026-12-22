import { ChevronDown, Minus, MoveHorizontal, Plus, Scan } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { Popover } from '../ui/Popover';
import type { PageZoom } from './usePageZoom';
import styles from './ZoomControls.module.css';

interface ZoomControlsProps {
  /** Null until the first page has been measured. */
  readonly zoom: PageZoom | null;
  /** Puts the controls behind a button that shows the current zoom. */
  readonly compact: boolean;
}

export function ZoomControls({ zoom, compact }: ZoomControlsProps) {
  const percent = zoom ? `${Math.round(zoom.percent)}%` : '';
  if (!compact) {
    return (
      <div role="group" aria-label="Zoom" className={styles.zoom}>
        <ZoomButtons zoom={zoom} percent={percent} />
      </div>
    );
  }
  return (
    <Popover
      align="start"
      trigger={(props) => (
        <Button className={styles.trigger} aria-label={`Zoom, ${percent}`} {...props}>
          {percent}
          <ChevronDown size={14} aria-hidden="true" />
        </Button>
      )}
    >
      {() => (
        <div role="group" aria-label="Zoom" className={styles.zoom}>
          <ZoomButtons zoom={zoom} percent={percent} />
        </div>
      )}
    </Popover>
  );
}

function ZoomButtons({ zoom, percent }: { zoom: PageZoom | null; percent: string }) {
  return (
    <>
      <IconButton icon={Minus} label="Zoom out" disabled={!zoom?.zoomOut} onClick={() => zoom?.zoomOut?.()} />
      <output className={styles.percent}>{percent}</output>
      <IconButton icon={Plus} label="Zoom in" disabled={!zoom?.zoomIn} onClick={() => zoom?.zoomIn?.()} />
      <IconButton
        icon={MoveHorizontal}
        label="Fit width"
        pressed={zoom?.mode.kind === 'fit-width'}
        onClick={() => zoom?.setMode({ kind: 'fit-width' })}
      />
      <IconButton
        icon={Scan}
        label="Fit page"
        pressed={zoom?.mode.kind === 'fit-page'}
        onClick={() => zoom?.setMode({ kind: 'fit-page' })}
      />
    </>
  );
}
