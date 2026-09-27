/**
 * Type-level tests for `catchAsync`.
 *
 * These assertions are invisible to Jest and that is intentional. The `.test-d.ts`
 * suffix keeps the file out of `testMatch: ["**\/*.test.ts"]`, because `npm test`
 * cannot gate types here: `tsconfig.json` sets `isolatedModules: true`, so ts-jest
 * runs in `transpileModule` mode and reports no semantic diagnostics. The gate is
 * `npm run test:types`, which type-checks this file with `tsc`.
 *
 * The defect this file exists to prevent: `catchAsync` used to be declared
 * `<Fn extends AnyRequestHandler>(fn: Fn): Fn`, echoing the argument's type. A
 * handler declaring two parameters therefore produced a two-parameter type, even
 * though the wrapper is built with three and requires `next` on every branch. No
 * runtime test can see that, which is why it shipped.
 */
import type {
  Request,
  Response,
  NextFunction,
  RequestHandler,
  ErrorRequestHandler,
} from "express";
import express, { Router } from "express";
import { catchAsync } from "../../src";
import type {
  AsyncRequestHandler,
  AsyncErrorRequestHandler,
  WrappedResult,
} from "../../src";

/**
 * Invariant type equality. The double-function-wrapper trick makes the
 * comparison exact rather than mutual-assignability, so a widened or narrowed
 * type fails instead of quietly passing.
 */
type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2
    ? true
    : false;
type Expect<T extends true> = T;
type ExpectNot<T extends false> = T;

const app = express();
const router = Router();
declare const req: Request;
declare const res: Response;
declare const next: NextFunction;

/* ------------------------------------------------------------------------- *
 * 1. Arity. The regression that shipped in 0.6.0.
 * ------------------------------------------------------------------------- */

const twoParam = catchAsync((rq: Request, rs: Response): void => {
  void rq;
  void rs;
});
type _arity2 = Expect<Equal<Parameters<typeof twoParam>["length"], 3>>;
type _notEchoed = ExpectNot<
  Equal<typeof twoParam, (rq: Request, rs: Response) => void>
>;
twoParam(req, res, next);
// @ts-expect-error a two-argument call never invokes the handler at runtime, so it must not compile
twoParam(req, res);

const zeroParam = catchAsync(() => {});
type _arity0 = Expect<Equal<Parameters<typeof zeroParam>["length"], 3>>;

const oneParam = catchAsync((rq: Request) => {
  void rq;
});
type _arity1 = Expect<Equal<Parameters<typeof oneParam>["length"], 3>>;

const threeParam = catchAsync(
  (rq: Request, rs: Response, nx: NextFunction): void => {
    void rq;
    void rs;
    void nx;
  }
);
type _arity3 = Expect<Equal<Parameters<typeof threeParam>["length"], 3>>;

/* ------------------------------------------------------------------------- *
 * 2. Contextual typing. `README.md`'s Quick Start form, which did not compile.
 * ------------------------------------------------------------------------- */

const inferred = catchAsync(async (rq, rs) => {
  rs.json({ id: rq.params.id });
});
type _ctxReq = Expect<Equal<Parameters<typeof inferred>[0], Request>>;
type _ctxRes = Expect<Equal<Parameters<typeof inferred>[1], Response>>;
type _ctxNext = Expect<Equal<Parameters<typeof inferred>[2], NextFunction>>;

// The same, nested directly inside the route registration, which is how the
// README actually writes it. This is a different inference path.
app.get("/users/:id", catchAsync(async (rq, rs) => {
  rs.json({ id: rq.params.id });
}));
app.use(catchAsync(async (rq, rs, nx) => {
  void rq;
  void rs;
  nx();
}));

/* ------------------------------------------------------------------------- *
 * 3. Return type is preserved, not flattened.
 * ------------------------------------------------------------------------- */

type _retVoid = Expect<
  Equal<ReturnType<typeof inferred>, Promise<void | undefined>>
>;
type _retNotUnknown = ExpectNot<Equal<ReturnType<typeof inferred>, unknown>>;

const returnsResponse = catchAsync(async (rq: Request, rs: Response) =>
  rs.json({ id: rq.params.id })
);
type _retValue = Expect<
  Equal<
    ReturnType<typeof returnsResponse>,
    Promise<Response<any, Record<string, any>> | undefined>
  >
>;

const returnsSync = catchAsync((rq: Request, rs: Response): number => {
  void rq;
  void rs;
  return 1;
});
type _retSync = Expect<Equal<ReturnType<typeof returnsSync>, number | undefined>>;

// `WrappedResult` widens inside the promise, because the wrapper adopts the
// result into a native promise whose rejection handler resolves to `undefined`.
type _wrapAsync = Expect<
  Equal<WrappedResult<Promise<string>>, Promise<string | undefined>>
>;
type _wrapSync = Expect<Equal<WrappedResult<string>, string | undefined>>;

// A `PromiseLike` result has only `then`, yet it is typed as a native
// `Promise`, which is what the runtime returns: the wrapper adopts any thenable
// into a native promise instead of calling a `catch` it may not have.
type _wrapThenable = Expect<
  Equal<WrappedResult<PromiseLike<number>>, Promise<number | undefined>>
>;
const returnsThenable = catchAsync(
  (rq: Request, rs: Response): PromiseLike<string> => {
    void rq;
    void rs;
    return { then: (onFulfilled) => Promise.resolve("ok").then(onFulfilled) };
  }
);
type _retThenable = Expect<
  Equal<ReturnType<typeof returnsThenable>, Promise<string | undefined>>
>;

// `never` must be handled BEFORE the promise branch. TypeScript infers `never`
// for a non-async function expression that only throws, and
// `[never] extends [PromiseLike<any>]` is true, so without the guard such a
// handler would be typed `Promise<undefined>` while the synchronous throw path
// returns a plain `undefined`, making `wrapped(...).then(...)` compile and then
// crash.
type _wrapNever = Expect<Equal<WrappedResult<never>, undefined>>;
const throwsSync = catchAsync(
  (rq: Request, rs: Response, nx: NextFunction) => {
    void rq;
    void rs;
    void nx;
    throw new Error("boom");
  }
);
type _retThrows = Expect<Equal<ReturnType<typeof throwsSync>, undefined>>;
// An async handler that only throws returns `Promise<never>`, not `never`, so it
// correctly stays on the promise branch.
const throwsAsync = catchAsync(async (rq: Request, rs: Response) => {
  void rq;
  void rs;
  throw new Error("boom");
});
type _retThrowsAsync = Expect<
  Equal<ReturnType<typeof throwsAsync>, Promise<undefined>>
>;

/* ------------------------------------------------------------------------- *
 * 4. Request / Response type arguments survive the wrapping.
 * ------------------------------------------------------------------------- */

// Handler bodies here never write a request value into the response. Passing a
// user-controlled string straight to `res.json(...)` is a reflected-XSS sink
// (CWE-79): Express serializes a bare string as the entire body without escaping
// `<`, which is why Express ships the `json escape` setting. The wrapping is what
// these tests are about, so the parameter typing is asserted directly instead.
const typedParams = catchAsync(
  async (rq: Request<{ id: string }>, rs: Response) => {
    void rq;
    rs.json({ ok: true });
  }
);
type _paramsSurvive = Expect<
  Equal<Parameters<typeof typedParams>[0], Request<{ id: string }>>
>;
// Stronger than the old body: this pins the `params` shape itself, which
// `rs.json(rq.params.id)` never did, since a `ParamsDictionary` index signature
// also yields a string for `.id`.
type _paramsShape = Expect<
  Equal<Parameters<typeof typedParams>[0]["params"], { id: string }>
>;
const asTypedHandler: RequestHandler<{ id: string }> = typedParams;
void asTypedHandler;
app.get<{ id: string }>("/typed", typedParams);

interface IdParams {
  id: string;
}
const namedParams = catchAsync(
  async (rq: Request<IdParams>, rs: Response) => {
    void rq;
    rs.json({ ok: true });
  }
);
type _namedSurvive = Expect<
  Equal<Parameters<typeof namedParams>[0], Request<IdParams>>
>;
type _namedShape = Expect<
  Equal<Parameters<typeof namedParams>[0]["params"], IdParams>
>;

interface AuthedRequest extends Request {
  user: { id: string };
}
const authed = catchAsync(async (rq: AuthedRequest, rs: Response) => {
  rs.json({ u: rq.user.id });
});
type _subtypeSurvives = Expect<
  Equal<Parameters<typeof authed>[0], AuthedRequest>
>;

// Express parity, pinned so it is never mistaken for a defect introduced here:
// a handler that *requires* extra members on `req` is not a bare
// `RequestHandler`, whether or not it went through `catchAsync`. Augment
// `Express.Request` globally, or cast at the registration site.
const rawAuthed: (
  rq: AuthedRequest,
  rs: Response,
  nx: NextFunction
) => void = () => {};
// @ts-expect-error contravariance rejects the RAW handler
const _rawIsNotHandler: RequestHandler = rawAuthed;
// @ts-expect-error and rejects the WRAPPED one identically
const _wrappedIsNotHandler: RequestHandler = authed;

/* ------------------------------------------------------------------------- *
 * 5. Assignability into Express.
 * ------------------------------------------------------------------------- */

const asHandler: RequestHandler = twoParam;
void asHandler;
app.get("/two", twoParam);
app.get("/multi", twoParam, threeParam);
const handlerArray: RequestHandler[] = [twoParam, threeParam];
app.get("/array", handlerArray);
router.use(twoParam);
router.get("/router", twoParam, threeParam);
app.use("/api", router);

/* ------------------------------------------------------------------------- *
 * 6. The error-handler overload stays distinguishable.
 * ------------------------------------------------------------------------- */

const errorHandler = catchAsync(
  (err: Error, rq: Request, rs: Response, nx: NextFunction): void => {
    void err;
    void rq;
    void rs;
    void nx;
  }
);
type _errArity = Expect<Equal<Parameters<typeof errorHandler>["length"], 4>>;
type _errNot3 = ExpectNot<Equal<Parameters<typeof errorHandler>["length"], 3>>;
type _errFirst = Expect<Equal<Parameters<typeof errorHandler>[0], Error>>;
const asErrorHandler: ErrorRequestHandler = errorHandler;
void asErrorHandler;
app.use(errorHandler);

// A three-parameter request handler must NOT be captured by the error overload.
// Arity is the discriminator, not the first parameter type: had overload 2
// captured it, `Err` would have inferred to `Request` and `[0]` would still be
// `Request`, so only the length tells the two apart.
type _threeIsRequestHandler = Expect<
  Equal<Parameters<typeof threeParam>["length"], 3>
>;
type _threeFirstParam = Expect<Equal<Parameters<typeof threeParam>[0], Request>>;

// KNOWN LIMITATION, pinned deliberately. A three-parameter `(err, req, res)`
// handler matches the error overload at the type level, but the runtime builds a
// three-parameter wrapper because `fn.length < 4`, and Express routes a
// length-3 function as a *request* handler. The same input is already broken
// with plain Express. Declare all four parameters on error handlers.
const shortErrorHandler = catchAsync(
  (err: any, rq: Request, rs: Response) => {
    void err;
    void rq;
    rs.status(500).json({});
  }
);
type _shortErrIsTyped4 = Expect<
  Equal<Parameters<typeof shortErrorHandler>["length"], 4>
>;

/* ------------------------------------------------------------------------- *
 * 7. Pre-typed handler values resolve to the right overload.
 * ------------------------------------------------------------------------- */

declare const existingHandler: RequestHandler;
declare const existingErrorHandler: ErrorRequestHandler;
const wrappedExisting = catchAsync(existingHandler);
type _existingArity = Expect<
  Equal<Parameters<typeof wrappedExisting>["length"], 3>
>;
app.get("/existing", wrappedExisting);
const wrappedExistingError = catchAsync(existingErrorHandler);
type _existingErrArity = Expect<
  Equal<Parameters<typeof wrappedExistingError>["length"], 4>
>;
app.use(wrappedExistingError);

/* ------------------------------------------------------------------------- *
 * 8. The exported input aliases describe what the overloads accept.
 * ------------------------------------------------------------------------- */

const viaAlias: AsyncRequestHandler = (rq, rs, nx) => {
  void rq;
  void rs;
  void nx;
};
app.get("/alias", catchAsync(viaAlias));
const viaErrorAlias: AsyncErrorRequestHandler = (err, rq, rs, nx) => {
  void err;
  void rq;
  void rs;
  void nx;
};
app.use(catchAsync(viaErrorAlias));

/* ------------------------------------------------------------------------- *
 * 9. Explicit type arguments.
 * ------------------------------------------------------------------------- */

const explicit = catchAsync<Request, Response>(async (rq, rs) => {
  rs.json({ id: rq.params.id });
});
app.get("/explicit", explicit);
// @ts-expect-error `RequestHandler` is not a `Request`; this must fail cleanly
const _wrongExplicit = catchAsync<RequestHandler>(
  async (rq: Request, rs: Response) => {
    void rq;
    void rs;
  }
);

/* ------------------------------------------------------------------------- *
 * 10. Class-decorator overloads echo the class, which is truthful.
 * ------------------------------------------------------------------------- */

class OrderController {
  async list(rq: Request, rs: Response) {
    void rq;
    rs.json({});
  }
}
const WrappedOrderController = catchAsync(OrderController);
type _classEcho = Expect<
  Equal<typeof WrappedOrderController, typeof OrderController>
>;
const instance = new WrappedOrderController();
void instance.list;

@catchAsync
class DecoratedController {
  async get(rq: Request, rs: Response) {
    rs.json({ id: rq.params.id });
  }
}
void DecoratedController;

const controller = new OrderController();
app.get("/bound", catchAsync(controller.list.bind(controller)));

// KNOWN LIMITATION, pinned deliberately. The class overloads echo `T`, so
// decorated prototype METHODS keep their originally declared signatures while
// the runtime replaces each with a 3- or 4-parameter wrapper. This is the same
// arity mismatch the function overloads fixed, and it is not fixable without
// breaking the decorator contract: a class decorator must return a type
// assignable to the class it decorates under both dialects, and a method type
// with more parameters is not assignable to one with fewer.
@catchAsync
class LimitationController {
  async getUser(rq: Request, rs: Response): Promise<void> {
    void rq;
    rs.json({});
  }
}
const limited = new LimitationController();
type _decoratedMethodKeepsSourceArity = Expect<
  Equal<Parameters<typeof limited.getUser>["length"], 2>
>;
// The 2-argument call compiles but is a runtime no-op that never runs the body.
void limited.getUser(req, res);
// @ts-expect-error and the only call that actually works is rejected
void limited.getUser(req, res, next);
// Mitigation that does keep call-site type safety: wrap the handler itself.
const safeMethod = catchAsync(
  async (rq: Request, rs: Response): Promise<void> => {
    void rq;
    rs.json({});
  }
);
type _mitigationHasFullArity = Expect<
  Equal<Parameters<typeof safeMethod>["length"], 3>
>;
safeMethod(req, res, next);

/* ------------------------------------------------------------------------- *
 * 11. Idempotence survives at the type level too.
 * ------------------------------------------------------------------------- */

const doubleWrapped = catchAsync(
  catchAsync((rq: Request, rs: Response): void => {
    void rq;
    void rs;
  })
);
type _idempotentArity = Expect<
  Equal<Parameters<typeof doubleWrapped>["length"], 3>
>;
app.get("/idempotent", doubleWrapped);

/* ------------------------------------------------------------------------- *
 * 12. Invalid inputs are still rejected.
 * ------------------------------------------------------------------------- */

// @ts-expect-error null is not a handler
catchAsync(null);
// @ts-expect-error undefined is not a handler
catchAsync(undefined);
// @ts-expect-error a number is not a handler
catchAsync(42);
// @ts-expect-error a string is not a handler
catchAsync("not a function");
// @ts-expect-error a plain object is not a handler
catchAsync({ key: "value" });
// @ts-expect-error the parameter types are not Express's
catchAsync((x: number, y: string): void => {
  void x;
  void y;
});
// The directive must sit on the line the diagnostic lands on, so keep the call
// and its first argument together.
// @ts-expect-error five parameters is neither a handler nor an error handler
catchAsync((a: any, b: Request, c: Response, d: NextFunction, e: number): void => {
  void a;
  void b;
  void c;
  void d;
  void e;
});

/* ------------------------------------------------------------------------- *
 * 13. Harness self-test. If the assertion mechanism ever stops working, these
 * `@ts-expect-error` directives go unused and `tsc` fails with TS2578, so the
 * suite cannot silently degrade into asserting nothing.
 * ------------------------------------------------------------------------- */

// @ts-expect-error the wrapped handler has arity 3, so claiming 2 must fail
type _selfTestArity = Expect<Equal<Parameters<typeof twoParam>["length"], 2>>;
// @ts-expect-error the wrapped handler must not equal the old echoed type
type _selfTestEcho = Expect<Equal<typeof twoParam, (rq: Request, rs: Response) => void>>;
// @ts-expect-error `Expect` must reject a false assertion
type _selfTestExpect = Expect<Equal<string, number>>;

void (0 as unknown as [
  _arity0,
  _arity1,
  _arity2,
  _arity3,
  _notEchoed,
  _ctxReq,
  _ctxRes,
  _ctxNext,
  _retVoid,
  _retNotUnknown,
  _retValue,
  _retSync,
  _wrapAsync,
  _wrapSync,
  _wrapNever,
  _retThrows,
  _retThrowsAsync,
  _threeFirstParam,
  _decoratedMethodKeepsSourceArity,
  _mitigationHasFullArity,
  _paramsSurvive,
  _paramsShape,
  _namedSurvive,
  _namedShape,
  _subtypeSurvives,
  _errArity,
  _errNot3,
  _errFirst,
  _threeIsRequestHandler,
  _shortErrIsTyped4,
  _existingArity,
  _existingErrArity,
  _classEcho,
  _idempotentArity,
  _selfTestArity,
  _selfTestEcho,
  _selfTestExpect,
]);
void _rawIsNotHandler;
void _wrappedIsNotHandler;
void _wrongExplicit;
