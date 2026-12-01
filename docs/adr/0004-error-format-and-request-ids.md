<div align="center">

# 0004. Error format, request ids and logging

Status: accepted

</div>

## Context

The mobile app reads every failure the API returns, so the shape must be stable. A failed money action must never look like a success, and the cause of an unexpected failure must not reach the client. Support needs a way to find one request in the logs without logging sensitive content.

## Decision

- Every error is an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem document with content type `application/problem+json` and the members `type`, `title`, `status`, optional `detail`, and a `requestId` extension. Validation failures (422) add an `errors` list of `{path, message}`. `type` is `about:blank` until a domain error needs its own name.
- Known failures are thrown as `HttpError`. One pipeline formats them. Any other error becomes a 500 whose body says only "Internal Server Error", and the real cause goes to the log.
- Each request gets an id: the client's `x-request-id` if it matches `^[A-Za-z0-9._-]{1,64}$`, otherwise a generated UUID. It is returned in the `x-request-id` header and attached to every log line of that request.
- Logs are structured JSON written with pino. Request logs hold the method, path (without the query string), status and duration. Bank descriptions, amounts and account numbers are not logged.

## Consequences

- The app has one error path to handle.
- The request id will be carried on events and calls to the ML service, so one action can be followed across programs.
- A new error kind needs a `type` name and a short doc entry.
- pino adds one dependency. Its redaction option is not yet configured and must be set before request fields are logged.
