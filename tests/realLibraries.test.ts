import axios, { type AxiosError, type AxiosRequestConfig } from "axios";
import Joi from "joi";
import jwt from "jsonwebtoken";
import * as yup from "yup";
import { z } from "zod";
import { z as zMini } from "zod/mini";
import { z as z3 } from "zod/v3";
import { parse as parseWithCore } from "zod/v4/core";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import {
  createServer as createNetServer,
  type AddressInfo,
  type Server,
  type Socket,
} from "node:net";
import { join, sep } from "node:path";
import { ErrorHandler, errorMiddleware, handleCommonErrors } from "../src";

/**
 * Contract tests for `handleCommonErrors` against errors that the real
 * libraries raise. The unit tests build look-alikes by hand, which can only
 * repeat what their author believed about a library. Here the library itself
 * throws, so a renamed error or a moved property turns a test red.
 *
 * Each mapping test asserts the real `name` first, which tells a change in the
 * library apart from a change in the mapper. Nothing depends on the host:
 * servers listen on a free loopback port, axios is called with `proxy: false`
 * so that a proxy variable cannot redirect it, and tokens are checked against
 * a fixed time instead of the clock.
 */

const REQUEST_TIMEOUT_MS = 2000;

const NODE_MODULES = join(__dirname, "..", "node_modules");

/** [entry point, tested major, name of one export, that export as imported above]. */
const LIBRARIES: ReadonlyArray<readonly [string, number, string, unknown]> = [
  ["axios", 1, "get", axios.get],
  ["joi", 17, "object", Joi.object],
  ["jsonwebtoken", 9, "verify", jwt.verify],
  ["yup", 1, "object", yup.object],
  ["zod", 4, "object", z.object],
  ["zod/mini", 4, "object", zMini.object],
  ["zod/v3", 4, "object", z3.object],
  ["zod/v4/core", 4, "parse", parseWithCore],
];

/** Returns what `fn` throws or rejects with; fails when it does neither. */
async function caught(fn: () => unknown): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the call to throw, but it returned");
}

/** Asserts the status, message and cause `error` maps to; returns the mapped error. */
function expectMapped(error: unknown, statusCode: number, message: string): ErrorHandler {
  const mapped = handleCommonErrors(error);
  expect(mapped).toBeInstanceOf(ErrorHandler);
  expect(mapped.message).toBe(message);
  expect(mapped.statusCode).toBe(statusCode);
  expect(mapped.cause).toBe(error);
  return mapped;
}

/**
 * Runs `run` with the origin of `server`, which listens on a free loopback
 * port. Sockets still open at the end are destroyed, because `close()` waits
 * for connections that are in use or, on older Node versions, kept alive.
 */
async function withServer(
  server: Server,
  run: (origin: string) => Promise<void>
): Promise<void> {
  const sockets = new Set<Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`);
  } finally {
    const closed = once(server, "close");
    server.close();
    for (const socket of sockets) socket.destroy();
    await closed;
  }
}

describe("the libraries under test", () => {
  it.each(LIBRARIES)("%s is the installed package, major %i", (entry, major, member, imported) => {
    const [name] = entry.split("/");
    const manifest = JSON.parse(
      readFileSync(join(NODE_MODULES, name, "package.json"), "utf8")
    );

    expect(manifest.name).toBe(name);
    expect(Number.parseInt(manifest.version, 10)).toBe(major);
    // A mock leaves the manifest untouched, so check what was imported as well.
    expect(require.resolve(entry).startsWith(join(NODE_MODULES, name) + sep)).toBe(true);
    expect(typeof imported).toBe("function");
    expect(imported).toBe(jest.requireActual(entry)[member]);
  });
});

describe("handleCommonErrors with errors from jsonwebtoken", () => {
  const KEY = "test-key";
  /** The time every token is checked against, in seconds. */
  const NOW = 1_700_000_000;

  const sign = (claims: object) => jwt.sign(claims, KEY, { noTimestamp: true });

  it.each([
    ["a malformed token", "JsonWebTokenError", "not-a-token"],
    ["an expired token", "TokenExpiredError", sign({ exp: NOW - 1 })],
    ["a token that is not active yet", "NotBeforeError", sign({ nbf: NOW + 1 })],
  ])("answers 401 with the fixed message for %s", async (_label, name, token) => {
    const error = await caught(() => jwt.verify(token, KEY, { clockTimestamp: NOW }));

    expect(error).toHaveProperty("name", name);
    expectMapped(error, 401, "JSON Web Token is invalid or expired. Please try again");
  });
});

describe("handleCommonErrors with errors from zod", () => {
  it("answers 400 with every issue message, in order, for zod 4", async () => {
    const schema = z.object({
      email: z.email("Email is invalid"),
      age: z.number("Age must be a number"),
    });

    const error = await caught(() => schema.parse({ email: "nobody", age: "old" }));

    expect(error).toHaveProperty("name", "ZodError");
    expectMapped(error, 400, "Email is invalid, Age must be a number");
  });

  it("answers 400 with the issue message for zod/v3", async () => {
    const schema = z3.object({ name: z3.string().min(3, "Name is too short") });

    const error = await caught(() => schema.parse({ name: "x" }));

    expect(error).toHaveProperty("name", "ZodError");
    expectMapped(error, 400, "Name is too short");
  });

  const INVALID = { email: "nobody", age: "old" };

  it.each<[entry: string, parse: () => unknown]>([
    ["zod/mini",
      () => zMini
        .object({ email: zMini.email("Email is invalid"), age: zMini.number("Age must be a number") })
        .parse(INVALID)],
    ["zod/v4/core",
      () => parseWithCore(
        z.object({ email: z.email("Email is invalid"), age: z.number("Age must be a number") }),
        INVALID
      )],
  ])("answers 400 with the issue messages, not the JSON dump in message, for %s", async (_entry, parse) => {
    const error = await caught(parse);

    expect(error).toHaveProperty("name", "$ZodError");
    expect(JSON.parse((error as Error).message)).toHaveLength(2);
    expectMapped(error, 400, "Email is invalid, Age must be a number");
  });
});

describe("handleCommonErrors with errors from joi", () => {
  const SCHEMA = Joi.object({ a: Joi.string(), b: Joi.number(), password: Joi.any() });
  const NOT_A_STRING = '"a" must be a string';

  it("answers 400 with the text of the failed field", async () => {
    const error = await caught(() => SCHEMA.validateAsync({ a: 1 }));

    expect(error).toMatchObject({ name: "ValidationError", isJoi: true, message: NOT_A_STRING });
    expectMapped(error, 400, NOT_A_STRING);
  });

  it("answers 400 with every text, in order, when all fields are checked", async () => {
    const error = await caught(() =>
      SCHEMA.validateAsync({ a: 1, b: "x" }, { abortEarly: false })
    );

    expect(error).toHaveProperty("name", "ValidationError");
    expectMapped(error, 400, `${NOT_A_STRING}, "b" must be a number`);
  });

  it("repeats a custom text that two fields share", async () => {
    const schema = SCHEMA.messages({ "string.base": "Bad value", "number.base": "Bad value" });

    const error = await caught(() => schema.validateAsync({ a: 1, b: "x" }, { abortEarly: false }));

    expect(error).toHaveProperty("name", "ValidationError");
    expectMapped(error, 400, "Bad value, Bad value");
  });

  it("does not send the text the application put in front (Joi.attempt)", async () => {
    const error = await caught(() => Joi.attempt({ a: 1 }, SCHEMA, "Order 7:"));

    expect(error).toMatchObject({ name: "ValidationError", message: `Order 7: ${NOT_A_STRING}` });
    expectMapped(error, 400, NOT_A_STRING);
  });

  describe("when Joi.assert put the validated value in the message", () => {
    const VALUE = { a: 1, password: "hunter2" };
    const UNTITLED = SCHEMA.messages({ "string.base": "" });

    it.each<[title: string, fail: () => unknown, message: string]>([
      ["", () => Joi.assert(VALUE, SCHEMA), NOT_A_STRING],
      [" with a text in front", () => Joi.assert(VALUE, SCHEMA, "Order 7:"), NOT_A_STRING],
      [" and the field has an empty text", () => Joi.assert(VALUE, UNTITLED), "Validation error"],
    ])("answers without the value%s", async (_title, fail, message) => {
      const error = await caught(fail);

      expect(error).toHaveProperty("name", "ValidationError");
      expect((error as Error).message).toContain("hunter2");
      expectMapped(error, 400, message);
    });

    it("keeps the value out of the whole production response of errorMiddleware", async () => {
      const error = await caught(() => Joi.assert(VALUE, SCHEMA));
      expect(error).toHaveProperty("name", "ValidationError");
      expect((error as Error).message).toContain("hunter2");
      const json = jest.fn();
      const status = jest.fn(() => ({ json }));
      const nodeEnv = process.env.NODE_ENV;
      // Outside production, the response also has the original stack.
      process.env.NODE_ENV = "production";
      try {
        errorMiddleware(error, {} as any, { headersSent: false, status } as any, jest.fn());
      } finally {
        process.env.NODE_ENV = nodeEnv;
      }

      expect(status.mock.calls).toEqual([[400]]);
      expect(json.mock.calls).toEqual([
        [{ success: false, message: NOT_A_STRING, statusCode: 400, statusText: "Bad Request" }],
      ]);
    });
  });
});

describe("handleCommonErrors with errors from yup", () => {
  it("answers 400 with every text, in order", async () => {
    const schema = yup.object({
      a: yup.string().required("A is required"),
      b: yup.number().required("B is required"),
    });

    const error = await caught(() => schema.validate({}, { abortEarly: false }));

    // With more than one failed field, Yup's own message only counts them.
    expect(error).toMatchObject({ name: "ValidationError", message: "2 errors occurred" });
    expectMapped(error, 400, "A is required, B is required");
  });

  it("answers 400 with the text of the first failed field", async () => {
    const schema = yup.object({ a: yup.string().required("A is required") });

    const error = await caught(() => schema.validate({}));

    expect(error).toHaveProperty("name", "ValidationError");
    expectMapped(error, 400, "A is required");
  });

  it("does not print a text that is an object, such as a translation key", async () => {
    const required = (key: string) => yup.string().required({ key });

    const one = await caught(() => yup.object({ a: required("r") }).validate({}));
    const two = await caught(() =>
      yup.object({ a: required("r"), b: required("s") }).validate({}, { abortEarly: false })
    );

    expect(one).toMatchObject({ name: "ValidationError", errors: [{ key: "r" }] });
    expect(two).toMatchObject({ name: "ValidationError", errors: [{ key: "r" }, { key: "s" }] });
    expectMapped(one, 400, "Validation error");
    expectMapped(two, 400, "2 errors occurred");
  });
});

describe("handleCommonErrors with errors from axios", () => {
  const SERVICE_FAILED = "Error communicating with an external service";

  /** The error of a real `GET` that no proxy variable can redirect. */
  const failedGet = (url: string, config: AxiosRequestConfig = {}) =>
    caught(() => axios.get(url, { proxy: false, timeout: REQUEST_TIMEOUT_MS, ...config }));

  it("passes an upstream 404 through without the upstream body", async () => {
    const upstream = createServer((_req, res) => {
      res.statusCode = 404;
      res.end("secret");
    });

    await withServer(upstream, async (origin) => {
      const error = await failedGet(origin);

      expect(error).toHaveProperty("name", "AxiosError");
      expect((error as AxiosError).response?.data).toBe("secret");
      const mapped = expectMapped(
        error,
        404,
        "Request failed with status code 404 (Not Found)"
      );
      expect(mapped.message).not.toContain("secret");
    });
  });

  it("adds the upstream status text when the body of an upstream 404 cannot be decompressed", async () => {
    const upstream = createServer((_req, res) => {
      res.writeHead(404, { "Content-Encoding": "gzip" });
      res.end("not gzip");
    });

    await withServer(upstream, async (origin) => {
      const error = await failedGet(origin);

      // axios keeps the name and code of the zlib error and attaches the response.
      expect(error).toMatchObject({
        name: "Error",
        isAxiosError: true,
        code: "Z_DATA_ERROR",
        status: 404,
        response: { status: 404, statusText: "Not Found" },
      });
      const { message } = error as AxiosError;
      expect(message).not.toBe("");
      expectMapped(error, 404, `${message} (Not Found)`);
    });
  });

  /** Answers every connection with bytes that are not HTTP. */
  function createGarbageServer(): Server {
    return createNetServer((socket) => {
      // Without a listener, a reset by the client would be an uncaught exception.
      socket.on("error", () => undefined);
      socket.once("data", () => socket.end("garbage"));
    });
  }

  /** Runs `use` with the error of a call to a server that does not speak HTTP. */
  async function withGarbageError(use: (error: AxiosError) => void): Promise<void> {
    await withServer(createGarbageServer(), async (origin) => {
      const error = await failedGet(origin);

      // axios keeps the name of the parser's error, so only the flag tells.
      expect(error).toMatchObject({
        name: "Error",
        isAxiosError: true,
        code: expect.stringMatching(/^HPE_/),
      });
      expect(error).not.toHaveProperty("response");
      expect(error).not.toHaveProperty("status");
      expect(error).not.toHaveProperty("statusCode");
      use(error as AxiosError);
    });
  }

  it("answers 502 without the raw text when the upstream does not speak HTTP", async () => {
    await withGarbageError((error) => {
      expect(error.message).toMatch(/^Parse Error/);
      const mapped = expectMapped(error, 502, SERVICE_FAILED);
      expect(mapped.message).not.toContain(error.message);
    });
  });

  it("answers 502 without the host name when it cannot be resolved", async () => {
    const error = await failedGet("http://db.internal/", {
      // Stands in for DNS, which a test must not use.
      lookup: (_name: string, _options: object, done: (error: Error, address: string) => void) =>
        done(Object.assign(new Error("getaddrinfo ENOTFOUND db.internal"), { code: "ENOTFOUND" }), ""),
    });

    expect(error).toMatchObject({ name: "Error", isAxiosError: true, code: "ENOTFOUND" });
    expect((error as AxiosError).message).toContain("db.internal");
    const mapped = expectMapped(error, 502, SERVICE_FAILED);
    expect(mapped.message).not.toContain("db.internal");
  });

  it.each(["statusCode", "status"])("keeps a %s that the application assigned", async (key) => {
    await withGarbageError((error) => {
      Object.assign(error, { [key]: 503 });

      expectMapped(error, 503, error.message);
    });
  });

  it("answers 502 for a request aborted before it starts", async () => {
    await withServer(createGarbageServer(), async (origin) => {
      const error = await failedGet(origin, { signal: AbortSignal.abort() });

      expect(error).toMatchObject({ name: "CanceledError", isAxiosError: true });
      expectMapped(error, 502, SERVICE_FAILED);
    });
  });

  it.each([
    [200, 502, SERVICE_FAILED],
    [404, 404, `${SERVICE_FAILED} (Not Found)`],
    [500, 500, `${SERVICE_FAILED} (Internal Server Error)`],
  ])(
    "does not blame the client or quote the body for broken JSON with status %i",
    async (upstreamStatus, statusCode, message) => {
      const upstream = createServer((_req, res) => {
        res.statusCode = upstreamStatus;
        res.end("secret");
      });

      await withServer(upstream, async (origin) => {
        const error = await failedGet(origin, {
          responseType: "json",
          transitional: { silentJSONParsing: false },
        });

        expect(error).toMatchObject({
          name: "SyntaxError",
          isAxiosError: true,
          response: { status: upstreamStatus },
        });
        // The parser's own text, which quotes the body from Node 20 on.
        expect((error as AxiosError).message).toMatch(/^Unexpected token/);
        expectMapped(error, statusCode, message);
      });
    }
  );
});
