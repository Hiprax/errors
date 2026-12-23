# Changelog

## [Unreleased]

## [0.9.0] - 2026-12-23

### Added

- Node 26 is now part of the CI matrix (`.github/workflows/ci.yml`)
- README guides for unmatched routes, `router.param`, controller helpers and what the class decorator does not wrap, and a note that TypeScript projects need `@types/express` (`README.md`)

### Changed

- **Response change:** an error raised by axios is now recognized by `isAxiosError: true`, not only by the name "AxiosError", because axios gives an error the name of the failure it wraps. Without a known 4xx/5xx upstream status, for example after a network failure, a malformed response or a cancelled request, it answers 502 with a generic message. Before, it usually answered 500 with its own message, which could name an internal host. The `err.code` mappings of `errorMiddleware` still win. An error with a name other than "AxiosError" that has a numeric `statusCode`, or a numeric `status` that differs from the upstream one, answers as before (`src/handleCommonErrors.ts`)
- **Response change:** with axios 0.19 to 0.26, which name an upstream 4xx/5xx error "Error", a known upstream 4xx/5xx status now passes through instead of becoming 500, and the upstream status text is added to the message. An upstream 4xx is therefore no longer redacted by `exposeServerErrors: false`. A cancelled request does not carry `isAxiosError` in these versions and answers as before (`src/handleCommonErrors.ts`)
- **Response change:** the Node `http` adapter of axios 1.16 and later, the default in Node, raises an error named "Error" when the compressed body of an upstream response with a known 4xx/5xx status cannot be read, for example because it is not valid gzip data. `handleCommonErrors` keeps that status, as before, and now adds the upstream status text to the message (`src/handleCommonErrors.ts`)
- **Response change:** when axios is set to reject a response body that is not valid JSON (`responseType: "json"` with `transitional: { silentJSONParsing: false }`), the error no longer answers 400 "Malformed JSON or invalid syntax", which blamed the client. It answers with the upstream status if the error carries a `response` with a known 4xx/5xx status (axios 1.16 and later attach it), otherwise 502. The message is generic, because the parser's own text can quote the body (`src/handleCommonErrors.ts`)
- **Response change:** an `ErrorHandler`, subclass instances included, whose `name` matches a library error, such as `ValidationError`, keeps its own status and message instead of getting the answer for that library, for example 400 (`src/ErrorHandler.ts`, `src/handleCommonErrors.ts`)
- **Response change:** a validation error from Joi or Yup answers 400 with the texts of the failed fields instead of the fixed "Validation error". These texts can quote the rejected value. For Joi they come from `err.details`; its `err.message` is never used as the message, because `Joi.assert` replaces it with a dump of the whole validated object. A Yup error whose texts are all objects without a non-empty string `message`, such as translation keys, answers with its own `message` if that is a non-empty string, for example "2 errors occurred" (`src/handleCommonErrors.ts`)
- **Response change:** any other error named `ValidationError` that is not an `ErrorHandler` now also sends the plain strings in an `errors` array and, if `err.errors` has no usable entry, its own `message` instead of the fixed "Validation error". Its status is 400, so `exposeServerErrors: false` does not redact it. If `errors` is an object other than an array, as in a Mongoose error, the answer is the same as before (`src/handleCommonErrors.ts`)
- A `catchAsync` wrapper called without a `next` function still does nothing, but the first such call of each wrapper now emits a process warning (code `HIPRAX_ERRORS_NO_NEXT`) naming the function. Expect it from code that calls a decorated method without `next`, unit tests included (`src/catchAsync.ts`)

### Fixed

- `handleCommonErrors` no longer throws. **Response change:** an error with a throwing accessor or a revoked Proxy inside it now keeps the status and message that can be read, where `errorMiddleware` usually answered a generic 500. An error whose `name` cannot be read still gets the generic 500, unless it is an `ErrorHandler` (`src/handleCommonErrors.ts`, `src/errorMiddleware.ts`)
- **Response change:** a `CastError` without a usable `path` now says "Invalid unknown" instead of "Invalid undefined", "Invalid null" or "Invalid" with nothing after it (`src/handleCommonErrors.ts`)
- A duplicate-key error (`code: 11000`) whose field list only just fits in a JavaScript string, without room for the rest of the message, no longer makes `errorMiddleware` throw. It answers 400 with the field list `unknown`, and if the headers were already sent, the original error reaches `next` (`src/errorMiddleware.ts`)
- **Response change:** an error from Zod Mini or `zod/v4/core` (named `$ZodError`) answers 400 with the messages of its issues, like a `ZodError`. Before, it answered 500 with a raw JSON dump of the issues, unless `exposeServerErrors: false` redacted it or the application had assigned a status, which is no longer used (`src/handleCommonErrors.ts`)
- `@catchAsync` no longer overrides a getter or setter, or a property that is not a function, of a nearer parent class with a farther parent's method of the same name. If a getter there returns a function, that function now runs instead of the farther method. It is not wrapped, so on Express 4 its rejected promise does not reach `next` (an unhandled rejection); wrap it with `catchAsync` inside the getter (`src/catchAsync.ts`)
- `@catchAsync` no longer wraps `hasOwnProperty`, `toString` and the other methods of `Object.prototype` on a class that comes from another JavaScript realm or extends a base class from one. This happened to a decorated subclass of a Node core class in Jest tests, for example, because Jest runs them in a `vm` context (`src/catchAsync.ts`)
- **Response change:** `catchAsync` now passes an error or `DOMException` from another JavaScript realm to `next` as itself, instead of replacing it with a "Non-Error ..." error that lost its `code` and status. This affects an application that runs in a `vm` context, for example in Jest tests, where the errors that Node itself raises come from another realm: a missing file (`ENOENT`) now answers 404 and a refused connection (`ECONNREFUSED`) 502 there, as in a normal process, instead of 500. In such a test, `next` therefore receives an error for which `instanceof Error` is false. It also affects an application that runs code with `node:vm`: an error from that code now answers with its own mapping, status and message instead of 500 with a "Non-Error ..." message. An error of another realm is still replaced if `Object.prototype.toString` calls it neither "[object Error]" nor "[object DOMException]", for example because its class sets another `Symbol.toStringTag`. In any process, an error whose prototype was removed, and an object whose `Symbol.toStringTag` is "Error" or "DOMException", are now passed on as themselves too, and a value that is not an `Error` instance and whose `Symbol.toStringTag` getter throws is described as unprintable even if `String()` can convert it (`src/catchAsync.ts`)
- The documentation no longer says that `errorMiddleware` passes the original error to loggers; it logs nothing. The README now shows a logging middleware to register after the routes and directly before `errorMiddleware` (`README.md`, `src/errorMiddleware.ts`)

### Security

- Cleared all 30 `npm audit` findings (3 critical, 1 high, 26 moderate), all in the development toolchain. The build output in `dist/` is byte-identical before and after this change (`package.json`, `package-lock.json`)

## [0.8.2] - 2026-12-23

### Fixed

- An error after `res.attachment()` or a preset `Content-Disposition`, `Content-Encoding`, `Content-Range`, `ETag` or `Last-Modified` no longer sends those header values with the JSON error, so it is not saved as a file, decoded as gzip or labelled with the original resource's validators. `Content-Range` stays on a 416, and the validators stay on 409, 412 and 428 (`src/errorMiddleware.ts`)
- A `Trailer` header set before the error no longer hangs the request, and a `Transfer-Encoding` set before it is now removed, so it is no longer sent together with a `Content-Length`, a combination clients can refuse to parse. **Response change:** if a compression middleware then compresses an error for which `Transfer-Encoding` had been set, the response is no longer chunked and ends when the connection closes, which Node 18 does only after its keep-alive timeout, 5 s by default (`src/errorMiddleware.ts`)
- The reason phrase now matches the error status. **Response change:** a custom `res.statusMessage` set before `errorMiddleware` runs is no longer sent (`src/errorMiddleware.ts`)

### Security

- `errorMiddleware` no longer sends its JSON error as HTML when an HTML type was already set, for example by `res.type("html")`, by `res.setHeader()` or by the HTML branch of `res.format()`. The message was not escaped, so user input in it could run as script (reflected XSS, CWE-79). The JSON error is now always sent with a JSON type: a plain `application/json` or `application/*+json` type you set is kept, and any other becomes `application/json; charset=utf-8`. Versions up to 0.8.1 are affected (`src/errorMiddleware.ts`)

## [0.8.1] - 2026-09-27

### Security

- Releases now publish to npm through npm trusted publishing (OIDC) instead of a long-lived `NPM_TOKEN` secret, which has been deleted from the repository. The release workflow exchanges its GitHub Actions identity for a short-lived publish credential, so there is no npm token left to leak, rotate or expire, and every release still carries a provenance attestation. The workflow is split into three jobs, each with only the permissions it needs: `verify` (read-only) installs dependencies, runs every gate, builds `dist/` and records the tarball's integrity hash; `publish`, the only job with `id-token: write`, never installs or runs dependency code: it downloads the verified `dist/`, refuses to publish unless its tarball is byte-for-byte the one `verify` packed, checks that the npm CLI is at least 11.5.1 (the minimum for trusted publishing), and packs and publishes with `--ignore-scripts`, so no lifecycle script can run where a publish credential exists; `release`, the only job with `contents: write`, creates the GitHub Release. All three work on the same commit, resolved once by `verify`. A manually dispatched `tag` is checked out as `refs/tags/<tag>`, so a branch with the same name cannot be released in its place; every release run shares one concurrency group, so a recovery dispatch waits for a running release instead of racing it; each job has a timeout (15, 10 and 5 minutes); and the release notes are passed on with a random delimiter. The release jobs now run on Node 24, whose bundled npm supports trusted publishing (Node 22's npm 10 does not), no longer use a dependency cache, and pass the tag and other workflow values to their shell scripts through environment variables instead of interpolating them into the script. A release tag that is not exactly `vX.Y.Z` (for example `v1.0.0-rc.1`, which the `v*.*.*` trigger also matches and which would otherwise have been published under the `latest` dist-tag) is now rejected before anything is built (`.github/workflows/release.yml`)
- This release carries no runtime or type-declaration change. `dist/` is byte-identical to `0.8.0`, so upgrading is a no-op for consumers; the version exists so the new publishing path ships and is exercised end to end, and it is the first version published through trusted publishing (`package.json`)

## [0.8.0] - 2026-09-27

### Changed

- **Response change:** an error that carries a numeric `status` but no numeric `statusCode`, and whose `name` is not one of the library errors mapped by name, is now answered with that status instead of 500, both by `handleCommonErrors` and by `errorMiddleware`. This affects express-jwt's `UnauthorizedError` (it sets `status` to 401) and passport's `AuthenticationError` (it sets `status`, 401 by default), neither of which sets `statusCode`; both now answer with that status instead of 500. It also affects HTTP-client SDK errors that carry the upstream status as `status`, such as Octokit's `RequestError` (`name` `"HttpError"`), which now pass that status on to your client just as numeric `statusCode` values and `AxiosError` upstream statuses already were. This matches Express's documented convention (the response status comes from `err.status` or `err.statusCode`) and what Express's own default error handler already did for these errors. A numeric `statusCode` still takes precedence, and `status` is not read at all when one is present, so every error with a numeric `statusCode` resolves exactly as before, including `{ statusCode: 200, status: 404 }`, which still answers 500. A `status` that is not a number (for example the string `"401"`), or a number outside the 4xx/5xx table (for example 299 or 700), still answers 500. A `status` getter that throws counts as no status, so such an error still answers 500 with its own message. Errors mapped by `name` (`CastError`, `ValidationError`, the JWT errors, `AxiosError`, `SyntaxError`, `AggregateError`, `ZodError`) and the `err.code` mappings in `errorMiddleware` are unchanged; for example, `code: "EBADCSRFTOKEN"` still answers 403 whatever `status` says. This also affects `createErrorMiddleware({ exposeServerErrors: false })`, which redacts only statuses of 500 and above: in production, such an error with a known 4xx `status` used to resolve to 500 and have its message replaced by "Internal Server Error", and it now answers with its 4xx status and its own message, exactly as an error with the same numeric `statusCode` already did. For Octokit that message can include text from the upstream response body. A 5xx `status` is still redacted. If you relied on these errors answering 500, give them a numeric `statusCode` or map them before `errorMiddleware` (`src/handleCommonErrors.ts`)

### Fixed

- Decorating a subclass of an already-decorated class with `catchAsync` now wraps the subclass's own methods. Before, it was a silent no-op: the idempotence marker was read with an ordinary property lookup, and because a subclass constructor inherits its parent constructor's static properties, `@catchAsync class Users extends Base {}` over a decorated `Base` (or `catchAsync(Kid)` over a class wrapped by a manual `catchAsync(...)` call) looked already wrapped and returned before wrapping anything. The subclass's own async methods then rejected to the caller and never reached `next`, which under Express 4 is an unhandled rejection (by default it ends the process on Node 15 and later) and otherwise a hung request; Express 5's router happened to mask it. The same inherited read also skipped wrapping a plain function whose `[[Prototype]]` had been set to a wrapped handler. The marker is now an own-property check, so only a value carrying its own marker counts as wrapped; every marker the library writes is an own property, so re-applying `catchAsync` to an already-wrapped function or class is still a no-op, and methods inherited from a decorated parent are copied onto the subclass by reference rather than wrapped twice. Every own method of such a subclass is now wrapped, helper methods included, so the "manual invocation requires `next`" caveat applies to them as it does to any decorated class: a direct call such as `this.helper(id)`, whose last argument is not a function, now returns `undefined` without running the method, where before the fix it ran unwrapped (`src/catchAsync.ts`)
- A `catchAsync`-wrapped handler that returns a thenable without a `catch` method no longer reports a spurious `TypeError: result.catch is not a function` to `next`. `PromiseLike` guarantees only `then`, but the wrapper called `.catch` on the result, so for such a thenable the call threw, the thenable's own success or error was lost, the client got a 500, and the wrapper returned `undefined` although its declared type is a `Promise`. The wrapper now adopts every thenable result with `Promise.resolve(...)` and attaches its rejection handler there, so every thenable result comes back as a native `Promise`, and Express 5's router no longer logs "handlers that are Promise-like are deprecated, use a native Promise instead" for a non-native thenable that does have `catch` (that thenable's own `catch` is no longer called). A native promise is returned unchanged by `Promise.resolve`, so ordinary `async` handlers behave exactly as before, while a `Promise` subclass instance now comes back as a native `Promise` rather than as the subclass. The `WrappedResult` type is unchanged; its documentation now describes the adoption (`src/catchAsync.ts`)
- A `catchAsync`-wrapped handler that throws or rejects with a non-`Error` value for which `String()` throws (a null-prototype object such as `Object.create(null)`, an object whose `toString` throws) or `instanceof Error` throws (a Proxy whose `getPrototypeOf` trap throws, or a revoked Proxy) now forwards an `Error` to `next` like any other non-`Error` value. Before, building the `Error` to forward threw inside the wrapper's rejection handler, so the wrapper's promise rejected and `next` was never called, which under Express 4 is an unhandled rejection (by default it ends the process on Node 15 and later) and otherwise a hung request; the synchronous path threw the conversion's own error (a `TypeError` for a null-prototype object or a revoked Proxy) out of the wrapper instead of calling `next`. The conversion is now contained in one internal helper used by both paths: such a value is described by its `typeof` (for example `Non-Error thrown/rejected: [unprintable object]` or `[unprintable function]`), while `Error` instances are still forwarded as themselves and the message for every value that can be converted is unchanged (`src/catchAsync.ts`)
- A throwing `err.code` or `err.keyValue` accessor no longer escapes `errorMiddleware`. The `err.code` read that selects the Node/MongoDB/network mapping, and the duplicate-key (`11000`) field listing built from `err.keyValue`, sat outside every guard, so an error whose `code` getter throws, a revoked Proxy passed as the error, or a `keyValue` getter that throws (or a revoked Proxy as `keyValue`) made the middleware itself throw, and Express's final handler then served an HTML error page instead of the JSON payload. `err.code` is now read exactly once inside a `try`/`catch`, where a throw counts as no code, and the `11000` field listing is contained the same way, where a throw lists the field as `unknown`. Every mapping keeps its status, message and `cause`; a throwing `code` getter on an error with a numeric `statusCode` keeps that status, and with `res.headersSent` the original error is still forwarded to `next` (`src/errorMiddleware.ts`)

### Security

- Cleared all 10 `npm audit` advisories (3 low, 3 moderate, 4 high), every one of them in the development toolchain: `@babel/core`, `baseline-browser-mapping`, `body-parser`, `brace-expansion`, `browserslist`, `esbuild`, `fflate`, `form-data`, `js-yaml` and `qs`. `npm audit fix` (without `--force`) refreshed the lockfile within the existing ranges, and together with the esbuild override below `npm audit` now reports 0. The refreshed `baseline-browser-mapping` also removes the "data in this module is over two months old" warning that coverage runs printed. The published package has no runtime dependencies, and its build output (`dist/index.js`, `dist/index.mjs`, `dist/index.d.ts`, `dist/index.d.mts`) is byte-identical before and after this change (`package-lock.json`)
- Added `"overrides": { "esbuild": "^0.28.2" }`. The remaining advisory, esbuild GHSA-g7r4-m6w7-qqqr (arbitrary file read through the development server on Windows, low), is fixed only from esbuild 0.28.1 onward (0.27.7, the last 0.27 release, is still affected), while `tsup` 8.5.1 still declares `esbuild: ^0.27.0`, so `npm audit fix` cannot reach it. This project never runs the esbuild development server; the override only lifts the build tool onto the patched line, and the build output stays byte-identical. Remove the override once `tsup` accepts esbuild 0.28 on its own (`package.json`, `package-lock.json`)
- Raised `@arethetypeswrong/cli` from `^0.18.2` to `^0.18.5`. The audit fix moves `fflate` to 0.8.3, which breaks `@arethetypeswrong/cli` 0.18.2 (`attw --pack .` fails with `error while checking file: Cannot read properties of undefined (reading 'filename')`); 0.18.5, whose core depends on `fflate ^0.8.3`, works and reports "No problems found" (`package.json`, `package-lock.json`)

### Tests

- Added a real-Express integration suite for `catchAsync` that runs its behavior cases against both supported majors, Express 4 (through the `express4` alias) and Express 5, with nothing faked: real apps, real routing, `supertest` on the wire, and `errorMiddleware` registered last. Express 4 is the major where `catchAsync` matters most, because its router ignores a handler's return value, while Express 5 forwards rejected promises itself; until now nothing in the suite ran on Express 4 and `catchAsync` never ran through a real router. Each major covers an async `ErrorHandler` throw (404), a synchronous `Error` throw (500), a non-`Error` rejection (wrapped as `Non-Error thrown/rejected: ...`), a successful async response that never touches the error pipeline, `next(err)` followed by a throw (only the first error is forwarded), and a decorated controller over an undecorated base class (inherited async, own async, and own sync methods, with the base prototype left unmodified). An observer placed before `errorMiddleware` records every error that reaches it, so each case also asserts how many errors Express saw (none on success, exactly one otherwise) and which one: the thrown instance itself, or, for the non-`Error` rejection, an `Error` carrying the wrapped message. The app is mounted in a host app that records any error falling past `errorMiddleware` toward Express's final handler, and every behavior case asserts that nothing did; this is where a second `next(err)` would land after the route was already answered. A positive control on each major sends an error past `errorMiddleware` through its real `headersSent` delegation and asserts the host records it and that Express's final handler still resets the connection (`ECONNRESET`, not a request timeout), so the detector cannot silently stop observing. Every request has a 2 s timeout, so an error that never reaches `next` fails fast instead of hanging. A harness test reads both installed manifests and checks each table row's factory at runtime (Express 5 removed `app.del()`), so the matrix cannot silently collapse to one major. Removing the async branch's `next` call in `catchAsync` turns every async-rejection case red on both majors, and disabling its duplicate-`next` guard turns the `next(err)`-then-throw case red on both (`tests/catchAsync.integration.test.ts`)
- Added cases for decorating a subclass of a decorated class: the subclass's own async and sync methods forward their errors to `next`; a method inherited from the decorated parent is shadowed onto the subclass by reference, not re-wrapped; the parent prototype is left untouched; the subclass carries its own marker, so decorating it again is a no-op; a subclass of a class wrapped by a manual `catchAsync(...)` call is wrapped by `catchAsync(Kid)`; in a three-level chain (decorated root, undecorated middle class, decorated leaf) the middle class's methods are wrapped onto the leaf while its own prototype keeps the originals; and a plain function whose `[[Prototype]]` is a wrapped handler is wrapped rather than returned unchanged. On both Express majors, a decorated controller over a decorated base answers its own async method's error with the JSON response; on Express 4 this case timed out with an unhandled rejection before the fix. The hostile-`Proxy` test gained a throwing `getOwnPropertyDescriptor` trap, so it still exercises the marker read's `catch` now that the read no longer goes through `get`, and it now also asserts that such a value gets a fresh wrapper rather than being handed back as already wrapped (`tests/catchAsync.test.ts`, `tests/catchAsync.integration.test.ts`)
- Added cases for thenable handler results: a thenable with only `then` that fulfils, rejects with an `Error`, rejects with a string, or throws from `then` itself returns a native `Promise`; the fulfilling one never calls `next`, while each rejecting one reaches `next` exactly once with the original error (the string wrapped as `Non-Error thrown/rejected: ...`), never with a `TypeError`; a non-native thenable that also has `catch` is adopted through `then` and its own `catch` is never called; a 4-parameter error handler returning a rejecting thenable forwards that error; and a `Promise` subclass result comes back as a native `Promise` while its rejection still reaches `next` once. Type-level pins assert that `WrappedResult<PromiseLike<number>>` is `Promise<number | undefined>` and that a handler annotated to return `PromiseLike<string>` is wrapped as returning `Promise<string | undefined>`. On both Express majors, a handler returning a `then`-only thenable that sends the response answers 200 with nothing reaching the error pipeline (it answered 500 before the fix), and on Express 5 a handler returning a non-native thenable around its own response chain is handed to the router as a native promise: the test records the value the router receives and asserts it is a native `Promise`, and a `process.on("deprecation")` listener recorded the router's Promise-like deprecation before the fix and records nothing after it (`tests/catchAsync.test.ts`, `tests/catchAsync.integration.test.ts`, `tests/types/catchAsync.test-d.ts`)
- Added cases for non-`Error` values whose conversion to an `Error` throws: an async rejection with a null-prototype object, a thenable rejection whose `toString` throws, async rejections with a Proxy whose `getPrototypeOf` trap throws and with a revoked Proxy of a function, and a synchronous throw of a null-prototype object each leave the wrapper without a throw or a rejected promise and reach `next` exactly once as an `Error` carrying the `[unprintable <typeof>]` description (`[unprintable object]`, or `[unprintable function]` for the revoked function Proxy), never as the hostile value or the conversion's own error; a companion case pins the exact messages for values that can be converted. On both Express majors a handler rejecting with a null-prototype object answers 500 with the JSON error body and nothing falls past `errorMiddleware`; before the fix the Express 4 case timed out with an unhandled rejection and the Express 5 case answered with `Cannot convert object to primitive value` (`tests/catchAsync.test.ts`, `tests/catchAsync.integration.test.ts`)
- Added cases for resolving the status of errors that are not mapped by `name`: an express-jwt-shaped `UnauthorizedError` and a passport-shaped `AuthenticationError`, built as a function constructor the way passport builds it, resolve to 401 with their message and `cause` preserved; `status`-only errors with 403, 404, 429 and 503 keep that status and its status text; a numeric `statusCode` beats `status` (409 over 400), a non-numeric `statusCode` falls back to a numeric `status`, and a string `status` or a numeric one outside the table (299, 700) answers 500; a `CastError` carrying `status: 404` stays 400; an Octokit-shaped `HttpError` keeps its upstream 401 (the deliberate reach of the change); `{ statusCode: 200, status: 404 }` still answers 500; a throwing `status` getter next to a numeric `statusCode` is never invoked, and on its own it counts as no status (500 with the error's own message, never `Unexpected error occurred`). Through `errorMiddleware`, a `status`-only 401 answers 401, a `code: "EBADCSRFTOKEN"` still wins over `status` (403), a `status`-only 503 is redacted to "Service Unavailable" with `exposeServerErrors: false` in production while a `status`-only 401 keeps its own message there (client errors are never redacted), and the throwing-getter error answers 500 with its own message. On a real Express app, the express-jwt- and passport-shaped errors answer 401 JSON. Before the change every `status`-only case answered 500. Making the fallback always return 500 turns every case that expects a status taken from `status` red; dropping its `try`/`catch` turns both throwing-getter cases red; and reading `status` before checking `statusCode` turns the never-invoked-getter case red (`tests/handleCommonErrors.test.ts`, `tests/errorMiddleware.test.ts`, `tests/errorMiddleware.integration.test.ts`)
- Added cases for hostile `err.code` and `err.keyValue` accessors in `errorMiddleware`: a `code` getter that throws answers 500 JSON with the error's own message (never `Unexpected error occurred`, never the plain-text fallback), and keeps a numeric `statusCode` 404; a duplicate key (`11000`) whose `keyValue` getter throws, or whose `keyValue` is a revoked Proxy, answers 400 `Duplicate entry for field(s): unknown`, and with the throwing getter the original error is still forwarded as `cause`; with `res.headersSent` and a throwing `code` getter the original error is passed to `next` exactly once and nothing is written; a revoked Proxy passed as the error answers 500 `Unexpected error occurred` with `Stack trace unavailable`; and `err.code` is read exactly once. On a real Express app, an error whose `code` getter throws answers 500 with an `application/json` body instead of Express's `text/html` error page, and the getter's message never reaches the client. Before the change every hostile case threw out of the middleware. Removing the `code` guard turns five of the six `code` cases red (the read-once case passes either way, by design), and removing the `keyValue` guard turns the three `keyValue` cases red (`tests/errorMiddleware.test.ts`, `tests/errorMiddleware.integration.test.ts`)

### Docs

- Documented the status resolution order for errors not mapped by `name`: numeric `err.statusCode`, else numeric `err.status`, else 500, so a numeric `statusCode` always wins over `status`. The note names express-jwt's `UnauthorizedError` and passport's `AuthenticationError`, contrasts the precedence with Express's default handler (which checks `err.status` first), and says that HTTP-client SDK errors carrying an upstream numeric `status`, such as Octokit's `RequestError` (`name` `"HttpError"`), now pass that status through like `AxiosError` does. The `exposeServerErrors` section now says that redaction follows the resolved status, so an error with a known 4xx `status` keeps its own message, which for such SDK errors can include upstream response text (`README.md`)
- Added hardening bullets for the contained `err.code`, `err.keyValue` and `err.status` reads, and `catchAsync` caveats for decorating a subclass of a decorated class, for the idempotence marker counting only on the value itself, for thenable results being adopted into a native `Promise` (only `then` is required), and for non-`Error` values, including the `[unprintable <typeof>]` message used when a value cannot be converted (`README.md`)
- Documented `npm run test:coverage` and its 100% floor on all four metrics in the Testing section, and that the `catchAsync` integration suite runs against real Express 4 and Express 5 while the `errorMiddleware` integration suite runs against Express 5 (`README.md`)
- The pull request template's checklist now lists `npm run test:types` and `npm run test:coverage` (with its 100% floor) beside the existing gates (`.github/PULL_REQUEST_TEMPLATE.md`)

### Internal

- Recorded the install-script review for the three toolchain packages whose scripts npm already runs, as `allowScripts` approvals written by `npm approve-scripts`: `esbuild@0.28.2` (`postinstall: node install.js`, which checks for the platform-specific binary, fetches it if the optional platform package is missing, and validates its version), `unrs-resolver@1.12.2` (`postinstall: node postinstall.js`, which uses `napi-postinstall` to verify its native binding and to install it from the registry if the platform package is missing) and `@parcel/watcher@2.6.0` (`install: node scripts/build-from-source.js`, which does nothing unless a build from source is explicitly requested with `npm_config_build_from_source=true`, so the prebuilt platform package stays in use). A fresh `npm ci` no longer prints npm 11's `allow-scripts` warning. The approvals are pinned to the installed versions, so a future bump of any of these packages brings the warning back until it is reviewed again (`package.json`)
- Moved the lockfile to Jest 30.5.2 and `sucrase` 3.35.1 with a targeted `npm update jest sucrase` (the declared `jest` range and `tsup`'s `sucrase` range are unchanged) and added a scoped override, `"overrides": { "test-exclude": { "glob": "^13.0.6" } }`, so a fresh `npm ci` on Node 24 (npm 11) prints no warnings at all. Before, it printed three `npm warn deprecated` lines: `glob@10.5.0` (Jest 30.3's own packages and `sucrase` 3.35.0), and `glob@7.2.3` plus `inflight@1.0.6` (Jest 30.3's `babel-plugin-istanbul` 7 through `test-exclude` 6); no advisory applied and `npm audit` was already 0. Jest 30.5 moves to `glob` 13 and `babel-plugin-istanbul` 8, and `sucrase` 3.35.1 no longer uses `glob`. `babel-plugin-istanbul` 8 still pulls in `test-exclude` 7, which declares `glob` `^10.4.1` but uses it only in its `glob()` / `globSync()` file listing, which `babel-plugin-istanbul` never calls (it calls only `shouldInstrument`); the override moves that one copy onto the `glob` 13 that Jest itself now uses, which exposes the same `glob` / `glob.sync` API and itself declares Node 18 support. Remove the override once `babel-plugin-istanbul` accepts `test-exclude` 8 or later. Jest 30.5's watch mode uses `@parcel/watcher` (approved above). On the Node 18 CI leg, whose install already printed `EBADENGINE` notices (for example for `@arethetypeswrong/cli` 0.18.5, which requires Node 20), `glob` 13's `path-scurry` 2 adds one more, for `lru-cache@11.5.3` (which declares Node `20 || >=22`); the whole suite still passes on Node 18.20.8, and dropping Node 18 is a separate decision. The build output is byte-identical and the coverage totals are unchanged (`package.json`, `package-lock.json`)
- Coverage is now gated at the measured 100% for all four metrics (statements, branches, functions, lines) through a global `coverageThreshold`, so any drop fails the run instead of passing unnoticed. The new `npm run test:coverage` script (`jest --coverage`) runs the gate locally; `npm test` stays plain `jest` and collects no coverage. CI's existing `npm test -- --coverage` step (`.github/workflows/ci.yml`) now enforces the threshold on every Node leg without any workflow edit (`jest.config.js`, `package.json`)
- Installed Express 4 as the `express4` devDependency alias (`npm:express@^4.22.3`, resolving to 4.22.3) beside Express 5, so the test suite can run against both supported majors of the `express >= 4.x` peer range. The alias ships no types of its own, so a small ambient module reuses the Express 5 declarations, whose runtime API is the same for what the tests use. `npm audit` stays at 0 and no new install script needs review (`package.json`, `package-lock.json`, `tests/express4.d.ts`)

## [0.7.1] - 2026-07-27

### Security

- Removed a reflected-XSS sink (CWE-79) from the type-level test fixtures, reported by CodeQL as `js/reflected-xss`. Two handler bodies passed `req.params.id` straight to `res.json(...)`; Express serializes a bare string as the entire response body without escaping `<`, which is the risk its `json escape` setting exists to mitigate, so a user-controlled string reaching that sink is a genuine pattern to avoid. **The published package was never affected**: the flow existed only in `tests/types/catchAsync.test-d.ts`, a file that is never executed, never registered on a server, and never published (`files: ["dist"]`), and `dist/` is byte-identical before and after this change. The object form `res.json({ id: ... })` used elsewhere in the same file is not a sink, because reflected XSS requires a string to reach the response body. The bodies now assert the parameter typing directly rather than echoing the request, which is a stronger test: the new `params`-shape assertions pin the custom `Request<P>` type argument, which `res.json(req.params.id)` never did, since a `ParamsDictionary` index signature also yields a string for `.id` (`tests/types/catchAsync.test-d.ts`)
- This release carries no runtime or type-declaration change. `dist/` is byte-identical to `0.7.0`, so upgrading is a no-op for consumers; the version exists so the remediation above ships as a tagged release rather than sitting unreleased (`package.json`)

## [0.7.0] - 2026-07-27

### Changed

- **Type-only breaking change.** `catchAsync`'s function-wrapper overload no longer echoes the argument's type. It was declared `<Fn extends AnyRequestHandler>(fn: Fn): Fn`, so wrapping a handler that declared fewer than three parameters produced a type with the *input's* arity, while the runtime wrapper is always three parameters (four only when the source declares four or more) and reads `next` from the last positional argument on every branch. Consequences of the old type: handing the wrapper a `next` failed with `TS2554: Expected 2 arguments, but got 3`, and the two-argument call `wrapped(req, res)` compiled while being a guaranteed runtime no-op that never invoked the handler. The single overload is replaced by two purpose-built ones, for request handlers and error handlers, whose declared return type is the full-arity handler signature. Runtime behavior is unchanged. Released as a minor rather than a patch so existing `^0.6.0` dependents are not upgraded into a compile error without opting in (`src/catchAsync.ts`)
- `catchAsync`'s overload order changed: the two handler overloads now precede the two class-decorator overloads. TypeScript draws an unannotated arrow's contextual signature from the first overload only, so with the class overloads leading, `catchAsync(async (req, res) => { ... })` resolved `req` and `res` to implicit `any` and failed under `noImplicitAny`. A class constructor has no call signature and therefore cannot match the handler overloads, so both decorator dialects and the manual `catchAsync(MyClass)` call site are unaffected (`src/catchAsync.ts`)
- **Also breaking at the type level, for the same reason.** Because the wrapper's return type is no longer the argument's type: (a) custom properties are erased from the type, so `catchAsync(Object.assign(fn, { meta })).meta` is now `TS2339` even though the runtime still copies the property onto the wrapper; (b) an explicit type argument such as `catchAsync<RequestHandler>(fn)`, a plausible workaround for the implicit-`any` bug being fixed here, now binds to `Req` and is rejected; and (c) a value typed as the union `RequestHandler | ErrorRequestHandler` no longer matches either handler overload. All three are compile-time only. For (a), read the property off the original function; for (b), drop the type argument, which is no longer needed; for (c), narrow before wrapping (`src/catchAsync.ts`)
- The class decorator is **unchanged and still echoes the class type**, which remains correct for the constructor. It does not fix method-level arity, and that limitation is now documented and pinned rather than implied (`src/catchAsync.ts`, `README.md`)
- A wrapped handler's return type is now derived from the handler's own return type via the new `WrappedResult<R>` helper instead of being echoed. For an async handler this is `Promise<Awaited<R> | undefined>`, matching the wrapper's `.catch()` which resolves to the handler's value or `undefined`; for a sync handler it is `R | undefined` (`src/catchAsync.ts`)

### Added

- `AsyncRequestHandler<Req, Res, R>`, `AsyncErrorRequestHandler<Req, Res, Err, R>`, and `WrappedResult<R>` are exported from the package entry, so consumers can name the shapes `catchAsync` accepts and returns. The internal `AnyRequestHandler` union is removed; it was never exported but did leak into the published `.d.ts` (`src/catchAsync.ts`, `src/index.ts`)
- `catchAsync` now accepts annotated `Request` type arguments and preserves them through the wrapping. `Request<{ id: string }>`, `Request<SomeInterface>`, and a custom `interface AuthedRequest extends Request` were all hard `TS2769` errors before, because the old union constraint forced a contravariant comparison against `Request<ParamsDictionary, ...>`. Typed route params now survive, so `catchAsync(async (req: Request<{ id: string }>, res) => ...)` keeps `req.params.id` typed and is assignable to `RequestHandler<{ id: string }>` (`src/catchAsync.ts`)
- `npm run test:types` script and `tsconfig.typetests.json`, which type-check the `tests/` tree. This is the only type gate for test files: `tsconfig.json` has `include: ["src"]` so `type-check` never saw them, and its `isolatedModules: true` puts ts-jest into `transpileModule` mode, so `npm test` reports no semantic diagnostics. Both workflows now run the new script alongside `type-check` (`package.json`, `tsconfig.typetests.json`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`)

### Fixed

- The Quick Start example in `README.md` did not compile in a strict consumer project. `catchAsync(async (req, res) => { ... })` with unannotated parameters produced two `TS7006` implicit-`any` errors, for the reason described in the overload-order entry above. The example itself was already correct and is unchanged; only the declaration it compiles against changed (`src/catchAsync.ts`)
- `tests/errorMiddleware.test.ts` had a latent type error masked by ts-jest's transpile-only mode: the `createRes()` mock declared a local `contentType?: string`, which collides with Express's real `Response.contentType(type: string)` method inside `Partial<Response>` and intersects to `((type: string) => Response) & string`, a type no value can satisfy. Renamed to `sentContentType` (`tests/errorMiddleware.test.ts`)

### Tests

- Added `tests/types/catchAsync.test-d.ts`, a compile-time suite covering what runtime tests cannot observe: declared arity for 0-, 1-, 2-, and 3-parameter inputs; contextual typing of unannotated handlers, both standalone and nested inside a route registration; return-type preservation including the `WrappedResult` widening; `Request` type-argument and custom-subtype survival; assignability into `RequestHandler`, `ErrorRequestHandler`, handler arrays, and `Router` chains; the error-handler overload staying distinguishable; class-decorator return types under both decorator dialects; idempotence; explicit type arguments failing cleanly; and every invalid input still being rejected. Ends with a harness self-test of three deliberately wrong assertions behind `@ts-expect-error`, so the suite fails with TS2578 rather than silently asserting nothing if the mechanism breaks (`tests/types/catchAsync.test-d.ts`)
- Pinned two known limitations so they stay decisions rather than surprises: a three-parameter `(err, req, res)` handler is typed as a four-parameter error handler but wraps to arity 3, which Express routes as a request handler (unfixable in the type system, and equally broken with plain Express); and a handler annotated with a custom `Request` subtype is not assignable to a bare `RequestHandler`, exactly as an unwrapped handler with the same annotation is not (`tests/types/catchAsync.test-d.ts`)
- Added the runtime counterpart of the three-parameter error-handler pin: a `(err, req, res)` handler wraps to arity 3, and invoking the wrapper the way Express calls a length-4 error handler drops the fourth argument, so the last argument the wrapper sees is `res`, the handler is never called, and `next` is never invoked (`tests/catchAsync.test.ts`)
- Pinned the class-decorator limitation: decorated prototype methods keep their declared signatures while the runtime replaces each with a 3- or 4-parameter wrapper, so a method declaring `(req, res)` rejects the only call that works and accepts one that is a no-op. Not fixable without breaking the decorator contract, since a class decorator must return a type assignable to the decorated class and a method type with more parameters is not assignable to one with fewer. The test also pins the mitigation, wrapping handlers individually (`tests/types/catchAsync.test-d.ts`)
- Pinned `WrappedResult<never>`: a non-async handler whose body only throws infers `R = never`, and `[never] extends [PromiseLike<any>]` is true, so without an explicit guard it would be typed `Promise<undefined>` while the synchronous throw path returns a plain `undefined`. An `async` throw-only handler returns `Promise<never>` and correctly stays on the promise branch (`tests/types/catchAsync.test-d.ts`)
- Removed the now-unnecessary `as any` from the two-parameter arity test, since the declared type and the runtime `.length` assertion finally agree (`tests/catchAsync.test.ts`)

### Docs

- Replaced the informal `catchAsync(fn): wrappedFn` pseudo-signature in `README.md` with the four real overloads, and added a typed-route-params example (`README.md`)
- Corrected the "Express's arity contract" caveat, which claimed `catchAsync` "preserves the original arity (3 vs 4)". It normalizes: four or more declared parameters yield a four-parameter wrapper, everything else yields three. Documented that error handlers must declare all four parameters, and that an unannotated four-parameter error handler gets implicit `any` at parity with Express's own `app.use` (`README.md`)
- Corrected the "Manual invocation outside Express" caveat, which said thrown errors are "forwarded to a no-op and silently swallowed". The handler is never called at all when `next` is missing, so nothing is thrown; and the two-argument call is now a compile error (`README.md`)
- Added `AsyncRequestHandler`, `AsyncErrorRequestHandler`, and `WrappedResult` to the exported-types table, and documented `npm run test:types` in the Testing section (`README.md`)

### Internal

- `.npmignore` now excludes `tsconfig*.json` rather than the literal `tsconfig.json`, so the new type-tests config is not a candidate for the published tarball (`.npmignore`)
- Recorded a packaging trap found while verifying the tarball: npm's forced-include rules override both the `files` field and `.npmignore`, and the readme/license patterns accept any trailing extension, so a stray `README.md.bak` would be published despite `*.bak` being listed in `.npmignore`. `package.json` is matched exactly and `CHANGELOG*` is not forced in, so only readme/license variants are affected. `npm pack --dry-run` is the only reliable pre-release check (`.npmignore`)

## [0.6.0] - 2026-06-30

### Added

- `createErrorMiddleware(options)` factory and the `ErrorMiddlewareOptions` type. The opt-in `exposeServerErrors` flag (default `true`) redacts server-error (`statusCode >= 500`) messages to the generic status text **in production only** when set to `false`, so internal details are not leaked to clients (CWE-209). The default preserves the historical, zero-config `errorMiddleware` behavior byte-for-byte; client errors (4xx) and non-production responses are never redacted, and the original error stays reachable via `err.cause` (`src/errorMiddleware.ts`, `src/index.ts`)
- `"./package.json"` subpath is now resolvable via the `exports` map, so `require.resolve("@hiprax/errors/package.json")` (and the ESM equivalent) no longer throw `ERR_PACKAGE_PATH_NOT_EXPORTED` under strict exports encapsulation. Purely additive — the `"."` main-entry type resolution is unchanged (`package.json`)

### Fixed

- `handleCommonErrors` `ValidationError` and `ZodError` branches no longer throw a `TypeError` on a null/non-object sub-entry (which `errorMiddleware` previously caught and downgraded from 400 to 500). Each element is now guarded like the `AggregateError` branch, and `ZodError` gained an `Array.isArray` container guard so a non-array `issues` value can no longer throw (`src/handleCommonErrors.ts`)
- `catchAsync` now detects name-stripped / whitespace-free anonymous class expressions (e.g. the form a minifier emits, `class{...}`), so wrapping such a controller class via `catchAsync(Class)` correctly wraps its prototype methods instead of mis-routing the constructor through the function wrapper; the class-constructor detection regex was broadened from `/^class\s/` to `/^class[\s{]/` (`src/catchAsync.ts`)
- `catchAsync` async `.catch()` callback now wraps the `wrappedNext(errorToPass)` call in a `try/catch`, preventing an unhandled promise rejection under Express 4 if the supplied `next` throws synchronously. The sync error path already had an equivalent outer guard; this closes the asymmetry on the async path (`src/catchAsync.ts`)
- `errorCodes` map is now frozen via `Object.freeze(internalErrorCodes)`, applied after the `set`/`delete`/`clear` mutation-rejecting overrides. `Object.isFrozen(errorCodes)` now returns `true`; reads, iteration, and the throwing mutation methods are unaffected (`src/errorCodes.ts`)
- `handleCommonErrors` `CastError` branch now guards the `err.path` string coercion in a `try/catch`; a hostile `toString()` or `[Symbol.toPrimitive]` can no longer escape into `errorMiddleware`'s outer catch and downgrade the intended 400 response to a generic 500 (`src/handleCommonErrors.ts`)

### Tests

- Precedence tests pinning that the `errorMiddleware` `err.code` switch wins over `handleCommonErrors` when an error matches both stages — `AxiosError` + `ECONNREFUSED` → 502 "Upstream network error" (message level) and `CastError` + `ENOENT` → 404 "Resource not found" (status level); `createErrorMiddleware` redaction unit + integration tests; null/non-object/non-array sub-entry validation tests; and a package-exports test reading `package.json` from disk (`tests/errorMiddleware.test.ts`, `tests/errorMiddleware.integration.test.ts`, `tests/handleCommonErrors.test.ts`, `tests/packageExports.test.ts`)
- Pinned that a no-space anonymous class routes to the class wrapper (`tests/catchAsync.test.ts`), and that the `exposeServerErrors: false` 5xx redaction reads the **switch-final** status by redacting a switch-derived `ECONNREFUSED → 502` to `"Bad Gateway"` in production (`tests/errorMiddleware.test.ts`)
- Added async-`next`-throws test: an async handler that rejects while the supplied `next` throws synchronously resolves to `undefined` (no unhandled rejection) and calls `next` exactly once, verifying the async `.catch()` guard (`tests/catchAsync.test.ts`)
- Added `Object.isFrozen`, intact-read, and arbitrary-own-property assertions for the `errorCodes` export (`tests/errorCodes.test.ts`)
- Added `CastError` hostile-`path` tests: a `CastError` whose `path.toString()` throws returns `statusCode === 400` (not 500) with a stable message; a cross-file assertion confirms the same hostile input through `errorMiddleware` yields 400, not a downgraded 500 (`tests/handleCommonErrors.test.ts`)
- Renamed misleading test title at `tests/catchAsync.test.ts:964`: now accurately describes the arity-3 behavior for an `(err, ...rest)` handler whose declared length is 1, replacing the previous title that incorrectly said "arity 4" (`tests/catchAsync.test.ts`)
- Extended `packageExports.test.ts` to assert `exports["."].default`, `main`, `module`, and `types` alongside the existing `import`/`require` condition assertions, so a silent change to any of these fields cannot pass all tests undetected (`tests/packageExports.test.ts`)

### Docs

- Corrected the `handleCommonErrors` AxiosError bullet in the project's reference documentation (message source is `err.message` + `err.response.statusText`; `err.response.data` is deliberately not read) and the AggregateError separator (`; `, not `, `) to match the implementation; documented the `createErrorMiddleware` factory, the `exposeServerErrors` option, and the `"./package.json"` export across `README.md` and the reference documentation (`README.md`)
- Corrected `handleCommonErrors` AxiosError fallback row in `README.md`: previously implied the message was `"Bad gateway"`; the fallback is status 502 with message `"Error communicating with an external service"` (`README.md`)
- Corrected `errorCodes` type description in `README.md` from `` `Map<number, string>` `` to `` `ReadonlyMap<number, string>` `` (`README.md`)
- Corrected reference documentation inaccuracies in the `errorMiddleware` pipeline description and Implementation Details: `statusText` and `stack` are not read through `safeReadString` (only `message` is); each uses its own inline `try/catch` guard. The `CastError` `err.path` description now reflects the guarded coercion
- Restored the missing `## [0.5.3] - 2026-05-05` heading in `CHANGELOG.md`; its entries had been orphaned under `[0.5.4]` (`CHANGELOG.md`)

### Internal

- Added `*.tmp` to `.gitignore` (under `# Temporary files`) and removed a stray editor backup file that had been accidentally committed (`.gitignore`)

## [0.5.6] - 2026-05-12

### Removed

- Libraries.io dependency-status badge removed from the README. The package has zero runtime dependencies, so the badge surfaced devDependency churn that wasn't relevant to consumers (`README.md`)

## [0.5.5] - 2026-05-12

### Added

- Tag protection ruleset (`release-tags`) on the repository. Any tag matching `refs/tags/v*.*.*` now blocks deletion, force-push (`non_fast_forward`), and tag-update operations, so a published release tag cannot be silently rewritten to point at a different commit. Configured via the GitHub API; the canonical definition lives at `.github/rulesets/tags.json` for review and re-apply (`.github/rulesets/tags.json`)
- README now displays two additional badges alongside the existing CI / Codecov / CodeQL set: a Libraries.io dependency status badge for `@hiprax/errors` and an npm-provenance badge linking to npm's provenance docs (the release workflow already publishes with `--provenance`) (`README.md`)

### Changed

- Repository settings: `delete_branch_on_merge` and `allow_update_branch` are now enabled at the repo level. Merged PR branches are auto-deleted from the remote, and contributors can update a PR branch from the GitHub UI without dropping to the CLI when `main` has moved ahead

### Docs

- The "CI / Workflow Conventions" section of the project's reference documentation now describes the tag-protection ruleset alongside the existing branch-protection guidance, so a future contributor can re-create the ruleset from the checked-in `.github/rulesets/tags.json` without reverse-engineering the GitHub UI

## [0.5.4] - 2026-05-12

### Removed

- Dependabot is fully removed from the repository. The `.github/dependabot.yml` configuration is deleted, all open Dependabot PRs are closed, and Dependabot vulnerability alerts / automated security updates are disabled at the repo level. Action and dependency bumps will be done manually going forward (`.github/dependabot.yml`)
- OpenSSF Scorecard supply-chain analysis workflow removed (`.github/workflows/scorecard.yml`)
- OpenSSF Scorecard and OpenSSF Best Practices badges removed from the README (`README.md`)

### Docs

- The project's reference documentation was rewritten to drop OpenSSF Scorecard references in the CI conventions, security reporting, and branch protection sections. Manual SHA-pin and least-privilege workflow practices remain as they're still sound supply-chain hygiene independent of the OpenSSF program

## [0.5.3] - 2026-05-05

### Docs

- README now displays the OpenSSF Best Practices badge for project 12757 alongside the existing Scorecard badge. Earning the badge satisfies the Scorecard `CII-Best-Practices` check (`README.md`)

### Internal

- Test coverage hits **100% / 100% / 100% / 100%** (statements / branches / functions / lines) across all source files; new test count is 198 (up from 188). Codecov should now report 100% line coverage where it previously sat at ~89%.
- New tests cover: `catchAsync` ignoring a duplicate `next()` call from a buggy handler, decorating a class whose method was pre-wrapped (idempotence on individual methods), parent-walk shadow skip when the child overrides a parent method with the same name, parent-walk shadow reusing a pre-wrapped parent method by reference, parent-walk skip for non-function data properties on the parent prototype, and a Proxy whose WRAPPED-symbol read throws (graceful fallback to "not yet wrapped"). New `handleCommonErrors` tests cover Axios responses with missing / empty-string / non-string `statusText`, plus an `AggregateError` whose sub-error throws on every primitive coercion (`String()` failure → empty token filtered out) (`tests/catchAsync.test.ts`, `tests/handleCommonErrors.test.ts`)
- `httpErrors.createErrorFactory` no longer carries a `?? "Error"` dead-fallback branch — the internal `defaultMessage` parameter is now required, eliminating the unreachable string literal. Public `httpErrors.*` factory shapes and behavior are unchanged (`src/httpErrors.ts`)
- `errorMiddleware`'s plain-text fallback path now stages the resolved status text in a single `const fallbackText = safeStatusText || "Internal Server Error"` so the istanbul-ignore comment can target the unreachable empty-statusText branch cleanly. No behavior change (`src/errorMiddleware.ts`)
- Defensive guards that are unreachable through the public API now carry explicit `/* istanbul ignore next|if */` annotations with rationale: `catchAsync` private helpers (`isAlreadyWrapped` null/primitive guards, `isClassConstructor` toString catch, `wrapHandler` non-function input, `wrapControllerClass` non-function and missing-prototype guards, descriptor-existence check after `getOwnPropertyNames`) and `errorMiddleware` (`safeReadString` null-value branch, `createSafeReplacer` exotic-value branches) (`src/catchAsync.ts`, `src/errorMiddleware.ts`)

## [0.5.2] - 2026-05-05

### Security

- All GitHub Actions in every workflow are now pinned to immutable commit SHAs with a trailing `# vX.Y.Z` comment (`actions/checkout`, `actions/setup-node`, `actions/upload-artifact`, `codecov/codecov-action`, `github/codeql-action/*`, `ossf/scorecard-action`, `softprops/action-gh-release`). Addresses the Scorecard `Pinned-Dependencies` check and prevents tag-retag supply-chain attacks (`.github/workflows/ci.yml`, `.github/workflows/codeql.yml`, `.github/workflows/release.yml`, `.github/workflows/scorecard.yml`)
- `release.yml` no longer grants `contents: write` and `id-token: write` at the workflow level; both are scoped to the `publish` job only. Top-level token now defaults to `contents: read`. Addresses Scorecard `Token-Permissions` (`.github/workflows/release.yml`)
- Every `actions/checkout` step now passes `persist-credentials: false`, so the auth token is dropped from `.git/config` after checkout completes (`.github/workflows/ci.yml`, `.github/workflows/codeql.yml`, `.github/workflows/release.yml`, `.github/workflows/scorecard.yml`)
- `SECURITY.md` added at repo root with private vulnerability reporting instructions (GitHub private advisory + email), supported-versions matrix, response SLA, and out-of-scope notes. Addresses Scorecard `Security-Policy` (`SECURITY.md`)
- Added explicit job-level `permissions: contents: read` to the CI test job for least-privilege defense in depth (`.github/workflows/ci.yml`)
- Scorecard workflow now also runs on `pull_request` so it can be a required status check on protected branches. PR runs skip `publish_results` and the SARIF code-scanning upload — those remain `push` / `schedule` / `branch_protection_rule` only — so the public OpenSSF database and the security tab still reflect main-branch state (`.github/workflows/scorecard.yml`)

### Internal

- Dependabot configured for npm and `github-actions` ecosystems with weekly schedule and grouped updates so dev-only patch/minor bumps land as a single PR (`.github/dependabot.yml`)
- CodeQL static analysis workflow (JavaScript/TypeScript, `security-and-quality` query suite) on push to main, on pull requests, and on a weekly schedule (`.github/workflows/codeql.yml`)
- OpenSSF Scorecard supply-chain analysis with SARIF upload to GitHub code scanning and public results publication, runs on push and weekly (`.github/workflows/scorecard.yml`)
- Release workflow now creates a GitHub Release after a successful npm publish, with the body extracted from the matching CHANGELOG section (`.github/workflows/release.yml`)
- CI now collects test coverage on every Node matrix entry and uploads `lcov.info` to Codecov from the Node 22.x leg (`jest.config.js`, `.github/workflows/ci.yml`)
- Issue and pull request templates added: bug report and feature request as YAML forms, blank issues disabled, PR checklist matching the project's pre-completion gates (`.github/ISSUE_TEMPLATE/`, `.github/PULL_REQUEST_TEMPLATE.md`)
- Added Codecov, CodeQL, and OpenSSF Scorecard badges to the README (`README.md`)

## [0.5.1] - 2026-05-04

### Internal

- Devtooling refresh. TypeScript `5.9.2` → `6.0.3`, Jest `30.2.0` → `30.3.0`, `@types/express` `5.0.3` → `5.0.6`, `ts-jest` `29.4.4` → `29.4.9`, `tsup` `8.5.0` → `8.5.1`, `eslint-config-prettier` `9.1.2` → `10.1.8`. Public API unchanged; bundle output unchanged (ESM 16.04 KB, CJS 17.18 KB, `.d.ts` 7.99 KB) (`package.json`)
- TypeScript 6 migration. Added `rootDir: "./src"` (TS6 no longer infers a common source directory when `include` is `["src"]` and ts-jest then loads `tests/`) and `ignoreDeprecations: "6.0"` (silences a TS5101 raised by tsup's DTS pass for the deprecated `baseUrl` option, the documented TS6→TS7 migration path) (`tsconfig.json`)
- `eslint-config-prettier` v10 migration. Switched the import from `"eslint-config-prettier"` to `"eslint-config-prettier/flat"`, the new flat-config entry that adds a `name` property for config-inspector. Functionally equivalent to the previous import (`eslint.config.mjs`)
- ESLint held at v9 (latest is v10). v10 requires Node `^20.19.0 || ^22.13.0 || >=24` and would drop the Node 18.x leg of the CI matrix and conflict with the package's `engines.node: ">=18.12"`. Hold reviewed when Node 18 support is intentionally dropped
- All transitive dev-only audit findings resolved via `npm audit fix` (minimatch, path-to-regexp, picomatch, rollup); production dependency tree continues to report 0 vulnerabilities
- All five checks green: `npm run build`, `npm run check-types-pack` (4/4 quadrants 🟢), `npm run type-check`, `npm run lint`, `npm test` (188/188 passing)

## [0.5.0] - 2026-05-04

### Added

- Every `handleCommonErrors` mapper branch now forwards the original error as `cause` on the returned `ErrorHandler`. Previously only the `AggregateError` branch did this. Structured loggers (Pino's `err` serializer, Sentry, Node 22+ `console.error`, OpenTelemetry exception attributes) can now walk `err.cause` from a normalized `ErrorHandler` back to the raw upstream error to inspect per-library detail (Mongoose `errors[*].value`, Axios `response.data`, Zod `issues[*].path`, JWT subclass, etc.) (`src/handleCommonErrors.ts`)
- Every `errorMiddleware` `err.code` branch (`ENOENT`, MongoDB `11000`, `EBADCSRFTOKEN`, `ECONNREFUSED` / `ECONNRESET` / `ETIMEDOUT`) now forwards the original error as `cause` on the constructed `ErrorHandler`, matching the mapper's behavior. The middleware's JSON response body intentionally still omits `cause` to avoid leaking upstream payloads (`src/errorMiddleware.ts`)
- `check-types-pack` npm script (`attw --pack .`) and a CI step that fails the build on any non-clean row, locking the dual-package types contract against future regressions (`package.json`, `.github/workflows/ci.yml`)
- `@arethetypeswrong/cli` added as a devDependency (`package.json`)

### Changed

- `package.json` `exports` map restructured so each `import` / `require` condition has a nested `types` first (`.d.mts` for ESM, `.d.ts` for CJS). Resolves the "Masquerading as CJS" warning under TypeScript `moduleResolution: NodeNext`, so strict ESM consumers get correctly-shaped types from `./dist/index.d.mts` while CJS consumers continue to resolve `./dist/index.d.ts`. Top-level `main` / `module` / `types` fields preserved for legacy resolvers — fully backward compatible (`package.json`)
- README documents the cause chain across `handleCommonErrors` and the `errorMiddleware` `err.code` mappings (`README.md`)

### Internal

- Total test count grew from 172 to 188 (+16) covering `cause` propagation across every `handleCommonErrors` branch (CastError, ValidationError, all three JWT subclasses, AxiosError on both upstream-status and 502-fallback paths, SyntaxError, ZodError, default fallback) and every `errorMiddleware` `err.code` branch, plus an end-to-end integration assertion that `cause` survives through Express to the headers-sent delegation path

## [0.4.0] - 2026-05-04

### Added

- `httpErrors.notImplemented()` factory (501 "Not implemented") closes the gap next to `internalServerError`/`badGateway` for stub endpoints and unimplemented routes (`src/httpErrors.ts`)
- `ErrorHandlerOptions` type is now re-exported from the package entry point — `import type { ErrorHandlerOptions } from "@hiprax/errors"` — so consumers wrapping `new ErrorHandler(...)` or building factories no longer need to redeclare the interface (`src/index.ts`)
- `handleCommonErrors` now maps the third `jsonwebtoken` subclass, `NotBeforeError` (token consumed before its `nbf` "not before" timestamp), to 401. Previously it fell through to the default case and surfaced as 500 (`src/handleCommonErrors.ts`)

### Changed

- Published bundle is no longer minified (`tsup.config.ts`). Variable names and line breaks are preserved to keep step-into debugging usable for consumers normalizing errors through this library. New sizes: ESM 15.73 KB, CJS 16.87 KB, `.d.ts` 7.99 KB. Source maps still ship.
- `package.json` `keywords` expanded from 4 generic tags to 16 specific ones (`error-handling`, `http-errors`, `mongoose`, `zod`, `jwt`, `axios`, `aggregate-error`, etc.) so the package surfaces for the searches that actually match its features
- README documents the third `options` parameter on `ErrorHandler` and every `httpErrors.*` factory (preserving the underlying error via `cause`), the new `notImplemented` factory row, the `NotBeforeError` JWT row, and the `AggregateError` mapper row (`README.md`)

### Fixed

- `.npmignore` reference updated from the never-existing `eslint.config.ts` to the glob `eslint.config.*`, matching the actual `eslint.config.mjs` file. Cosmetic — the positive `files: ["dist"]` allowlist already controlled packaging — but removes drift that would mislead future maintainers (`.npmignore`)

### Internal

- Total test count grew from 168 to 172 (+4) covering the new `notImplemented` factory (default + custom message + cause forwarding) and the `NotBeforeError` JWT mapping

## [0.3.0] - 2026-05-04

### Added

- `ErrorHandler` constructor now accepts an `options` bag with `cause` to carry an underlying error per the ES2022 `Error` cause spec: `new ErrorHandler(message, statusCode, { cause: originalErr })` (`src/ErrorHandler.ts`)
- All `httpErrors` factories now accept `(message?, options?)` and forward `cause` to the produced `ErrorHandler`; the `ErrorFactory` type was widened to match (`src/httpErrors.ts`)
- `ErrorPayload` interface describing the JSON body shape returned by `errorMiddleware`, exported from the package entry for consumers that type their fetch wrappers and error parsers (`src/errorMiddleware.ts`, `src/index.ts`)
- `ErrorFactory` type is now re-exported from the package entry — `import type { ErrorFactory } from "@hiprax/errors"` (`src/index.ts`)
- `handleCommonErrors` now maps `AggregateError`: joins sub-error messages with `, ` and attaches the original via `cause`. Falls back to "Multiple errors occurred" when `errors` is empty. 500 status by default (`src/handleCommonErrors.ts`)
- `catchAsync` now supports the TypeScript 5.x stage-3 ECMAScript decorator signature alongside the legacy/experimental signature; the same `@catchAsync class Foo {}` source compiles cleanly under either mode (`src/catchAsync.ts`)
- `lint`, `lint:fix`, and `type-check` npm scripts plus an ESLint v9 flat config (`eslint.config.mjs`) using `typescript-eslint` v8 and `eslint-config-prettier` (`package.json`, `eslint.config.mjs`)
- `default` fallback condition added to the `package.json` `exports` map for better compatibility with bundlers and resolvers that expect it (`package.json`)
- GitHub Actions CI workflow with a Node 18/20/22/24 matrix running `type-check`, `lint`, `test`, and `build` on push and pull request (`.github/workflows/ci.yml`)
- `tests/errorMiddleware.integration.test.ts` — 12 supertest scenarios exercising the full normalization pipeline end-to-end through a real Express app
- README "Caveats" section under `catchAsync` documenting decorator setup, the manual-call footgun (calling a wrapped method without `next` swallows errors), idempotence, inheritance isolation, and the arity contract (`README.md`)

### Fixed

- **Critical**: `catchAsync` class decorator no longer mutates parent-class prototypes. Inherited methods are now wrapped via shadowing on the child prototype, so a `BaseController` shared between decorated and undecorated subclasses keeps its original methods intact (`src/catchAsync.ts`)
- `errorMiddleware` is now hardened against hostile error objects: `message`, `statusText`, and `stack` are read through a `safeReadString` helper that catches throwing getters and circular references; the stack is truncated at 10 KB; `res.status().json()` failures fall back to a sanitized payload and finally to a plain-text response so the middleware never throws past Express (`src/errorMiddleware.ts`)
- `errorMiddleware` now delegates to the next error handler via `return next(err)` (forwarding the original error) when `res.headersSent` is true, matching Express's documented recommendation. Falls back to `res.end()` only when `next` is not a function (`src/errorMiddleware.ts`)
- `handleCommonErrors` now propagates `AxiosError.response.status` when it's a numeric value present in `errorCodes`, so an upstream `404` / `401` / `429` no longer collapses into a generic 502 (`src/handleCommonErrors.ts`)

### Changed

- `catchAsync` is now idempotent. A `Symbol.for("@hiprax/errors:catchAsync.wrapped")` marker on wrapped functions and decorated class constructors prevents double-wrapping when the helper is applied more than once (e.g., from a mixin or a router helper) (`src/catchAsync.ts`)
- `errorCodes` is now exported as a `ReadonlyMap<number, string>`. The exported instance still passes `instanceof Map` and supports `.has` / `.get` / iteration, but `set`, `delete`, and `clear` throw `TypeError` so a misbehaving consumer cannot silently break every `ErrorHandler` in the process (`src/errorCodes.ts`, `src/index.ts`)
- `errorMiddleware` is now typed as Express's `ErrorRequestHandler`, locking in the runtime length-4 contract Express depends on for routing and giving consumers first-class IntelliSense (`src/errorMiddleware.ts`)
- `errorMiddleware` payload is now typed as `ErrorPayload` instead of `Record<string, any>`, so a future field rename surfaces as a type error (`src/errorMiddleware.ts`)

### Internal

- Added arity-preservation tests for `catchAsync`: `length === 3` for request handlers and `length === 4` for error handlers, covering variadic and short-arity inputs as well (`tests/catchAsync.test.ts`)
- Total test count grew from 96 to 168 (+72) across new integration, idempotence, prototype-isolation, hardening, and `cause`-handling scenarios
- Iteration plan completed and removed

## [0.2.2] - 2026-02-21

### Added

- Comprehensive test coverage improvements across all modules (`tests/`)
- Tests for `catchAsync`: successful sync/async handler paths, TypeError on invalid input, sync non-Error throw wrapping, handler invoked without next function, class decorator skipping getter properties, default "handler" name for anonymous functions, sync duplicate-next guard (`tests/catchAsync.test.ts`)
- Tests for `errorMiddleware`: ENOENT error code mapping, production/non-production stack trace inclusion, `res.end()` throwing when `headersSent`, full payload structure verification (`tests/errorMiddleware.test.ts`)
- Tests for `handleCommonErrors`: null/undefined/string/number inputs, ZodError with empty and missing issues, default case edge cases for non-string message, empty string message, non-number statusCode (`tests/handleCommonErrors.test.ts`)
- Tests for `httpErrors`: all factory default messages, instanceof checks, custom message overrides (`tests/httpErrors.test.ts`)
- Tests for `ErrorHandler`: instanceof checks, captureStackTrace unavailability, statusText for various status codes (`tests/ErrorHandler.test.ts`)

### Improved

- Strengthened existing test assertions: `headersSent` test now verifies no JSON body is sent, payload structure test verifies exact `statusText` value
- Renamed misleading test descriptions for clarity (circular dependencies → wrapped methods without next)

## [0.2.0] - 2026-02-21

### Fixed

- **Critical**: `catchAsync` now correctly wraps regular named functions instead of silently treating them as class decorators (`src/catchAsync.ts`)
- `handleCommonErrors` no longer crashes when a `ValidationError` has no `errors` property (`src/handleCommonErrors.ts`)
- JWT errors (`JsonWebTokenError`, `TokenExpiredError`) now correctly return 401 instead of 400 per RFC 6750 (`src/handleCommonErrors.ts`)
- `ErrorHandler` now sets `this.name = 'ErrorHandler'` for proper identification in logs and switch statements (`src/ErrorHandler.ts`)
- `ErrorHandler` now calls `Error.captureStackTrace` for cleaner stack traces in V8 environments (`src/ErrorHandler.ts`)
- MongoDB duplicate key error with empty `keyValue` now produces `"unknown"` instead of an empty string (`src/errorMiddleware.ts`)
- `catchAsync` property copy now skips `prototype`, `arguments`, and `caller` to avoid strict-mode issues (`src/catchAsync.ts`)

### Added

- New `httpErrors` factories: `methodNotAllowed` (405), `requestTimeout` (408), `gone` (410), `payloadTooLarge` (413), `unsupportedMediaType` (415), `unprocessableEntity` (422) (`src/httpErrors.ts`)
- Tests for all new functionality and bug fixes (`tests/`)

### Removed

- Unused `@types/mocha` from devDependencies (`package.json`)

[Unreleased]: https://github.com/Hiprax/errors/compare/v0.9.0...HEAD
[0.9.0]: https://github.com/Hiprax/errors/compare/v0.8.2...v0.9.0
[0.8.2]: https://github.com/Hiprax/errors/compare/v0.8.1...v0.8.2
