/**
 * @module errors
 * This module provides a centralized error-handling mechanism for Express applications.
 * It defines a custom error class `ErrorHandler`, helper functions for common error types,
 * and an Express middleware to handle errors gracefully.
 */

export { default as ErrorHandler } from "./ErrorHandler";
export type { ErrorHandlerOptions } from "./ErrorHandler";
export { default as errorMiddleware, createErrorMiddleware } from "./errorMiddleware";
export type { ErrorPayload, ErrorMiddlewareOptions } from "./errorMiddleware";
export { default as errorCodes } from "./errorCodes";
export { catchAsync } from "./catchAsync";
export type {
  AsyncRequestHandler,
  AsyncErrorRequestHandler,
  WrappedResult,
} from "./catchAsync";
export { handleCommonErrors } from "./handleCommonErrors";
export { httpErrors } from "./httpErrors";
export type { ErrorFactory } from "./httpErrors";
