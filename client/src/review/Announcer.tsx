import { useCallback, useState, type ReactNode } from 'react';

/** Tells people who cannot see the screen that something was done, when nothing they hear next would. */
export type Announce = (text: string) => void;

/** `announcer` has to be on the page all the time: a region is only read out when it changes. */
export function useAnnouncer(): { announce: Announce; announcer: ReactNode } {
  const [announcement, setAnnouncement] = useState({ id: 0, text: '' });
  const announce = useCallback<Announce>((text) => setAnnouncement(({ id }) => ({ id: id + 1, text })), []);
  const announcer = (
    <p role="status" className="visually-hidden">
      {/* The key makes the same sentence count as a change when it comes twice in a row. */}
      <span key={announcement.id}>{announcement.text}</span>
    </p>
  );
  return { announce, announcer };
}
