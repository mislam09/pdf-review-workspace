export type CommandErrorCode =
  | 'not_found'
  | 'not_permitted'
  | 'read_only'
  | 'revoked'
  | 'publishing'
  | 'needs_attention'
  | 'changed_again'
  | 'not_available'
  | 'invalid'
  | 'limit_reached';

/** A review command that was refused before anything was written. The message is meant for the user. */
export class CommandError extends Error {
  readonly code: CommandErrorCode;

  constructor(code: CommandErrorCode, message: string) {
    super(message);
    this.name = 'CommandError';
    this.code = code;
  }
}
