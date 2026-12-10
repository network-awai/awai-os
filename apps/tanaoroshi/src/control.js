// Generated from tanaoroshi/control.cljc by scripts/domain.mts. Do not edit.
function __toFn(x) {
  if (x == null || typeof x === "function") return x;
  if (typeof x === "string") return (coll, d) => get(coll, x, d);
  switch (typeConst(x)) {
    case MAP_TYPE:
    case ARRAY_TYPE:
    case OBJECT_TYPE:
    case SET_TYPE:
      return (k, d) => get(x, k, d);
    case INSTANCE_TYPE:
      if (x[ILookup__lookup] !== void 0) return (k, d) => get(x, k, d);
  }
  return x;
}
var MAP_TYPE = 1;
var ARRAY_TYPE = 2;
var OBJECT_TYPE = 3;
var LIST_TYPE = 4;
var SET_TYPE = 5;
var LAZY_ITERABLE_TYPE = 6;
var INSTANCE_TYPE = 7;
var TYPE_TAG = /* @__PURE__ */ Symbol.for("squint.core/type");
// @__NO_SIDE_EFFECTS__
function defclass(c) {
  return c;
}
// @__NO_SIDE_EFFECTS__
function withApply(f, applyFn) {
  f.squint$lang$variadic = applyFn;
  return f;
}
function isObj(coll) {
  return coll.constructor === Object;
}
function isVectorArray(x) {
  return Array.isArray(x) && x[TYPE_TAG] !== LIST_TYPE;
}
function typeConst(obj) {
  if (obj == null) {
    return void 0;
  }
  if (isObj(obj)) {
    return OBJECT_TYPE;
  }
  if (obj instanceof Map) return MAP_TYPE;
  if (obj instanceof Set) return SET_TYPE;
  const tag = obj[TYPE_TAG];
  if (tag !== void 0) return tag;
  if (isVectorArray(obj)) return ARRAY_TYPE;
  if (typeof obj === "object") return INSTANCE_TYPE;
  return void 0;
}
function get(coll, key, otherwise = void 0) {
  if (coll == null) {
    return otherwise;
  }
  let v;
  if (isObj(coll)) {
    v = coll[key];
    if (v === void 0) {
      return otherwise;
    } else {
      return v;
    }
  }
  let g;
  switch (typeConst(coll)) {
    case SET_TYPE:
      if (coll.has(key)) v = key;
      break;
    case MAP_TYPE:
      v = coll.get(key);
      break;
    case ARRAY_TYPE:
      v = coll[key];
      break;
    default:
      if (coll[ILookup__lookup] !== void 0) {
        v = coll[ILookup__lookup](coll, key, otherwise);
        return v === void 0 ? otherwise : v;
      }
      g = coll["get"];
      if (typeof g === "function") {
        try {
          v = coll.get(key);
          break;
        } catch (e) {
        }
      }
      v = coll[key];
      break;
  }
  return v !== void 0 ? v : otherwise;
}
var MAP_ENTRY = /* @__PURE__ */ Symbol.for("squint.core/map-entry");
function tagMapEntry(e) {
  e[MAP_ENTRY] = true;
  return e;
}
function iterable(x) {
  if (x === null || x === void 0) {
    return [];
  }
  if (x[Symbol.iterator]) {
    return x;
  }
  if (x[ISeqable__seq] !== void 0) return iterable(x[ISeqable__seq](x));
  if (isObj(x)) return Object.entries(x).map(tagMapEntry);
  throw new TypeError(`${x} is not iterable`);
}
var IIterable = /* @__PURE__ */ Symbol.for("squint.core/IIterable");
function _iterator(coll) {
  return coll[Symbol.iterator]();
}
var es6_iterator = _iterator;
function first(coll) {
  if (coll == null) return void 0;
  if (Array.isArray(coll)) return coll[0];
  if (coll instanceof LazyIterable) {
    coll.force();
    return coll.chunk === null ? void 0 : coll.chunk[0];
  }
  const [first2] = iterable(coll);
  return first2;
}
var CHUNK_SIZE = 32;
var LazyIterable = /* @__PURE__ */ defclass(
  class LazyIterable2 {
    constructor(step) {
      this[TYPE_TAG] = LAZY_ITERABLE_TYPE;
      this[IIterable] = true;
      this.step = step;
      this.realized = false;
      this.chunk = null;
      this._rest = null;
    }
    force() {
      if (!this.realized) {
        this.realized = true;
        const r = this.step();
        this.step = null;
        if (r !== null && r !== void 0) {
          this.chunk = r[0];
          this._rest = new LazyIterable2(r[1]);
        }
      }
      return this;
    }
    [Symbol.iterator]() {
      let cell = this;
      let i = 0;
      return {
        next() {
          for (; ; ) {
            cell.force();
            const ch = cell.chunk;
            if (ch === null) return { value: void 0, done: true };
            if (i < ch.length) return { value: ch[i++], done: false };
            cell = cell._rest;
            i = 0;
          }
        },
        [Symbol.iterator]() {
          return this;
        }
      };
    }
    // Mirrors Array.prototype.indexOf so lazy seqs support (.indexOf coll x):
    // reference equality, returns -1 when absent. Unlike cljs.core, not by value.
    indexOf(x, fromIndex = 0) {
      let i = 0;
      for (const v of this) {
        if (i >= fromIndex && v === x) return i;
        i++;
      }
      return -1;
    }
  }
);
function unchunkedSteps(iter) {
  const step = () => {
    const r = iter.next();
    return r.done ? null : [[r.value], step];
  };
  return step;
}
function lazy(f) {
  return new LazyIterable(unchunkedSteps(f()));
}
function chunkCells(coll) {
  if (coll instanceof LazyIterable) return coll;
  if (Array.isArray(coll)) {
    const step = (pos) => () => {
      if (pos >= coll.length) return null;
      const end = Math.min(pos + CHUNK_SIZE, coll.length);
      return [coll.slice(pos, end), step(end)];
    };
    return new LazyIterable(step(0));
  }
  return new LazyIterable(unchunkedSteps(es6_iterator(iterable(coll))));
}
function chunkCursor(coll) {
  if (coll instanceof LazyIterable) {
    let cell = coll;
    return () => {
      if (cell === null) return null;
      cell.force();
      const ch = cell.chunk;
      cell = ch === null ? null : cell._rest;
      return ch;
    };
  }
  const it = es6_iterator(iterable(coll));
  return () => {
    const b = [];
    for (let i = 0; i < CHUNK_SIZE; i++) {
      const r = it.next();
      if (r.done) break;
      b.push(r.value);
    }
    return b.length === 0 ? null : b;
  };
}
function mapChunks(coll, xf) {
  const src = chunkCells(coll);
  const step = (cell, base) => () => {
    let c = cell;
    let b = base;
    for (; ; ) {
      c.force();
      const ch = c.chunk;
      if (ch === null) return null;
      const out = xf(ch, b);
      const rest = c._rest;
      b += ch.length;
      if (out.length !== 0) return [out, step(rest, b)];
      c = rest;
    }
  };
  return new LazyIterable(step(src, 0));
}
function map(f, ...colls) {
  f = __toFn(f);
  switch (colls.length) {
    case 0:
      return (rf) => {
        return (...args) => {
          switch (args.length) {
            case 0: {
              return rf();
            }
            case 1: {
              return rf(args[0]);
            }
            case 2: {
              return rf(args[0], f(args[1]));
            }
            default: {
              return rf(args[0], f(...args.slice(1)));
            }
          }
        };
      };
    case 1:
      return mapChunks(colls[0], (ch) => {
        const out = new Array(ch.length);
        for (let i = 0; i < ch.length; i++) out[i] = f(ch[i]);
        return out;
      });
    default: {
      const iters = colls.map((coll) => es6_iterator(iterable(coll)));
      return lazy(function* () {
        while (true) {
          const args = [];
          for (const i of iters) {
            const nextVal = i.next();
            if (nextVal.done) {
              return;
            }
            args.push(nextVal.value);
          }
          yield f(...args);
        }
      });
    }
  }
}
function transducer(step) {
  return (rf) => {
    const s = step(rf);
    return (...args) => args.length === 0 ? rf() : args.length === 1 ? rf(args[0]) : s(args[0], args[1]);
  };
}
function filter1(pred) {
  return transducer((rf) => (r, x) => truth_(pred(x)) ? rf(r, x) : r);
}
function filter(pred, coll) {
  pred = __toFn(pred);
  if (arguments.length === 1) {
    return filter1(pred);
  }
  return mapChunks(coll, (ch) => {
    const out = [];
    for (let i = 0; i < ch.length; i++) {
      const x = ch[i];
      if (truth_(pred(x))) out.push(x);
    }
    return out;
  });
}
function not(expr) {
  return !truth_(expr);
}
var ISeqable__seq = /* @__PURE__ */ Symbol.for("squint.core/-seq");
var ILookup__lookup = /* @__PURE__ */ Symbol.for("squint.core/-lookup");
var ICounted__count = /* @__PURE__ */ Symbol.for("squint.core/-count");
var M3_C1 = 3432918353 | 0;
var M3_C2 = 461845907 | 0;
var IVector = { __sym: /* @__PURE__ */ Symbol.for("squint.core/IVector") };
function pushAll(out, from) {
  if (from instanceof LazyIterable) {
    let cell = from;
    for (; ; ) {
      cell.force();
      const ch = cell.chunk;
      if (ch === null) return out;
      Array.prototype.push.apply(out, ch);
      cell = cell._rest;
    }
  }
  for (const x of iterable(from)) out.push(x);
  return out;
}
function toArray(coll) {
  if (coll instanceof LazyIterable) return pushAll([], coll);
  return [...iterable(coll)];
}
function vec(x) {
  if (isVectorArray(x)) return x;
  if (x != null && x[IVector.__sym] !== void 0) return x;
  return pushAll([], x);
}
var CONCAT_DONE = {};
function concat1(colls) {
  const isArr = Array.isArray(colls);
  const arr = isArr ? colls.slice() : null;
  const collIter = isArr ? null : es6_iterator(iterable(colls));
  let idx = 0;
  const nextColl = () => {
    if (isArr) {
      if (idx >= arr.length) return CONCAT_DONE;
      const c = arr[idx];
      arr[idx] = null;
      idx++;
      return c;
    }
    const r = collIter.next();
    return r.done ? CONCAT_DONE : r.value;
  };
  const step = (src) => () => {
    for (; ; ) {
      if (src !== null) {
        if (src instanceof LazyIterable) {
          src.force();
          if (src.chunk !== null) return [src.chunk, step(src._rest)];
          src = null;
        } else {
          const a = src.a;
          const pos = src.pos;
          if (pos < a.length) {
            const end = Math.min(pos + CHUNK_SIZE, a.length);
            return [a.slice(pos, end), step({ a, pos: end })];
          }
          src = null;
        }
      }
      const nc = nextColl();
      if (nc === CONCAT_DONE) return null;
      src = nc instanceof LazyIterable ? nc : Array.isArray(nc) ? { a: nc, pos: 0 } : chunkCells(nc);
    }
  };
  return new LazyIterable(step(null));
}
var concat = /* @__PURE__ */ withApply(
  (...colls) => concat1(colls),
  (colls) => concat1(colls)
  // lazy seqable argument
);
function fnToComparator(f) {
  if (f === compare) {
    return f;
  }
  return (x, y) => {
    const r = f(x, y);
    if (number_QMARK_(r)) {
      return r;
    }
    if (r) {
      return -1;
    }
    if (f(y, x)) {
      return 1;
    }
    return 0;
  };
}
function sort_by(keyfn, comp, coll) {
  if (arguments.length === 2) {
    coll = comp;
    comp = compare;
  }
  keyfn = __toFn(keyfn);
  const f = fnToComparator(__toFn(comp));
  return toArray(coll).sort((x, y) => f(keyfn(x), keyfn(y)));
}
function some(pred, coll) {
  pred = __toFn(pred);
  if (Array.isArray(coll)) {
    for (let i = 0; i < coll.length; i++) {
      const res = pred(coll[i]);
      if (truth_(res)) return res;
    }
    return void 0;
  }
  const next = chunkCursor(coll);
  let ch;
  while ((ch = next()) !== null) {
    for (let i = 0; i < ch.length; i++) {
      const res = pred(ch[i]);
      if (truth_(res)) return res;
    }
  }
  return void 0;
}
function count(coll) {
  if (!coll) return 0;
  if (typeof coll === "string" || Array.isArray(coll)) return coll.length;
  if (coll instanceof Set || coll instanceof Map) return coll.size;
  if (isObj(coll)) return Object.keys(coll).length;
  if (coll[ICounted__count] !== void 0) return coll[ICounted__count](coll);
  const len = coll.length || coll.size;
  if (typeof len === "number") {
    return len;
  }
  const next = chunkCursor(coll);
  let ret = 0;
  let ch;
  while ((ch = next()) !== null) ret += ch.length;
  return ret;
}
function compare(x, y) {
  if (x === y) {
    return 0;
  } else {
    if (x == null) {
      return -1;
    }
    if (y == null) {
      return 1;
    }
    const tx = typeof x;
    const ty = typeof y;
    if (tx === "number" && ty === "number" || tx === "string" && ty === "string" || tx === "boolean" && ty === "boolean") {
      if (x === y) {
        return 0;
      }
      if (x < y) {
        return -1;
      }
      return 1;
    } else if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length < y.length) {
        return -1;
      } else if (x.length > y.length) {
        return 1;
      } else {
        for (let i = 0; i < x.length; i++) {
          const c = compare(x[i], y[i]);
          if (c != 0) {
            return c;
          }
        }
        return 0;
      }
    } else {
      throw new Error(`comparing ${tx} to ${ty}`);
    }
  }
}
function truth_(x) {
  return x != null && x !== false;
}
function number_QMARK_(x) {
  return typeof x == "number";
}

var limits = { "worktrees": { "mean": 20, "max": 30 }, "freeGiB": { "ideal": 100, "mean": 50, "min": 30, "release": 55 } };
var worktree_level = function(n) {
  if (n == null) {
    return "unknown";
  } else {
    if (n > 30) {
      return "over";
    } else {
      if (n >= 20) {
        return "busy";
      } else {
        return "ok";
      }
    }
  }
  ;
};
var disk_level = function(free, before) {
  if (free == null) {
    return "unknown";
  } else {
    if (free <= 30) {
      return "urgent";
    } else {
      if (free <= 50 || free < 55 && (before === "low" || before === "urgent")) {
        return "low";
      } else {
        if (free < 100) {
          return "watch";
        } else {
          return "ok";
        }
      }
    }
  }
  ;
};
var score = { "urgent": 100, "low": 70, "over": 60, "unknown": 50, "busy": 40, "watch": 10, "ok": 0 };
var stages = ["remove", "merge", "finish-pr", "open-pr", "push", "commit", "held"];
var stage = function(w) {
  if (truth_((() => {
    const or_1_2 = get(w, "hold");
    if (truth_(or_1_2)) {
      return or_1_2;
    } else {
      if (get(w, "dirty") == null) {
        return true;
      } else {
        return get(w, "unpushed") == null;
      }
    }
    ;
  })())) {
    return "held";
  } else {
    if (get(w, "dirty") > 0) {
      return "commit";
    } else {
      if (truth_(get(w, "merged"))) {
        return "remove";
      } else {
        if (get(w, "pr") === "ready") {
          return "merge";
        } else {
          if (!(get(w, "pr") == null)) {
            return "finish-pr";
          } else {
            if (get(w, "unpushed") > 0) {
              return "push";
            } else {
              return "open-pr";
            }
          }
        }
      }
    }
  }
  ;
};
var plan = function(reading) {
  const n_1 = get(reading, "worktrees");
  const wl_2 = worktree_level(n_1);
  const disks_3 = map((function(d) {
    const l_4 = disk_level(get(d, "freeGiB"), get(d, "before"));
    return { "id": get(d, "id"), "freeGiB": get(d, "freeGiB"), "level": l_4, "score": get(score, l_4) };
  }), get(reading, "disks"));
  const wt_5 = { "id": "worktrees", "count": n_1, "level": wl_2, "score": get(score, wl_2) };
  const ranked_6 = sort_by((function(c) {
    return -get(c, "score");
  }), concat(disks_3, [wt_5]));
  const top_7 = first(ranked_6);
  const cleanup_QMARK__8 = some((function(d) {
    if ("low" === get(d, "level")) {
      return true;
    } else {
      return "urgent" === get(d, "level");
    }
    ;
  }), disks_3);
  const urgent_QMARK__9 = some((function(d) {
    return "urgent" === get(d, "level");
  }), disks_3);
  const finish_QMARK__10 = wl_2 === "busy" || wl_2 === "over";
  const order_11 = (function(q) {
    const s_12 = stages.indexOf(get(q, "stage"));
    return 1e4 * s_12 + (truth_(cleanup_QMARK__8) ? 0 - (() => {
      const or_13_14 = get(q, "gib");
      if (truth_(or_13_14)) {
        return or_13_14;
      } else {
        return 0;
      }
      ;
    })() : 0 - (() => {
      const or_15_16 = get(q, "idleHours");
      if (truth_(or_15_16)) {
        return or_15_16;
      } else {
        return 0;
      }
      ;
    })() / 100);
  });
  const queue_17 = vec(sort_by(order_11, filter((function(q) {
    return !("held" === get(q, "stage"));
  }), get(reading, "queue"))));
  return { "levels": { "worktrees": wt_5, "disks": vec(disks_3) }, "constraint": get(top_7, "score") > 0 ? get(top_7, "id") : null, "priorities": vec(concat(truth_(urgent_QMARK__9) ? ["disk-cleanup-now"] : [], truth_(truth_(cleanup_QMARK__8) ? not(urgent_QMARK__9) : cleanup_QMARK__8) ? ["disk-cleanup"] : [], finish_QMARK__10 ? ["worktree-finish"] : [], ["normal"])), "admit": { "newWorktree": !(wl_2 === "over"), "heavyBuild": not(urgent_QMARK__9) }, "queue": queue_17, "held": count(filter((function(q) {
    return "held" === get(q, "stage");
  }), get(reading, "queue"))), "reachable": n_1 == null ? null : n_1 - count(queue_17) };
};
export {
  disk_level,
  limits,
  plan,
  score,
  stage,
  stages,
  worktree_level
};
