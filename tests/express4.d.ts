// Ambient module for the `express4` devDependency alias (npm:express@4), which
// ships no types of its own. The runtime API used by the tests is identical
// across majors, so the Express 5 declarations are reused.
declare module "express4" {
  import express from "express";
  export default express;
}
