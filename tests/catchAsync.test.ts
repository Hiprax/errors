import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { Request, Response, NextFunction } from "express";
import { catchAsync } from "../src";

/**
 * Replaces `process.emitWarning` while `run` executes, so that a test can
 * assert the warnings and none of them reaches the test output.
 */
const withEmitWarningSpy = (run: (emitWarning: jest.SpyInstance) => void): void => {
  const emitWarning = jest
    .spyOn(process, "emitWarning")
    .mockImplementation(() => {});
  try {
    run(emitWarning);
  } finally {
    emitWarning.mockRestore();
  }
};

describe("catchAsync", () => {
  let mockReq: Partial<Request>;
  let mockRes: Partial<Response>;
  let mockNext: jest.Mock<NextFunction>;

  beforeEach(() => {
    mockReq = {};
    mockRes = {
      json: jest.fn(),
      status: jest.fn().mockReturnThis(),
    };
    mockNext = jest.fn();
  });

  describe("Function wrapper", () => {
    it("should handle async errors", async () => {
      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          throw new Error("Test error");
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
      expect(mockNext).toHaveBeenCalledTimes(1);
    });

    it("should handle sync errors", () => {
      const handler = catchAsync(
        (req: Request, res: Response, next: NextFunction) => {
          throw new Error("Test error");
        }
      );

      handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
      expect(mockNext).toHaveBeenCalledTimes(1);
    });

    it("should handle non-Error objects", async () => {
      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          throw "String error";
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
      expect(mockNext.mock.calls[0][0].message).toContain("String error");
    });

    it("should prevent multiple next() calls", async () => {
      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          next(new Error("First error"));
          throw new Error("Second error");
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("should wrap regular named functions (not treat as class)", async () => {
      const handler = catchAsync(
        function myHandler(req: Request, res: Response, next: NextFunction) {
          throw new Error("Named function error");
        }
      );

      handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
      expect(mockNext.mock.calls[0][0].message).toBe("Named function error");
    });

    it("should wrap async regular named functions", async () => {
      const handler = catchAsync(
        async function myAsyncHandler(req: Request, res: Response, next: NextFunction) {
          throw new Error("Async named function error");
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
      expect(mockNext.mock.calls[0][0].message).toBe("Async named function error");
    });

    it("should preserve function properties", () => {
      const testFn = function testHandler() {} as any;
      Object.defineProperty(testFn, "name", { value: "testHandler" });
      testFn.customProp = "test";

      const wrapped = catchAsync(testFn);
      expect(wrapped.name).toBe("testHandler");
      expect((wrapped as any).customProp).toBe("test");
    });

    it("should return result from successful sync handler without calling next with error", () => {
      const handler = catchAsync(
        (req: Request, res: Response, next: NextFunction) => {
          res.json({ ok: true });
          return "sync-result";
        }
      );

      const result = handler(mockReq as Request, mockRes as Response, mockNext);
      expect(result).toBe("sync-result");
      expect(mockRes.json).toHaveBeenCalledWith({ ok: true });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("should not call next with error when async handler resolves successfully", async () => {
      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          await Promise.resolve();
          res.json({ ok: true });
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockRes.json).toHaveBeenCalledWith({ ok: true });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("should wrap sync non-Error throw with descriptive message", () => {
      const handler = catchAsync(
        (req: Request, res: Response, next: NextFunction) => {
          throw "a string value";
        }
      );

      handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledTimes(1);
      const passedError = mockNext.mock.calls[0][0] as Error;
      expect(passedError).toBeInstanceOf(Error);
      expect(passedError.message).toContain("Non-Error thrown synchronously");
      expect(passedError.message).toContain("a string value");
    });

    it("should return undefined and not throw when called without a next function", () => {
      const handler = catchAsync(
        (req: Request, res: Response, next: NextFunction) => {
          res.json({ ok: true });
        }
      );

      withEmitWarningSpy((emitWarning) => {
        // Call with a non-function where `next` belongs
        const result = (handler as any)(mockReq, mockRes, "not-a-function");
        expect(result).toBeUndefined();
        expect(mockRes.json).not.toHaveBeenCalled();
        expect(emitWarning).toHaveBeenCalledTimes(1);
        expect(emitWarning).toHaveBeenCalledWith(
          expect.stringContaining("argument 3"),
          { code: "HIPRAX_ERRORS_NO_NEXT" }
        );
      });
    });

    it("should default function name to 'handler' for anonymous arrow functions", () => {
      const wrapped = catchAsync(
        ((_req: Request, _res: Response, _next: NextFunction) => {}) as any
      );
      expect(wrapped.name).toBe("handler");
    });

    it("should only call next once when sync handler calls next explicitly then throws", () => {
      const handler = catchAsync(
        (req: Request, res: Response, next: NextFunction) => {
          next(new Error("Explicit next call"));
          throw new Error("Subsequent throw");
        }
      );

      handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0].message).toBe("Explicit next call");
    });
  });

  describe("Class decorator", () => {
    it("should wrap class methods", async () => {
      @catchAsync
      class TestController {
        async testMethod(req: Request, res: Response, next: NextFunction) {
          throw new Error("Test error");
        }
      }

      const controller = new TestController();
      await controller.testMethod(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("should handle inherited methods", async () => {
      class BaseController {
        async baseMethod(req: Request, res: Response, next: NextFunction) {
          throw new Error("Base error");
        }
      }

      @catchAsync
      class TestController extends BaseController {
        async testMethod(req: Request, res: Response, next: NextFunction) {
          throw new Error("Test error");
        }
      }

      const controller = new TestController();
      await controller.baseMethod(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("should safely handle wrapped methods called without a next function (e.g. mutual calls)", () => {
      const ran = jest.fn();
      @catchAsync
      class TestController {
        method1() {
          ran("method1");
          return this.method2();
        }
        method2() {
          ran("method2");
          return "result";
        }
      }

      const controller = new TestController();
      withEmitWarningSpy((emitWarning) => {
        // Wrapped methods called without next return undefined
        const result = controller.method1();
        expect(result).toBeUndefined();
        expect(ran).not.toHaveBeenCalled();
        // One warning only: method1 did not run, so it never called method2.
        expect(emitWarning).toHaveBeenCalledTimes(1);
        expect(emitWarning).toHaveBeenCalledWith(
          expect.stringContaining('"method1"'),
          { code: "HIPRAX_ERRORS_NO_NEXT" }
        );
      });
    });

    it("should skip getter properties on prototype and leave them functional", () => {
      @catchAsync
      class TestController {
        private _value = 42;

        get myGetter() {
          return this._value;
        }

        async testMethod(req: Request, res: Response, next: NextFunction) {
          throw new Error("Test error");
        }
      }

      const controller = new TestController();
      // The getter should still work correctly (not wrapped as a handler)
      expect(controller.myGetter).toBe(42);
    });

    it("should handle bound methods", async () => {
      @catchAsync
      class TestController {
        constructor() {
          this.boundMethod = this.boundMethod.bind(this);
        }

        async boundMethod(req: Request, res: Response, next: NextFunction) {
          throw new Error("Test error");
        }
      }

      const controller = new TestController();
      await controller.boundMethod(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("routes a name-stripped / whitespace-free anonymous class to the class wrapper (minified-controller case)", async () => {
      // `eval` is the only way to produce source that serializes WITHOUT the
      // space after `class` (a formatter would always insert it). This mirrors
      // what terser `-c -m` emits for an anonymous controller class expression.
      const NoSpaceController = eval(
        "(class{ async handle(req, res, next) { throw new Error('boom'); } })"
      ) as new () => {
        handle: (req: Request, res: Response, next: NextFunction) => Promise<unknown>;
      };
      expect(Function.prototype.toString.call(NoSpaceController).startsWith("class{")).toBe(true);

      const Wrapped = catchAsync(NoSpaceController);
      const instance = new Wrapped();

      // (a) The method survived: it was wrapped on the prototype (class branch),
      //     not stripped by being mis-routed to wrapHandler.
      expect(typeof instance.handle).toBe("function");

      // (b) The wrapped method forwards the thrown error to next() exactly once,
      //     and does NOT throw "Class constructors cannot be invoked without 'new'".
      await instance.handle(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe("boom");
    });
  });

  describe("Calls without a next function", () => {
    // The wrapper reads `next` from a fixed position: argument 3, or argument 4
    // for a handler that declares four or more. Without a function there it does
    // not run the handler, and says so once in a process warning.
    type LooseCall = (...args: unknown[]) => unknown;
    const NO_NEXT = { code: "HIPRAX_ERRORS_NO_NEXT" };

    it("does not run the handler, returns undefined and warns only for the first of two calls", () => {
      withEmitWarningSpy((emitWarning) => {
        const ran = jest.fn();
        const handler = catchAsync(function loadUser(
          _req: Request,
          _res: Response,
          _next: NextFunction
        ) {
          ran();
          return "loaded";
        }) as LooseCall;

        expect(handler(mockReq, mockRes)).toBeUndefined();
        expect(handler(mockReq, mockRes)).toBeUndefined();

        expect(ran).not.toHaveBeenCalled();
        expect(emitWarning).toHaveBeenCalledTimes(1);
        expect(emitWarning).toHaveBeenCalledWith(
          expect.stringMatching(/"loadUser" was not run.*\bargument 3\b/),
          NO_NEXT
        );
      });
    });

    it("runs neither a decorated save(id, cb) nor its callback, because next is argument 3 and not the last argument", () => {
      withEmitWarningSpy((emitWarning) => {
        const ran = jest.fn();
        const cb = jest.fn();
        @catchAsync
        class Store {
          save(_id: string, done: () => void) {
            ran();
            done();
          }
        }

        expect(new Store().save("42", cb)).toBeUndefined();

        expect(ran).not.toHaveBeenCalled();
        expect(cb).not.toHaveBeenCalled();
        expect(emitWarning).toHaveBeenCalledTimes(1);
        expect(emitWarning).toHaveBeenCalledWith(
          expect.stringMatching(/"save" was not run.*\bargument 3\b/),
          NO_NEXT
        );
      });
    });

    it("names argument 4 for a handler that declares four parameters", () => {
      withEmitWarningSpy((emitWarning) => {
        const ran = jest.fn();
        const handler = catchAsync(function onError(
          _err: Error,
          _req: Request,
          _res: Response,
          _next: NextFunction
        ) {
          ran();
        }) as LooseCall;

        // A function in third position is not `next` for this handler.
        expect(handler(new Error("boom"), mockReq, mockNext, "not-a-function")).toBeUndefined();

        expect(ran).not.toHaveBeenCalled();
        expect(mockNext).not.toHaveBeenCalled();
        expect(emitWarning).toHaveBeenCalledTimes(1);
        expect(emitWarning).toHaveBeenCalledWith(
          expect.stringMatching(/"onError" was not run.*\bargument 4\b/),
          NO_NEXT
        );
        // Express calls an app.param callback as (req, res, next, value), so one
        // that declares four parameters ends here and its request hangs. The
        // warning is the only clue and has to name that case.
        expect(emitWarning.mock.calls[0][0]).toContain(
          "declare at most three parameters in an app.param callback"
        );
      });
    });

    it("calls a function without a name \"handler\"", () => {
      withEmitWarningSpy((emitWarning) => {
        const ran = jest.fn();
        const unnamed = (() => () => {
          ran();
        })();
        expect(unnamed.name).toBe("");

        expect((catchAsync(unnamed) as LooseCall)()).toBeUndefined();

        expect(ran).not.toHaveBeenCalled();
        expect(emitWarning).toHaveBeenCalledTimes(1);
        expect(emitWarning).toHaveBeenCalledWith(
          expect.stringContaining('"handler" was not run'),
          NO_NEXT
        );
      });
    });

    it("warns once for each wrapper, even when two wrap the same function", () => {
      withEmitWarningSpy((emitWarning) => {
        const ran = jest.fn();
        const source = function audit() {
          ran();
        };
        const first = catchAsync(source) as LooseCall;
        const second = catchAsync(source) as LooseCall;

        first();
        expect(emitWarning).toHaveBeenCalledTimes(1);
        second();
        expect(emitWarning).toHaveBeenCalledTimes(2);
        first();
        second();
        expect(emitWarning).toHaveBeenCalledTimes(2);
        expect(ran).not.toHaveBeenCalled();
      });
    });

    it("never warns for a call with next, and still runs such a call after a skipped one", () => {
      withEmitWarningSpy((emitWarning) => {
        const handler = catchAsync(
          (_req: Request, _res: Response, _next: NextFunction) => "ran"
        );

        expect(handler(mockReq as Request, mockRes as Response, mockNext)).toBe("ran");
        expect(emitWarning).not.toHaveBeenCalled();

        expect((handler as LooseCall)(mockReq, mockRes)).toBeUndefined();
        expect(emitWarning).toHaveBeenCalledTimes(1);

        expect(handler(mockReq as Request, mockRes as Response, mockNext)).toBe("ran");
        expect(emitWarning).toHaveBeenCalledTimes(1);
        expect(mockNext).not.toHaveBeenCalled();
      });
    });

    it("still returns undefined when process.emitWarning throws", () => {
      withEmitWarningSpy((emitWarning) => {
        emitWarning.mockImplementation(() => {
          throw new Error("warnings are broken");
        });
        const ran = jest.fn();
        const handler = catchAsync(() => {
          ran();
        }) as LooseCall;

        expect(handler(mockReq, mockRes)).toBeUndefined();

        expect(emitWarning).toHaveBeenCalledTimes(1);
        expect(ran).not.toHaveBeenCalled();
      });
    });

    it("still returns undefined when the name of the function cannot be read", () => {
      withEmitWarningSpy(() => {
        const ran = jest.fn();
        const source = () => {
          ran();
        };
        Object.defineProperty(source, "name", {
          get: () => {
            throw new Error("name is broken");
          },
        });

        expect((catchAsync(source) as LooseCall)(mockReq, mockRes)).toBeUndefined();

        expect(ran).not.toHaveBeenCalled();
      });
    });

    it("never puts an argument value into the warning", () => {
      withEmitWarningSpy((emitWarning) => {
        const handler = catchAsync(function login() {}) as LooseCall;

        handler("secret-id", { password: "secret-password" }, "secret-token");

        expect(emitWarning).toHaveBeenCalledTimes(1);
        const everything = JSON.stringify(emitWarning.mock.calls);
        expect(everything).toContain("login");
        expect(everything).not.toContain("secret");
      });
    });

    it("turns the on() that a decorated class inherits from EventEmitter into a no-op with one warning", () => {
      // Restored below: Jest itself uses EventEmitter, so a decorator that wrongly
      // changed it would break the run after this test, and Jest could then exit
      // with 0 in spite of the failures.
      const pristine = Object.getOwnPropertyDescriptors(EventEmitter.prototype);
      try {
        withEmitWarningSpy((emitWarning) => {
          const heard = jest.fn();
          @catchAsync
          class Feed extends EventEmitter {}
          const feed = new Feed();

          // An untouched on() returns the emitter.
          expect(feed.on("item", heard)).toBeUndefined();
          expect(feed.on("item", heard)).toBeUndefined();

          expect(emitWarning).toHaveBeenCalledTimes(1);
          expect(emitWarning).toHaveBeenCalledWith(
            expect.stringMatching(/ was not run.*\bargument 3\b/),
            NO_NEXT
          );
          // Asked through the base class, because the listenerCount() and emit()
          // of a decorated instance are wrapped as well.
          expect(EventEmitter.prototype.listenerCount.call(feed, "item")).toBe(0);
          expect(EventEmitter.prototype.emit.call(feed, "item")).toBe(false);
          expect(heard).not.toHaveBeenCalled();

          // EventEmitter itself keeps working.
          const plain = new EventEmitter();
          expect(plain.on("item", heard)).toBe(plain);
          expect(plain.emit("item")).toBe(true);
          expect(heard).toHaveBeenCalledTimes(1);
        });
      } finally {
        Object.defineProperties(EventEmitter.prototype, pristine);
      }
    });
  });

  describe("What the class decorator wraps and what it leaves alone", () => {
    const boom = new Error("boom");
    const bySymbol = Symbol("bySymbol");

    @catchAsync
    class Controller {
      static async onClass(_req: Request, _res: Response, _next: NextFunction) {
        throw boom;
      }

      inField = async (_req: Request, _res: Response, _next: NextFunction) => {
        throw boom;
      };

      async [bySymbol](_req: Request, _res: Response, _next: NextFunction) {
        throw boom;
      }

      async method(_req: Request, _res: Response, _next: NextFunction) {
        throw boom;
      }
    }
    const controller = new Controller();

    it.each([
      ["an arrow-function field", controller.inField],
      ["a static method", Controller.onClass],
      ["a symbol-keyed method", controller[bySymbol]],
    ])("rejects to the caller of %s and never calls next", async (_name, fn) => {
      await expect(
        fn(mockReq as Request, mockRes as Response, mockNext)
      ).rejects.toBe(boom);

      expect(mockNext).not.toHaveBeenCalled();
    });

    it("hands the error of an ordinary method of the same class to next", async () => {
      await expect(
        controller.method(mockReq as Request, mockRes as Response, mockNext)
      ).resolves.toBeUndefined();

      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0]).toBe(boom);
    });
  });

  describe("Error handling", () => {
    it("should handle error middleware", async () => {
      const errorHandler = catchAsync(
        (err: Error, req: Request, res: Response, next: NextFunction) => {
          throw new Error("Error in error handler");
        }
      );

      await errorHandler(
        new Error("Original error"),
        mockReq as Request,
        mockRes as Response,
        mockNext
      );
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("should handle invalid inputs", () => {
      // @ts-expect-error Testing invalid input
      const result = catchAsync(null);
      expect(result).toBe(null);

      // @ts-expect-error Testing invalid input
      const result2 = catchAsync(undefined);
      expect(result2).toBe(undefined);
    });

    it("should throw TypeError for non-function non-null input", () => {
      // @ts-expect-error Testing invalid input
      expect(() => catchAsync(42)).toThrow(TypeError);
      // @ts-expect-error Testing invalid input
      expect(() => catchAsync(42)).toThrow(
        "Target must be a function or a class constructor"
      );
      // @ts-expect-error Testing invalid input
      expect(() => catchAsync("not a function")).toThrow(TypeError);
      // @ts-expect-error Testing invalid input
      expect(() => catchAsync({ key: "value" })).toThrow(TypeError);
    });

    it("should handle error objects with custom properties", async () => {
      class CustomError extends Error {
        constructor(message: string, public code: number) {
          super(message);
          this.name = "CustomError";
        }
      }

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          throw new CustomError("Test error", 500);
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      const passedError = mockNext.mock.calls[0][0] as any as CustomError;
      expect(passedError).toBeInstanceOf(CustomError);
      expect(passedError.code).toBe(500);
    });

    it("should handle errors with circular references", async () => {
      const circularError = new Error("Circular error") as Error & {
        circularRef?: any;
      };
      const circularObj = { error: circularError };
      circularError.circularRef = circularObj;

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          throw circularError;
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("should handle errors with non-enumerable properties", async () => {
      const error = new Error("Test error");
      Object.defineProperty(error, "hiddenProp", {
        value: "hidden",
        enumerable: false,
      });

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          throw error;
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      const passedError = mockNext.mock.calls[0][0] as any;
      expect(passedError.hiddenProp).toBe("hidden");
    });

    it("should handle errors with getters and setters", async () => {
      const error = new Error("Test error");
      let privateValue = "private";
      Object.defineProperty(error, "dynamicProp", {
        get: () => privateValue,
        set: (value) => {
          privateValue = value;
        },
      });

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          throw error;
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      const passedError = mockNext.mock.calls[0][0] as any;
      expect(passedError.dynamicProp).toBe("private");
    });

    it("should handle errors with Symbol properties", async () => {
      const error = new Error("Test error") as Error & {
        [key: symbol]: string;
      };
      const sym = Symbol("test");
      (error as any)[sym] = "symbol value";

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          throw error;
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      const passedError = mockNext.mock.calls[0][0] as Error & {
        [key: symbol]: string;
      };
      expect((passedError as any)[sym]).toBe("symbol value");
    });

    it("should handle errors with prototype chain properties", async () => {
      class BaseError extends Error {
        baseProp = "base";
      }
      class DerivedError extends BaseError {
        derivedProp = "derived";
      }

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          throw new DerivedError("Test error");
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      const passedError = mockNext.mock.calls[0][0] as any;
      expect(passedError).toBeInstanceOf(DerivedError);
      expect(passedError.baseProp).toBe("base");
      expect(passedError.derivedProp).toBe("derived");
    });

    it("should handle errors with frozen objects", async () => {
      const error = new Error("Test error");
      Object.freeze(error);

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          throw error;
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("should handle errors with sealed objects", async () => {
      const error = new Error("Test error");
      Object.seal(error);

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          throw error;
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("should handle errors with proxy objects", async () => {
      const error = new Error("Test error");
      const proxy = new Proxy(error, {
        get: (target, prop) => {
          if (prop === "message") {
            return "Proxied message";
          }
          return (target as any)[prop as keyof Error];
        },
      });

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          throw proxy as any;
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      const passedError = mockNext.mock.calls[0][0] as any;
      expect(passedError.message).toBe("Proxied message");
    });

    it("should handle errors with async stack traces", async () => {
      async function throwError() {
        throw new Error("Async error");
      }

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          await throwError();
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      const passedError = mockNext.mock.calls[0][0] as Error;
      expect(String(passedError.stack)).toContain("throwError");
    });

    it("should handle errors with multiple async operations", async () => {
      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          await Promise.resolve();
          await Promise.resolve();
          throw new Error("Multi-async error");
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("should handle errors with rejected promises", async () => {
      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          await Promise.reject(new Error("Rejected promise"));
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("should handle errors with multiple rejected promises", async () => {
      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          await Promise.all([
            Promise.reject(new Error("First rejection")),
            Promise.reject(new Error("Second rejection")),
          ]);
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("should handle errors with async generators", async () => {
      async function* asyncGenerator() {
        yield await Promise.resolve(1);
        throw new Error("Generator error");
      }

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          const gen = asyncGenerator();
          await gen.next();
          await gen.next();
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it("should handle errors with async iterators", async () => {
      const asyncIterable = {
        [Symbol.asyncIterator]: async function* () {
          yield await Promise.resolve(1);
          throw new Error("Iterator error");
        },
      } as any;

      const handler = catchAsync(
        async (req: Request, res: Response, next: NextFunction) => {
          for await (const _item of asyncIterable) {
            // iterate
          }
        }
      );

      await handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  describe("Class decorator inheritance isolation (Task 2)", () => {
    it("does not mutate the parent class prototype when a subclass is decorated", () => {
      class BaseController {
        async list(req: Request, res: Response, next: NextFunction) {
          return "base-original";
        }
      }

      // Snapshot the original method reference before decoration.
      const originalListRef = BaseController.prototype.list;

      @catchAsync
      class ChildController extends BaseController {}
      // Reference the class so the linter sees a use without disabling rules.
      void ChildController;

      // The parent prototype's method must be unchanged (=== original ref).
      expect(BaseController.prototype.list).toBe(originalListRef);

      // A direct call to the parent class instance method behaves normally
      // (returns the original value, not undefined from the wrapper).
      const baseInstance = new BaseController();
      const directReturn = baseInstance.list(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );
      // The original async method returns a Promise that resolves to "base-original".
      return Promise.resolve(directReturn).then((value) => {
        expect(value).toBe("base-original");
        expect(mockNext).not.toHaveBeenCalled();
      });
    });

    it("does not affect a sibling subclass that shares the same parent", async () => {
      class BaseController {
        async list(_req: Request, _res: Response, _next: NextFunction) {
          return "base-list-result";
        }
      }

      const originalListRef = BaseController.prototype.list;

      @catchAsync
      class DecoratedChild extends BaseController {}
      void DecoratedChild;

      class SiblingChild extends BaseController {
        async show(_req: Request, _res: Response, _next: NextFunction) {
          return "sibling-show";
        }
      }

      // Sibling inherits the *original* method, not a wrapped version.
      expect(SiblingChild.prototype.list).toBe(originalListRef);
      expect(BaseController.prototype.list).toBe(originalListRef);

      // Calling on a sibling instance returns the original value.
      const sibling = new SiblingChild();
      const value = await sibling.list(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );
      expect(value).toBe("base-list-result");
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("wraps inherited methods on the decorated child via shadowing", async () => {
      class BaseController {
        async inheritedAsync(
          _req: Request,
          _res: Response,
          _next: NextFunction
        ) {
          throw new Error("inherited boom");
        }
      }

      @catchAsync
      class ChildController extends BaseController {
        async ownAsync(_req: Request, _res: Response, _next: NextFunction) {
          throw new Error("own boom");
        }
      }

      const child = new ChildController();

      // Inherited method should now route the rejection to next().
      await child.inheritedAsync(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0]).toBeInstanceOf(Error);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe(
        "inherited boom"
      );

      // Reset and verify own method also still wrapped.
      mockNext.mockReset();
      await child.ownAsync(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe("own boom");

      // Critically: the inherited method on the parent prototype is NOT the
      // same function as the shadow on the child prototype. The child has
      // its own (wrapped) descriptor; the parent retains the original.
      const childOwn = Object.getOwnPropertyDescriptor(
        ChildController.prototype,
        "inheritedAsync"
      );
      const parentOwn = Object.getOwnPropertyDescriptor(
        BaseController.prototype,
        "inheritedAsync"
      );
      expect(childOwn).toBeDefined();
      expect(parentOwn).toBeDefined();
      expect(childOwn!.value).not.toBe(parentOwn!.value);
    });
  });

  describe("Where the search for inherited methods ends", () => {
    it("wraps the methods of a base class from another realm, but not those of its Object.prototype", () => {
      withEmitWarningSpy((emitWarning) => {
        // Every vm context has its own Object. Tests that run in Jest meet this
        // when a decorated class extends a Node core class.
        const Base = runInNewContext(
          "(class { inherited(error) { throw error; } })"
        ) as new () => {
          inherited(error: unknown, res: unknown, next: unknown): void;
        };
        expect(Object.getPrototypeOf(Base.prototype)).not.toBe(Object.prototype);
        @catchAsync
        class Child extends Base {}
        const child = new Child();

        expect(Object.getOwnPropertyNames(Child.prototype).sort()).toEqual([
          "constructor",
          "inherited",
        ]);
        expect(String(child)).toBe("[object Object]");
        const boom = new Error("boom");
        child.inherited(boom, mockRes, mockNext);
        expect(mockNext.mock.calls).toEqual([[boom]]);
        expect(mockNext.mock.calls[0][0]).toBe(boom);
        expect(emitWarning).not.toHaveBeenCalled();
      });
    });

    // What marks an Object.prototype, one half at a time.
    class WithoutParent extends null {
      inherited(error: unknown, _res: unknown, _next: unknown) {
        throw error;
      }
    }
    class WithIsPrototypeOf {
      isPrototypeOf() {
        return false;
      }
      inherited(error: unknown, _res: unknown, _next: unknown) {
        throw error;
      }
    }

    it.each<[string, new () => WithoutParent]>([
      ["that extends null", WithoutParent],
      ["that defines isPrototypeOf", WithIsPrototypeOf],
    ])("wraps the methods of a base class %s", (_name, Base) => {
      const boom = new Error("boom");
      @catchAsync
      class Child extends Base {}

      // Through the prototype, because a class below null cannot be constructed.
      Child.prototype.inherited(boom, mockRes, mockNext);

      expect(mockNext.mock.calls).toEqual([[boom]]);
      expect(mockNext.mock.calls[0][0]).toBe(boom);
    });
  });

  describe("Names that a nearer class already defines", () => {
    // Far defines the methods, Near extends it, Leaf extends Near and is the
    // class that gets wrapped. The nearer definition is added with
    // `Object.defineProperty`, because TypeScript rejects a getter that
    // overrides a method (TS2423). JavaScript allows it, and a method decorator
    // that replaces a method with a getter produces the same prototype.
    const buildChain = (nearer?: PropertyDescriptor) => {
      const farRan = jest.fn();
      class Far {
        async shared(_req: Request, _res: Response, _next: NextFunction) {
          farRan();
        }
        async onlyFar(_req: Request, _res: Response, _next: NextFunction) {
          throw new Error("far boom");
        }
      }
      class Near extends Far {}
      if (nearer) {
        Object.defineProperty(Near.prototype, "shared", {
          ...nearer,
          configurable: true,
        });
      }
      class Leaf extends Near {}
      return { Far, Near, Leaf, farRan };
    };

    it.each<[string, PropertyDescriptor, unknown]>([
      ["a getter", { get: () => 1 }, 1],
      ["a setter without a getter", { set: () => {} }, undefined],
      ["a data property", { value: "1.0", writable: true }, "1.0"],
      ["a data property that holds undefined", { value: undefined }, undefined],
    ])(
      "never replaces %s with the method of the same name from a farther class",
      async (_kind, nearer, expected) => {
        const { Far, Near, Leaf } = buildChain(nearer);
        const farBefore = Object.getOwnPropertyDescriptors(Far.prototype);
        const nearBefore = Object.getOwnPropertyDescriptors(Near.prototype);
        // What plain property lookup gives before the class is wrapped.
        expect(Reflect.get(new Leaf(), "shared")).toBe(expected);

        catchAsync(Leaf);

        expect(Reflect.get(new Leaf(), "shared")).toBe(expected);
        expect(Object.hasOwn(Leaf.prototype, "shared")).toBe(false);
        expect(Object.getOwnPropertyDescriptors(Far.prototype)).toEqual(farBefore);
        expect(Object.getOwnPropertyDescriptors(Near.prototype)).toEqual(nearBefore);

        // A method that only the farther class defines is still wrapped.
        expect(Object.hasOwn(Leaf.prototype, "onlyFar")).toBe(true);
        await expect(
          new Leaf().onlyFar(mockReq as Request, mockRes as Response, mockNext)
        ).resolves.toBeUndefined();
        expect(mockNext).toHaveBeenCalledTimes(1);
        expect((mockNext.mock.calls[0][0] as Error).message).toBe("far boom");
      }
    );

    it("wraps the nearer of two methods with the same name, never the farther one", async () => {
      const { Leaf, farRan } = buildChain({
        value: async () => {
          throw new Error("near boom");
        },
        writable: true,
      });

      catchAsync(Leaf);

      await expect(
        new Leaf().shared(mockReq as Request, mockRes as Response, mockNext)
      ).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe("near boom");
      expect(farRan).not.toHaveBeenCalled();
    });

    it("finds the nearer definition several levels up and below a decorated class", () => {
      class Far {
        async shared(_req: Request, _res: Response, _next: NextFunction) {}
      }
      @catchAsync
      class Decorated extends Far {}
      class Near extends Decorated {}
      Object.defineProperty(Near.prototype, "shared", {
        get: () => 1,
        configurable: true,
      });
      class Between extends Near {}
      class Leaf extends Between {}
      // The decorated class got its own wrapped copy, which Near's getter hides.
      expect(Object.hasOwn(Decorated.prototype, "shared")).toBe(true);

      catchAsync(Leaf);

      expect(Reflect.get(new Leaf(), "shared")).toBe(1);
      expect(Object.hasOwn(Leaf.prototype, "shared")).toBe(false);
    });

    it("keeps a getter that the wrapped class itself defines", () => {
      const { Leaf } = buildChain();
      Object.defineProperty(Leaf.prototype, "shared", {
        get: () => 1,
        configurable: true,
      });
      const before = Object.getOwnPropertyDescriptor(Leaf.prototype, "shared");

      catchAsync(Leaf);

      expect(Reflect.get(new Leaf(), "shared")).toBe(1);
      expect(Object.getOwnPropertyDescriptor(Leaf.prototype, "shared")).toEqual(before);
    });
  });

  describe("Decorated subclass of a decorated class (own-property marker)", () => {
    // A subclass constructor's [[Prototype]] is its parent constructor, so it
    // inherits the parent's static properties, the WRAPPED marker included.
    // Only a marker the subclass owns may make decorating it a no-op.
    const WRAPPED = Symbol.for("@hiprax/errors:catchAsync.wrapped");

    /**
     * Builds a fresh decorated `Base` and a decorated `Child extends Base`.
     * The `...BeforeChild` values are captured after `Base` was decorated and
     * before `Child` was, so a test can prove the child's decoration left the
     * parent alone.
     */
    function defineHierarchy() {
      const baseError = new Error("base boom");
      const ownError = new Error("child boom");
      const syncError = new Error("child sync boom");

      @catchAsync
      class Base {
        async base(_req: Request, _res: Response, _next: NextFunction) {
          throw baseError;
        }
      }
      const baseBeforeChild = Base.prototype.base;
      const baseDescriptorBeforeChild = Object.getOwnPropertyDescriptor(
        Base.prototype,
        "base"
      );
      const baseOwnKeysBeforeChild = Reflect.ownKeys(Base.prototype);

      @catchAsync
      class Child extends Base {
        async own(_req: Request, _res: Response, _next: NextFunction) {
          throw ownError;
        }

        ownSync(_req: Request, _res: Response, _next: NextFunction) {
          throw syncError;
        }
      }

      return {
        Base,
        Child,
        baseBeforeChild,
        baseDescriptorBeforeChild,
        baseOwnKeysBeforeChild,
        baseError,
        ownError,
        syncError,
      };
    }

    it("wraps the child's own async method, so its rejection resolves to undefined and reaches next once", async () => {
      const { Child, ownError } = defineHierarchy();
      const child = new Child();

      await expect(
        child.own(mockReq as Request, mockRes as Response, mockNext)
      ).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0]).toBe(ownError);
    });

    it("wraps the child's own sync method, so its throw reaches next instead of the caller", () => {
      const { Child, syncError } = defineHierarchy();
      const child = new Child();

      let result: unknown = "not called";
      expect(() => {
        result = child.ownSync(mockReq as Request, mockRes as Response, mockNext);
      }).not.toThrow();
      expect(result).toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0]).toBe(syncError);
    });

    it("shadows the parent's already-wrapped method onto the child by reference instead of re-wrapping it", async () => {
      const { Base, Child, baseError } = defineHierarchy();
      const child = new Child();

      await expect(
        child.base(mockReq as Request, mockRes as Response, mockNext)
      ).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0]).toBe(baseError);
      // Identity alone cannot tell reuse from a re-wrap attempt, because
      // wrapHandler returns an already-wrapped function unchanged; the reuse
      // branch itself is pinned by "reuses a parent-wrapped method by
      // reference when the child is decorated" below.
      expect(Object.getOwnPropertyDescriptor(Child.prototype, "base")?.value).toBe(
        Base.prototype.base
      );
    });

    it("leaves the decorated parent's prototype untouched when the child is decorated", () => {
      const {
        Base,
        baseBeforeChild,
        baseDescriptorBeforeChild,
        baseOwnKeysBeforeChild,
      } = defineHierarchy();

      expect(Base.prototype.base).toBe(baseBeforeChild);
      expect(Object.getOwnPropertyDescriptor(Base.prototype, "base")).toEqual(
        baseDescriptorBeforeChild
      );
      // No child method (own, ownSync) and no extra key leaked onto the parent.
      expect(Reflect.ownKeys(Base.prototype)).toEqual(baseOwnKeysBeforeChild);
      expect(Reflect.ownKeys(Base.prototype)).toEqual(["constructor", "base"]);
    });

    it("gives the child its own marker, so re-applying catchAsync to it is a no-op", () => {
      const { Child } = defineHierarchy();

      expect(Object.getOwnPropertyDescriptor(Child, WRAPPED)?.value).toBe(true);

      const ownBefore = Child.prototype.own;
      expect(catchAsync(Child)).toBe(Child);
      expect(Child.prototype.own).toBe(ownBefore);
    });

    it("wraps a subclass of a class wrapped by a manual catchAsync(...) call", async () => {
      const kidError = new Error("kid boom");
      const Parent = catchAsync(
        class ParentController {
          async parentOwn(_req: Request, _res: Response, _next: NextFunction) {
            throw new Error("parent boom");
          }
        }
      );
      class Kid extends Parent {
        async kidOwn(_req: Request, _res: Response, _next: NextFunction) {
          throw kidError;
        }
      }
      const originalKidOwn = Kid.prototype.kidOwn;
      const parentOwnBeforeKid = Parent.prototype.parentOwn;

      expect(catchAsync(Kid)).toBe(Kid);
      expect(Kid.prototype.kidOwn).not.toBe(originalKidOwn);
      expect(
        Object.getOwnPropertyDescriptor(Parent.prototype, "parentOwn")?.value
      ).toBe(parentOwnBeforeKid);

      const kid = new Kid();
      await expect(
        kid.kidOwn(mockReq as Request, mockRes as Response, mockNext)
      ).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0]).toBe(kidError);
    });

    it("wraps an undecorated middle class's methods onto a decorated leaf of a decorated root", async () => {
      const bError = new Error("b boom");
      const cError = new Error("c boom");

      @catchAsync
      class A {
        async aOwn(_req: Request, _res: Response, _next: NextFunction) {
          throw new Error("a boom");
        }
      }
      class B extends A {
        async bOnly(_req: Request, _res: Response, _next: NextFunction) {
          throw bError;
        }
      }
      const originalBOnly = B.prototype.bOnly;

      @catchAsync
      class C extends B {
        async cOwn(_req: Request, _res: Response, _next: NextFunction) {
          throw cError;
        }
      }

      const bOnlyOnC = Object.getOwnPropertyDescriptor(C.prototype, "bOnly")?.value;
      expect(bOnlyOnC).toEqual(expect.any(Function));
      expect(bOnlyOnC).not.toBe(originalBOnly);
      expect(B.prototype.bOnly).toBe(originalBOnly);
      expect(Object.getOwnPropertyDescriptor(C.prototype, "aOwn")?.value).toBe(
        A.prototype.aOwn
      );

      const c = new C();
      await expect(
        c.bOnly(mockReq as Request, mockRes as Response, mockNext)
      ).resolves.toBeUndefined();
      await expect(
        c.cOwn(mockReq as Request, mockRes as Response, mockNext)
      ).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(2);
      expect(mockNext.mock.calls[0][0]).toBe(bError);
      expect(mockNext.mock.calls[1][0]).toBe(cError);
    });

    it("wraps a plain function whose [[Prototype]] is a wrapped handler (inherited marker, not own)", () => {
      const plainError = new Error("plain boom");
      const inner = catchAsync(function other(
        _req: Request,
        _res: Response,
        _next: NextFunction
      ) {
        throw new Error("other boom");
      });
      function plain(_req: Request, _res: Response, _next: NextFunction) {
        throw plainError;
      }
      Object.setPrototypeOf(plain, inner);

      const wrapped = catchAsync(plain);
      expect(wrapped).not.toBe(plain);
      expect(wrapped).not.toBe(inner);

      let result: unknown = "not called";
      expect(() => {
        result = wrapped(mockReq as Request, mockRes as Response, mockNext);
      }).not.toThrow();
      expect(result).toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0]).toBe(plainError);
    });
  });

  describe("Idempotence guard (Task 10)", () => {
    it("returns the same wrapper when catchAsync is applied twice to a function", () => {
      const handler = (req: Request, res: Response, next: NextFunction) => {
        next();
      };
      const once = catchAsync(handler);
      const twice = catchAsync(once);
      expect(twice).toBe(once);
    });

    it("does not add a second wrapper layer (call still produces single next call)", async () => {
      const inner = jest.fn(
        async (_req: Request, _res: Response, _next: NextFunction) => {
          throw new Error("once-only");
        }
      );
      const wrappedOnce = catchAsync(inner);
      const wrappedTwice = catchAsync(wrappedOnce);
      // Idempotence: re-wrapping should yield the same reference.
      expect(wrappedTwice).toBe(wrappedOnce);

      await wrappedTwice(mockReq as Request, mockRes as Response, mockNext);
      // Underlying handler runs exactly once.
      expect(inner).toHaveBeenCalledTimes(1);
      // next() is invoked exactly once with the error.
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe("once-only");
    });

    it("does not double-wrap class methods when the decorator is applied twice", async () => {
      @catchAsync
      class TwiceDecoratedController {
        async work(_req: Request, _res: Response, _next: NextFunction) {
          throw new Error("twice-decorated boom");
        }
      }

      const firstMethodRef = TwiceDecoratedController.prototype.work;

      // Re-apply the decorator function-style to the same class.
      const SameClass = catchAsync(TwiceDecoratedController);
      expect(SameClass).toBe(TwiceDecoratedController);

      // Method reference must be unchanged after the second decoration.
      expect(TwiceDecoratedController.prototype.work).toBe(firstMethodRef);

      const instance = new TwiceDecoratedController();
      await instance.work(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );

      // Single call to next() with the original error — no double-wrap echo.
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe(
        "twice-decorated boom"
      );
    });
  });

  describe("Decorator signature compatibility (Task 14c)", () => {
    it("legacy decorator call (single argument) wraps the class", async () => {
      class LegacyController {
        async legacyMethod(_req: Request, _res: Response, _next: NextFunction) {
          throw new Error("legacy boom");
        }
      }

      // Manual / legacy call shape: catchAsync(MyClass)
      const Wrapped = catchAsync(LegacyController);
      expect(Wrapped).toBe(LegacyController);

      const instance = new LegacyController();
      await instance.legacyMethod(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );

      expect(mockNext).toHaveBeenCalledTimes(1);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe("legacy boom");
    });

    it("stage-3 decorator call shape wraps methods", async () => {
      class Stage3Controller {
        async stage3Method(_req: Request, _res: Response, _next: NextFunction) {
          throw new Error("stage-3 boom");
        }
      }

      // Simulate the stage-3 decorator call shape that TS 5.x emits when
      // `experimentalDecorators` is false. The runtime ignores `context`,
      // but the call must be type-compatible with the new overload.
      const fakeContext: ClassDecoratorContext = {
        kind: "class",
        name: "Stage3Controller",
        addInitializer: () => {},
        metadata: {},
      } as unknown as ClassDecoratorContext;

      const Wrapped = catchAsync(Stage3Controller, fakeContext);
      expect(Wrapped).toBe(Stage3Controller);

      const instance = new Stage3Controller();
      await instance.stage3Method(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );

      // Method was wrapped: the throw was forwarded to next() once.
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe("stage-3 boom");
    });

    it("stage-3 call ignores the context argument", () => {
      class IgnoresContext {
        async ping(_req: Request, _res: Response, _next: NextFunction) {
          /* no-op */
        }
      }

      // Pass an arbitrary value as context; runtime must not consult it.
      const result = catchAsync(IgnoresContext, {
        kind: "class",
        name: "IgnoresContext",
        addInitializer: () => {},
      } as any);

      expect(result).toBe(IgnoresContext);
      // Method on the prototype was replaced with a wrapped version.
      expect(typeof IgnoresContext.prototype.ping).toBe("function");
    });

    it("stage-3 decorator double-application stays idempotent", () => {
      class DoubleStage3 {
        async run(_req: Request, _res: Response, _next: NextFunction) {
          /* no-op */
        }
      }

      const ctx = {
        kind: "class",
        name: "DoubleStage3",
        addInitializer: () => {},
      } as any;

      const first = catchAsync(DoubleStage3, ctx);
      const firstMethodRef = DoubleStage3.prototype.run;
      const second = catchAsync(first, ctx);

      expect(second).toBe(first);
      // Method reference is unchanged after the second decoration.
      expect(DoubleStage3.prototype.run).toBe(firstMethodRef);
    });
  });

  describe("Arity preservation (Task 9)", () => {
    // Express's `app.use` distinguishes a normal request handler from an error
    // handler purely by `Function.length` (3 vs 4). The wrapper produced by
    // `catchAsync` MUST report the correct arity or registering
    // `catchAsync(errorHandler)` silently breaks every consumer's error
    // routing. These tests lock that contract in.

    it("preserves arity 3 for a (req, res, next) request handler", () => {
      const handler = catchAsync(
        (_req: Request, _res: Response, _next: NextFunction) => {
          /* no-op */
        }
      );
      expect(handler.length).toBe(3);
    });

    it("preserves arity 3 for an async (req, res, next) request handler", () => {
      const handler = catchAsync(
        async (_req: Request, _res: Response, _next: NextFunction) => {
          /* no-op */
        }
      );
      expect(handler.length).toBe(3);
    });

    it("preserves arity 4 for an (err, req, res, next) error handler", () => {
      const handler = catchAsync(
        (
          _err: any,
          _req: Request,
          _res: Response,
          _next: NextFunction
        ) => {
          /* no-op */
        }
      );
      expect(handler.length).toBe(4);
    });

    it("preserves arity 4 for an async (err, req, res, next) error handler", () => {
      const handler = catchAsync(
        async (
          _err: any,
          _req: Request,
          _res: Response,
          _next: NextFunction
        ) => {
          /* no-op */
        }
      );
      expect(handler.length).toBe(4);
    });

    it("normalizes arity to 3 for a (req, res) handler whose declared length is 2", () => {
      // No `as any` here: the wrapper's declared type now reports arity 3 for a
      // 2-parameter source, so the type and this runtime assertion agree. The
      // type-level counterpart lives in `tests/types/catchAsync.test-d.ts`.
      const inputFn = (_req: Request, _res: Response) => {
        /* no-op */
      };
      // Sanity-check the input arity so the test fails informatively if the
      // TS compiler ever transforms parameters in a way that changes .length.
      expect(inputFn.length).toBe(2);
      const handler = catchAsync(inputFn);
      expect(handler.length).toBe(3);
    });

    it("normalizes arity to 3 for a variadic (...args) handler whose declared length is 0", () => {
      const inputFn = ((..._args: any[]) => {
        /* no-op */
      }) as any;
      // A rest parameter contributes 0 to Function.length per the spec.
      expect(inputFn.length).toBe(0);
      const handler = catchAsync(inputFn);
      expect(handler.length).toBe(3);
    });

    it("normalizes arity to 3 for an (err, ...rest) handler whose declared length is 1 (not treated as an error handler)", () => {
      // (err, ...rest) reports length === 1, but it is *not* a length>=4 case,
      // so the wrapper falls into the 3-arg branch. This test documents that
      // exact behavior so anyone widening arity detection knows the contract.
      const inputFn = ((_err: any, ..._rest: any[]) => {
        /* no-op */
      }) as any;
      expect(inputFn.length).toBe(1);
      const handler = catchAsync(inputFn);
      // Per the implementation, only fn.length >= 4 yields a 4-arg wrapper.
      expect(handler.length).toBe(3);
    });

    it("normalizes a 3-param (err, req, res) error handler to arity 3, so it must not be used as error middleware", () => {
      // The runtime counterpart of the type-level pin in
      // tests/types/catchAsync.test-d.ts. The error-handler overload accepts this
      // shape (a function with fewer parameters is assignable to a signature with
      // more), but `fn.length` is 3, so the 3-arg wrapper is built and Express
      // would route it as a REQUEST handler. Declare all four parameters.
      const spy = jest.fn();
      const inputFn = (_err: any, _req: Request, _res: Response) => {
        spy();
      };
      expect(inputFn.length).toBe(3);
      const handler = catchAsync(inputFn);
      expect(handler.length).toBe(3);

      // Invoked the way Express calls a length-4 error handler, the 4th argument
      // is dropped by the 3-param wrapper, which reads `next` from argument 3.
      // That is `res`, not a function: the handler is never called.
      withEmitWarningSpy((emitWarning) => {
        const result = (handler as unknown as (...a: unknown[]) => unknown)(
          new Error("boom"),
          mockReq as Request,
          mockRes as Response,
          mockNext
        );
        expect(result).toBeUndefined();
        expect(spy).not.toHaveBeenCalled();
        expect(mockNext).not.toHaveBeenCalled();
        expect(emitWarning).toHaveBeenCalledTimes(1);
        expect(emitWarning).toHaveBeenCalledWith(
          expect.stringMatching(/"inputFn".*\bargument 3\b/),
          { code: "HIPRAX_ERRORS_NO_NEXT" }
        );
      });
    });
  });

  describe("Defensive coverage (hostile inputs)", () => {
    it("ignores a second next() call from the user handler (hasCalledNext guard)", async () => {
      // Locks in the `if (hasCalledNext) return;` early-return inside the
      // wrapped next. A buggy handler that calls next twice must not result
      // in two next() invocations downstream.
      const handler = catchAsync(
        (req: Request, res: Response, next: NextFunction) => {
          next(new Error("first"));
          next(new Error("second"));
        }
      );

      handler(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe("first");
    });

    it("skips a child's own method that was already wrapped before decoration", async () => {
      // Lock in the early-`continue` branch in the own-prototype loop:
      // when a method on the decorated class is already catchAsync-wrapped,
      // the decorator must leave it alone rather than wrap it twice.
      class Controller {}
      const inner = jest.fn(
        async (_req: Request, _res: Response, _next: NextFunction) => {
          throw new Error("pre-wrapped boom");
        }
      );
      const preWrapped = catchAsync(inner);
      (Controller.prototype as any).preWrapped = preWrapped;

      const Decorated = catchAsync(Controller);
      // The reference on the prototype is preserved (no re-wrap occurred).
      expect((Decorated.prototype as any).preWrapped).toBe(preWrapped);

      const instance = new (Decorated as any)();
      await instance.preWrapped(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );
      // Single call to next — the handler ran exactly once, no double dispatch.
      expect(inner).toHaveBeenCalledTimes(1);
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe(
        "pre-wrapped boom"
      );
    });

    it("does not shadow a parent method when the child overrides it with the same name", async () => {
      // The parent walk starts with the child's own names marked as defined
      // (`seenNames`). Without that, a child override would be replaced by a
      // wrapped copy of the parent method.
      class Parent {
        async shared(_req: Request, _res: Response, _next: NextFunction) {
          return "parent-shared";
        }
      }

      @catchAsync
      class Child extends Parent {
        async shared(_req: Request, _res: Response, _next: NextFunction) {
          return "child-shared";
        }
      }

      const child = new Child();
      const value = await child.shared(
        mockReq as Request,
        mockRes as Response,
        mockNext
      );
      expect(value).toBe("child-shared");
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("reuses a parent-wrapped method by reference when the child is decorated", async () => {
      // The parent class is NOT decorated, but one of its prototype methods
      // was wrapped manually (e.g., a router helper applied catchAsync to
      // it before installing it on the prototype). When the decorator on
      // the child walks the parent's prototype, the inherited method is
      // already WRAPPED — the shadow must reuse the same reference rather
      // than wrap it a second time. Locks the "already wrapped" arm of
      // `isAlreadyWrapped(originalMethod) ? originalMethod : wrapHandler(...)`.
      class Parent {}
      const preWrappedParentMethod = catchAsync(
        async function work(
          _req: Request,
          _res: Response,
          _next: NextFunction
        ) {
          throw new Error("parent pre-wrapped boom");
        }
      );
      (Parent.prototype as any).work = preWrappedParentMethod;

      @catchAsync
      class Child extends Parent {}

      // Child should now have its own shadowed descriptor for `work`,
      // pointing at the EXACT same wrapped function (no extra wrap layer).
      const childOwn = Object.getOwnPropertyDescriptor(
        Child.prototype,
        "work"
      );
      expect(childOwn).toBeDefined();
      expect(childOwn!.value).toBe(preWrappedParentMethod);

      const child = new (Child as any)();
      await child.work(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe(
        "parent pre-wrapped boom"
      );
    });

    it("skips non-function properties on the parent prototype during the parent walk", async () => {
      // The parent walk only shadows callable members. Data properties on
      // the parent prototype (constants, accessors backing fields, etc.)
      // must NOT be copied onto the child as own properties. Locks the
      // `!isFunction(descriptor.value)` branch in the parent-walk filter.
      class Parent {
        async work(_req: Request, _res: Response, _next: NextFunction) {
          throw new Error("inherited boom");
        }
      }
      (Parent.prototype as any).version = "1.0";
      (Parent.prototype as any).config = { debug: true };

      @catchAsync
      class Child extends Parent {}

      // Function methods are shadowed onto child:
      expect(
        Object.getOwnPropertyDescriptor(Child.prototype, "work")
      ).toBeDefined();
      // Data properties are NOT shadowed:
      expect(
        Object.getOwnPropertyDescriptor(Child.prototype, "version")
      ).toBeUndefined();
      expect(
        Object.getOwnPropertyDescriptor(Child.prototype, "config")
      ).toBeUndefined();

      // Sanity: the child still sees the inherited data via prototype lookup.
      const child = new Child() as any;
      expect(child.version).toBe("1.0");
      expect(child.config.debug).toBe(true);
    });

    it("treats a Proxy whose WRAPPED-symbol read throws as not-yet-wrapped", () => {
      // Triggers the catch in `isAlreadyWrapped` when reading the marker
      // throws. The helper reads the OWN descriptor, so the
      // `getOwnPropertyDescriptor` trap is the one that reaches the catch; the
      // `get` trap covers a plain `value[WRAPPED]` read. Without the guard,
      // `catchAsync` would propagate a hostile trap's throw out of the wrapper
      // construction step.
      const WRAPPED = Symbol.for("@hiprax/errors:catchAsync.wrapped");
      const inner = function hostile(
        _req: Request,
        _res: Response,
        next: NextFunction
      ) {
        next();
      };
      const proxy = new Proxy(inner, {
        get(target, prop, receiver) {
          if (prop === WRAPPED) {
            throw new Error("hostile WRAPPED getter");
          }
          return Reflect.get(target, prop, receiver);
        },
        getOwnPropertyDescriptor(target, prop) {
          if (prop === WRAPPED) {
            throw new Error("hostile WRAPPED descriptor");
          }
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      });

      expect(() => catchAsync(proxy as any)).not.toThrow();
      const wrapped = catchAsync(proxy as any) as any;
      expect(typeof wrapped).toBe("function");
      // Not-yet-wrapped means a fresh wrapper, never the proxy handed back.
      expect(wrapped).not.toBe(proxy);
      // The wrapper itself behaves normally: invoking it forwards to next.
      wrapped(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledTimes(1);
    });

    it("does not produce an unhandled rejection when async handler rejects and next throws synchronously", async () => {
      // Guards the try/catch around wrappedNext() in the async .catch() callback.
      // Without the guard, a synchronously-throwing next() would escape the
      // callback and turn the returned promise into a rejected promise. Under
      // Express 4 (which discards middleware return values and never awaits them)
      // that rejection is unobserved and process-fatal on Node 15+.
      const throwingNext: jest.Mock = jest.fn().mockImplementation(() => {
        throw new Error("next threw synchronously");
      });

      const handler = catchAsync(
        async (_req: Request, _res: Response, _next: NextFunction) => {
          throw new Error("handler rejection");
        }
      );

      await expect(
        handler(mockReq as Request, mockRes as Response, throwingNext as unknown as NextFunction)
      ).resolves.toBeUndefined();
      expect(throwingNext).toHaveBeenCalledTimes(1);
    });
  });

  describe("Thenable results are adopted into a native Promise", () => {
    // `PromiseLike` guarantees `then` and nothing else, so the wrapper must
    // not call `catch` on a handler's result. Adopting the result into a
    // native promise also means Express 5's router never sees a non-native
    // thenable.

    type Settle = (
      onFulfilled: (value: unknown) => void,
      onRejected: (reason: unknown) => void
    ) => void;

    /**
     * A thenable that has `then` and nothing else. Build it outside the
     * handler, so a failed precondition fails the test instead of being
     * caught by the wrapper and forwarded to `next`.
     */
    function thenOnly(settle: Settle): { then: Settle } {
      const thenable = { then: settle };
      // Precondition: no `catch` to fall back on, own or inherited.
      expect(Object.keys(thenable)).toEqual(["then"]);
      expect("catch" in thenable).toBe(false);
      return thenable;
    }

    it("returns a native Promise that resolves to a then-only thenable's value without calling next", async () => {
      const thenable = thenOnly((onFulfilled) => onFulfilled("ok"));
      const handler = catchAsync(() => thenable);

      const result: unknown = handler(mockReq as Request, mockRes as Response, mockNext);

      expect(result).toBeInstanceOf(Promise);
      expect((result as Promise<unknown>).constructor).toBe(Promise);
      await expect(result).resolves.toBe("ok");
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("forwards a then-only thenable's rejection to next as the original error, not a TypeError", async () => {
      const boom = new Error("thenable boom");
      const thenable = thenOnly((_onFulfilled, onRejected) => onRejected(boom));
      const handler = catchAsync(() => thenable);

      const result: unknown = handler(mockReq as Request, mockRes as Response, mockNext);

      expect(result).toBeInstanceOf(Promise);
      expect((result as Promise<unknown>).constructor).toBe(Promise);
      await expect(result).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0]).toBe(boom);
      expect(mockNext.mock.calls[0][0]).not.toBeInstanceOf(TypeError);
    });

    it("wraps a then-only thenable's non-Error rejection in an Error before calling next", async () => {
      const thenable = thenOnly((_onFulfilled, onRejected) => onRejected("str-reason"));
      const handler = catchAsync(() => thenable);

      const result: unknown = handler(mockReq as Request, mockRes as Response, mockNext);

      expect(result).toBeInstanceOf(Promise);
      expect((result as Promise<unknown>).constructor).toBe(Promise);
      await expect(result).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      const forwarded = mockNext.mock.calls[0][0];
      expect(forwarded).toBeInstanceOf(Error);
      expect(forwarded).not.toBeInstanceOf(TypeError);
      expect((forwarded as Error).message).toBe("Non-Error thrown/rejected: str-reason");
    });

    it("forwards an error thrown synchronously by a thenable's then to next and still returns a native Promise", async () => {
      const thrown = new Error("then threw");
      const thenable = thenOnly(() => {
        throw thrown;
      });
      const handler = catchAsync(() => thenable);

      const result: unknown = handler(mockReq as Request, mockRes as Response, mockNext);

      expect(result).toBeInstanceOf(Promise);
      expect((result as Promise<unknown>).constructor).toBe(Promise);
      await expect(result).resolves.toBeUndefined();
      expect(result).not.toBe(thenable);
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0]).toBe(thrown);
      expect(mockNext.mock.calls[0][0]).not.toBeInstanceOf(TypeError);
    });

    it("adopts a non-native thenable that has catch through its then, never calling its own catch", async () => {
      class CustomThenable {
        readonly thenCalls: unknown[][] = [];
        readonly catch = jest.fn();

        then(
          onFulfilled?: (value: string) => unknown,
          onRejected?: (reason: unknown) => unknown
        ): Promise<unknown> {
          this.thenCalls.push([onFulfilled, onRejected]);
          return Promise.resolve("value").then(onFulfilled, onRejected);
        }
      }
      const thenable = new CustomThenable();
      expect(thenable).not.toBeInstanceOf(Promise);
      const handler = catchAsync(() => thenable);

      const result: unknown = handler(mockReq as Request, mockRes as Response, mockNext);

      expect(result).toBeInstanceOf(Promise);
      expect((result as Promise<unknown>).constructor).toBe(Promise);
      expect(result).not.toBe(thenable);
      await expect(result).resolves.toBe("value");
      expect(thenable.thenCalls).toHaveLength(1);
      expect(thenable.catch).not.toHaveBeenCalled();
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("forwards a then-only thenable's rejection from a 4-parameter error handler to next", async () => {
      const failure = new Error("error handler thenable boom");
      const incoming = new Error("incoming");
      const thenable = thenOnly((_onFulfilled, onRejected) => onRejected(failure));
      const handler = catchAsync(
        (_err: Error, _req: Request, _res: Response, _next: NextFunction) => thenable
      );
      expect(handler.length).toBe(4);

      const result: unknown = handler(
        incoming,
        mockReq as Request,
        mockRes as Response,
        mockNext
      );

      expect(result).toBeInstanceOf(Promise);
      expect((result as Promise<unknown>).constructor).toBe(Promise);
      await expect(result).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0]).toBe(failure);
      expect(mockNext.mock.calls[0][0]).not.toBe(incoming);
    });

    it("re-wraps a Promise subclass instance into a native Promise and still forwards its rejection once", async () => {
      // The one observable difference of adoption: `Promise.resolve` returns a
      // native promise unchanged, but re-wraps a subclass instance.
      class SubPromise<T> extends Promise<T> {}

      const resolving = catchAsync(() => SubPromise.resolve("v"));
      const resolved: unknown = resolving(mockReq as Request, mockRes as Response, mockNext);

      expect(resolved).toBeInstanceOf(Promise);
      expect((resolved as Promise<unknown>).constructor).toBe(Promise);
      expect(resolved).not.toBeInstanceOf(SubPromise);
      await expect(resolved).resolves.toBe("v");
      expect(mockNext).not.toHaveBeenCalled();

      const err = new Error("sub boom");
      const rejecting = catchAsync(() => SubPromise.reject(err));
      const rejected: unknown = rejecting(mockReq as Request, mockRes as Response, mockNext);

      await expect(rejected).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockNext.mock.calls[0][0]).toBe(err);
    });
  });

  describe("What counts as an Error", () => {
    // Every vm context has its own Error, and Jest runs tests in such a
    // context, so `instanceof Error` misses the errors that Node core raises.
    const coreError = (): unknown => {
      try {
        return readFileSync(join(__dirname, "no-such-file"));
      } catch (error) {
        return error;
      }
    };
    class TaggedError extends Error {
      get [Symbol.toStringTag]() {
        return "TaggedError";
      }
    }

    /** Throws `value` once and rejects with it once; returns what reached next. */
    async function forward(value: unknown): Promise<unknown[]> {
      const throwing = catchAsync(() => {
        throw value;
      });
      throwing(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledTimes(1);
      const rejecting = catchAsync(async () => {
        throw value;
      });
      await rejecting(mockReq as Request, mockRes as Response, mockNext);
      expect(mockNext).toHaveBeenCalledTimes(2);
      return mockNext.mock.calls.map(([forwarded]) => forwarded);
    }

    it.each<[string, () => unknown]>([
      ["an error of another vm context", () => runInNewContext('new TypeError("boom")')],
      ["an error that Node core raised", coreError],
      ["an abort reason (a DOMException)", () => AbortSignal.abort().reason],
      ["an error without a prototype", () => Object.setPrototypeOf(new Error("boom"), null)],
      ["an object that declares itself an Error", () => ({ [Symbol.toStringTag]: "Error" })],
    ])("forwards %s as itself, although instanceof misses it", async (_name, create) => {
      const value = create();
      expect(value instanceof Error).toBe(false);

      const [thrown, rejected] = await forward(value);

      expect(thrown).toBe(value);
      expect(rejected).toBe(value);
    });

    it.each<[string, () => unknown]>([
      ["an object that inherits from Error.prototype", () => Object.create(Error.prototype)],
      ["an error with a string tag of its own", () => new TaggedError("boom")],
    ])("forwards %s as itself, although its string tag is not Error", async (_name, create) => {
      const value = create();
      expect(Object.prototype.toString.call(value)).not.toBe("[object Error]");

      const [thrown, rejected] = await forward(value);

      expect(thrown).toBe(value);
      expect(rejected).toBe(value);
    });

    it("wraps plain data that only looks like an error", async () => {
      const data = { name: "Error", message: "boom", stack: "Error: boom", statusCode: 404 };

      const [thrown, rejected] = await forward(data);

      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe(
        "Non-Error thrown synchronously: [object Object]"
      );
      expect(thrown).not.toHaveProperty("statusCode");
      expect(rejected).toBeInstanceOf(Error);
      expect((rejected as Error).message).toBe("Non-Error thrown/rejected: [object Object]");
      expect(rejected).not.toHaveProperty("statusCode");
    });
  });

  describe("Non-Error values whose conversion to an Error throws", () => {
    // The wrapper turns a non-Error throw or rejection into an Error whose
    // message embeds `String(value)`. That conversion throws for a
    // null-prototype object and for an object whose `toString` throws, and
    // the check for an error itself throws for a Proxy whose `getPrototypeOf`
    // trap throws or that has been revoked, and for a value whose string tag
    // has a throwing getter. None of that may escape: on the async path an
    // escape rejects the wrapper's promise instead of reaching `next`, which
    // Express 4 leaves as an unhandled rejection and a hung request.
    const UNPRINTABLE = "[unprintable object]";

    function nullPrototypeObject(): object {
      const value = Object.create(null) as object;
      // Precondition: this value really cannot be converted to a string.
      expect(() => String(value)).toThrow(TypeError);
      return value;
    }

    it("forwards an async rejection with a null-prototype object to next instead of rejecting", async () => {
      const reason = nullPrototypeObject();
      const handler = catchAsync(async () => {
        throw reason;
      });

      const result: unknown = handler(mockReq as Request, mockRes as Response, mockNext);

      await expect(result).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      const forwarded = mockNext.mock.calls[0][0];
      expect(forwarded).toBeInstanceOf(Error);
      expect(forwarded).not.toBeInstanceOf(TypeError);
      expect((forwarded as Error).message).toBe(`Non-Error thrown/rejected: ${UNPRINTABLE}`);
    });

    it("forwards a thenable rejection whose toString throws, never the toString error", async () => {
      const toStringError = new Error("toString boom");
      const reason = {
        toString(): string {
          throw toStringError;
        },
      };
      expect(() => String(reason)).toThrow(toStringError);
      const handler = catchAsync(() => ({
        then(_onFulfilled: unknown, onRejected: (value: unknown) => void) {
          onRejected(reason);
        },
      }));

      const result: unknown = handler(mockReq as Request, mockRes as Response, mockNext);

      await expect(result).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      const forwarded = mockNext.mock.calls[0][0];
      expect(forwarded).not.toBe(toStringError);
      expect(forwarded).toBeInstanceOf(Error);
      expect((forwarded as Error).message).toBe(`Non-Error thrown/rejected: ${UNPRINTABLE}`);
    });

    it("forwards an async rejection whose instanceof check throws (hostile Proxy) to next", async () => {
      const trapError = new Error("getPrototypeOf boom");
      const reason = new Proxy(
        {},
        {
          getPrototypeOf() {
            throw trapError;
          },
        }
      );
      expect(() => reason instanceof Error).toThrow(trapError);
      const handler = catchAsync(async () => {
        throw reason;
      });

      const result: unknown = handler(mockReq as Request, mockRes as Response, mockNext);

      await expect(result).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      const forwarded = mockNext.mock.calls[0][0];
      expect(forwarded).toBeInstanceOf(Error);
      expect(forwarded).not.toBe(trapError);
      expect(forwarded).not.toBe(reason);
      expect((forwarded as Error).message).toBe(`Non-Error thrown/rejected: ${UNPRINTABLE}`);
    });

    it("forwards an async rejection with a revoked Proxy to next, described by its typeof", async () => {
      // A function target makes `typeof` report "function", which pins that
      // the fallback names the value's type rather than a fixed word.
      const { proxy, revoke } = Proxy.revocable(function target() {}, {});
      revoke();
      expect(typeof proxy).toBe("function");
      expect(() => proxy instanceof Error).toThrow(TypeError);
      const handler = catchAsync(async () => {
        throw proxy;
      });

      const result: unknown = handler(mockReq as Request, mockRes as Response, mockNext);

      await expect(result).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      const forwarded = mockNext.mock.calls[0][0];
      expect(forwarded).toBeInstanceOf(Error);
      expect(forwarded).not.toBe(proxy);
      expect(forwarded).not.toBeInstanceOf(TypeError);
      expect((forwarded as Error).message).toBe(
        "Non-Error thrown/rejected: [unprintable function]"
      );
    });

    it("forwards a synchronous throw of a null-prototype object to next instead of throwing", () => {
      const thrown = nullPrototypeObject();
      const handler = catchAsync(() => {
        throw thrown;
      });

      let result: unknown = "not called";
      expect(() => {
        result = handler(mockReq as Request, mockRes as Response, mockNext);
      }).not.toThrow();
      expect(result).toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      const forwarded = mockNext.mock.calls[0][0];
      expect(forwarded).toBeInstanceOf(Error);
      expect(forwarded).not.toBeInstanceOf(TypeError);
      expect((forwarded as Error).message).toBe(
        `Non-Error thrown synchronously: ${UNPRINTABLE}`
      );
    });

    it("forwards an async rejection whose string tag throws to next, never the tag's error", async () => {
      const tagError = new Error("toStringTag boom");
      const reason = {
        get [Symbol.toStringTag](): string {
          throw tagError;
        },
        toString: () => "readable",
      };
      expect(() => Object.prototype.toString.call(reason)).toThrow(tagError);
      const handler = catchAsync(async () => {
        throw reason;
      });

      const result: unknown = handler(mockReq as Request, mockRes as Response, mockNext);

      await expect(result).resolves.toBeUndefined();
      expect(mockNext).toHaveBeenCalledTimes(1);
      const forwarded = mockNext.mock.calls[0][0];
      expect(forwarded).not.toBe(tagError);
      expect(forwarded).toBeInstanceOf(Error);
      expect((forwarded as Error).message).toBe(`Non-Error thrown/rejected: ${UNPRINTABLE}`);
    });

    it("keeps the exact messages for non-Error values whose conversion succeeds", async () => {
      const syncHandler = catchAsync(() => {
        throw 42;
      });
      syncHandler(mockReq as Request, mockRes as Response, mockNext);

      const asyncHandler = catchAsync(async () => {
        throw Symbol("reason");
      });
      await expect(
        asyncHandler(mockReq as Request, mockRes as Response, mockNext)
      ).resolves.toBeUndefined();

      expect(mockNext).toHaveBeenCalledTimes(2);
      expect((mockNext.mock.calls[0][0] as Error).message).toBe(
        "Non-Error thrown synchronously: 42"
      );
      expect((mockNext.mock.calls[1][0] as Error).message).toBe(
        "Non-Error thrown/rejected: Symbol(reason)"
      );
      expect((mockNext.mock.calls[1][0] as Error).message).not.toContain("[unprintable");
    });
  });
});
