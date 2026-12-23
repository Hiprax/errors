/* eslint-disable @typescript-eslint/no-explicit-any --
 * `any` is used throughout this file by design: Express handler signatures
 * (err: any), variadic Function.apply payloads (...args: any[]), and the
 * generic class-constructor type (new (...args: any[]) => any) all require
 * `any` to remain compatible with arbitrary user-defined controllers and
 * middleware shapes.
 */
import type { NextFunction, Request, Response } from "express";

/**
 * Loosest parameterizations of Express's `Request` / `Response` that still
 * reject non-Express values. Every `Request<P, ResBody, ReqBody, ReqQuery,
 * Locals>` and every user-defined interface extending `Request` satisfies
 * `ReqLike`, so a caller may annotate `req` however they need without the
 * wrapper's constraint rejecting it.
 *
 * Both arities are valid on the `@types/express` 4.x and 5.x lines: `Request`
 * declares five generic parameters and `Response` declares two in both.
 */
type ReqLike = Request<any, any, any, any, any>;
type ResLike = Response<any, any>;

/**
 * The value a `catchAsync`-wrapped handler actually returns.
 *
 * The wrapper forwards the handler's own return value on the success path
 * (`return result`), and returns `undefined` when the handler throws
 * synchronously or when no `next` was supplied. For an async handler the
 * wrapper adopts the handler's thenable into a native `Promise` and returns a
 * *new* promise resolving to either the handler's value or, when the handler's
 * promise rejects, `undefined`, which is why the promise case widens inside the
 * `Promise<...>` rather than outside it. Any `PromiseLike` result, even one
 * with only a `then` method, comes back as a native `Promise`.
 *
 * The `never` case is checked first and is not redundant. TypeScript infers
 * `never` for a non-async function expression whose body only throws, and
 * `[never] extends [PromiseLike<any>]` is *true* because `never` is assignable
 * to everything. Without this clause such a handler would be typed
 * `Promise<undefined>` while the synchronous throw path returns a plain
 * `undefined`, so `wrapped(req, res, next).then(...)` would compile and then
 * fail at runtime. An `async` handler that only throws is unaffected: its
 * return type is `Promise<never>`, not `never`, and lands on the promise branch.
 */
export type WrappedResult<R> = [R] extends [never]
  ? undefined
  : [R] extends [PromiseLike<any>]
    ? Promise<Awaited<R> | undefined>
    : R | undefined;

/**
 * Shape of a request handler accepted by {@link catchAsync}.
 *
 * A handler declaring fewer than three parameters is still accepted, because a
 * function with fewer parameters is assignable to a function type with more.
 * What {@link catchAsync} hands back always declares all three.
 */
export type AsyncRequestHandler<
  Req extends ReqLike = Request,
  Res extends ResLike = Response,
  R = unknown,
> = (req: Req, res: Res, next: NextFunction) => R;

/**
 * Shape of an error handler accepted by {@link catchAsync}.
 *
 * `Req` and `Res` deliberately precede `Err` so that a single explicit type
 * argument (`catchAsync<SomeRequest>(...)`) binds to `Req` and is rejected
 * cleanly when it is not a `Request`, instead of silently binding to `Err` and
 * mistyping the remaining parameters.
 */
export type AsyncErrorRequestHandler<
  Req extends ReqLike = Request,
  Res extends ResLike = Response,
  Err = any,
  R = unknown,
> = (err: Err, req: Req, res: Res, next: NextFunction) => R;

/**
 * Internal-only handler shape. The public overloads carry the precise types;
 * the implementation is variadic because it serves handlers, error handlers,
 * and arbitrary controller methods through one code path.
 */
type InternalHandler = (...args: any[]) => unknown;

/**
 * Symbol marker used to detect functions/classes already wrapped by catchAsync.
 * `Symbol.for(...)` ensures the marker is shared across realms / multiple loaded
 * copies of the package (e.g., in monorepos), so the idempotence guard remains
 * effective even when more than one instance of `@hiprax/errors` is present in
 * the same process.
 */
const WRAPPED: symbol = Symbol.for("@hiprax/errors:catchAsync.wrapped");

/**
 * Returns true when the given value has already been wrapped by catchAsync.
 *
 * Only an OWN marker counts. A subclass constructor's prototype is its parent
 * constructor, so it inherits the parent's static properties, the marker
 * included; an inherited marker says the parent was wrapped, not the value
 * itself. `markWrapped` always writes an own property, so every marker the
 * library writes is still recognized.
 *
 * @param value Any value (typically a function or class).
 * @returns True if the value carries its own WRAPPED marker.
 */
function isAlreadyWrapped(value: unknown): boolean {
  /* istanbul ignore next -- defensive: every internal call site
   * (`wrapHandler`, `wrapControllerClass`, public `catchAsync` entry) has
   * already filtered null/undefined and primitive values before reaching
   * this helper. */
  if (value == null) return false;
  /* istanbul ignore next -- defensive: same reason as above; primitives
   * never reach this helper through the public API. */
  if (typeof value !== "function" && typeof value !== "object") return false;
  try {
    // Own property only. A plain `value[WRAPPED]` read walks the prototype
    // chain, and a subclass constructor's prototype is its parent constructor,
    // so a decorated parent's marker would turn decorating the subclass into a
    // silent no-op.
    const descriptor = Object.getOwnPropertyDescriptor(value, WRAPPED);
    return descriptor !== undefined && descriptor.value === true;
  } catch {
    return false;
  }
}

/**
 * Marks a function or class as wrapped by catchAsync. Used by the idempotence
 * guard in `wrapHandler` and `wrapControllerClass` so subsequent calls become
 * no-ops instead of producing nested wrappers.
 *
 * @param value The function or class to mark.
 */
function markWrapped(value: object): void {
  try {
    Object.defineProperty(value, WRAPPED, {
      value: true,
      enumerable: false,
      configurable: true,
      writable: false,
    });
  } catch {
    // Frozen/sealed targets cannot be marked. The guard simply degrades
    // gracefully by performing the wrap again on subsequent calls.
  }
}

/**
 * Warns that a wrapped function was called without `next` and so did not run.
 *
 * @param fn The original function.
 * @param position The 1-based position the wrapper reads `next` from.
 */
function warnNotRun(fn: Function, position: number): void {
  try {
    process.emitWarning(
      `catchAsync: "${fn.name || "handler"}" was not run, because argument ${position} is not a next function. Keep helpers that you call directly unwrapped (for example as #private methods), and declare at most three parameters in an app.param callback.`,
      { code: "HIPRAX_ERRORS_NO_NEXT" }
    );
  } catch {
    // An unreadable `fn.name`, or a missing or replaced `process.emitWarning`,
    // must not change the wrapper's result.
  }
}

/**
 * Checks if a value is a function.
 * @param fn The value to check.
 * @returns True if the value is a function, false otherwise.
 */
function isFunction(fn: unknown): fn is Function {
  return typeof fn === "function";
}

/**
 * Returns the thrown or rejected value itself when it is an error, and
 * otherwise a new `Error` whose message is `prefix`, then `": "`, then
 * `String(value)`.
 *
 * `instanceof` alone misses an error of another realm: code in a `vm` context,
 * such as a Jest test, has its own `Error`, and the errors that Node core
 * raises there are not instances of it. The string tag names those, abort and
 * timeout reasons (`DOMException`) included.
 *
 * Never throws. `String(value)` throws for a value that has no string form (a
 * null-prototype object, an object whose `toString` throws), `instanceof`
 * throws for a Proxy whose `getPrototypeOf` trap throws or that has been
 * revoked, and reading the tag throws when its getter does. Such a throw
 * inside the wrapper's rejection handler would reject the promise it returns
 * instead of reaching `next`, which Express 4 leaves as an unhandled rejection
 * and a hung request, so the message falls back to the value's `typeof`, which
 * cannot throw.
 *
 * @param value The thrown or rejected value.
 * @param prefix Describes how the value left the handler.
 * @returns The error to hand to `next`.
 */
function toError(value: unknown, prefix: string): Error {
  try {
    if (value instanceof Error) return value;
    const tag = Object.prototype.toString.call(value);
    if (tag === "[object Error]" || tag === "[object DOMException]") {
      return value as Error;
    }
    return new Error(`${prefix}: ${String(value)}`);
  } catch {
    return new Error(`${prefix}: [unprintable ${typeof value}]`);
  }
}

/**
 * Checks if a function is a class constructor by inspecting its string representation.
 * This is the reliable ES2022+ way to detect class constructors, since duck-typing
 * (checking for .prototype) is true for ALL regular (non-arrow) functions.
 *
 * The pattern `/^class[\s{]/` matches both the spaced form (`class Foo {`, `class {`)
 * and the name-stripped/whitespace-free anonymous form (`class{`) that minifiers such
 * as terser emit for controller class expressions.
 *
 * @param fn The function to check.
 * @returns True if the function is a class constructor, false otherwise.
 */
function isClassConstructor(fn: Function): boolean {
  try {
    return /^class[\s{]/.test(Function.prototype.toString.call(fn));
  } catch {
    /* istanbul ignore next -- defensive: Function.prototype.toString.call
     * uses internal slots and does not throw for any value that passed the
     * caller's `isFunction` check. Kept for safety against monkey-patched
     * Function.prototype.toString in exotic realms. */
    return false;
  }
}

/**
 * Wraps an Express middleware function (sync or async) so that any thrown errors
 * or rejected promises are automatically passed to the next() function.
 * Preserves function arity and name for Express routing compatibility.
 *
 * This wrapper handles both RequestHandler (3 args: req, res, next)
 * and ErrorRequestHandler (4 args: err, req, res, next).
 *
 * @param fn The original Express request or error handler.
 * @returns The wrapped handler function.
 */
function wrapHandler<Fn extends InternalHandler>(fn: Fn): Fn {
  /* istanbul ignore if -- defensive: every public call site (`catchAsync`,
   * `wrapControllerClass`) checks `isFunction` before calling wrapHandler. */
  if (!isFunction(fn)) {
    return fn;
  }

  // Idempotence guard: if the input is already a catchAsync-wrapped handler,
  // returning it unchanged avoids producing nested wrappers (which would cost
  // an extra stack frame per call and run two error normalizations on every
  // throw).
  if (isAlreadyWrapped(fn)) {
    return fn;
  }

  let warnedAboutNext = false;

  const createInvoker = () => {
    return function invoke(this: unknown, ...args: unknown[]) {
      let hasCalledNext = false;
      const maybeNext = args[args.length - 1];
      if (!isFunction(maybeNext)) {
        // If there is no valid next function (e.g., method invoked directly),
        // do not run the handler, to avoid throwing and to prevent accidental
        // recursion, and say so once.
        if (!warnedAboutNext) {
          warnedAboutNext = true;
          warnNotRun(fn, args.length);
        }
        return undefined;
      }
      const next = maybeNext as NextFunction;

      const wrappedNext = (...nextArgs: any[]) => {
        if (hasCalledNext) {
          return;
        }
        hasCalledNext = true;
        return next(...nextArgs);
      };

      // Replace the original next with our wrapped version
      args[args.length - 1] = wrappedNext;

      try {
        const result = (fn as Function).apply(this, args);
        if (result && typeof (result as any).then === "function") {
          // Adopt the thenable instead of calling its `.catch`: `PromiseLike`
          // guarantees only `then`, and Express 5's router deprecates a
          // non-native promise return. `Promise.resolve` hands a native
          // promise back unchanged, so an async handler behaves as before.
          return Promise.resolve(result as PromiseLike<unknown>).catch((err) => {
            if (!hasCalledNext) {
              const errorToPass = toError(err, "Non-Error thrown/rejected");
              try {
                wrappedNext(errorToPass);
              } catch {
                // Contain a synchronously-throwing next() so it cannot become
                // an unhandled rejection (Express 4 does not await middleware
                // returns). The synchronous path below lets such a throw
                // propagate instead, because its caller is still on the stack.
              }
            }
            return undefined;
          });
        }
        return result;
      } catch (err) {
        if (!hasCalledNext) {
          const errorToPass = toError(err, "Non-Error thrown synchronously");
          wrappedNext(errorToPass);
        }
        return undefined;
      }
    };
  };

  const invoker = createInvoker();

  // Preserve Express arity by creating wrappers with 3 or 4 parameters
  let wrapped: Function;
  if (fn.length >= 4) {
    wrapped = function (
      this: unknown,
      err: any,
      req: Request,
      res: Response,
      next: NextFunction
    ) {
      return (invoker as any).call(this, err, req, res, next);
    };
  } else {
    wrapped = function (
      this: unknown,
      req: Request,
      res: Response,
      next: NextFunction
    ) {
      return (invoker as any).call(this, req, res, next);
    };
  }

  // Preserve function name from the original
  try {
    Object.defineProperty(wrapped, "name", {
      value: fn.name || "handler",
      configurable: true,
    });
  } catch {}

  // Copy any other properties from the original function
  const skipProps = new Set(["length", "name", "prototype", "arguments", "caller"]);
  const originalProps = Object.getOwnPropertyNames(fn);
  for (const prop of originalProps) {
    if (!skipProps.has(prop)) {
      const descriptor = Object.getOwnPropertyDescriptor(fn, prop);
      /* istanbul ignore else -- Object.getOwnPropertyDescriptor returns a
       * descriptor for any key listed by Object.getOwnPropertyNames on a
       * regular object. The else-branch only fires for exotic Proxy targets
       * whose `getOwnPropertyDescriptor` trap disagrees with `ownKeys`. */
      if (descriptor) {
        try {
          Object.defineProperty(wrapped, prop, {
            ...descriptor,
            configurable: true,
          });
        } catch {}
      }
    }
  }

  // Tag the wrapper so a subsequent `catchAsync(wrapped)` becomes a no-op.
  markWrapped(wrapped);

  return wrapped as Fn;
}

/**
 * Checks if a prototype is the `Object.prototype` of any realm.
 *
 * Code in a `vm` context, such as a Jest test, has an `Object` of its own, while
 * the Node core class it extends inherits from Node's `Object.prototype`, so a
 * comparison with `Object.prototype` is not enough. A missing parent alone does
 * not decide either: `class Root extends null` has none, and its methods are
 * controller methods like any other.
 *
 * @param proto The prototype to check.
 * @returns True if it has no parent and its own `isPrototypeOf`, as every
 * `Object.prototype` does.
 */
function isObjectPrototype(proto: object): boolean {
  return (
    Object.getPrototypeOf(proto) === null && Object.hasOwn(proto, "isPrototypeOf")
  );
}

/**
 * Wraps the string-keyed methods of a controller class, own and inherited, with
 * the async handler wrapper. This is intended for use as a class decorator.
 *
 * Inheritance behavior:
 *  - Methods defined directly on the decorated class' prototype are wrapped
 *    in place (shadowing is unnecessary because they already live on the
 *    target prototype).
 *  - Methods inherited from a parent class are NOT modified on the parent
 *    prototype. Instead, a wrapped version is installed as an own property on
 *    the decorated child's prototype, where it shadows the inherited method.
 *    This keeps the parent class — and any sibling subclasses sharing it —
 *    untouched.
 *  - Only the nearest definition of a name counts, as in plain property lookup.
 *    A getter, setter or data property in a nearer class hides a method of the
 *    same name in a farther one, so that method is not installed on the child.
 *
 * @param constructor The class constructor function.
 * @returns The same constructor function, with methods modified.
 */
function wrapControllerClass<T extends new (...args: any[]) => any>(
  constructor: T
): T {
  /* istanbul ignore if -- defensive: only reached via the public `catchAsync`
   * after `isClassConstructor` returned true, which implies `isFunction`. */
  if (!isFunction(constructor)) {
    return constructor;
  }

  /* istanbul ignore if -- defensive: ES class constructors always have a
   * prototype object. Guard preserves safety if a future refactor allows
   * non-class callables through. */
  if (!constructor.prototype) {
    return constructor;
  }

  // Idempotence guard: re-decorating the same class is a no-op.
  if (isAlreadyWrapped(constructor)) {
    return constructor;
  }

  const targetPrototype = constructor.prototype as object;

  // ---- Step 1: wrap own methods on the target prototype in place. ----
  const ownNames = Object.getOwnPropertyNames(targetPrototype);
  for (const key of ownNames) {
    if (key === "constructor") continue;
    const descriptor = Object.getOwnPropertyDescriptor(targetPrototype, key);
    if (!descriptor || !isFunction(descriptor.value)) continue;
    const originalMethod = descriptor.value as InternalHandler;
    if (isAlreadyWrapped(originalMethod)) continue;
    const wrappedMethod = wrapHandler(originalMethod);
    Object.defineProperty(targetPrototype, key, {
      ...descriptor,
      value: wrappedMethod,
    });
  }

  // ---- Step 2: walk parent prototypes and SHADOW inherited methods on
  // the child's prototype. Parent prototypes are read-only here. ----
  // The WeakSet protects against pathological prototype chains that loop
  // back on themselves; it is per-decoration, not a global "I touched this
  // prototype" guard, so unrelated decorations do not interfere.
  const visitedParents = new WeakSet<object>();
  // Names a nearer prototype already defines, whatever their kind: an accessor
  // or a data property there hides the farther method, exactly as in plain
  // property lookup.
  const seenNames = new Set<string>(ownNames);
  let parentPrototype: object | null = Object.getPrototypeOf(targetPrototype);

  while (
    parentPrototype &&
    !isObjectPrototype(parentPrototype) &&
    !visitedParents.has(parentPrototype)
  ) {
    visitedParents.add(parentPrototype);

    const parentNames = Object.getOwnPropertyNames(parentPrototype);
    for (const key of parentNames) {
      if (key === "constructor") continue;
      // Don't shadow a name the child or a nearer ancestor already defines.
      if (seenNames.has(key)) continue;
      seenNames.add(key);

      const descriptor = Object.getOwnPropertyDescriptor(
        parentPrototype,
        key
      );
      if (!descriptor || !isFunction(descriptor.value)) continue;

      const originalMethod = descriptor.value as InternalHandler;
      // Inherited method is already wrapped (e.g., parent was decorated):
      // copy the same reference onto the child without re-wrapping.
      const wrappedMethod = isAlreadyWrapped(originalMethod)
        ? originalMethod
        : wrapHandler(originalMethod);

      // Install the wrapped version on the CHILD prototype only.
      Object.defineProperty(targetPrototype, key, {
        ...descriptor,
        value: wrappedMethod,
      });
    }

    parentPrototype = Object.getPrototypeOf(parentPrototype);
  }

  // Tag the constructor so re-decorating becomes a no-op.
  markWrapped(constructor);

  return constructor;
}

/**
 * Function overloads for catchAsync.
 * This allows using catchAsync as a function wrapper or a class decorator.
 *
 * ORDER IS LOAD-BEARING. TypeScript takes an unannotated arrow's contextual
 * signature from the FIRST overload, so the request-handler overload must come
 * first or `catchAsync(async (req, res) => { ... })` resolves `req` and `res`
 * to implicit `any` and fails under `noImplicitAny`. Verified by experiment:
 * with the class overloads first, the same four single-signature overloads
 * produce TS7006 on both parameters; with the handler overloads first they do
 * not. A class constructor has no call signature, so it can never match the
 * handler overloads, which is why moving the class overloads last is safe.
 */

/**
 * Use as a function wrapper for a single Express request handler.
 *
 * Accepts a handler declaring zero to three parameters and returns one that
 * declares all three. This is deliberate rather than an echo of the argument:
 * the wrapper is built with three parameters and reads `next` from its third
 * argument (the fourth for a handler that declares four or more), so a handler
 * wrapped from a two-parameter source still requires `next` at runtime. Calling
 * the result with two arguments is a compile error. At runtime such a call never
 * invokes the handler; the first one emits a process warning with code
 * `HIPRAX_ERRORS_NO_NEXT`.
 *
 * `Request` / `Response` type arguments are preserved, so
 * `catchAsync(async (req: Request<{ id: string }>, res) => ...)` yields a
 * handler whose `req.params.id` is still typed.
 *
 * @example
 * import { Request, Response } from 'express';
 * import { catchAsync } from './catchAsync'; // Adjust path
 *
 * router.get('/posts/:id', catchAsync(async (req: Request<{ id: string }>, res: Response) => {
 *   const post = await PostModel.findById(req.params.id);
 *   if (!post) {
 *     throw new Error('Post not found');
 *   }
 *   res.json(post);
 * }));
 *
 * @param fn The Express request handler to wrap.
 */
export function catchAsync<
  Req extends ReqLike = Request,
  Res extends ResLike = Response,
  R = unknown,
>(
  fn: AsyncRequestHandler<Req, Res, R>
): (req: Req, res: Res, next: NextFunction) => WrappedResult<R>;

/**
 * Use as a function wrapper for a single Express error handler.
 *
 * Express identifies error middleware by `Function.length === 4`, and the
 * wrapper only produces a four-parameter function when the source declares four
 * or more parameters. Declare all four (`err, req, res, next`) on the handler
 * you pass in; a three-parameter `(err, req, res)` handler matches this overload
 * at the type level but wraps to arity three at runtime, which Express routes as
 * a *request* handler. That input is already broken with plain Express for the
 * same reason, and `tests/types/catchAsync.test-d.ts` pins the behavior so it
 * stays a known limitation rather than a silent surprise.
 *
 * @example
 * router.use(catchAsync((err: Error, req: Request, res: Response, next: NextFunction) => {
 *    res.status(500).send('An error occurred');
 * }));
 *
 * @param fn The Express error handler to wrap.
 */
export function catchAsync<
  Req extends ReqLike = Request,
  Res extends ResLike = Response,
  Err = any,
  R = unknown,
>(
  fn: AsyncErrorRequestHandler<Req, Res, Err, R>
): (
  err: Err,
  req: Req,
  res: Res,
  next: NextFunction
) => WrappedResult<R>;

/**
 * Use as a legacy / experimental (TS `experimentalDecorators: true`) class
 * decorator to wrap the prototype methods of an Express controller class,
 * inherited ones included. This overload also covers the manual call-site
 * `catchAsync(MyClass)`.
 *
 * The class type is echoed unchanged. That is truthful about the *constructor*,
 * which really is the same object, but note the limitation it implies about the
 * *methods*.
 *
 * KNOWN LIMITATION. Decorated prototype methods keep their originally declared
 * signatures, while at runtime each is replaced by a 3- or 4-parameter wrapper
 * that reads `next` from its third argument (the fourth for a handler that
 * declares four or more). So for a method declaring `(req, res)`, calling
 * `controller.method(req, res, next)` is a compile error even though it is the
 * only call that works, and `controller.method(req, res)` compiles while being a
 * no-op that never runs the method body; only the first such call emits a
 * process warning. This is the same defect the function overloads fixed, and it
 * is **not** fixable here: a class decorator must return a type assignable to
 * the class it decorates under both decorator dialects, and a method type with
 * more parameters is not assignable to one with fewer. Wrap individual handlers
 * with `catchAsync(fn)` instead of decorating the class when call-site type
 * safety matters, or only ever hand the methods to Express rather than calling
 * them directly.
 *
 * @example
 * import { Request, Response } from 'express';
 * import { catchAsync } from './catchAsync'; // Adjust path
 *
 * // Apply the decorator to the class
 * @catchAsync
 * class UserController {
 *   // Methods will automatically be wrapped
 *   async getUsers(req: Request, res: Response) {
 *     // Simulate an async operation that might fail
 *     if (Math.random() > 0.5) {
 *        throw new Error("Failed to fetch users!");
 *     }
 *     res.json([{ id: 1, name: 'User 1' }]);
 *   }
 *
 *   // Sync methods are also handled
 *   getUserById(req: Request, res: Response) {
 *      // Simulate a sync error
 *      if (!req.params.id) {
 *         throw new Error("User ID is required");
 *      }
 *      res.json({ id: req.params.id, name: 'User ' + req.params.id });
 *   }
 * }
 * // To use in Express, you'd typically instantiate the class
 * // and use its methods as middleware/handlers:
 * // const userController = new UserController();
 * // router.get('/users', userController.getUsers);
 * // router.get('/users/:id', userController.getUserById);
 *
 * @param constructor The class constructor function.
 */
export function catchAsync<T extends new (...args: any[]) => any>(
  constructor: T
): T;

/**
 * Use as a stage-3 ECMAScript class decorator (TypeScript 5.x default,
 * `experimentalDecorators: false`). The runtime ignores `context` — the
 * second argument exists only to satisfy the modern decorator contract:
 * `(value, context: ClassDecoratorContext) => value`.
 *
 * The same `@catchAsync class Foo {}` syntax compiles cleanly under both
 * legacy and stage-3 decorator modes thanks to this overload.
 *
 * @param value The class constructor function being decorated.
 * @param context The stage-3 ClassDecoratorContext supplied by the runtime.
 */
export function catchAsync<T extends new (...args: any[]) => any>(
  value: T,
  context: ClassDecoratorContext
): T;

/**
 * Dual-purpose utility that wraps Express middleware functions to handle
 * async errors, or is used as a class decorator to wrap controller methods.
 *
 * The correct usage is inferred from the type of the first argument provided.
 *
 * The optional second argument (`_context`) is accepted to satisfy the
 * stage-3 ECMAScript class decorator contract — TypeScript 5.x calls a class
 * decorator as `decorator(value, context: ClassDecoratorContext)`. The
 * runtime ignores it; the same code path drives legacy decorators
 * (`experimentalDecorators: true`), stage-3 decorators, and manual
 * `catchAsync(MyClass)` calls.
 *
 * @param target The function (middleware/handler) or class constructor to wrap.
 * @param _context Optional decorator context (stage-3 only); ignored at runtime.
 * @returns The wrapped function or class.
 * @throws {TypeError} If the target is neither a function nor a class constructor.
 */
export function catchAsync(
  target: Function | (new (...args: any[]) => any),
  _context?: unknown
): any {
  // Handle null/undefined inputs
  if (target == null) {
    return target;
  }

  // Use string-based detection to reliably distinguish class constructors
  // from regular functions. Duck-typing (checking .prototype) fails because
  // all regular (non-arrow) functions also have a prototype object.
  if (isFunction(target) && isClassConstructor(target)) {
    return wrapControllerClass(target as new (...args: any[]) => any);
  }

  // If it's not a class constructor, it must be a function.
  if (isFunction(target)) {
    return wrapHandler(target as InternalHandler);
  }

  throw new TypeError("Target must be a function or a class constructor");
}
