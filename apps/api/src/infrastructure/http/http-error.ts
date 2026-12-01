export class HttpError extends Error {
  readonly status: number;
  readonly detail: string | undefined;
  readonly headers: Record<string, string>;

  constructor(
    status: number,
    title: string,
    options: { detail?: string; headers?: Record<string, string> } = {},
  ) {
    super(title);
    this.status = status;
    this.detail = options.detail;
    this.headers = options.headers ?? {};
  }
}
