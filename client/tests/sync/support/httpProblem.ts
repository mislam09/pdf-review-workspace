/** Thrown by the fake server's handlers and turned into a problem response with a stable code. */
export class HttpProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly errors?: Record<string, string[]>,
  ) {
    super(code);
  }
}
