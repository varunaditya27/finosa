export class HttpError extends Error {
  readonly status: number;
  readonly detail: string | undefined;
  readonly headers: Record<string, string>;
  readonly extensions: Record<string, unknown>;

  constructor(
    status: number,
    title: string,
    options: { detail?: string; headers?: Record<string, string>; extensions?: Record<string, unknown> } = {},
  ) {
    super(title);
    this.status = status;
    this.detail = options.detail;
    this.headers = options.headers ?? {};
    this.extensions = options.extensions ?? {};
  }
}
