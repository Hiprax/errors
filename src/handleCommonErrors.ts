import ErrorHandler, { ERROR_HANDLER_BRAND } from "./ErrorHandler";
import errorCodes from "./errorCodes";

/** The longest array the language allows. */
const MAX_ARRAY_LENGTH = 2 ** 32 - 1;

/** Reads one property; a throwing accessor or a revoked Proxy reads as `undefined`. */
function read(target: unknown, key: PropertyKey): unknown {
  try {
    return (target as Record<PropertyKey, unknown> | null | undefined)?.[key];
  } catch {
    return undefined;
  }
}

/** The non-empty string at `key`, or `undefined`. */
function readText(target: unknown, key: PropertyKey): string | undefined {
  const value = read(target, key);
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** `String(value)`, or `undefined` when the value has no string form. */
function toText(value: unknown): string | undefined {
  try {
    return String(value);
  } catch {
    return undefined;
  }
}

/**
 * The elements of an array, each read on its own. A hole or an element that
 * cannot be read is left out; anything but an array is empty.
 */
function elementsOf(value: unknown): unknown[] {
  const elements: unknown[] = [];
  try {
    if (!Array.isArray(value)) return elements;
    // Converted once, because a Proxy can answer with anything. One that claims
    // an impossible length would keep the loop below running forever.
    const length = Math.trunc(value.length);
    if (length > MAX_ARRAY_LENGTH) return elements;
    for (let index = 0; index < length; index += 1) {
      try {
        if (index in value) elements.push(value[index]);
      } catch {
        // Costs only this element.
      }
    }
  } catch {
    // A revoked Proxy, or a `length` that cannot be read.
  }
  return elements;
}

/** The own enumerable values of an object, each read on its own. */
function valuesOf(value: unknown): unknown[] {
  // A string would be listed character by character.
  if (typeof value === "string") return [];
  try {
    return Object.keys(value ?? {}).map((key) => read(value, key));
  } catch {
    return [];
  }
}

/** The message of a validation entry (an error-like object). */
function entryMessage(entry: unknown): string | undefined {
  return isObject(entry) ? readText(entry, "message") : undefined;
}

/** Joins the non-empty parts; `undefined` when there are none. */
function joinTexts(
  parts: Array<string | undefined>,
  separator: string
): string | undefined {
  return parts.filter(Boolean).join(separator) || undefined;
}

/** True for an array. A revoked Proxy, on which `Array.isArray` throws, is not one. */
function isList(value: unknown): boolean {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

/**
 * The text of an error named "ValidationError", a name that several libraries
 * and many applications use. The entries of `errors` come first: a list of
 * strings (Yup) or error-like objects, or a map of error-like objects (Mongoose).
 */
function validationText(err: object): string | undefined {
  const errors = read(err, "errors");
  const listed = isList(errors);
  const entries = valuesOf(errors).map((entry) =>
    listed && typeof entry === "string" ? entry : entryMessage(entry)
  );
  const text = joinTexts(entries, ", ");
  if (text) return text;

  // `Joi.assert` replaces `message` with a dump of the whole validated object, so
  // a Joi error answers with the texts in `details` and never with its message.
  if (read(err, "isJoi") === true) {
    return joinTexts(elementsOf(read(err, "details")).map(entryMessage), ", ");
  }
  // A map without texts gets the fixed answer: Mongoose's own message sums up the
  // entries and names the model.
  return isObject(errors) && !listed ? undefined : readText(err, "message");
}

/**
 * True for an error to answer as a failed axios call. The name is not enough:
 * axios copies the name of the error it wraps (`"Error"` for a DNS failure,
 * `"SyntaxError"` for an unparsable upstream body), so the `isAxiosError` flag
 * decides. Under a name other than "AxiosError", a status that the application
 * assigned leaves the error to the other rules. That is a numeric `statusCode`,
 * which axios itself never sets, or a numeric `status` other than the response's,
 * which is the one axios sets. (axios can also copy either from the error it
 * wraps, and that counts as assigned.)
 */
function isAxiosFailure(err: object, name: unknown): boolean {
  if (name === "AxiosError") return true;
  if (read(err, "isAxiosError") !== true) return false;
  if (typeof read(err, "statusCode") === "number") return false;
  const status = read(err, "status");
  return typeof status !== "number" || status === read(read(err, "response"), "status");
}

function mapAxiosFailure(err: object, name: unknown): ErrorHandler {
  const fallback = "Error communicating with an external service";
  const response = read(err, "response");
  const status = read(response, "status");
  // Only a known 4xx/5xx upstream status is passed through. `response.data` is
  // deliberately not read, so upstream payloads cannot leak.
  if (typeof status !== "number" || !errorCodes.has(status)) {
    return new ErrorHandler(fallback, 502, { cause: err });
  }
  // A JSON parser can quote the body in its message, so that text is not sent.
  const own = name === "SyntaxError" ? undefined : readText(err, "message");
  const message = own ?? fallback;
  const statusText = readText(response, "statusText");
  return new ErrorHandler(
    statusText ? `${message} (${statusText})` : message,
    status,
    { cause: err }
  );
}

/**
 * Keeps the error's own message and status. Both of Express's status properties
 * count: a numeric `statusCode` wins (and `status` is then never read), otherwise
 * a numeric `status`, otherwise 500. Express itself looks at `status` first.
 */
function keepOwnStatus(err: object): ErrorHandler {
  const statusCode = read(err, "statusCode");
  const status = typeof statusCode === "number" ? statusCode : read(err, "status");
  return new ErrorHandler(
    readText(err, "message") ?? "Unhandled server error",
    typeof status === "number" ? status : 500,
    { cause: err }
  );
}

/**
 * Picks the answer for a failed axios call or a recognized `name`; other errors
 * keep their own status.
 */
function mapByName(err: object, name: unknown): ErrorHandler {
  if (isAxiosFailure(err, name)) {
    return mapAxiosFailure(err, name);
  }

  switch (name) {
    case "CastError": {
      const path = read(err, "path");
      const field = path == null ? undefined : toText(path);
      return new ErrorHandler(
        `Resource not found. Invalid ${field || "unknown"}`,
        400,
        { cause: err }
      );
    }
    case "ValidationError":
      return new ErrorHandler(validationText(err) ?? "Validation error", 400, {
        cause: err,
      });
    case "ZodError":
    case "$ZodError": {
      const issues = elementsOf(read(err, "issues")).map(entryMessage);
      return new ErrorHandler(joinTexts(issues, ", ") ?? "Validation error", 400, {
        cause: err,
      });
    }
    case "JsonWebTokenError":
    case "TokenExpiredError":
    case "NotBeforeError":
      return new ErrorHandler(
        "JSON Web Token is invalid or expired. Please try again",
        401,
        { cause: err }
      );
    case "SyntaxError":
      return new ErrorHandler("Malformed JSON or invalid syntax", 400, {
        cause: err,
      });
    case "AggregateError": {
      const reasons = elementsOf(read(err, "errors")).map((reason) => {
        const own = isObject(reason) ? read(reason, "message") : undefined;
        return typeof own === "string" ? own : toText(reason);
      });
      return new ErrorHandler(
        joinTexts(reasons, "; ") ?? "Multiple errors occurred",
        500,
        { cause: err }
      );
    }
    default:
      return keepOwnStatus(err);
  }
}

/**
 * Handles common error scenarios and maps them to appropriate `ErrorHandler` instances.
 * This function ensures consistent formatting for different error types.
 *
 * An `ErrorHandler`, subclass instances included, keeps its own status and
 * message whatever its `name`.
 *
 * An axios error (named "AxiosError", or with `isAxiosError` set to `true`)
 * answers with the upstream status if that is a known 4xx/5xx code, otherwise
 * 502. Under a name other than "AxiosError", one to which the application
 * assigned a status is handled like any other error.
 *
 * Any other error without a recognized `name` keeps its own status and message: a
 * numeric `statusCode` if present, otherwise a numeric `status`, otherwise 500.
 * Codes outside the known 4xx/5xx table are normalized to 500 by `ErrorHandler`.
 *
 * Never throws: a property that cannot be read counts as missing. An error that
 * is not an `ErrorHandler` gets a generic 500 if its `name` cannot be read, or if
 * the message would be longer than a string can be.
 *
 * @param {any} err - The original error object.
 * @returns {ErrorHandler} - A standardized error object.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Mapper accepts arbitrary error shapes from third-party libraries (Mongoose, Axios, Zod, JWT, etc.).
export const handleCommonErrors = (err: any): ErrorHandler => {
  if (!isObject(err)) {
    return new ErrorHandler("Unexpected error occurred", 500);
  }

  if (read(err, ERROR_HANDLER_BRAND) === true) {
    return keepOwnStatus(err);
  }

  try {
    return mapByName(err, (err as { name?: unknown }).name);
  } catch {
    // The name cannot be read, or the text would be longer than a string can be.
    return new ErrorHandler("Unexpected error occurred", 500, { cause: err });
  }
};
