import express5, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
  type Response,
} from "express";
import express4 from "express4";
import request from "supertest";
import { statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { createErrorMiddleware, ErrorHandler, errorMiddleware } from "../src";

/**
 * Integration tests for `errorMiddleware`, run once per supported Express major:
 * what it does with a response the failed handler had already started to
 * describe, how it answers an application's own error classes, and what a logging
 * middleware registered before it receives.
 *
 * `res.json()` keeps a `Content-Type` that is already set, and Node sends every
 * header it was given, so the headers of the body the handler meant to send
 * would otherwise travel with the JSON error. Express and the connection are
 * real: each test builds an app with one route and asserts the wire-level
 * response with `supertest`. Every request carries a timeout, so a response that
 * is never sent fails fast instead of hanging.
 *
 * Handlers send constant messages only; none writes a request-derived value
 * into a response.
 */

type ExpressFactory = typeof express5;

const MAJORS: ReadonlyArray<readonly [string, ExpressFactory]> = [
  ["Express 4", express4],
  ["Express 5", express5],
];

const REQUEST_TIMEOUT_MS = 2000;

const JSON_TYPE = "application/json; charset=utf-8";
const HTML_MESSAGE = "<script>alert(1)</script>";
const LAST_MODIFIED = "Wed, 21 Oct 2015 07:28:00 GMT";

/** A real file whose own type is not JSON, so a JSON type is the middleware's. */
const FILE_ROOT = join(__dirname, "..");
const FILE_NAME = "README.md";

/** Builds an app whose only route is `GET /`, with `middleware` registered last. */
function buildApp(
  createApp: ExpressFactory,
  handler: RequestHandler,
  middleware: ErrorRequestHandler = errorMiddleware
): Express {
  const app = createApp();
  app.get("/", handler);
  app.use(middleware);
  return app;
}

function get(app: Express, headers: Record<string, string> = {}) {
  return request(app).get("/").set(headers).timeout(REQUEST_TIMEOUT_MS);
}

const sendFile: RequestHandler = (_req, res) => {
  res.sendFile(FILE_NAME, { root: FILE_ROOT });
};

/** What a CSV download sets before it reads its data. */
function describeDownload(res: Response): void {
  res.attachment("a.csv");
  res.setHeader("Content-Encoding", "gzip");
  res.setHeader("Content-Range", "bytes 0-1/2");
  res.setHeader("ETag", '"x"');
  res.setHeader("Last-Modified", LAST_MODIFIED);
}

/** Resolves after the immediates that are already queued have run. */
function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Asserts the error body, which also proves that the client could read it.
 * `toMatchObject` because outside production the body also carries `stack`.
 */
function expectErrorBody(
  response: request.Response,
  statusCode: number,
  statusText: string,
  message: string
): void {
  expect(response.status).toBe(statusCode);
  expect(response.body).toMatchObject({
    success: false,
    message,
    statusCode,
    statusText,
  });
}

it("runs the cases against two different Express majors", () => {
  // Express 5 removed `app.del()`, so it tells the majors apart at runtime.
  expect(
    MAJORS.map(([label, createApp]) => [
      label,
      typeof Reflect.get(createApp(), "del"),
    ])
  ).toEqual([
    ["Express 4", "function"],
    ["Express 5", "undefined"],
  ]);
});

describe.each(MAJORS)("errorMiddleware after a failed handler on %s", (_label, createApp) => {
  describe("content type", () => {
    it("answers JSON when the handler had already chosen HTML", async () => {
      const app = buildApp(createApp, (_req, res) => {
        res.type("html");
        throw new ErrorHandler(HTML_MESSAGE, 400);
      });

      const response = await get(app);

      expect(response.headers["content-type"]).toBe(JSON_TYPE);
      expectErrorBody(response, 400, "Bad Request", HTML_MESSAGE);
    });

    it("answers JSON when the HTML branch of res.format() fails", async () => {
      const app = buildApp(createApp, (_req, res) => {
        res.format({
          html() {
            throw new ErrorHandler(HTML_MESSAGE, 400);
          },
        });
      });

      const response = await get(app, { Accept: "text/html" });

      expect(response.headers["content-type"]).toBe(JSON_TYPE);
      expectErrorBody(response, 400, "Bad Request", HTML_MESSAGE);
    });

    it("answers JSON when server errors are redacted in production", async () => {
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      try {
        const app = buildApp(
          createApp,
          (_req, res) => {
            res.type("html");
            throw new ErrorHandler(HTML_MESSAGE, 503);
          },
          createErrorMiddleware({ exposeServerErrors: false })
        );

        const response = await get(app);

        expect(response.headers["content-type"]).toBe(JSON_TYPE);
        // The whole body: neither the message nor a stack is in it.
        expect(response.body).toEqual({
          success: false,
          message: "Service Unavailable",
          statusCode: 503,
          statusText: "Service Unavailable",
        });
      } finally {
        process.env.NODE_ENV = originalEnv;
      }
    });

    it.each([
      ["application/problem+json", "application/problem+json", []],
      ["Application/Problem+JSON", "application/problem+json", []],
      [
        'application/vnd.api+json;version=1; ext="https://example.com/a b"',
        "application/vnd.api+json",
        ['ext="https://example.com/a b"', "version=1"],
      ],
      [
        "application/problem+json ; ext = 1 ; version=2",
        "application/problem+json",
        ["ext=1", "version=2"],
      ],
    ])("keeps the JSON type %s", async (preset, type, parameters) => {
      const app = buildApp(createApp, (_req, res) => {
        res.setHeader("Content-Type", preset);
        throw new ErrorHandler("invalid name", 422);
      });

      const response = await get(app);

      // Express adds the charset; where it puts it depends on its version.
      const [sentType, ...sentParameters] =
        response.headers["content-type"].split("; ");
      expect(sentType).toBe(type);
      expect(sentParameters.sort()).toEqual(["charset=utf-8", ...parameters]);
      expectErrorBody(response, 422, "Unprocessable Content", "invalid name");
    });

    it.each([
      "application/json, text/html",
      "application/json; charset=utf-8, text/html",
      "application/jsonx",
      "application/x-ndjson",
      "text/json",
      "application/xhtml+xml",
      "text/html; note=application/json",
      'application/json; a="b, text/html"',
      // Express's parser can reject these, and then no JSON is sent.
      "application/json;",
      "application/json;\tcharset=utf-8",
      'application/json; a="\t"',
      'application/json; a="b\\"',
    ])("replaces the type %j", async (preset) => {
      const app = buildApp(createApp, (_req, res) => {
        res.setHeader("Content-Type", preset);
        throw new ErrorHandler("invalid name", 422);
      });

      const response = await get(app);

      expect(response.headers["content-type"]).toBe(JSON_TYPE);
      expectErrorBody(response, 422, "Unprocessable Content", "invalid name");
    });
  });

  describe("headers of the body the handler meant to send", () => {
    it("drops the headers of a download that failed", async () => {
      const app = buildApp(createApp, (_req, res) => {
        describeDownload(res);
        throw new ErrorHandler("export failed", 500);
      });

      const response = await get(app);

      expectErrorBody(response, 500, "Internal Server Error", "export failed");
      expect(response.headers["content-type"]).toBe(JSON_TYPE);
      expect(response.headers).not.toHaveProperty("content-disposition");
      expect(response.headers).not.toHaveProperty("content-encoding");
      expect(response.headers).not.toHaveProperty("content-range");
      expect(response.headers).not.toHaveProperty("last-modified");
      // Express's own weak ETag for the error body, not the resource's.
      expect(response.headers.etag).toMatch(/^W\/"/);
    });

    it("keeps language, cache, cookie, CORS, security and custom headers", async () => {
      const app = buildApp(createApp, (_req, res) => {
        describeDownload(res);
        res.setHeader("Content-Language", "fr");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Vary", "Accept-Language");
        res.setHeader("X-Request-Id", "req-1");
        res.setHeader("Access-Control-Allow-Origin", "https://app.example");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.cookie("sid", "abc");
        throw new ErrorHandler("export failed", 500);
      });

      const response = await get(app);

      expectErrorBody(response, 500, "Internal Server Error", "export failed");
      expect(response.headers).toMatchObject({
        "content-language": "fr",
        "cache-control": "no-store",
        vary: "Accept-Language",
        "x-request-id": "req-1",
        "access-control-allow-origin": "https://app.example",
        "x-content-type-options": "nosniff",
        "set-cookie": ["sid=abc; Path=/"],
      });
      expect(response.headers).not.toHaveProperty("content-disposition");
    });

    it.each<[string, Record<string, string>]>([
      ["Transfer-Encoding", { "Transfer-Encoding": "chunked" }],
      ["Trailer", { Trailer: "X-Sum" }],
      [
        "Transfer-Encoding and Trailer",
        { "Transfer-Encoding": "chunked", Trailer: "X-Sum" },
      ],
    ])("frames the error itself when the handler had set %s", async (_name, preset) => {
      const app = buildApp(createApp, (_req, res) => {
        res.set(preset);
        throw new ErrorHandler("stream failed", 500);
      });

      const response = await get(app);

      expectErrorBody(response, 500, "Internal Server Error", "stream failed");
      expect(response.headers).not.toHaveProperty("transfer-encoding");
      expect(response.headers).not.toHaveProperty("trailer");
      expect(response.headers["content-length"]).toBe(
        String(Buffer.byteLength(response.text))
      );
    });
  });

  describe("validators of the current version", () => {
    function failWithValidators(statusCode: number): Express {
      return buildApp(createApp, (_req, res) => {
        res.setHeader("ETag", '"v7"');
        res.setHeader("Last-Modified", LAST_MODIFIED);
        throw new ErrorHandler("no update", statusCode);
      });
    }

    it.each([
      [409, "Conflict"],
      [412, "Precondition Failed"],
      [428, "Precondition Required"],
    ])("keeps ETag and Last-Modified on %i", async (statusCode, statusText) => {
      const response = await get(failWithValidators(statusCode));

      expectErrorBody(response, statusCode, statusText, "no update");
      expect(response.headers.etag).toBe('"v7"');
      expect(response.headers["last-modified"]).toBe(LAST_MODIFIED);
    });

    it.each([
      [404, "Not Found"],
      [500, "Internal Server Error"],
    ])("drops ETag and Last-Modified on %i", async (statusCode, statusText) => {
      const response = await get(failWithValidators(statusCode));

      expectErrorBody(response, statusCode, statusText, "no update");
      expect(response.headers.etag).toMatch(/^W\/"/);
      expect(response.headers).not.toHaveProperty("last-modified");
    });

    it("drops ETag when err.code turns a 412 into a 404", async () => {
      const app = buildApp(createApp, (_req, res) => {
        res.setHeader("ETag", '"v7"');
        throw Object.assign(new ErrorHandler("no update", 412), {
          code: "ENOENT",
        });
      });

      const response = await get(app);

      expectErrorBody(response, 404, "Not Found", "Resource not found");
      expect(response.headers.etag).toMatch(/^W\/"/);
    });
  });

  describe("res.sendFile() failures", () => {
    it("keeps the real size on a 416 and drops the validators of the file", async () => {
      const app = buildApp(createApp, sendFile);
      const file = await get(app);

      const response = await get(app, { Range: "bytes=99999999-" });

      expect(file.headers["content-type"]).not.toMatch(/json/);
      expect(response.headers["content-type"]).toBe(JSON_TYPE);
      expectErrorBody(
        response,
        416,
        "Range Not Satisfiable",
        "Range Not Satisfiable"
      );
      expect(response.headers["content-range"]).toBe(
        `bytes */${statSync(join(FILE_ROOT, FILE_NAME)).size}`
      );
      expect(response.headers).not.toHaveProperty("last-modified");
      expect(file.headers.etag).toBeDefined();
      expect(response.headers.etag).toBeDefined();
      expect(response.headers.etag).not.toBe(file.headers.etag);
    });

    it("keeps the validators of the file on a 412", async () => {
      const app = buildApp(createApp, sendFile);
      const file = await get(app);

      const response = await get(app, { "If-Match": '"nope"' });

      expect(response.headers["content-type"]).toBe(JSON_TYPE);
      expectErrorBody(
        response,
        412,
        "Precondition Failed",
        "Precondition Failed"
      );
      expect(file.status).toBe(200);
      expect(file.headers.etag).toBeDefined();
      expect(file.headers["last-modified"]).toBeDefined();
      expect(response.headers.etag).toBe(file.headers.etag);
      expect(response.headers["last-modified"]).toBe(
        file.headers["last-modified"]
      );
    });
  });

  it("sends the reason phrase of the error status, not one the handler had set", async () => {
    const app = buildApp(createApp, (_req, res) => {
      res.statusMessage = "Created";
      throw new ErrorHandler("insert failed", 500);
    });

    const response = await get(app);

    // supertest does not type the underlying Node response.
    const { res } = response as unknown as { res: IncomingMessage };
    expect(res.statusMessage).toBe("Internal Server Error");
    expectErrorBody(response, 500, "Internal Server Error", "insert failed");
  });
});

describe.each(MAJORS)("errorMiddleware with an application's own error class on %s", (_label, createApp) => {
  /** Shares its name with the error Mongoose, Joi and Yup throw. */
  class ValidationError extends ErrorHandler {
    readonly errors = { email: { message: "joined" } };
    constructor() {
      super("Email is taken", 422);
      this.name = "ValidationError";
    }
  }

  it("answers with the status and message of the class", async () => {
    const app = buildApp(createApp, () => {
      throw new ValidationError();
    });

    const response = await get(app);

    expectErrorBody(response, 422, "Unprocessable Content", "Email is taken");
  });

  it("still lets a known err.code decide", async () => {
    const app = buildApp(createApp, () => {
      throw Object.assign(new ValidationError(), { code: "ENOENT" });
    });

    const response = await get(app);

    expectErrorBody(response, 404, "Not Found", "Resource not found");
  });
});

describe.each(MAJORS)("a logging middleware before errorMiddleware on %s", (_label, createApp) => {
  /**
   * The recipe of the README section "Logging errors", around a logger that
   * records its calls.
   */
  function buildLoggedApp(handler: RequestHandler): {
    app: Express;
    logged: unknown[][];
  } {
    const logger = { error: jest.fn() };
    const logErrors: ErrorRequestHandler = (err, req, _res, next) => {
      logger.error({ err, method: req.method, url: req.originalUrl });
      next(err);
    };

    const app = createApp();
    app.get("/", handler);
    app.use(logErrors);
    app.use(createErrorMiddleware({ exposeServerErrors: false }));
    return { app, logged: logger.error.mock.calls };
  }

  /** One call, with the very object the handler threw: a copy would not pass. */
  function expectLoggedOnce(logged: unknown[][], thrown: Error): void {
    expect(logged).toEqual([[{ err: thrown, method: "GET", url: "/" }]]);
    expect((logged[0][0] as { err: unknown }).err).toBe(thrown);
  }

  it("logs the original error once while production clients get only the status text", async () => {
    const thrown = new Error("no route to db.internal");
    const originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    // Where Express prints an error that no middleware answered.
    const printed = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { app, logged } = buildLoggedApp(() => {
        throw thrown;
      });

      const response = await get(app);

      expect(response.status).toBe(500);
      // The whole body: neither the message nor a stack is in it.
      expect(response.body).toEqual({
        success: false,
        message: "Internal Server Error",
        statusCode: 500,
        statusText: "Internal Server Error",
      });
      expect(response.text).not.toContain("db.internal");
      expectLoggedOnce(logged, thrown);
      // Express's router and its final handler each defer by one event-loop turn,
      // so the client can have the response before Express would print.
      await nextTurn();
      await nextTurn();
      expect(printed).not.toHaveBeenCalled();
    } finally {
      printed.mockRestore();
      process.env.NODE_ENV = originalEnv;
    }
  });

  it("logs the original error once when the response has already started, and the client sees the connection reset", async () => {
    const thrown = new Error("stream failed");
    const { app, logged } = buildLoggedApp((_req, res) => {
      res.write("partial");
      throw thrown;
    });

    const outcome = await get(app).then(
      () => "completed",
      (err: { code?: unknown }) => err.code
    );

    // A request that hangs would reject with ECONNABORTED instead.
    expect(outcome).toBe("ECONNRESET");
    expectLoggedOnce(logged, thrown);
  });
});
