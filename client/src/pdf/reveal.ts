/**
 * Scrolls an element into view unless all of it is visible already. One that is partly
 * visible, such as an area that was just drawn, moves no further than necessary. Whether an
 * element is hidden by any scrolling ancestor is something only an intersection observer
 * knows. Returns a function that calls the check off.
 */
export function reveal(element: Element | null | undefined): (() => void) | undefined {
  if (!element) return undefined;
  const observer = new IntersectionObserver(
    ([entry]) => {
      observer.disconnect();
      if (!entry || entry.intersectionRatio >= 0.99) return;
      element.scrollIntoView({ block: entry.isIntersecting ? 'nearest' : 'center', inline: 'nearest' });
    },
    { threshold: 1 },
  );
  observer.observe(element);
  return () => observer.disconnect();
}
