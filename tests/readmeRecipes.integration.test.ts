import express5, {
  type ErrorRequestHandler,
  type Express,
  type Request,
  type Response,
} from "express";
import express4 from "express4";
import request from "supertest";
import { catchAsync, errorMiddleware, httpErrors } from "../src";

/**
 * The recipes of the README that combine this package with Express's own
 * routing, run once per supported Express major: a 404 for unmatched routes, a
 * lookup in `router.param`, and a controller with a `#private` helper. The
 * logging recipe is tested in `errorMiddleware.majors.integration.test.ts`.
 *
 * Express and the connection are real. Every request carries a timeout, so an
 * error that never reaches `next` fails the test instead of hanging it.
 *
 * Handlers send constant messages only; none writes a request-derived value
 * into a response. What a handler received is recorded and asserted here.
 */

type ExpressFactory = typeof express5;

const MAJORS: ReadonlyArray<readonly [string, ExpressFactory]> = [
  ["Express 4", express4],
  ["Express 5", express5],
];

const REQUEST_TIMEOUT_MS = 2000;

const ADA = { name: "Ada" };

type Method = "get" | "post" | "delete" | "options";

function send(app: Express, method: Method, path: string) {
  return request(app)[method](path).timeout(REQUEST_TIMEOUT_MS);
}

/**
 * Asserts the JSON body of `errorMiddleware`. The content type tells it from
 * Express's own error page, which can have the same status. `toMatchObject`
 * because outside production the body also carries `stack`.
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

/** A user table that holds only the user with the id "1". */
function createUsers() {
  return {
    find: jest.fn(async (id: string) => (id === "1" ? ADA : undefined)),
    remove: jest.fn(async (_user: typeof ADA) => {}),
  };
}

it("runs the recipes against two different Express majors", () => {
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

describe.each(MAJORS)("the recipe for unmatched routes on %s", (_label, createApp) => {
  function buildApp({ withRecipe = true } = {}): {
    app: Express;
    logged: unknown[];
  } {
    const logged: unknown[] = [];
    const logErrors: ErrorRequestHandler = (err, _req, _res, next) => {
      logged.push(err);
      next(err);
    };

    const app = createApp();
    app.get("/known", (_req, res) => {
      res.json({ ok: true });
    });
    app.get("/fails", () => {
      throw httpErrors.conflict("Email taken");
    });
    const router = createApp.Router();
    router.get("/known", (_req, res) => {
      res.json({ ok: true });
    });
    app.use("/mounted", router);
    if (withRecipe) {
      app.use((_req, _res, next) => next(httpErrors.notFound("Route not found")));
    }
    app.use(logErrors);
    app.use(errorMiddleware);
    return { app, logged };
  }

  it.each<[string, Method, string]>([
    ["an unknown path", "get", "/unknown"],
    ["a known path with another method", "post", "/known"],
    ["an unknown path below a mounted router", "get", "/mounted/unknown"],
    ["a known path of a mounted router with another method", "post", "/mounted/known"],
  ])("answers %s with a JSON 404 that the logger after it sees once", async (_name, method, path) => {
    const { app, logged } = buildApp();

    const response = await send(app, method, path);

    expectErrorResponse(response, 404, "Not Found", "Route not found");
    expect(logged).toEqual([
      expect.objectContaining({ message: "Route not found", statusCode: 404 }),
    ]);
  });

  it("leaves the answer of a matched route alone", async () => {
    const { app, logged } = buildApp();

    const response = await send(app, "get", "/known");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true });
    expect(logged).toEqual([]);
  });

  it("leaves the error of a matched route alone", async () => {
    const { app, logged } = buildApp();

    const response = await send(app, "get", "/fails");

    expectErrorResponse(response, 409, "Conflict", "Email taken");
    expect(logged).toEqual([
      expect.objectContaining({ message: "Email taken", statusCode: 409 }),
    ]);
  });

  it("replaces the HTML page that Express sends without it", async () => {
    const without = buildApp({ withRecipe: false });

    const own = await send(without.app, "get", "/unknown");
    const response = await send(buildApp().app, "get", "/unknown");

    expect(own.status).toBe(404);
    expect(own.headers["content-type"]).toMatch(/^text\/html/);
    // Express does not treat it as an error, so no error middleware runs.
    expect(without.logged).toEqual([]);
    expectErrorResponse(response, 404, "Not Found", "Route not found");
  });

  it("also replaces the answer that Express gives to OPTIONS for a path of the same app", async () => {
    const own = await send(buildApp({ withRecipe: false }).app, "options", "/known");
    const response = await send(buildApp().app, "options", "/known");

    expect(own.status).toBe(200);
    expect(own.headers.allow).toMatch(/\bGET\b/);
    expectErrorResponse(response, 404, "Not Found", "Route not found");
    expect(response.headers).not.toHaveProperty("allow");
  });

  it("leaves OPTIONS for a path of a mounted router to that router", async () => {
    const { app, logged } = buildApp();

    const response = await send(app, "options", "/mounted/known");

    expect(response.status).toBe(200);
    expect(response.headers.allow).toMatch(/\bGET\b/);
    expect(logged).toEqual([]);
  });
});

describe.each(MAJORS)("the recipe for a param callback on %s", (_label, createApp) => {
  function buildApp(owner: "app" | "router") {
    const users = createUsers();
    const loaded: unknown[] = [];

    const app = createApp();
    const router = owner === "app" ? app : createApp.Router();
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
      loaded.push(res.locals.user);
      res.json({ ok: true });
    });
    if (router !== app) app.use(router);
    app.use(errorMiddleware);
    return { app, users, loaded };
  }

  describe.each(["app", "router"] as const)("%s.param", (owner) => {
    it("hands what it loaded to the route", async () => {
      const { app, users, loaded } = buildApp(owner);

      const response = await send(app, "get", "/users/1");

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ ok: true });
      expect(users.find.mock.calls).toEqual([["1"]]);
      expect(loaded).toEqual([ADA]);
    });

    it("answers with the error it threw and never runs the route", async () => {
      const { app, users, loaded } = buildApp(owner);

      const response = await send(app, "get", "/users/2");

      expectErrorResponse(response, 404, "Not Found", "User not found");
      expect(users.find.mock.calls).toEqual([["2"]]);
      expect(loaded).toEqual([]);
    });
  });
});

describe.each(MAJORS)("the recipe for a controller with a #private helper on %s", (_label, createApp) => {
  function buildApp() {
    const users = createUsers();
    const shown: unknown[] = [];

    @catchAsync
    class UserController {
      async show(req: Request<{ id: string }>, res: Response) {
        shown.push(await this.#findUser(req.params.id));
        res.json({ ok: true });
      }

      remove = catchAsync(async (req: Request<{ id: string }>, res: Response) => {
        await users.remove(await this.#findUser(req.params.id));
        res.sendStatus(204);
      });

      async #findUser(id: string) {
        const user = await users.find(id);
        if (!user) throw httpErrors.notFound("User not found");
        return user;
      }
    }

    const controller = new UserController();
    const app = createApp();
    app.get("/users/:id", controller.show.bind(controller));
    app.delete("/users/:id", controller.remove);
    app.use(errorMiddleware);
    return { app, users, shown };
  }

  it("runs the helper for a method that is bound to the controller", async () => {
    const { app, users, shown } = buildApp();

    const response = await send(app, "get", "/users/1");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true });
    expect(users.find.mock.calls).toEqual([["1"]]);
    expect(shown).toEqual([ADA]);
  });

  it("runs the helper for an arrow-function field that is wrapped by hand", async () => {
    const { app, users } = buildApp();

    const response = await send(app, "delete", "/users/1");

    expect(response.status).toBe(204);
    expect(users.find.mock.calls).toEqual([["1"]]);
    expect(users.remove.mock.calls).toEqual([[ADA]]);
  });

  it.each<[string, Method]>([
    ["the method", "get"],
    ["the field", "delete"],
  ])("answers with the error the helper threw into %s", async (_name, method) => {
    const { app, users, shown } = buildApp();

    const response = await send(app, method, "/users/2");

    expectErrorResponse(response, 404, "Not Found", "User not found");
    expect(users.find.mock.calls).toEqual([["2"]]);
    expect(shown).toEqual([]);
    expect(users.remove).not.toHaveBeenCalled();
  });
});
