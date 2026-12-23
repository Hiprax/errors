import express5, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
} from "express";
import express4 from "express4";
import request from "supertest";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { catchAsync, errorMiddleware, httpErrors } from "../src";

/**
 * Integration tests for `catchAsync` through a real Express router, run once
 * per supported Express major.
 *
 * Express 4 ignores a handler's return value, so a rejected promise from an
 * unwrapped async handler is an unhandled rejection and the request hangs;
 * Express 5's router forwards rejections itself. `catchAsync` matters most on
 * Express 4, so both majors run the same cases. Nothing is faked: each test
 * builds a real app with a single route, registers `errorMiddleware` last, and
 * asserts the wire-level response with `supertest`. Every request carries a
 * timeout, so an error that never reaches `next` fails fast instead of hanging.
 *
 * Handlers send constant payloads only; none writes a request-derived value
 * into a response.
 */

type ExpressFactory = typeof express5;

/** [label, factory, installed package directory under node_modules]. */
const MAJORS: ReadonlyArray<readonly [string, ExpressFactory, string]> = [
  ["Express 4", express4, "express4"],
  ["Express 5", express5, "express"],
];

const REQUEST_TIMEOUT_MS = 2000;

/** Reads the manifest of a package installed in this repository. */
function installedManifest(pkg: string): { name: string; version: string } {
  return JSON.parse(
    readFileSync(join(__dirname, "..", "node_modules", pkg, "package.json"), "utf8")
  );
}

/**
 * Builds an app whose only route is `GET path`, with `errorMiddleware`
 * registered last. An observer between the route and `errorMiddleware` records
 * every error that reaches `errorMiddleware`, so a test can assert which errors
 * (and how many) Express saw. The app is mounted in a host app of the
 * same major that records any error falling past the app's end, which would
 * otherwise reach Express's final handler: a second `next(err)` after the
 * route was answered lands there, skipping the first observer because the
 * router has already moved past it. Both observers forward errors unchanged.
 */
function buildApp(
  createApp: ExpressFactory,
  path: string,
  handler: RequestHandler
): { app: Express; errorsSeen: unknown[]; leaked: unknown[] } {
  const app = createApp();
  const errorsSeen: unknown[] = [];
  const observe: ErrorRequestHandler = (err, _req, _res, next) => {
    errorsSeen.push(err);
    next(err);
  };

  app.get(path, handler);
  app.use(observe);
  app.use(errorMiddleware);

  const host = createApp();
  const leaked: unknown[] = [];
  const recordLeak: ErrorRequestHandler = (err, _req, _res, next) => {
    leaked.push(err);
    next(err);
  };
  host.use(app);
  host.use(recordLeak);
  return { app: host, errorsSeen, leaked };
}

function get(app: Express, path: string) {
  return request(app).get(path).timeout(REQUEST_TIMEOUT_MS);
}

/**
 * Asserts the JSON error body `errorMiddleware` produces. `toMatchObject`
 * because outside production the body also carries `stack`. The content-type
 * check proves the library answered, not Express's default HTML handler.
 */
function expectErrorResponse(
  response: request.Response,
  statusCode: number,
  statusText: string,
  message: string
): void {
  expect(response.status).toBe(statusCode);
  expect(response.headers["content-type"]).toMatch(/^application\/json/);
  expect(response.body).toMatchObject({
    success: false,
    message,
    statusCode,
    statusText,
  });
}

describe("catchAsync integration harness", () => {
  it("runs the matrix against two different installed Express majors", () => {
    const express4Manifest = installedManifest("express4");
    const express5Manifest = installedManifest("express");

    expect(express4Manifest.name).toBe("express");
    expect(express4Manifest.version).toMatch(/^4\./);
    expect(express5Manifest.name).toBe("express");
    expect(express5Manifest.version).toMatch(/^5\./);

    // Each row's factory really is the major its label and package claim:
    // Express 5 removed `app.del()`, so an app built by the factory tells the
    // majors apart at runtime. The matrix cannot silently collapse to one.
    expect(express4).not.toBe(express5);
    expect(
      MAJORS.map(([label, createApp, pkg]) => [
        label,
        installedManifest(pkg).version.split(".")[0],
        typeof Reflect.get(createApp(), "del"),
      ])
    ).toEqual([
      ["Express 4", "4", "function"],
      ["Express 5", "5", "undefined"],
    ]);
  });

  // Positive control for the leak detector, so a `buildApp` that stopped
  // returning the host app cannot turn every `leaked` assertion into a no-op.
  // Once headers are sent, `errorMiddleware` delegates with `next(err)`, which
  // is exactly an error falling past it; Express's final handler then aborts
  // the half-written response.
  it.each(MAJORS)(
    "records an error that falls past errorMiddleware on %s",
    async (_label, createApp) => {
      const late = new Error("after headers");
      const { app, errorsSeen, leaked } = buildApp(createApp, "/late", (_req, res, next) => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.write("partial");
        next(late);
      });

      const outcome = await get(app, "/late").then(
        () => "completed",
        (err: { code?: unknown }) => err.code
      );

      expect(errorsSeen).toHaveLength(1);
      expect(errorsSeen[0]).toBe(late);
      expect(leaked).toHaveLength(1);
      expect(leaked[0]).toBe(late);
      // The final handler destroyed the socket; a request timeout would
      // reject with ECONNABORTED instead.
      expect(outcome).toBe("ECONNRESET");
    }
  );
});

describe.each(MAJORS)("catchAsync through real %s", (_label, createApp) => {
  it("answers an error thrown by an async handler with its status and JSON body", async () => {
    const thrown = httpErrors.notFound("no such thing");
    const { app, errorsSeen, leaked } = buildApp(
      createApp,
      "/missing",
      catchAsync(async () => {
        throw thrown;
      })
    );

    const response = await get(app, "/missing");

    expectErrorResponse(response, 404, "Not Found", "no such thing");
    expect(errorsSeen).toHaveLength(1);
    expect(errorsSeen[0]).toBe(thrown);
    expect(leaked).toEqual([]);
  });

  it("answers an Error thrown synchronously with 500 and its message", async () => {
    const thrown = new Error("sync boom");
    const { app, errorsSeen, leaked } = buildApp(
      createApp,
      "/sync",
      catchAsync(() => {
        throw thrown;
      })
    );

    const response = await get(app, "/sync");

    expectErrorResponse(response, 500, "Internal Server Error", "sync boom");
    expect(errorsSeen).toHaveLength(1);
    expect(errorsSeen[0]).toBe(thrown);
    expect(leaked).toEqual([]);
  });

  it("wraps a non-Error rejection in an Error before it reaches the error pipeline", async () => {
    const { app, errorsSeen, leaked } = buildApp(
      createApp,
      "/string",
      catchAsync(async () => {
        throw "plain reason";
      })
    );

    const response = await get(app, "/string");

    expectErrorResponse(
      response,
      500,
      "Internal Server Error",
      "Non-Error thrown/rejected: plain reason"
    );
    expect(errorsSeen).toHaveLength(1);
    expect(errorsSeen[0]).toBeInstanceOf(Error);
    expect((errorsSeen[0] as Error).message).toBe(
      "Non-Error thrown/rejected: plain reason"
    );
    expect(errorsSeen[0]).not.toBe("plain reason");
    expect(leaked).toEqual([]);
  });

  it("answers a rejection with a value String() cannot convert with the JSON error body", async () => {
    // A null-prototype object has no string form; building the wrapper's
    // message from it must not break the path to `next` (on Express 4 that
    // would be an orphan rejection and a hung request).
    const reason = Object.create(null) as object;
    const { app, errorsSeen, leaked } = buildApp(
      createApp,
      "/unprintable",
      catchAsync(async () => {
        throw reason;
      })
    );

    const response = await get(app, "/unprintable");

    expectErrorResponse(
      response,
      500,
      "Internal Server Error",
      "Non-Error thrown/rejected: [unprintable object]"
    );
    expect(errorsSeen).toHaveLength(1);
    expect(errorsSeen[0]).toBeInstanceOf(Error);
    expect((errorsSeen[0] as Error).message).toBe(
      "Non-Error thrown/rejected: [unprintable object]"
    );
    expect(errorsSeen[0]).not.toBe(reason);
    expect(leaked).toEqual([]);
  });

  it("answers a file system error of Node core with its own mapping", async () => {
    const { app, errorsSeen, leaked } = buildApp(
      createApp,
      "/file",
      catchAsync(async () => {
        await readFile(join(__dirname, "no-such-file"));
      })
    );

    const response = await get(app, "/file");

    expectErrorResponse(response, 404, "Not Found", "Resource not found");
    expect(errorsSeen).toHaveLength(1);
    expect(errorsSeen[0]).toMatchObject({ code: "ENOENT", syscall: "open" });
    // Jest runs this file in a vm context, whose Error is not the one of Node core.
    expect(errorsSeen[0] instanceof Error).toBe(false);
    expect(leaked).toEqual([]);
  });

  it("lets a successful async handler respond without touching the error pipeline", async () => {
    const { app, errorsSeen, leaked } = buildApp(
      createApp,
      "/ok",
      catchAsync(async (_req, res) => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        res.json({ ok: true });
      })
    );

    const response = await get(app, "/ok");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true });
    expect(response.body).not.toHaveProperty("success");
    expect(errorsSeen).toEqual([]);
    expect(leaked).toEqual([]);
  });

  it("lets a handler returning a then-only thenable respond without touching the error pipeline", async () => {
    const { app, errorsSeen, leaked } = buildApp(
      createApp,
      "/thenable",
      catchAsync((_req, res) => ({
        then(onFulfilled: (value: unknown) => void) {
          res.json({ ok: true });
          onFulfilled(undefined);
        },
      }))
    );

    const response = await get(app, "/thenable");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true });
    expect(response.body).not.toHaveProperty("success");
    expect(errorsSeen).toEqual([]);
    expect(leaked).toEqual([]);
  });

  it("forwards only the first error when a handler calls next(err) and then throws", async () => {
    const first = httpErrors.conflict("first");
    const { app, errorsSeen, leaked } = buildApp(
      createApp,
      "/twice",
      catchAsync((_req, _res, next) => {
        next(first);
        throw new Error("second");
      })
    );

    const response = await get(app, "/twice");

    expectErrorResponse(response, 409, "Conflict", "first");
    expect(response.body.message).not.toBe("second");
    expect(errorsSeen).toHaveLength(1);
    expect(errorsSeen[0]).toBe(first);
    expect(leaked).toEqual([]);
  });

  describe("decorated controller over an undecorated base", () => {
    const fromBase = httpErrors.badRequest("from base");
    const fromOwn = httpErrors.notFound("from own");
    const syncOwn = httpErrors.forbidden("sync own");

    class Base {
      async inherited() {
        throw fromBase;
      }
    }
    const originalInherited = Base.prototype.inherited;

    @catchAsync
    class Controller extends Base {
      async own() {
        throw fromOwn;
      }

      sync() {
        throw syncOwn;
      }
    }
    const controller = new Controller();

    it("routes an inherited async method's rejection without mutating the base class", async () => {
      const { app, errorsSeen, leaked } = buildApp(createApp, "/inherited", controller.inherited);

      const response = await get(app, "/inherited");

      expectErrorResponse(response, 400, "Bad Request", "from base");
      expect(errorsSeen).toHaveLength(1);
      expect(errorsSeen[0]).toBe(fromBase);
      expect(Base.prototype.inherited).toBe(originalInherited);
      expect(Object.prototype.hasOwnProperty.call(Controller.prototype, "inherited")).toBe(
        true
      );
      expect(controller.inherited).not.toBe(originalInherited);
      expect(leaked).toEqual([]);
    });

    it("routes an own async method's rejection", async () => {
      const { app, errorsSeen, leaked } = buildApp(createApp, "/own", controller.own);

      const response = await get(app, "/own");

      expectErrorResponse(response, 404, "Not Found", "from own");
      expect(errorsSeen).toHaveLength(1);
      expect(errorsSeen[0]).toBe(fromOwn);
      expect(leaked).toEqual([]);
    });

    it("routes an own sync method's throw", async () => {
      const { app, errorsSeen, leaked } = buildApp(createApp, "/sync-own", controller.sync);

      const response = await get(app, "/sync-own");

      expectErrorResponse(response, 403, "Forbidden", "sync own");
      expect(errorsSeen).toHaveLength(1);
      expect(errorsSeen[0]).toBe(syncOwn);
      expect(leaked).toEqual([]);
    });
  });

  describe("decorated controller over a decorated base", () => {
    const dbDown = httpErrors.serviceUnavailable("db down");

    @catchAsync
    class Base {}

    @catchAsync
    class Users extends Base {
      async show() {
        throw dbDown;
      }
    }
    const users = new Users();

    it("routes the subclass's own async method's rejection", async () => {
      const { app, errorsSeen, leaked } = buildApp(createApp, "/users", users.show);

      const response = await get(app, "/users");

      expectErrorResponse(response, 503, "Service Unavailable", "db down");
      expect(errorsSeen).toHaveLength(1);
      expect(errorsSeen[0]).toBe(dbDown);
      expect(leaked).toEqual([]);
    });
  });
});

// depd warns once per call site per module registry, and the then-only thenable
// case above runs on Express 5 too, so it could consume the warning first. The
// proof here is therefore the value the router was handed, a native promise; an
// empty list of deprecations alone would prove nothing.
describe("catchAsync return value through real Express 5", () => {
  it("hands the router a native Promise for a non-native thenable, so no Promise-like deprecation is logged", async () => {
    /**
     * A non-native thenable around a native promise. `then` never sends
     * anything itself, so whichever of `then` or `catch` the wrapper uses,
     * the response is sent exactly once, by the handler's own promise chain.
     */
    class Wrapper<T> implements PromiseLike<T> {
      constructor(private readonly p: Promise<T>) {}

      then<A = T, B = never>(
        onFulfilled?: ((value: T) => A | PromiseLike<A>) | null,
        onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null
      ): Wrapper<A | B> {
        return new Wrapper(this.p.then(onFulfilled, onRejected));
      }

      catch<B = never>(
        onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null
      ): Wrapper<T | B> {
        return this.then(undefined, onRejected);
      }
    }

    const deprecations: string[] = [];
    const listener = (warning: Error) => {
      deprecations.push(warning.message);
    };
    process.on("deprecation", listener);
    try {
      const wrapped = catchAsync((_req, res) => {
        const p = Promise.resolve().then(() => {
          res.json({ ok: true });
        });
        return new Wrapper(p);
      });
      // Records exactly what the router receives, so the test also proves the
      // value is a native promise rather than merely not deprecated (returning
      // `undefined` would avoid the deprecation too).
      const handedToRouter: unknown[] = [];
      const { app, errorsSeen, leaked } = buildApp(express5, "/wrapped", (req, res, next) => {
        const returned = wrapped(req, res, next);
        handedToRouter.push(returned);
        return returned;
      });

      const response = await get(app, "/wrapped");

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ ok: true });
      expect(handedToRouter).toHaveLength(1);
      expect(handedToRouter[0]).toBeInstanceOf(Promise);
      expect((handedToRouter[0] as Promise<unknown>).constructor).toBe(Promise);
      expect(handedToRouter[0]).not.toBeInstanceOf(Wrapper);
      expect(errorsSeen).toEqual([]);
      expect(leaked).toEqual([]);
      expect(deprecations).toEqual([]);
    } finally {
      process.off("deprecation", listener);
    }
  });
});
