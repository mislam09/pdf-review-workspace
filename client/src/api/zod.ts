import { z } from 'zod';

// Without this, Zod tries out whether it may generate code. The Content-Security-Policy forbids
// that, and the browser reports the attempt as a violation of the policy.
z.config({ jitless: true });

export { z };
