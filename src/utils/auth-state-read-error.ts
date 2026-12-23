/** The stored WhatsApp credentials could not be read; never replace them with fresh ones. */
export class AuthStateReadError extends Error {
  name = 'AuthStateReadError';

  constructor(
    public readonly key: string,
    cause: unknown,
  ) {
    super(`Stored auth state "${key}" could not be read: ${(cause as Error)?.message ?? String(cause)}`, { cause });
  }
}
