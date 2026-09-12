import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(join(here, "runtime", name), "utf8");
const implemented = (source) => new Set([...source.matchAll(/function __NAME__\.(\w+)/g)].map((m) => m[1]));
const array = read("array.luau");
const string = read("string.luau");
const arrayMethods = implemented(array);
const stringMethods = implemented(string);
function isArray(type, seen = /* @__PURE__ */ new Set()) {
  if (!type || seen.has(type)) return false;
  seen.add(type);
  switch (type.kind) {
    case "array":
    case "tuple":
      return true;
    case "union":
      return type.types.filter((m) => !(m.kind === "primitive" && m.name === "nil")).every((m) => isArray(m, seen));
    case "typeParam":
      return isArray(type.constraint, seen);
    default:
      return false;
  }
}
function isString(type, seen = /* @__PURE__ */ new Set()) {
  if (!type || seen.has(type)) return false;
  seen.add(type);
  switch (type.kind) {
    case "primitive":
      return type.name === "string";
    case "literal":
      return type.base === "string";
    case "templateLiteral":
      return true;
    case "union":
      return type.types.filter((m) => !(m.kind === "primitive" && m.name === "nil")).every((m) => isString(m, seen));
    case "typeParam":
      return isString(type.constraint, seen);
    default:
      return false;
  }
}
const plugin = {
  runtime: { array, string },
  methodCall({ method, receiver, use }) {
    if (isArray(receiver) && arrayMethods.has(method)) return { callee: `${use("array")}.${method}` };
    if (isString(receiver) && stringMethods.has(method)) return { callee: `${use("string")}.${method}` };
    return void 0;
  }
};
var lowering_default = plugin;
export {
  lowering_default as default
};
