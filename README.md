# @hiprax/errors

[![npm version](https://img.shields.io/npm/v/@hiprax/errors)](https://www.npmjs.com/package/@hiprax/errors)
[![license](https://img.shields.io/npm/l/@hiprax/errors)](./LICENSE)
[![CI](https://github.com/Hiprax/errors/actions/workflows/ci.yml/badge.svg)](https://github.com/Hiprax/errors/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/Hiprax/errors/branch/main/graph/badge.svg)](https://codecov.io/gh/Hiprax/errors)
[![CodeQL](https://github.com/Hiprax/errors/actions/workflows/codeql.yml/badge.svg)](https://github.com/Hiprax/errors/actions/workflows/codeql.yml)
[![npm provenance](https://img.shields.io/badge/npm-provenance-blue?logo=npm&logoColor=white)](https://docs.npmjs.com/generating-provenance-statements)

A small, typed error toolkit for Express.js apps. Zero runtime dependencies.

- **Custom Error class** with `statusCode` and `statusText`
- **Production-ready error middleware** for Express
- **Common error mapper** for popular libraries (Mongoose, Zod, Joi, Yup, JWT, Axios, etc.)
- **Async wrapper & class decorator** `catchAsync` for safe handlers and controllers
- **HTTP error factories** for concise, consistent error creation
- **TypeScript first** with ESM + CJS builds and `.d.ts` types

## Install

```bash
npm install @hiprax/errors
```

Requires **Node >= 18.12** and **Express >= 4.x** (peer dependency).

TypeScript projects also need `@types/express` in the same major version as Express, because Express 4 and 5 ship no types of their own and the declarations of this package import them. With Express 5:

```bash
npm install --save-dev @types/express@5
```

With Express 4, install `@types/express@4` instead.

## Quick Start

```ts
import express from "express";
import {
  errorMiddleware,
  catchAsync,
  httpErrors,
} from "@hiprax/errors";

const app = express();

app.get(
  "/users/:id",
  catchAsync(async (req, res) => {
    if (req.params.id === "0") {
      throw httpErrors.notFound("User not found");
    }
    res.json({ id: req.params.id });
  })
);

// Always register last
app.use(errorMiddleware);
```

---

## API

### `ErrorHandler`

```ts
new ErrorHandler(message?: string, statusCode?: number, options?: { cause?: unknown })
```

Custom `Error` subclass with HTTP semantics.

| Parameter    | Default                                        | Description                                                                                                |
|--------------|------------------------------------------------|------------------------------------------------------------------------------------------------------------|
| `message`    | `"Something went wrong! Please try again"`     | Error message                                                                                              |
| `statusCode` | `500`                                          | HTTP status code (unknown codes normalize to 500)                                                          |
| `options`    | `undefined`                                    | ES2022 options bag — pass `{ cause: originalError }` to preserve the underlying error on `this.cause`.     |

The instance exposes `.statusCode` and `.statusText` (resolved from the built-in status code map).

```ts
import { ErrorHandler } from "@hiprax/errors";

throw new ErrorHandler("Not allowed", 403);
// => { message: "Not allowed", statusCode: 403, statusText: "Forbidden" }

// Preserve the underlying error for richer logs / chained debugging
try {
  await db.query("SELECT 1");
} catch (err) {
  throw new ErrorHandler("Lookup failed", 500, { cause: err });
  // => err.cause === the original db error
}
```

---

### `errorMiddleware`

```ts
errorMiddleware(err, req, res, next)
```

Express error middleware. Register it as the **last** middleware in your app.

**Processing pipeline:**

1. Normalizes the error via [`handleCommonErrors`](#handlecommonerrors)
2. Maps well-known `err.code` values:

   | `err.code`             | Status | Message                               |
   |------------------------|--------|---------------------------------------|
   | `"ENOENT"`             | 404    | Resource not found                    |
   | `11000` (Mongo dup key)| 400    | Duplicate entry for field(s): ...     |
   | `"EBADCSRFTOKEN"`      | 403    | Invalid CSRF token                    |
   | `"ECONNREFUSED"` / `"ECONNRESET"` / `"ETIMEDOUT"` | 502 | Upstream network error |

3. Checks `res.headersSent` and, if so, delegates to Express's default error handler (`next(err)`) so the in-flight response is finalized cleanly.
4. Resets what was already set on `res` for another body, by the failed handler or by earlier middleware, so the JSON error is not served as HTML, saved as a file or decoded as gzip:
   - `Content-Type` becomes `application/json; charset=utf-8`. An `application/json` or `application/*+json` type, such as `application/problem+json`, is kept if its parameters, if any, are simple `name=value` pairs. One with a trailing semicolon, a comma, a tab or a backslash in it is replaced.
   - `Transfer-Encoding`, `Trailer`, `Content-Encoding` and `Content-Disposition` are removed. So are `Content-Range`, except on a 416, and `ETag` and `Last-Modified`, except on 409, 412 and 428. Express may then add its own `ETag` for the error body.
   - A custom `res.statusMessage` is cleared, so the reason phrase matches the error status.

   Other headers are kept, including `Cache-Control`, `Content-Language`, cookies, and CORS and security headers.
5. Responds with JSON:

```json
{
  "success": false,
  "message": "...",
  "statusCode": 400,
  "statusText": "Bad Request",
  "stack": "..."
}
```

> `stack` is only included when `NODE_ENV !== "production"`. When present, it is truncated to a bounded length so a pathologically large trace cannot bloat the response.

**Hardening behavior.** The middleware is defensive against hostile or malformed errors:

- [`handleCommonErrors`](#handlecommonerrors) never throws. A value it cannot read (a getter that throws, or a revoked Proxy) counts as missing, and the rest of the error is still used. For example, an error with `statusCode` 404 whose `message` getter throws answers 404 with "Unhandled server error", and one without a numeric `statusCode` whose `status` getter throws answers 500 with its own message. An error object gets the generic 500 "Unexpected error occurred" only when its `name` cannot be read and it is not an `ErrorHandler`, or when the message would be longer than a JavaScript string can be.
- If `err.stack` cannot be read, the `stack` field (outside production) says "Stack trace unavailable".
- If the JSON payload fails to serialize (circular references, `BigInt`, functions, symbols, etc.), the middleware retries with a sanitizing replacer that strips/normalizes the offending values.
- If JSON serialization fails even after sanitization, it falls back to a plain-text response (`text/plain`) using the resolved status text so the client always receives *some* response.
- If reading `err.code` throws (a `code` getter that throws, or a revoked Proxy passed as the error), the error is treated as having no code. If the message for a `11000` error cannot be built from the fields in `err.keyValue` (a throwing `keyValue` getter, a revoked Proxy as `keyValue`, or names too long for the message to fit in a JavaScript string), the field list reads `unknown` and the response is still the 400 duplicate-key error. Either way the client gets the JSON payload instead of Express's HTML error page, and with `res.headersSent` the original error is still passed to `next`.

```ts
app.use(errorMiddleware);
```

#### `createErrorMiddleware(options)`

`errorMiddleware` is the zero-config form of a factory. Call `createErrorMiddleware(options)` to build a middleware with the same pipeline plus opt-in response hardening. `createErrorMiddleware()` with no options is identical to `errorMiddleware`.

| Option               | Default | Description                                                                                                                                                                                                                                                                                                          |
|----------------------|---------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `exposeServerErrors` | `true`  | When `false`, server-error (`statusCode >= 500`) messages are replaced with the generic status text (e.g. `"Internal Server Error"`) **in production only** (`NODE_ENV === "production"`), so internal details are not leaked to clients. Client errors (4xx) and non-production responses are unaffected. The middleware logs nothing, so a redacted message is lost unless you log it yourself; see [Logging errors](#logging-errors). |

```ts
import { createErrorMiddleware } from "@hiprax/errors";

// Redact 5xx messages to the generic status text in production
app.use(createErrorMiddleware({ exposeServerErrors: false }));
```

> Like the `stack` field, this redaction is production-gated: in development/test the real 5xx message is still shown so you can debug, and 4xx messages are never redacted.

> **Redaction follows the resolved status.** Only a response whose final status is 500 or above is redacted, after the status has been resolved from `err.statusCode` / `err.status` (see [`handleCommonErrors`](#handlecommonerrors)) and from the `err.code` mappings. An error that is not mapped by name or as an axios error, and that carries a known 4xx `status` (one in the built-in status table) and no numeric `statusCode`, therefore answers with its 4xx status and its own message, exactly like an error with the same numeric `statusCode`. For HTTP-client SDK errors such as Octokit's `RequestError` (whose `name` is `"HttpError"`), that message can include text from the upstream response body. In 0.7.1 and earlier such an error resolved to 500, so its message was redacted. A 5xx `status` is still redacted.

#### Unmatched routes

A request that no route matches is not an error for Express: it sends its own HTML 404 page, and no error middleware runs. To answer with JSON there too, pass a 404 on from a middleware after all your routes:

```ts
import { errorMiddleware, httpErrors } from "@hiprax/errors";

app.use((_req, _res, next) => next(httpErrors.notFound("Route not found"))); // after all routes
app.use(errorMiddleware); // last
```

- If you [log errors](#logging-errors), register this middleware before the logging one. Otherwise its 404s are not logged.
- It also answers a request for a known path whose method has no route. For routes registered directly on the same app, that includes `OPTIONS`, which Express otherwise answers by itself with the allowed methods. If your clients need that answer, handle `OPTIONS` before this middleware. A mounted `express.Router()` still answers `OPTIONS` for its own paths.

#### Logging errors

`errorMiddleware` logs nothing, and once it answers, Express's own error logging no longer runs either. To keep a record of errors, register a logging middleware after all your routes and directly before `errorMiddleware`:

```ts
import type { ErrorRequestHandler } from "express";
import { createErrorMiddleware } from "@hiprax/errors";

const logErrors: ErrorRequestHandler = (err, req, _res, next) => {
  logger.error({ err, method: req.method, url: req.originalUrl });
  next(err);
};

app.use(logErrors); // after all routes, directly before errorMiddleware: it receives the original error
app.use(createErrorMiddleware({ exposeServerErrors: false })); // last: it answers
```

Here `logger` is your own. It receives every error that reaches `errorMiddleware`, 4xx included, before this package maps it. `err.statusCode` is therefore often not set, or is not the status the client gets. An `ErrorHandler` you threw with a `cause` still carries it, so log the error object, not only `err.stack`. A logger that writes plain JSON needs an error serializer, because `JSON.stringify` drops the message, stack and cause of a standard `Error`.

> **Log entries can hold secrets.** `req.originalUrl` contains the query string, an axios error holds the request with its headers, and the error for a malformed JSON body holds the raw body. Configure your logger to redact them.

---

### `handleCommonErrors`

```ts
handleCommonErrors(err: any): ErrorHandler
```

Maps common library/framework errors to `ErrorHandler` instances by `err.name`. Two kinds of error are recognized first, whatever their name: [your own error classes](#your-own-error-classes) and [errors from axios](#errors-from-axios).

| `err.name`           | Status                  | Behavior                                                                                                           |
|----------------------|-------------------------|--------------------------------------------------------------------------------------------------------------------|
| `CastError`          | 400                     | Includes `err.path` in message (Mongoose), or "unknown" when the path is missing, empty or cannot be read          |
| `ValidationError`    | 400                     | Joins the texts of the failed fields: `err.errors[*].message` (Mongoose), the strings in `err.errors` (Yup) or `err.details[*].message` (Joi). Other errors with this name can answer with their own `err.message`, see [Validation errors](#validation-errors) |
| `JsonWebTokenError`  | 401                     | Fixed JWT invalid/expired message                                                                                  |
| `TokenExpiredError`  | 401                     | Fixed JWT invalid/expired message                                                                                  |
| `NotBeforeError`     | 401                     | JWT used before its `nbf` ("not before") timestamp; same message as the other JWT cases                            |
| `AxiosError`, or any error with `isAxiosError: true` | upstream status, else 502 | When `err.response.status` is a known HTTP error code, that status passes through (e.g. upstream 404 → 404). Otherwise, for example after a network failure or a cancelled request, status 502 with message "Error communicating with an external service". A status you assigned yourself can win, see [Errors from axios](#errors-from-axios) |
| `SyntaxError`        | 400                     | Malformed JSON or invalid syntax                                                                                   |
| `AggregateError`     | 500                     | Joins `err.errors[*].message` with `; `; original `AggregateError` attached as `cause` for full chain traversal     |
| `ZodError`, `$ZodError` | 400                     | Joins `err.issues[*].message` (Zod; Zod Mini and `zod/v4/core` use the second name)                                |
| _(default)_          | `err.statusCode`, else `err.status`, else 500 | Passes through `err.message` if present (otherwise "Unhandled server error"). Only a numeric value counts, and a code outside the known 4xx/5xx table becomes 500 |

> **It never throws**, so it is safe to call on its own. A value it cannot read counts as missing, as described under [`errorMiddleware`](#errormiddleware). A thrown value that is not an object, such as a string or `null`, becomes a 500 "Unexpected error occurred".

> **Status resolution for other errors.** For an error that no named row of the table answers, a numeric `err.statusCode` wins, and `err.status` is then not read at all. Without one, a numeric `err.status` is used, following Express's own convention (the response status comes from `err.status` or `err.statusCode`). The precedence differs from Express's default error handler, which checks `err.status` first; here `statusCode` wins so that every error with a numeric `statusCode` resolves exactly as before. This is what makes express-jwt's `UnauthorizedError` (`status` 401) and passport's `AuthenticationError` (`status`, 401 by default), which set no `statusCode`, answer with that status instead of 500. HTTP-client SDK errors that carry the upstream status as a numeric `status`, such as Octokit's `RequestError` (whose `name` is `"HttpError"`), pass that status through too, just as `AxiosError` upstream statuses do. A non-numeric `status` (for example the string `"401"`), a code outside the table (for example 299), or a `status` getter that throws resolves to 500.

> **Cause chain.** The `ErrorHandler` that `handleCommonErrors` returns keeps the original error on `.cause`, unless the thrown value is not an object. This is for code that calls `handleCommonErrors` itself: it can still reach the library's own error, for example a Mongoose validation error, the `response.data` of an axios error or the `path` of a Zod issue. `errorMiddleware` uses its normalized error only to build the response and passes it to nobody, and the JSON body omits `cause` so that upstream payloads do not leak. To log the errors that reach the middleware, see [Logging errors](#logging-errors).

#### Your own error classes

An instance of `ErrorHandler` or of a subclass keeps its own status and message, whatever its `name`. A class that shares its name with a library error is therefore safe:

```ts
class ValidationError extends ErrorHandler {
  constructor(message: string) {
    super(message, 422);
    this.name = "ValidationError";
  }
}

throw new ValidationError("Email is taken"); // 422 "Email is taken", not a 400
```

This also works when an application loads both the ESM and the CommonJS build of this package. As for every other error, a code outside the known 4xx/5xx table becomes 500, and an `err.code` mapping in [`errorMiddleware`](#errormiddleware) still wins: the error above with `code: "ENOENT"` answers 404.

#### Errors from axios

axios gives an error the name of the failure it wraps: `"Error"` when a host name cannot be resolved, for example, or `"SyntaxError"` when axios is set to reject a response body that is not valid JSON (`responseType: "json"` with `transitional: { silentJSONParsing: false }`). Such an error is therefore recognized by `isAxiosError: true`. Its answer has status 502 and a generic message, which does not name an internal host, unless it carries a `response` with a known 4xx/5xx status. In that case the upstream status and the error's own message are used, followed by the upstream status text, if any. For a `"SyntaxError"`, the parser's text can quote the upstream body, so the generic message takes the place of the error's own, for example "Error communicating with an external service (Not Found)".

- Outside production, the `stack` field still shows the original text, as it does for every error.
- An `err.code` mapping in `errorMiddleware` still wins: a refused connection answers 502 "Upstream network error".
- axios sets `isAxiosError` from version 0.19 on, and on cancelled requests from 0.27 on. Errors without it are handled like any other error.

If you assign a status to an axios error that is not named `"AxiosError"`, it is handled like any other error: with that status and its own message, or by its own row if the table lists its name (a `"SyntaxError"` answers 400). A numeric `statusCode` counts as assigned, and so does a numeric `status` that differs from `err.response.status`, even if axios copied it from the failure it wraps. On an error named `"AxiosError"` an assigned status is not used. To choose the answer for any axios error, throw an `ErrorHandler` with the axios error as its `cause`:

```ts
throw new ErrorHandler("Billing is unavailable", 503, { cause: axiosError });
```

#### Validation errors

The texts of a Mongoose, Zod, Joi or Yup validation error go to the client with status 400, so [`exposeServerErrors: false`](#createerrormiddlewareoptions) never redacts them. They can quote the rejected value: Joi's text for a failed pattern does, for example. If you validate data that did not come from the client, catch the error and throw an `ErrorHandler` with your own message.

An error named `"ValidationError"` that is not an `ErrorHandler` answers with the texts of the first of these that has any, joined with `, `:

1. The entries of `err.errors`: their `message` (Mongoose), and in an array also plain strings (Yup).
2. For a Joi error (`isJoi: true`), the `message` of each entry in `err.details`. Joi's own `err.message` is never used, because `Joi.assert` replaces it with a dump of the whole validated object. A text you pass to `Joi.assert` or `Joi.attempt` is therefore not sent either.
3. For any other error, its own `err.message`, except when `err.errors` is an object other than an array, as in a Mongoose error.
4. "Validation error".

A `ZodError` or `$ZodError` answers with the messages of its issues or, without any, with "Validation error". Its own `message` is a JSON dump of the issues and is never used.

- Outside production, the `stack` field still shows the original text, as it does for every error. After `Joi.assert`, that includes the validated object.
- These rules do not reach a validation error inside another error. An `AggregateError`, or an entry of `err.errors`, sends the inner error's own `message`, even if that is one of the dumps described above.
- An `err.code` mapping in `errorMiddleware` still wins.
- A status you assign to one of these errors is not used. To choose the status, throw an `ErrorHandler` or a [subclass of it](#your-own-error-classes).

---

### `catchAsync`

```ts
// The constraints are deliberately the loosest parameterizations, so any
// `Request<P, ...>` and any interface extending `Request` is accepted.
type ReqLike = Request<any, any, any, any, any>;
type ResLike = Response<any, any>;

// request handler: 0-3 declared parameters in, always 3 out
catchAsync<Req extends ReqLike = Request, Res extends ResLike = Response, R = unknown>(
  fn: (req: Req, res: Res, next: NextFunction) => R
): (req: Req, res: Res, next: NextFunction) => WrappedResult<R>;

// error handler: declare all 4 parameters. Note `Err` comes AFTER `Req`/`Res`,
// so a single explicit type argument binds to `Req` and is rejected cleanly
// rather than silently mistyping the remaining parameters.
catchAsync<Req extends ReqLike = Request, Res extends ResLike = Response, Err = any, R = unknown>(
  fn: (err: Err, req: Req, res: Res, next: NextFunction) => R
): (err: Err, req: Req, res: Res, next: NextFunction) => WrappedResult<R>;

// class decorator, and the manual `catchAsync(MyClass)` call site
catchAsync<T extends new (...args: any[]) => any>(constructor: T): T;
catchAsync<T extends new (...args: any[]) => any>(value: T, context: ClassDecoratorContext): T;
```

Dual-purpose utility:

- **Function wrapper** — wraps a single handler so thrown/rejected errors are forwarded to `next()`. Prevents duplicate `next()` calls. Normalizes function arity to what Express needs and preserves the function's name.
- **Class decorator** — wraps the prototype methods of an Express controller class, inherited ones included. Some functions of a class [are not wrapped](#what-the-class-decorator-does-not-wrap).

The wrapper returns a handler that declares **all three** parameters even when the
handler you pass in declares fewer, because the wrapper reads `next` from its third
argument (the fourth for a handler that declares four or more). `Request` and
`Response` type arguments survive the wrapping, so typed route params keep working:

```ts
import type { Request, Response } from "express";

router.get(
  "/posts/:id",
  catchAsync(async (req: Request<{ id: string }>, res: Response) => {
    const post = await getPost(req.params.id); //         ^? string
    res.json(post);
  })
);
```

```ts
// Function wrapper
router.get(
  "/posts",
  catchAsync(async (req, res) => {
    const posts = await listPosts();
    res.json(posts);
  })
);

// Class decorator (works with both legacy and stage-3 decorators)
@catchAsync
class UserController {
  async getUser(req: Request, res: Response) {
    res.json({ id: req.params.id });
  }
}

// Manual application is also supported and behaves identically
class OrderController {
  async list(req: Request, res: Response) {
    res.json(await loadOrders());
  }
}
const WrappedOrderController = catchAsync(OrderController);
```

#### Decorator setup

`catchAsync` supports **both** decorator implementations and you can pick whichever
your project uses:

- **Stage-3 (TC39) decorators** — TypeScript 5.0+ default. No special flag needed.
  Works out of the box when `experimentalDecorators` is `false` or omitted.
- **Legacy / experimental decorators** — set in `tsconfig.json`:

  ```jsonc
  {
    "compilerOptions": {
      "experimentalDecorators": true,
      "emitDecoratorMetadata": false
    }
  }
  ```

Both forms wrap the same methods: the string-keyed ones on the class prototype, and
inherited ones, which are shadowed on the decorated subclass without mutating parents.

#### What the class decorator does not wrap

- Fields that hold a function, such as `show = async (req, res) => { ... }`. They belong
  to each instance, not to the prototype.
- Static methods.
- Methods whose key is a symbol.
- `#private` methods.
- Getters and setters, and a function that a getter returns.

An error in one of these goes to its caller, not to `next`. Before you register such a
function as a route handler, wrap it with `catchAsync(fn)`, and bind it if it uses `this`.
Express 5 forwards the rejection of an unwrapped async handler by itself, but Express 4
does not: the request gets no answer, and by default the unhandled rejection ends the Node
process.

#### Controllers with helper methods

A wrapped method runs only when it is called with `next`, so a helper that you call
yourself must not be wrapped. Make it `#private`, as here, or move it out of the class.
TypeScript's `private` keyword does not help: it is gone at runtime, and the method is
wrapped.

```ts
import type { Request, Response } from "express";
import { catchAsync, httpErrors } from "@hiprax/errors";

@catchAsync
class UserController {
  async show(req: Request<{ id: string }>, res: Response) {
    res.json(await this.#findUser(req.params.id));
  }

  // The decorator does not wrap a field, so wrap it here
  remove = catchAsync(async (req: Request<{ id: string }>, res: Response) => {
    await users.remove(await this.#findUser(req.params.id));
    res.sendStatus(204);
  });

  // Not wrapped: its error goes to the method that called it
  async #findUser(id: string) {
    const user = await users.find(id);
    if (!user) throw httpErrors.notFound("User not found");
    return user;
  }
}

const controller = new UserController();
router.get("/users/:id", controller.show.bind(controller)); // `this.#findUser` needs the instance
router.delete("/users/:id", controller.remove); // an arrow function keeps `this`
```

Methods inherited from a library class are wrapped too. Do not decorate a class that
extends `EventEmitter`, for example: its `on(name, listener)` would do nothing. Keep the
emitter in a field instead.

#### `router.param` callbacks

`catchAsync` also wraps a callback for `router.param` or `app.param`. As always in
Express, the callback runs only for paths registered on that router or app:

```ts
import { catchAsync, httpErrors } from "@hiprax/errors";

router.param(
  "id",
  catchAsync(async (req, res, next) => {
    const user = await users.find(String(req.params.id));
    if (!user) throw httpErrors.notFound("User not found");
    res.locals.user = user;
    next();
  })
);

router.get("/users/:id", (_req, res) => {
  res.json(res.locals.user);
});
```

Declare at most three parameters, and read the value from `req.params`, because the
wrapper does not pass it on. A callback with four parameters cannot work: the wrapper then
reads `next` from the fourth argument, where Express passes the value. The callback never
runs, and the request gets no answer. TypeScript in strict mode reports such a callback
when you pass it to `catchAsync`, unless its fourth parameter is optional (`id?: string`)
or its parameters are `any`. It does not report a four-parameter method of a decorated
controller. In these cases, and in JavaScript, the only sign is the
`HIPRAX_ERRORS_NO_NEXT` warning described below.

The `String()` is for TypeScript: with current Express 5 types, `req.params.id` is
`string | string[]` in this callback. Do not annotate `req` as `Request<{ id: string }>`
here, because the types of Express 4 and 5 reject such a callback in `router.param`.

#### Caveats

- **Manual call footgun.** You can write `const Wrapped = catchAsync(MyClass)` and
  export `Wrapped` instead of decorating in place. This works and is
  **idempotent** — wrapping an already-wrapped class or function returns the
  same value, so for `const w = catchAsync(fn)`, `catchAsync(w) === w`, and re-applying
  the decorator does not double-wrap methods. Only the value itself counts as
  already wrapped: a subclass of a wrapped class, or a function whose
  `[[Prototype]]` is a wrapped handler, does not, so passing it to `catchAsync`
  wraps it.

- **Manual invocation requires `next`.** The wrapper reads `next` from a fixed
  position, not from the last argument you pass: the third argument, or the fourth
  for a handler that declares four or more parameters (counted as in `fn.length`:
  only those before the first default value or rest parameter). If there is no
  function in that position, the wrapper returns `undefined` and **never calls your
  handler at all**. The first skipped call of each wrapper prints one process
  warning with code `HIPRAX_ERRORS_NO_NEXT`, which names the function; run Node with
  `--trace-warnings` to see where the call was made. Calling a wrapped request
  handler with two arguments is a compile error, so the type system catches this; a
  wrapped *controller method* invoked directly (e.g. `controller.method(req, res)`)
  can still hit it via the prototype, so in unit tests either pass a `jest.fn()` as
  `next` or call the original undecorated function.

  This also applies to helper methods of a decorated controller that you call
  yourself, except those [the decorator does not
  wrap](#what-the-class-decorator-does-not-wrap). For a method that declares up to
  three parameters:

  - `this.save(id, cb)` does nothing. There is no third argument, so neither `save`
    nor `cb` runs.
  - `this.each(list, opts, cb)` runs with `cb` as `next`. Only the first call of
    `cb` goes through. An error from `each` is not thrown to the caller: it goes to
    `cb`, or is lost if `cb` was already called.
  - Any argument after the third is dropped.

- **The class decorator does not fix method arity at the type level.** Decorated
  prototype methods keep the signatures you declared, while at runtime each is
  replaced by a 3- or 4-parameter wrapper that reads `next` from its third
  argument (the fourth for a method that declares four or more parameters). So for
  `async getUser(req, res)`, calling `controller.getUser(req, res, next)` is a
  compile error even though it is the only call that works, and
  `controller.getUser(req, res)` compiles while being a no-op that never runs the
  body (the first such call prints the warning above). This cannot be fixed without
  breaking the decorator itself: a class decorator must return a type assignable to
  the class it decorates under both dialects, and a method type with more parameters
  is not assignable to one with fewer. If you need call-site type safety, wrap the
  handlers individually with `catchAsync(fn)` instead of decorating the class.
  Handing decorated methods straight to Express as middleware or route handlers is
  unaffected, since Express always supplies `next` there.

- **Inheritance is isolated.** Decorating a subclass shadows inherited methods on
  the subclass's own prototype — it does **not** mutate the parent class. Sibling
  subclasses and direct uses of the parent class continue to use the original
  unwrapped methods. Decorating a subclass of a class that is itself decorated
  works the same way: the subclass's own methods are wrapped, and the methods it
  inherits from the decorated parent are copied onto its prototype by reference,
  reusing the parent's wrappers rather than wrapping them twice. As in ordinary
  property lookup, the nearest definition of a name counts: if a nearer parent
  defines it as a getter or setter, or as a property that is not a function, a
  farther parent's method of the same name is not used. A function that a getter
  returns is not wrapped; wrap it with `catchAsync` inside the getter.

- **Any thenable result is adopted into a native `Promise`.** When a handler
  returns a value with a `then` method, the wrapper adopts it with
  `Promise.resolve(...)` and returns a native `Promise` that resolves to the
  handler's value, or to `undefined` when it rejects (the rejection goes to
  `next`, unless `next` was already called). Only `then` is required: a
  `PromiseLike` without `catch` works, a `then` that throws counts as a
  rejection, and a thenable's own `catch` is never called. Express 5's router
  therefore receives a native promise for every thenable result and does not
  log its "handlers that are Promise-like are deprecated" warning.
  An instance of a `Promise` subclass comes back as a plain `Promise`, not as
  the subclass.

- **Non-`Error` throws are wrapped.** A thrown or rejected value that is not an
  error reaches `next` as an `Error` whose message is
  `Non-Error thrown/rejected: <value>` (async rejection) or
  `Non-Error thrown synchronously: <value>` (synchronous throw), where `<value>`
  is `String(value)`. When that conversion itself throws, because `String()`
  fails (a null-prototype object such as `Object.create(null)`, an object whose
  `toString` throws) or the check for an error fails (for example on a revoked
  Proxy), `<value>` is `[unprintable <typeof>]` instead, for example
  `Non-Error thrown/rejected: [unprintable object]`, so the error still reaches
  `next` rather than escaping the wrapper. Errors are forwarded as themselves:
  `Error` instances, and values that `Object.prototype.toString` calls
  `[object Error]` or `[object DOMException]`. That check of the string tag is for
  errors of another realm, for example those that Node itself raises in a Jest
  test, which are not instances of the `Error` your test sees.

- **Express's arity contract.** Express identifies error-handling middleware by
  function arity: `length === 4` means error handler, `length === 3` means
  request handler. `catchAsync` **normalizes** arity rather than preserving it: a
  source declaring 4 or more parameters yields a 4-parameter wrapper, and
  everything else yields a 3-parameter wrapper. So
  `app.use(catchAsync(myErrorHandler))` registers correctly **as long as the
  handler declares all four parameters**. A three-parameter `(err, req, res)`
  handler wraps to arity 3 and Express will route it as a request handler; that is
  equally true without `catchAsync`, so declare all four.

- **Unannotated error handlers need annotations.** `catchAsync((err, req, res, next) => ...)`
  with no parameter types resolves them to implicit `any`, because TypeScript can
  draw a contextual signature from only one overload and that is the
  request-handler form. Express has the same limitation on its own `app.use`.
  Annotate the parameters and it resolves.

---

### `httpErrors`

```ts
import { httpErrors } from "@hiprax/errors";
```

Namespaced factory functions that return `ErrorHandler` instances. Each factory has the signature `(message?: string, options?: { cause?: unknown }) => ErrorHandler`, so you can override the default message and/or attach an underlying `cause`.

| Factory                           | Code | Default Message          |
|-----------------------------------|------|--------------------------|
| `httpErrors.badRequest`           | 400  | Bad request              |
| `httpErrors.unauthorized`         | 401  | Unauthorized             |
| `httpErrors.forbidden`            | 403  | Forbidden                |
| `httpErrors.notFound`             | 404  | Not found                |
| `httpErrors.methodNotAllowed`     | 405  | Method not allowed       |
| `httpErrors.requestTimeout`       | 408  | Request timeout          |
| `httpErrors.conflict`             | 409  | Conflict                 |
| `httpErrors.gone`                 | 410  | Gone                     |
| `httpErrors.payloadTooLarge`      | 413  | Payload too large        |
| `httpErrors.unsupportedMediaType` | 415  | Unsupported media type   |
| `httpErrors.unprocessableEntity`  | 422  | Unprocessable entity     |
| `httpErrors.tooManyRequests`      | 429  | Too many requests        |
| `httpErrors.internalServerError`  | 500  | Internal server error    |
| `httpErrors.notImplemented`       | 501  | Not implemented          |
| `httpErrors.badGateway`           | 502  | Bad gateway              |
| `httpErrors.serviceUnavailable`   | 503  | Service unavailable      |
| `httpErrors.gatewayTimeout`       | 504  | Gateway timeout          |

```ts
throw httpErrors.notFound();                          // "Not found" (404)
throw httpErrors.forbidden("Admins only");            // "Admins only" (403)
throw httpErrors.conflict("Email taken", { cause: dbErr }); // 409, cause preserved
```

---

### `errorCodes`

```ts
import { errorCodes } from "@hiprax/errors";
```

A `ReadonlyMap<number, string>` of all standard HTTP 4xx/5xx status codes and their text descriptions. `.set`, `.delete`, and `.clear` throw `TypeError` — the map is sealed against mutation. Used internally by `ErrorHandler` to validate codes and resolve `statusText`. Exported for advanced use cases (e.g., custom middleware or logging).

```ts
errorCodes.get(404); // "Not Found"
errorCodes.get(418); // "I'm a teapot"
```

---

## Exported types

The package re-exports the following types from its entry point so consumers can statically type wrappers, response parsers, and custom factories without redeclaring them locally:

| Type                  | Source module        | Purpose                                                                                                  |
|-----------------------|----------------------|----------------------------------------------------------------------------------------------------------|
| `ErrorHandler`        | `./ErrorHandler`     | The custom `Error` subclass itself (also usable as a value via `import { ErrorHandler }`).               |
| `ErrorHandlerOptions` | `./ErrorHandler`     | Options bag for the `ErrorHandler` constructor — currently `{ cause?: unknown }`, mirrors ES2022.        |
| `ErrorPayload`        | `./errorMiddleware`  | The JSON shape produced by `errorMiddleware` (`{ success: false, message, statusCode, statusText, stack? }`). |
| `ErrorMiddlewareOptions` | `./errorMiddleware` | Options bag for `createErrorMiddleware` — currently `{ exposeServerErrors?: boolean }`.                  |
| `ErrorFactory`        | `./httpErrors`       | The signature shared by every `httpErrors.*` factory: `(message?, options?) => ErrorHandler`.            |
| `AsyncRequestHandler` | `./catchAsync`       | The request-handler shape `catchAsync` accepts: `(req, res, next) => R`, with `Req`/`Res`/`R` parameterizable. |
| `AsyncErrorRequestHandler` | `./catchAsync`  | The error-handler shape `catchAsync` accepts: `(err, req, res, next) => R`. Type parameters are `<Req, Res, Err, R>`; `Err` is **third**, not first. |
| `WrappedResult`       | `./catchAsync`       | What a wrapped handler returns: `Promise<Awaited<R> \| undefined>` for async handlers, `R \| undefined` otherwise. |

```ts
import {
  ErrorHandler,
  type ErrorHandlerOptions,
  type ErrorPayload,
  type ErrorFactory,
} from "@hiprax/errors";

// Build your own factory with the same signature shape
const teapot: ErrorFactory = (message = "I'm a teapot", options) =>
  new ErrorHandler(message, 418, options);

// Type a fetch wrapper response
async function call<T>(url: string): Promise<T | ErrorPayload> {
  const r = await fetch(url);
  return (await r.json()) as T | ErrorPayload;
}
```

---

## TypeScript & Builds

- ESM (`.mjs`) and CJS (`.js`) builds via an `exports` map
- Full `.d.ts` type declarations
- `sideEffects: false` for optimal tree-shaking

## Testing

```bash
npm test              # Jest suite covering all modules
npm run test:coverage # the same suite with coverage, gated at 100%
npm run test:types    # compile-time assertions over the type signatures in src/
```

`npm test` runs the Jest suite. `npm run test:coverage` runs it with coverage
and fails if statements, branches, functions or lines drop below 100% (the
`coverageThreshold` in `jest.config.js`); CI runs the suite with coverage on
every Node version in its matrix, so the same floor applies there.

The suite includes integration tests that go through a real Express app with
`supertest`; in those tests, Express and the connection are never faked.
`tests/catchAsync.integration.test.ts` runs its behavior cases against both
supported majors, Express 4 (installed as the `express4` development alias) and
Express 5, plus one Express 5-only check that the router receives a native
promise; a harness test checks that the two really are different majors.
`tests/errorMiddleware.integration.test.ts` runs against Express 5.
`tests/errorMiddleware.majors.integration.test.ts` checks on both majors that an
error response does not inherit the headers of the body the handler meant to send,
that an application's own error class keeps its status and message, and that the
logging middleware shown above receives the original error.
`tests/readmeRecipes.integration.test.ts` runs the recipes above for unmatched routes,
controllers with helper methods and `router.param` callbacks on both majors.
`tests/realLibraries.test.ts` maps errors that the real libraries raise; the axios
ones come from calls that never leave the loopback interface.

`npm run test:types` type-checks the whole `tests/`
tree, including `tests/types/*.test-d.ts`, which asserts things no runtime test can
observe: that a wrapped handler reports the arity it actually has, that `Request`
type arguments survive wrapping, and that invalid inputs stay rejected. It is a
separate gate because `tsconfig.json` sets `isolatedModules: true`, which puts
ts-jest into transpile-only mode, so `npm test` reports no type errors.

These assertions run against `src/`. The **emitted** declarations in `dist/` are
covered separately by `npm run check-types-pack` (`attw --pack .`), which verifies
they resolve cleanly in all four module-resolution modes.

## Contributing

Issues and PRs are welcome. Please include tests and keep the API surface small and focused.

## Security

Security vulnerabilities should be reported privately via [GitHub private advisories](https://github.com/Hiprax/errors/security/advisories/new) or by email — see [`SECURITY.md`](./SECURITY.md) for the full policy, supported versions, and response timeline. Please do not open public GitHub issues for security problems.

## License

MIT &copy; Hiprax
