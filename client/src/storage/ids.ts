const COUNTER_LIMIT = 0x1000;

/**
 * Creates UUIDs that sort in the order they were made (version 7 of RFC 9562: time, counter,
 * random bits).
 *
 * Marks are numbered by creation time and then by ID. The server gives everything in one batch
 * the same time, so random IDs would shuffle marks that were made offline or before publishing.
 */
export function timeOrderedIds(now: () => number = Date.now): () => string {
  let time = 0;
  let counter = 0;
  return () => {
    const current = now();
    if (current > time) {
      time = current;
      counter = 0;
    } else {
      // Several IDs in one millisecond, or a clock that was set back.
      counter += 1;
      if (counter === COUNTER_LIMIT) {
        time += 1;
        counter = 0;
      }
    }
    const milliseconds = time.toString(16).padStart(12, '0');
    const count = counter.toString(16).padStart(3, '0');
    // The second half of a random UUID already has the right variant bits.
    const random = crypto.randomUUID().slice(19);
    return `${milliseconds.slice(0, 8)}-${milliseconds.slice(8)}-7${count}-${random}`;
  };
}
