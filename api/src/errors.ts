/** An error whose message is written for the person using the app. */
export class AppError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

// Someone else's document and a document that never existed look identical.
export const notFound = () => new AppError(404, 'not_found', 'Not found. It may have been deleted.');
