import { constants } from "node:buffer";
import { runInNewContext } from "node:vm";
import { ErrorHandler, handleCommonErrors, errorMiddleware } from "../src";

describe("handleCommonErrors", () => {
  it("maps CastError to 400 with path", () => {
    const err = handleCommonErrors({ name: "CastError", path: "id" });
    expect(err.statusCode).toBe(400);
    expect(err.message).toContain("id");
  });

  it("maps ValidationError and joins messages", () => {
    const err = handleCommonErrors({
      name: "ValidationError",
      errors: { a: { message: "A" }, b: { message: "B" } },
    });
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe("A, B");
  });

  it("maps JWT related errors to 401", () => {
    expect(handleCommonErrors({ name: "JsonWebTokenError" }).statusCode).toBe(
      401
    );
    expect(handleCommonErrors({ name: "TokenExpiredError" }).statusCode).toBe(
      401
    );
    expect(handleCommonErrors({ name: "NotBeforeError" }).statusCode).toBe(401);
  });

  it("maps NotBeforeError to 401 with the JWT message", () => {
    // jsonwebtoken throws `NotBeforeError` when the token's `nbf` claim has
    // not yet elapsed. It should map to 401 alongside the other JWT errors,
    // not fall through to the generic 500 default.
    const err = handleCommonErrors({
      name: "NotBeforeError",
      message: "jwt not active",
    });
    expect(err.statusCode).toBe(401);
    expect(err.message).toBe(
      "JSON Web Token is invalid or expired. Please try again"
    );
  });

  it("handles ValidationError with missing errors property", () => {
    const err = handleCommonErrors({ name: "ValidationError" });
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe("Validation error");
  });

  it("handles ValidationError with null errors property", () => {
    const err = handleCommonErrors({ name: "ValidationError", errors: null });
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe("Validation error");
  });

  it("maps AxiosError to 502", () => {
    const err = handleCommonErrors({ name: "AxiosError" });
    expect(err.statusCode).toBe(502);
  });

  it("maps AxiosError with upstream 404 response to 404", () => {
    const err = handleCommonErrors({
      name: "AxiosError",
      message: "Request failed with status code 404",
      response: { status: 404, statusText: "Not Found" },
    });
    expect(err.statusCode).toBe(404);
    expect(err.statusText).toBe("Not Found");
    expect(err.message).toContain("Request failed with status code 404");
  });

  it("maps AxiosError with upstream 503 response to 503", () => {
    const err = handleCommonErrors({
      name: "AxiosError",
      message: "Request failed with status code 503",
      response: { status: 503, statusText: "Service Unavailable" },
    });
    expect(err.statusCode).toBe(503);
    expect(err.statusText).toBe("Service Unavailable");
  });

  it("falls back to 502 for AxiosError with non-error upstream status (e.g., 200)", () => {
    // 200 is not in `errorCodes` (it tracks 4xx/5xx only), so we must fall
    // back to the historical 502 behavior rather than propagating a success
    // status as the response code.
    const err = handleCommonErrors({
      name: "AxiosError",
      message: "Some weird axios failure",
      response: { status: 200, statusText: "OK" },
    });
    expect(err.statusCode).toBe(502);
    expect(err.message).toBe("Error communicating with an external service");
  });

  it("falls back to 502 for AxiosError with no response object", () => {
    const err = handleCommonErrors({
      name: "AxiosError",
      message: "Network Error",
    });
    expect(err.statusCode).toBe(502);
    expect(err.message).toBe("Error communicating with an external service");
  });

  it("falls back to 502 for AxiosError with non-numeric response.status", () => {
    const err = handleCommonErrors({
      name: "AxiosError",
      message: "Bad shape",
      response: { status: "404" },
    });
    expect(err.statusCode).toBe(502);
  });

  it("propagates upstream status without enrichment when response.statusText is missing", () => {
    const err = handleCommonErrors({
      name: "AxiosError",
      message: "Request failed with status code 410",
      response: { status: 410 },
    });
    expect(err.statusCode).toBe(410);
    // No "( ... )" suffix because statusText is absent.
    expect(err.message).toBe("Request failed with status code 410");
  });

  it("ignores an empty-string response.statusText when enriching the AxiosError message", () => {
    const err = handleCommonErrors({
      name: "AxiosError",
      message: "Request failed with status code 410",
      response: { status: 410, statusText: "" },
    });
    expect(err.statusCode).toBe(410);
    // Empty statusText is treated as absent — no parenthetical.
    expect(err.message).toBe("Request failed with status code 410");
  });

  it("ignores a non-string response.statusText when enriching the AxiosError message", () => {
    const err = handleCommonErrors({
      name: "AxiosError",
      message: "Request failed with status code 410",
      response: { status: 410, statusText: 410 },
    });
    expect(err.statusCode).toBe(410);
    expect(err.message).toBe("Request failed with status code 410");
  });

  it("includes upstream statusText in the message when available", () => {
    const err = handleCommonErrors({
      name: "AxiosError",
      message: "Request failed with status code 401",
      response: { status: 401, statusText: "Unauthorized" },
    });
    expect(err.statusCode).toBe(401);
    expect(err.message).toContain("Unauthorized");
  });

  it("uses fallback message for AxiosError when err.message is missing and upstream status passes through", () => {
    const err = handleCommonErrors({
      name: "AxiosError",
      response: { status: 429, statusText: "Too Many Requests" },
    });
    expect(err.statusCode).toBe(429);
    expect(err.message).toContain("Error communicating with an external service");
  });

  it("maps SyntaxError to 400", () => {
    const err = handleCommonErrors(new SyntaxError("bad"));
    expect(err.statusCode).toBe(400);
  });

  it("maps ZodError issues to 400 and joins messages", () => {
    const err = handleCommonErrors({
      name: "ZodError",
      issues: [{ message: "Oops" }, { message: "Nope" }],
    });
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe("Oops, Nope");
  });

  it("passes through message and statusCode when provided", () => {
    const err = handleCommonErrors({ message: "Teapot", statusCode: 418 });
    expect(err.statusCode).toBe(418);
    expect(err.message).toBe("Teapot");
  });

  it("defaults unknown errors to 500 with generic message", () => {
    const err = handleCommonErrors({});
    expect(err.statusCode).toBe(500);
    expect(err.message).toBe("Unhandled server error");
  });

  it("returns 500 with generic message for null input", () => {
    const err = handleCommonErrors(null);
    expect(err.statusCode).toBe(500);
    expect(err.message).toBe("Unexpected error occurred");
  });

  it("returns 500 with generic message for undefined input", () => {
    const err = handleCommonErrors(undefined);
    expect(err.statusCode).toBe(500);
    expect(err.message).toBe("Unexpected error occurred");
  });

  it("returns 500 with generic message for string input", () => {
    const err = handleCommonErrors("error string");
    expect(err.statusCode).toBe(500);
    expect(err.message).toBe("Unexpected error occurred");
  });

  it("returns 500 with generic message for number input", () => {
    const err = handleCommonErrors(42);
    expect(err.statusCode).toBe(500);
    expect(err.message).toBe("Unexpected error occurred");
  });

  it("handles ZodError with empty issues array", () => {
    const err = handleCommonErrors({ name: "ZodError", issues: [] });
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe("Validation error");
  });

  it("handles ZodError with missing issues property", () => {
    const err = handleCommonErrors({ name: "ZodError" });
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe("Validation error");
  });

  it("defaults to 'Unhandled server error' when message is a non-string type", () => {
    const err = handleCommonErrors({ message: 123 });
    expect(err.statusCode).toBe(500);
    expect(err.message).toBe("Unhandled server error");
  });

  it("does not send the entries of a list as the message", () => {
    // A list has a length like a string has, so checking only that lets it in.
    const err = handleCommonErrors({ message: ["a", "b"], statusCode: 404 });
    expect(err.statusCode).toBe(404);
    expect(err.message).toBe("Unhandled server error");
  });

  it("defaults to 'Unhandled server error' when message is an empty string", () => {
    const err = handleCommonErrors({ message: "" });
    expect(err.statusCode).toBe(500);
    expect(err.message).toBe("Unhandled server error");
  });

  it("defaults statusCode to 500 when statusCode is not a number", () => {
    const err = handleCommonErrors({ message: "some error", statusCode: "bad" });
    expect(err.statusCode).toBe(500);
    expect(err.message).toBe("some error");
  });

  describe("cause propagation (Task 2)", () => {
    // Each mapper branch in handleCommonErrors should forward the original
    // error as `.cause` so structured loggers (Pino, Sentry, Node 22+
    // console.error) that walk the cause chain can recover the underlying
    // library-specific error shape.
    it("forwards cause for CastError", () => {
      const original = { name: "CastError", path: "id" };
      const err = handleCommonErrors(original);
      expect(err.cause).toBe(original);
    });

    it("forwards cause for ValidationError", () => {
      const original = {
        name: "ValidationError",
        errors: { a: { message: "A" } },
      };
      const err = handleCommonErrors(original);
      expect(err.cause).toBe(original);
    });

    it("forwards cause for JsonWebTokenError", () => {
      const original = { name: "JsonWebTokenError", message: "jwt malformed" };
      const err = handleCommonErrors(original);
      expect(err.cause).toBe(original);
    });

    it("forwards cause for TokenExpiredError", () => {
      const original = { name: "TokenExpiredError", message: "jwt expired" };
      const err = handleCommonErrors(original);
      expect(err.cause).toBe(original);
    });

    it("forwards cause for NotBeforeError", () => {
      const original = { name: "NotBeforeError", message: "jwt not active" };
      const err = handleCommonErrors(original);
      expect(err.cause).toBe(original);
    });

    it("forwards cause for AxiosError on the upstream-status pass-through path", () => {
      const original = {
        name: "AxiosError",
        message: "Request failed with status code 404",
        response: { status: 404, statusText: "Not Found" },
      };
      const err = handleCommonErrors(original);
      expect(err.statusCode).toBe(404);
      expect(err.cause).toBe(original);
    });

    it("forwards cause for AxiosError on the 502 fallback path", () => {
      const original = {
        name: "AxiosError",
        message: "Network Error",
      };
      const err = handleCommonErrors(original);
      expect(err.statusCode).toBe(502);
      expect(err.cause).toBe(original);
    });

    it("forwards cause for SyntaxError", () => {
      const original = new SyntaxError("bad token");
      const err = handleCommonErrors(original);
      expect(err.cause).toBe(original);
    });

    it("forwards cause for ZodError", () => {
      const original = {
        name: "ZodError",
        issues: [{ message: "Required" }],
      };
      const err = handleCommonErrors(original);
      expect(err.cause).toBe(original);
    });

    it("forwards cause from the default branch when input is an Error object", () => {
      const original = new Error("something broke");
      const err = handleCommonErrors(original);
      expect(err.statusCode).toBe(500);
      expect(err.message).toBe("something broke");
      expect(err.cause).toBe(original);
    });

    it("forwards cause from the default branch when input is a plain object with statusCode", () => {
      const original = { message: "Teapot", statusCode: 418 };
      const err = handleCommonErrors(original);
      expect(err.statusCode).toBe(418);
      expect(err.cause).toBe(original);
    });

    it("does NOT set cause when input is a primitive (null/undefined/string/number)", () => {
      // Primitives are short-circuited at the top of the function, so cause is
      // never wired up. Verify each primitive path leaves `.cause` undefined.
      expect(handleCommonErrors(null).cause).toBeUndefined();
      expect(handleCommonErrors(undefined).cause).toBeUndefined();
      expect(handleCommonErrors("string error").cause).toBeUndefined();
      expect(handleCommonErrors(42).cause).toBeUndefined();
    });
  });

  describe("AggregateError mapping (Task 14d)", () => {
    it("maps AggregateError with multiple sub-errors to 500 with joined messages", () => {
      const sub1 = new Error("first failure");
      const sub2 = new Error("second failure");
      const sub3 = new Error("third failure");
      const aggregate = new AggregateError(
        [sub1, sub2, sub3],
        "All promises were rejected"
      );
      const err = handleCommonErrors(aggregate);
      expect(err.statusCode).toBe(500);
      expect(err.message).toBe("first failure; second failure; third failure");
      expect(err.cause).toBe(aggregate);
    });

    it("maps AggregateError with empty errors array to 500 with fallback message", () => {
      const aggregate = new AggregateError([], "Empty aggregate");
      const err = handleCommonErrors(aggregate);
      expect(err.statusCode).toBe(500);
      expect(err.message).toBe("Multiple errors occurred");
      expect(err.cause).toBe(aggregate);
    });

    it("maps AggregateError-shaped object (not real AggregateError) by name", () => {
      // Some libraries throw AggregateError-shaped plain objects; we match by
      // err.name so they should get the same mapping.
      const fake = {
        name: "AggregateError",
        message: "All promises were rejected",
        errors: [
          { message: "first" },
          { message: "second" },
        ],
      };
      const err = handleCommonErrors(fake);
      expect(err.statusCode).toBe(500);
      expect(err.message).toBe("first; second");
      expect(err.cause).toBe(fake);
    });

    it("handles AggregateError with non-Error entries (strings, numbers, null)", () => {
      // Spec allows AggregateError to carry any iterable; non-Error entries
      // should be coerced via String() and `null` should be filtered out
      // (since it stringifies to "null" but has no .message — we accept it
      // through the fallback path).
      const aggregate = {
        name: "AggregateError",
        errors: [
          "raw string error",
          42,
          { message: "object with message" },
          null,
        ],
      };
      const err = handleCommonErrors(aggregate);
      expect(err.statusCode).toBe(500);
      // Each non-empty entry should be present (order preserved); the mapping
      // is implementation-flexible (could be "raw string error; 42; object with message; null"
      // depending on filtering choice). Assert each non-empty token is included.
      expect(err.message).toContain("raw string error");
      expect(err.message).toContain("42");
      expect(err.message).toContain("object with message");
      // Joined with semicolon
      expect(err.message).toMatch(/;/);
    });

    it("handles AggregateError with missing errors property", () => {
      const fake = { name: "AggregateError" };
      const err = handleCommonErrors(fake);
      expect(err.statusCode).toBe(500);
      expect(err.message).toBe("Multiple errors occurred");
    });

    it("handles AggregateError with non-array errors property", () => {
      const fake = { name: "AggregateError", errors: "not-an-array" };
      const err = handleCommonErrors(fake);
      expect(err.statusCode).toBe(500);
      expect(err.message).toBe("Multiple errors occurred");
    });

    it("attaches the original AggregateError as the cause", () => {
      const aggregate = new AggregateError(
        [new Error("a"), new Error("b")],
        "agg"
      );
      const err = handleCommonErrors(aggregate);
      expect(err.cause).toBe(aggregate);
    });

    it("leaves out sub-errors that throw on String coercion", () => {
      // Sub-error has no `message` property and every primitive-coercion
      // hook throws. The bad entry must drop out instead of crashing the mapper.
      const evil: Record<symbol | string, unknown> = {
        [Symbol.toPrimitive]() {
          throw new Error("hostile Symbol.toPrimitive");
        },
        toString() {
          throw new Error("hostile toString");
        },
        valueOf() {
          throw new Error("hostile valueOf");
        },
      };
      const aggregate = {
        name: "AggregateError",
        errors: [evil, new Error("survivor")],
      };
      const err = handleCommonErrors(aggregate);
      expect(err.statusCode).toBe(500);
      // The hostile entry has no text and is left out; only the survivor remains.
      expect(err.message).toBe("survivor");
    });
  });

  describe("ValidationError null/non-object sub-entries (Task 1.1 hardening)", () => {
    it("ignores null sub-entries and keeps valid messages", () => {
      const err = handleCommonErrors({
        name: "ValidationError",
        errors: { a: { message: "A" }, b: null },
      });
      expect(err.statusCode).toBe(400);
      expect(err.message).toBe("A");
    });

    it("falls back to 'Validation error' when all sub-entries are null", () => {
      const err = handleCommonErrors({
        name: "ValidationError",
        errors: { a: null },
      });
      expect(err.statusCode).toBe(400);
      expect(err.message).toBe("Validation error");
    });

    it("handles array-shaped errors with null elements", () => {
      // The entries of an array are listed like those of an object, and the
      // per-element guard prevents a TypeError on the null one.
      const err = handleCommonErrors({
        name: "ValidationError",
        errors: [null],
      });
      expect(err.statusCode).toBe(400);
      expect(err.message).toBe("Validation error");
    });
  });

  describe("ZodError null/non-array issues (Task 1.2 hardening)", () => {
    it("ignores null issue entries and falls back to 'Validation error'", () => {
      const err = handleCommonErrors({
        name: "ZodError",
        issues: [null],
      });
      expect(err.statusCode).toBe(400);
      expect(err.message).toBe("Validation error");
    });

    it("keeps valid messages and ignores null issue entries", () => {
      const err = handleCommonErrors({
        name: "ZodError",
        issues: [{ message: "Required" }, null],
      });
      expect(err.statusCode).toBe(400);
      expect(err.message).toBe("Required");
    });

    it("handles non-array issues without throwing", () => {
      // Previously (err.issues || []).map(...) would throw because a truthy
      // non-array value has no .map(). The Array.isArray guard fixes this.
      const err = handleCommonErrors({
        name: "ZodError",
        issues: "not-an-array",
      });
      expect(err.statusCode).toBe(400);
      expect(err.message).toBe("Validation error");
    });
  });

  describe("ValidationError null sub-entry through errorMiddleware (Task 1.3 cross-file)", () => {
    it("produces 400 not 500 when ValidationError has a null sub-entry", () => {
      // handleCommonErrors once threw a TypeError on a null sub-entry, and the
      // client got a 500. The same input must produce a 400.
      const mockRes: any = {
        headersSent: false,
        code: undefined,
        body: undefined,
        status(code: number) {
          this.code = code;
          return this;
        },
        json(payload: any) {
          this.body = payload;
          return this;
        },
      };
      const errObj = { name: "ValidationError", errors: { a: null } };
      errorMiddleware(errObj as any, {} as any, mockRes, (() => {}) as any);
      expect(mockRes.code).toBe(400);
      expect(mockRes.body.message).toBe("Validation error");
    });
  });

  describe("CastError hostile path guard (Phase 3 Task 3.2)", () => {
    it("returns 400 (not 500) when err.path coercion throws", () => {
      // A throwing toString()/[Symbol.toPrimitive] on err.path once escaped
      // handleCommonErrors, and the client got a 500. It must stay a 400.
      const hostile = {
        name: "CastError",
        path: {
          toString() {
            throw new Error("hostile toString");
          },
          [Symbol.toPrimitive]() {
            throw new Error("hostile toPrimitive");
          },
        },
      };
      const err = handleCommonErrors(hostile as any);
      expect(err.statusCode).toBe(400);
      expect(err.message).toContain("unknown");
    });

    it("preserves the original error as cause even for the hostile path", () => {
      const hostile = {
        name: "CastError",
        path: {
          toString() {
            throw new Error("hostile toString");
          },
        },
      };
      const err = handleCommonErrors(hostile as any);
      expect(err.cause).toBe(hostile);
    });

    it("cross-file: hostile CastError through errorMiddleware yields 400, not 500", () => {
      // Mirror of the ValidationError cross-file test (Task 1.3). Confirms the
      // whole call path: errorMiddleware -> handleCommonErrors (CastError branch
      // with throwing path) -> returns ErrorHandler(400) -> res.status(400).
      const mockRes: any = {
        headersSent: false,
        code: undefined,
        body: undefined,
        status(code: number) {
          this.code = code;
          return this;
        },
        json(payload: any) {
          this.body = payload;
          return this;
        },
      };
      const hostile = {
        name: "CastError",
        path: {
          toString() {
            throw new Error("hostile toString");
          },
          [Symbol.toPrimitive]() {
            throw new Error("hostile toPrimitive");
          },
        },
      };
      errorMiddleware(hostile as any, {} as any, mockRes, (() => {}) as any);
      expect(mockRes.code).toBe(400);
      expect(mockRes.body.success).toBe(false);
    });
  });

  describe("default branch status resolution (Express err.status convention)", () => {
    // Express sets the response status from `err.status` (or `err.statusCode`).
    // Several widely used libraries only set `status`. The default branch must
    // honor a numeric `status` when there is no numeric `statusCode`, while a
    // numeric `statusCode` keeps precedence exactly as before.

    // Mirrors express-jwt's `src/errors/UnauthorizedError.ts`: `status = 401`,
    // a string `code`, and no `statusCode`.
    class UnauthorizedError extends Error {
      readonly status: number;
      readonly inner: { message: string };
      readonly code: string;
      constructor(code: string, error: { message: string }) {
        super(error.message);
        Object.setPrototypeOf(this, UnauthorizedError.prototype);
        this.code = code;
        this.status = 401;
        this.name = "UnauthorizedError";
        this.inner = error;
      }
    }

    // Mirrors passport's `lib/errors/authenticationerror.js`: a function
    // constructor (not a class) whose prototype inherits from Error.prototype.
    function AuthenticationError(
      this: { name: string; message: string; status: number },
      message: string,
      status?: number
    ) {
      Error.captureStackTrace(this, AuthenticationError);
      this.name = "AuthenticationError";
      this.message = message;
      this.status = status || 401;
    }
    Object.setPrototypeOf(AuthenticationError.prototype, Error.prototype);
    const PassportAuthenticationError = AuthenticationError as unknown as new (
      message: string,
      status?: number
    ) => Error & { status: number };

    it("keeps the 401 of an express-jwt-shaped UnauthorizedError (status only)", () => {
      const input = new UnauthorizedError("credentials_required", {
        message: "No authorization token was found",
      });
      expect(input).toBeInstanceOf(Error);
      expect("statusCode" in input).toBe(false);

      const err = handleCommonErrors(input);
      expect(err.statusCode).toBe(401);
      expect(err.statusText).toBe("Unauthorized");
      expect(err.message).toBe("No authorization token was found");
      expect(err.cause).toBe(input);
      expect(err.statusCode).not.toBe(500);
    });

    it("keeps the 401 of a passport-shaped AuthenticationError (function constructor)", () => {
      const input = new PassportAuthenticationError("Unauthorized");
      expect(input).toBeInstanceOf(Error);
      expect(input.status).toBe(401);
      expect("statusCode" in input).toBe(false);

      const err = handleCommonErrors(input);
      expect(err.statusCode).toBe(401);
      expect(err.statusText).toBe("Unauthorized");
      expect(err.message).toBe("Unauthorized");
      expect(err.cause).toBe(input);
      expect(err.statusCode).not.toBe(500);
    });

    it.each([
      [403, "Forbidden"],
      [404, "Not Found"],
      [429, "Too Many Requests"],
      [503, "Service Unavailable"],
    ])("keeps a numeric status-only %i with statusText %s", (status, statusText) => {
      const input = { message: "status only", status };
      const err = handleCommonErrors(input);
      expect(err.statusCode).toBe(status);
      expect(err.statusText).toBe(statusText);
      expect(err.message).toBe("status only");
      expect(err.cause).toBe(input);
      expect(err.statusCode).not.toBe(500);
    });

    it("gives a numeric statusCode precedence over status (409 over 400)", () => {
      const err = handleCommonErrors({ message: "m", statusCode: 409, status: 400 });
      expect(err.statusCode).toBe(409);
      expect(err.statusText).toBe("Conflict");
      expect(err.statusCode).not.toBe(400);
    });

    it("falls back to a numeric status when statusCode is not a number", () => {
      const input = { message: "m", statusCode: "bad", status: 404 };
      const err = handleCommonErrors(input);
      expect(err.statusCode).toBe(404);
      expect(err.statusText).toBe("Not Found");
      expect(err.message).toBe("m");
      expect(err.cause).toBe(input);
      expect(err.statusCode).not.toBe(500);
    });

    it("ignores a string status (\"401\") and answers 500", () => {
      const err = handleCommonErrors({ message: "m", status: "401" });
      expect(err.statusCode).toBe(500);
      expect(err.statusText).toBe("Internal Server Error");
      expect(err.message).toBe("m");
      expect(err.statusCode).not.toBe(401);
    });

    it.each([299, 700])(
      "normalizes a numeric status %i outside the error-code table to 500",
      (status) => {
        const err = handleCommonErrors({ message: "m", status });
        expect(err.statusCode).toBe(500);
        expect(err.statusText).toBe("Internal Server Error");
        expect(err.message).toBe("m");
        expect(err.statusCode).not.toBe(status);
      }
    );

    it("does not read status in a named branch (CastError with status 404 stays 400)", () => {
      const err = handleCommonErrors({ name: "CastError", path: "id", status: 404 });
      expect(err.statusCode).toBe(400);
      expect(err.message).toBe("Resource not found. Invalid id");
      expect(err.statusCode).not.toBe(404);
    });

    it("keeps the upstream status of an Octokit-shaped HttpError (deliberate reach)", () => {
      // Octokit's RequestError sets `name = "HttpError"` and a numeric upstream
      // `status`, with no `statusCode`. Passing it through matches Express's
      // default handler and this library's pass-through of numeric statusCode
      // and AxiosError upstream statuses.
      const input = Object.assign(new Error("Bad credentials"), {
        name: "HttpError",
        status: 401,
      });
      const err = handleCommonErrors(input);
      expect(err.statusCode).toBe(401);
      expect(err.statusText).toBe("Unauthorized");
      expect(err.message).toBe("Bad credentials");
      expect(err.cause).toBe(input);
      expect(err.statusCode).not.toBe(500);
    });

    it("keeps today's 500 for { statusCode: 200, status: 404 } (numeric statusCode wins, then normalizes)", () => {
      // finalhandler would answer 404 here; this library keeps its historical
      // result on purpose: a numeric statusCode always wins, and ErrorHandler
      // then normalizes the non-error 200 to 500.
      const err = handleCommonErrors({ message: "m", statusCode: 200, status: 404 });
      expect(err.statusCode).toBe(500);
      expect(err.statusText).toBe("Internal Server Error");
      expect(err.statusCode).not.toBe(404);
    });

    it("never reads status when statusCode is numeric (throwing getter is not invoked)", () => {
      let statusReads = 0;
      const input = {
        message: "m",
        statusCode: 404,
        get status(): number {
          statusReads += 1;
          throw new Error("status getter boom");
        },
      };
      const err = handleCommonErrors(input);
      expect(err.statusCode).toBe(404);
      expect(err.message).toBe("m");
      expect(err.cause).toBe(input);
      expect(statusReads).toBe(0);
    });

    it("treats a throwing status getter as no status (500, message kept, no throw)", () => {
      const input = Object.defineProperty(new Error("x"), "status", {
        get(): number {
          throw new Error("status getter boom");
        },
      });
      let err: ReturnType<typeof handleCommonErrors> | undefined;
      expect(() => {
        err = handleCommonErrors(input);
      }).not.toThrow();
      expect(err?.statusCode).toBe(500);
      expect(err?.statusText).toBe("Internal Server Error");
      expect(err?.message).toBe("x");
      expect(err?.message).not.toBe("Unexpected error occurred");
      expect(err?.cause).toBe(input);
    });
  });

  /** `base` with a throwing getter for each key. */
  function hostile<T extends object>(base: T, ...keys: PropertyKey[]): T {
    for (const key of keys) {
      Object.defineProperty(base, key, {
        enumerable: true,
        get(): never {
          throw new Error("hostile getter");
        },
      });
    }
    return base;
  }

  /** A Proxy that throws on every operation. */
  function revoked<T extends object>(target: T): T {
    const { proxy, revoke } = Proxy.revocable(target, {});
    revoke();
    return proxy;
  }

  /**
   * Maps `error` and compares the whole answer. `cause` is compared as a
   * boolean: printing a revoked Proxy throws, and some texts here are huge.
   */
  function expectAnswer(error: object, statusCode: number, message: string): void {
    const mapped = handleCommonErrors(error);
    expect({
      statusCode: mapped.statusCode,
      message: mapped.message,
      causeIsTheOriginal: mapped.cause === error,
    }).toEqual({ statusCode, message, causeIsTheOriginal: true });
  }

  type Row = [title: string, make: () => object, statusCode: number, message: string];

  const throwingText = {
    toString(): never {
      throw new Error("hostile toString");
    },
  };

  describe("contains hostile accessors", () => {
    const AXIOS_FALLBACK = "Error communicating with an external service";
    const NO_PATH = "Resource not found. Invalid unknown";

    it.each<Row>([
      ["statusCode is kept when message throws",
        () => hostile({ statusCode: 404 }, "message"), 404, "Unhandled server error"],
      ["status is used when statusCode throws",
        () => hostile({ message: "m", status: 403 }, "statusCode"), 403, "m"],
      ["message is kept when statusCode and status throw",
        () => hostile({ message: "m" }, "statusCode", "status"), 500, "m"],

      ["ValidationError: errors throws",
        () => hostile({ name: "ValidationError" }, "errors"), 400, "Validation error"],
      ["ValidationError: errors is a revoked Proxy",
        () => ({ name: "ValidationError", errors: revoked({}) }), 400, "Validation error"],
      ["ValidationError: one entry throws, the other is kept",
        () => ({ name: "ValidationError", errors: hostile({ b: { message: "ok" } }, "a") }), 400, "ok"],
      ["ValidationError: one entry's message throws, the other is kept",
        () => ({ name: "ValidationError", errors: { a: hostile({}, "message"), b: { message: "ok" } } }), 400, "ok"],
      ["ValidationError: errors is a string",
        () => ({ name: "ValidationError", errors: "abc" }), 400, "Validation error"],

      ["ZodError: issues throws",
        () => hostile({ name: "ZodError" }, "issues"), 400, "Validation error"],
      ["ZodError: issues is a revoked Proxy",
        () => ({ name: "ZodError", issues: revoked([]) }), 400, "Validation error"],
      ["ZodError: one issue's message throws, the other is kept",
        () => ({ name: "ZodError", issues: [hostile({}, "message"), { message: "ok" }] }), 400, "ok"],

      ["AggregateError: entries without any readable text are left out",
        () => ({ name: "AggregateError", errors: [hostile({ ...throwingText }, "message"), revoked({}), "x"] }), 500, "x"],
      ["AggregateError: an element that cannot be read is left out, not printed as undefined",
        () => ({ name: "AggregateError", errors: hostile([null, "x"], 0) }), 500, "x"],

      ["AxiosError: response throws",
        () => hostile({ name: "AxiosError", message: "m" }, "response"), 502, AXIOS_FALLBACK],
      ["AxiosError: response.status throws",
        () => ({ name: "AxiosError", message: "m", response: hostile({}, "status") }), 502, AXIOS_FALLBACK],
      ["AxiosError: response.statusText throws, status and message are kept",
        () => ({ name: "AxiosError", message: "m", response: hostile({ status: 404 }, "statusText") }), 404, "m"],
      ["AxiosError: message throws, the upstream status is kept",
        () => hostile({ name: "AxiosError", response: { status: 404, statusText: "Not Found" } }, "message"),
        404, `${AXIOS_FALLBACK} (Not Found)`],

      ["CastError: path cannot be converted to text",
        () => ({ name: "CastError", path: throwingText }), 400, NO_PATH],
      ["CastError: path throws", () => hostile({ name: "CastError" }, "path"), 400, NO_PATH],
      ["CastError: path is missing", () => ({ name: "CastError" }), 400, NO_PATH],
      ["CastError: path is null", () => ({ name: "CastError", path: null }), 400, NO_PATH],
      ["CastError: path is empty", () => ({ name: "CastError", path: "" }), 400, NO_PATH],

      ["name throws", () => hostile({ message: "m", statusCode: 404 }, "name"), 500, "Unexpected error occurred"],
      ["the error is a revoked Proxy", () => revoked({}), 500, "Unexpected error occurred"],
    ])("%s", (_title, make, statusCode, message) => {
      expectAnswer(make(), statusCode, message);
    });
  });

  describe.each(["ZodError", "$ZodError"])("an error named %s", (name) => {
    /** Zod's own message is a JSON dump of the issues. */
    const zodError = (issues: unknown) =>
      Object.assign(new Error('[{ "code": "custom", "path": ["a"] }]'), { name, issues });

    it.each<Row>([
      ["joins the messages of its issues",
        () => zodError([{ message: "Oops" }, { message: "Nope" }]), 400, "Oops, Nope"],
      ["does not send its own message when issues are missing",
        () => zodError(undefined), 400, "Validation error"],
      ["does not send its own message when no issue has a text",
        () => zodError([null, {}, { message: "" }]), 400, "Validation error"],
      ["does not take a plain string for an issue", () => zodError(["x"]), 400, "Validation error"],
    ])("%s", (_title, make, statusCode, message) => {
      expectAnswer(make(), statusCode, message);
    });
  });

  describe("an error named ValidationError", () => {
    const validationError = (properties: object = {}) =>
      Object.assign(new Error("own text"), { name: "ValidationError" }, properties);
    const GENERIC = "Validation error";

    it.each<Row>([
      ["a list may mix plain strings and errors",
        () => validationError({ errors: ["A", { message: "B" }, "", null, "C"] }), 400, "A, B, C"],
      ["errors is missing", () => validationError(), 400, "own text"],
      ["errors throws", () => hostile(validationError(), "errors"), 400, "own text"],
      ["errors is a string", () => validationError({ errors: "abc" }), 400, "own text"],
      ["errors is an empty list", () => validationError({ errors: [] }), 400, "own text"],
      ["errors is a list without a text",
        () => validationError({ errors: ["", null, {}, { message: "" }] }), 400, "own text"],
      ["the own message is empty", () => validationError({ message: "" }), 400, GENERIC],
      ["the own message is not a string", () => validationError({ message: { key: "k" } }), 400, GENERIC],
      ["the own message throws", () => hostile(validationError(), "message"), 400, GENERIC],
    ])("answers with the texts in its list, then with its own message (%s)",
      (_title, make, statusCode, message) => {
        expectAnswer(make(), statusCode, message);
      });

    // The shape of a Mongoose error. Its own message only sums up the entries
    // and names the model.
    it.each<Row>([
      ["the entries have texts",
        () => validationError({ errors: { a: { message: "A" }, b: { message: "B" } } }), 400, "A, B"],
      ["one entry has a text", () => validationError({ errors: { a: { message: "" }, b: { message: "B" } } }), 400, "B"],
      ["the map is empty", () => validationError({ errors: {} }), 400, GENERIC],
      ["no entry has a text", () => validationError({ errors: { a: { message: "" }, b: null } }), 400, GENERIC],
      ["an entry is a plain string",
        () => validationError({ errors: { a: { message: "A" }, b: "b" } }), 400, "A"],
      ["every entry is a plain string", () => validationError({ errors: { a: "a" } }), 400, GENERIC],
      ["errors is a string object", () => validationError({ errors: new String("abc") }), 400, GENERIC],
      ["errors is a revoked Proxy", () => validationError({ errors: revoked({}) }), 400, GENERIC],
    ])("never sends its own message when errors is a map (%s)",
      (_title, make, statusCode, message) => {
        expectAnswer(make(), statusCode, message);
      });

    it.each<Row>([
      ["details has texts",
        () => validationError({ isJoi: true, details: [{ message: "A" }, null, { message: "B" }] }), 400, "A, B"],
      ["details is missing", () => validationError({ isJoi: true }), 400, GENERIC],
      ["details throws", () => hostile(validationError({ isJoi: true }), "details"), 400, GENERIC],
      ["details is a revoked Proxy", () => validationError({ isJoi: true, details: revoked([]) }), 400, GENERIC],
      ["details has no text", () => validationError({ isJoi: true, details: [{ message: "" }] }), 400, GENERIC],
      ["details holds plain strings", () => validationError({ isJoi: true, details: ["A"] }), 400, GENERIC],
      ["the application added errors without a text",
        () => validationError({ isJoi: true, details: [{ message: "A" }], errors: {} }), 400, "A"],
      ["the application added errors with a text",
        () => validationError({ isJoi: true, details: [{ message: "A" }], errors: { a: { message: "added" } } }),
        400, "added"],
    ])("never sends its own message when it is Joi's (%s)", (_title, make, statusCode, message) => {
      expectAnswer(make(), statusCode, message);
    });

    it.each([undefined, false, "true", 1])("does not look at details when isJoi is %j", (isJoi) => {
      expectAnswer(validationError({ isJoi, details: [{ message: "A" }] }), 400, "own text");
    });

    it("counts an unreadable isJoi as missing", () => {
      expectAnswer(hostile(validationError(), "isJoi"), 400, "own text");
    });
  });

  describe("errors built on ErrorHandler", () => {
    /** An application's own class, which may share its name with a library error. */
    class AppError extends ErrorHandler {
      constructor(name: string, message = "Email is taken", statusCode = 422) {
        super(message, statusCode);
        this.name = name;
      }
    }

    it.each([
      "CastError",
      "ValidationError",
      "ZodError",
      "JsonWebTokenError",
      "TokenExpiredError",
      "NotBeforeError",
      "AxiosError",
      "SyntaxError",
      "AggregateError",
      "EmailTakenError",
    ])("keep their own status and message when named %s", (name) => {
      expectAnswer(new AppError(name), 422, "Email is taken");
    });

    it("do not have their errors map joined into the message", () => {
      const error = Object.assign(new AppError("ValidationError"), {
        errors: { email: { message: "joined" } },
      });

      expectAnswer(error, 422, "Email is taken");
    });

    it("are not taken for a failed axios call when they carry its fields", () => {
      const error = Object.assign(new AppError("AxiosError", "Billing is down", 503), {
        isAxiosError: true,
        response: { status: 404, statusText: "Not Found" },
      });

      expectAnswer(error, 503, "Billing is down");
    });

    it("are recognized when another loaded copy of the package made them", () => {
      // An application can load the ESM and the CJS build, which are two classes.
      const loaded: Array<typeof ErrorHandler> = [];
      jest.isolateModules(() => {
        loaded.push(
          jest.requireActual<{ default: typeof ErrorHandler }>("../src/ErrorHandler").default
        );
      });
      const [OtherErrorHandler] = loaded;
      expect(OtherErrorHandler).not.toBe(ErrorHandler);
      class CastError extends OtherErrorHandler {
        override name = "CastError";
      }
      const error = new CastError("Already booked", 409);
      expect(error).not.toBeInstanceOf(ErrorHandler);

      expectAnswer(error, 409, "Already booked");
      expect(handleCommonErrors(error)).toBeInstanceOf(ErrorHandler);
    });

    it("answer 500 when their status was changed to one that is not an error", () => {
      const error = Object.assign(new AppError("ValidationError"), { statusCode: 200 });

      expectAnswer(error, 500, "Email is taken");
    });

    it.each<Row>([
      ["name", () => hostile(new AppError("ValidationError"), "name"), 422, "Email is taken"],
      ["message", () => hostile(new AppError("ValidationError"), "message"), 422, "Unhandled server error"],
      ["statusCode, status is used",
        () => hostile(Object.assign(new AppError("ValidationError"), { status: 403 }), "statusCode"),
        403, "Email is taken"],
    ])("keep what can be read when a property throws (%s)", (_title, make, statusCode, message) => {
      expectAnswer(make(), statusCode, message);
    });
  });

  describe("recognizes a failed axios call by its isAxiosError flag", () => {
    const SERVICE_FAILED = "Error communicating with an external service";
    const NOT_FOUND = { status: 404, statusText: "Not Found" };
    /** `name` is that of the error axios wrapped, or "Error" before axios 0.27. */
    const axiosError = (name: string, properties: object = {}) =>
      Object.assign(new Error("raw text"), { name, isAxiosError: true }, properties);

    it.each<Row>([
      ["the upstream status passes through (before axios 0.27)",
        () => axiosError("Error", { response: NOT_FOUND }), 404, "raw text (Not Found)"],
      ["a status that axios copied from the response is not an assigned one",
        () => axiosError("Error", { status: 200, response: { status: 200 } }), 502, SERVICE_FAILED],
      ["the name of the error that axios wrapped does not decide",
        () => axiosError("AggregateError", { errors: [new Error("connect to db.internal")] }), 502, SERVICE_FAILED],
      ["the text of another wrapped error is sent with the upstream status",
        () => axiosError("TypeError", { status: 404, response: NOT_FOUND }), 404, "raw text (Not Found)"],
      ["the flag may be inherited, as in axios 0.27",
        () => Object.assign(Object.create({ isAxiosError: true }), { name: "Error", message: "raw text" }),
        502, SERVICE_FAILED],
      ["the text of a parser is not sent, because it can quote the body",
        () => axiosError("SyntaxError", { message: '"secret" is not valid JSON', response: NOT_FOUND }),
        404, `${SERVICE_FAILED} (Not Found)`],
      ["a statusCode that is not a number is not an assigned one",
        () => axiosError("Error", { statusCode: "503" }), 502, SERVICE_FAILED],
      ["a status that is not a number is not an assigned one",
        () => axiosError("Error", { status: "503" }), 502, SERVICE_FAILED],
      ["an unreadable response, statusCode and status count as missing",
        () => hostile(axiosError("Error"), "response", "statusCode", "status"), 502, SERVICE_FAILED],
      ["an assigned status is kept when the response cannot be read",
        () => hostile(axiosError("Error", { status: 503 }), "response"), 503, "raw text"],
      ["an error whose flag cannot be read is not one",
        () => hostile({ name: "Error", message: "m", statusCode: 404 }, "isAxiosError"), 404, "m"],
    ])("%s", (_title, make, statusCode, message) => {
      expectAnswer(make(), statusCode, message);
    });

    it.each<Row>([
      ["statusCode", () => axiosError("Error", { statusCode: 503 }), 503, "raw text"],
      ["statusCode, with a response",
        () => axiosError("Error", { statusCode: 503, response: NOT_FOUND }), 503, "raw text"],
      ["status, without a response", () => axiosError("Error", { status: 503 }), 503, "raw text"],
      ["status, different from the upstream one",
        () => axiosError("Error", { status: 503, response: NOT_FOUND }), 503, "raw text"],
      ["statusCode, under a name with its own row (SyntaxError)",
        () => axiosError("SyntaxError", { statusCode: 503, response: NOT_FOUND }),
        400, "Malformed JSON or invalid syntax"],
      ["status, under a name with its own row (SyntaxError)",
        () => axiosError("SyntaxError", { status: 503, response: { status: 200 } }),
        400, "Malformed JSON or invalid syntax"],
      ["statusCode, under a name with its own row (AggregateError)",
        () => axiosError("AggregateError", { statusCode: 503 }), 500, "Multiple errors occurred"],
    ])("leaves an error to the other rules when the application assigned a status (%s)",
      (_title, make, statusCode, message) => {
        expectAnswer(make(), statusCode, message);
      });

    it("does not look for an assigned status on an error named AxiosError", () => {
      expectAnswer(axiosError("AxiosError", { statusCode: 503 }), 502, SERVICE_FAILED);
      expectAnswer(
        axiosError("AxiosError", { status: 503, response: NOT_FOUND }),
        404,
        "raw text (Not Found)"
      );
    });

    it.each(["yes", 1, {}, false])("ignores the flag when it is %j instead of true", (flag) => {
      expectAnswer({ name: "Error", message: "m", isAxiosError: flag }, 500, "m");
    });

    it("answers a refused connection with the text of its code in the middleware", () => {
      const error = axiosError("Error", {
        code: "ECONNREFUSED",
        message: "connect ECONNREFUSED 127.0.0.1:5432",
      });
      expectAnswer(error, 502, SERVICE_FAILED);

      const json = jest.fn();
      const status = jest.fn(() => ({ json }));
      const next = jest.fn();
      errorMiddleware(error, {} as any, { headersSent: false, status } as any, next);

      expect(status.mock.calls).toEqual([[502]]);
      expect(json).toHaveBeenCalledTimes(1);
      expect(json.mock.calls[0][0]).toMatchObject({
        success: false,
        message: "Upstream network error",
        statusCode: 502,
        statusText: "Bad Gateway",
      });
      expect(next).not.toHaveBeenCalled();
    });
  });

  describe("reads lists and callable values the way it always has", () => {
    /** An array that also carries a named property, like a regular expression match. */
    const withNamedProperty = () =>
      Object.assign([{ message: "i" }], { extra: { message: "named" } });
    const withHiddenElement = () =>
      Object.defineProperty([], 0, { value: { message: "hidden" }, enumerable: false });
    const callable = (properties: object) => Object.assign(() => undefined, properties);

    it.each<Row>([
      ["ZodError: a named property of the list is not an issue",
        () => ({ name: "ZodError", issues: withNamedProperty() }), 400, "i"],
      ["AggregateError: a named property of the list is not an error",
        () => ({ name: "AggregateError", errors: withNamedProperty() }), 500, "i"],
      ["ZodError: a non-enumerable element counts",
        () => ({ name: "ZodError", issues: withHiddenElement() }), 400, "hidden"],
      ["AggregateError: a non-enumerable element counts",
        () => ({ name: "AggregateError", errors: withHiddenElement() }), 500, "hidden"],
      ["AggregateError: a hole is not an error",
        () => ({ name: "AggregateError", errors: Object.assign([], { 1: "x" }) }), 500, "x"],
      ["AggregateError: an explicit undefined is one",
        () => ({ name: "AggregateError", errors: [undefined, "x"] }), 500, "undefined; x"],
      ["AggregateError: an error with an empty message is left out, not printed as its name",
        () => ({ name: "AggregateError", errors: [new Error(""), new Error("x")] }), 500, "x"],
      ["AggregateError: an entry whose message is not text is printed itself",
        () => ({ name: "AggregateError", errors: [{ message: 5, toString: () => "job" }] }), 500, "job"],
      ["ZodError: an array-like object is not a list",
        () => ({ name: "ZodError", issues: { 0: { message: "x" }, length: 1 } }), 400, "Validation error"],
      ["AggregateError: an array-like object is not a list",
        () => ({ name: "AggregateError", errors: { 0: "x", length: 1 } }), 500, "Multiple errors occurred"],
      ["ValidationError: a callable entry is not an error",
        () => ({ name: "ValidationError", errors: { a: callable({ message: "hidden" }) } }), 400, "Validation error"],
      ["AggregateError: a callable entry is printed, its message is not used",
        () => ({ name: "AggregateError", errors: [callable({ message: "hidden", toString: () => "job" })] }), 500, "job"],
      ["ValidationError: errors may be callable",
        () => ({ name: "ValidationError", errors: callable({ a: { message: "A" } }) }), 400, "A"],
      ["AxiosError: response may be callable",
        () => ({ name: "AxiosError", message: "m", response: callable({ status: 404 }) }), 404, "m"],
    ])("%s", (_title, make, statusCode, message) => {
      expectAnswer(make(), statusCode, message);
    });
  });

  describe("text longer than a string can be", () => {
    const longest = "x".repeat(constants.MAX_STRING_LENGTH);

    it.each<Row>([
      ["CastError: path", () => ({ name: "CastError", path: longest }), 500, "Unexpected error occurred"],
      ["ZodError: joined issues",
        () => ({ name: "ZodError", issues: [{ message: longest }, { message: "x" }] }),
        500, "Unexpected error occurred"],
      ["AxiosError: message and status text",
        () => ({ name: "AxiosError", message: longest, response: { status: 404, statusText: "Not Found" } }),
        500, "Unexpected error occurred"],
    ])("answers a generic 500 instead of throwing (%s)", (_title, make, statusCode, message) => {
      expectAnswer(make(), statusCode, message);
    });
  });

  describe("a list whose length is not that of a real array", () => {
    /** Stops a synchronous endless loop, which Jest's own timeout cannot do. */
    function withHangGuard(run: () => void): void {
      runInNewContext("run()", { run }, { timeout: 10_000 });
    }

    function claiming(length: unknown): object {
      return new Proxy([{ message: "x" }], {
        get: (target, key) => (key === "length" ? length : Reflect.get(target, key)),
      });
    }

    it.each([Infinity, 2 ** 32])("is treated as empty when no array can be that long (%d)", (length) => {
      withHangGuard(() => {
        expectAnswer({ name: "ZodError", issues: claiming(length) }, 400, "Validation error");
        expectAnswer({ name: "AggregateError", errors: claiming(length) }, 500, "Multiple errors occurred");
      });
    });

    it("is rounded down when it is a fraction", () => {
      const issues = new Proxy([{ message: "first" }, { message: "second" }], {
        get: (target, key) => (key === "length" ? 1.5 : Reflect.get(target, key)),
      });
      expectAnswer({ name: "ZodError", issues }, 400, "first");
    });

    it("is converted to a number only once", () => {
      let conversions = 0;
      const length = {
        valueOf(): number {
          conversions += 1;
          return conversions === 1 ? 1 : Infinity;
        },
      };
      withHangGuard(() => {
        expectAnswer({ name: "ZodError", issues: claiming(length) }, 400, "x");
      });
      expect(conversions).toBe(1);
    });
  });
});
