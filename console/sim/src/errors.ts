// An answer with an HTTP error, as Proxmox gives it: the text goes into the status line.
export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly errors: Record<string, string> = {}) {
    super(message);
  }
}

export const badParam = (name: string, why: string) => new ApiError(400, 'Parameter verification failed.', { [name]: why });
