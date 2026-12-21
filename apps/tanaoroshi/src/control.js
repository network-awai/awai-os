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
var has = Object.prototype.hasOwnProperty;
function findKey(iter, tar, key) {
  for (key of iter.keys()) {
    if (dequal(key, tar)) return key;
  }
}
function isSortedMap(m) {
  return m != null && m[SORTED_TAG] === true && m[TYPE_TAG] === MAP_TYPE;
}
function isSetLike(s) {
  return s != null && (s instanceof Set || s[TYPE_TAG] === SET_TYPE);
}
function isMapLike(m) {
  return m != null && typeof m === "object" && (m.constructor === Object || m instanceof Map || m[TYPE_TAG] === MAP_TYPE);
}
function mapHas(m, k) {
  return m instanceof Map || m[TYPE_TAG] === MAP_TYPE ? m.has(k) : has.call(m, k);
}
function mapGet(m, k) {
  return m instanceof Map || m[TYPE_TAG] === MAP_TYPE ? m.get(k) : m[k];
}
function mapCount(m) {
  return m instanceof Map || m[TYPE_TAG] === MAP_TYPE ? m.size : Object.keys(m).length;
}
function dequalSameCtor(foo, bar, ctor) {
  var len;
  if (ctor === Array) {
    if ((len = foo.length) === bar.length) {
      while (len-- && dequal(foo[len], bar[len])) ;
    }
    return len === -1;
  }
  len = 0;
  for (const k in foo) {
    if (has.call(foo, k) && ++len && !has.call(bar, k)) return false;
    if (!(k in bar) || !dequal(foo[k], bar[k])) return false;
  }
  return Object.keys(bar).length === len;
}
function dequal(foo, bar) {
  if (foo === bar) return true;
  if (foo == null) return bar == null;
  if (bar == null) return false;
  if (typeof foo !== "object" || typeof bar !== "object") return false;
  var ctor = foo.constructor, tmp;
  if (ctor === bar.constructor && (ctor === Object || ctor === Array)) {
    return dequalSameCtor(foo, bar, ctor);
  }
  if (typeof foo === "object" && foo[IEquiv__equiv] !== void 0) return !!foo[IEquiv__equiv](foo, bar);
  if (typeof bar === "object" && bar[IEquiv__equiv] !== void 0) return !!bar[IEquiv__equiv](bar, foo);
  const fooSorted = isSortedMap(foo);
  if (fooSorted || isSortedMap(bar)) {
    const sm = fooSorted ? foo : bar;
    const other = sm === foo ? bar : foo;
    if (!isMapLike(other) || mapCount(sm) !== mapCount(other)) return false;
    for (const k of sm.keys()) {
      if (!mapHas(other, k) || !dequal(sm.get(k), mapGet(other, k))) return false;
    }
    return true;
  }
  if (isMapLike(foo) && isMapLike(bar) && foo.constructor !== bar.constructor) {
    if (mapCount(foo) !== mapCount(bar)) return false;
    for (const k of foo instanceof Map ? foo.keys() : Object.keys(foo)) {
      if (!mapHas(bar, k) || !dequal(mapGet(foo, k), mapGet(bar, k))) return false;
    }
    return true;
  }
  if (isSetLike(foo) || isSetLike(bar)) {
    if (!isSetLike(foo) || !isSetLike(bar) || foo.size !== bar.size) return false;
    for (let e of foo) {
      if (e && typeof e === "object") {
        e = findKey(bar, e);
        if (!e) return false;
      }
      if (!bar.has(e)) return false;
    }
    return true;
  }
  if (foo && bar && ctor === bar.constructor) {
    if (ctor === Date) return foo.getTime() === bar.getTime();
    if (ctor === RegExp) return false;
    if (ctor === Map) {
      if (foo.size !== bar.size) {
        return false;
      }
      for (const kv of foo) {
        tmp = kv[0];
        if (tmp && typeof tmp === "object") {
          tmp = findKey(bar, tmp);
          if (!tmp) return false;
        }
        if (!dequal(kv[1], bar.get(tmp))) {
          return false;
        }
      }
      return true;
    }
    if ((!ctor || typeof foo === "object") && foo[TYPE_TAG] !== LAZY_ITERABLE_TYPE) {
      return dequalSameCtor(foo, bar, Object);
    }
  }
  if (foo && bar && (Array.isArray(foo) || foo[TYPE_TAG] === LAZY_ITERABLE_TYPE) && (Array.isArray(bar) || bar[TYPE_TAG] === LAZY_ITERABLE_TYPE)) {
    const fi = foo[Symbol.iterator]();
    const bi = bar[Symbol.iterator]();
    for (; ; ) {
      const a = fi.next();
      const b = bi.next();
      if (a.done || b.done) return !!(a.done && b.done);
      if (!dequal(a.value, b.value)) return false;
    }
  }
  return false;
}
function walkArray(arr, comp) {
  return arr.every(function(x, i) {
    return i === 0 || comp(arr[i - 1], x);
  });
}
function _EQ_(...xs) {
  return walkArray(xs, (x, y) => dequal(x, y));
}
var MAP_TYPE = 1;
var ARRAY_TYPE = 2;
var OBJECT_TYPE = 3;
var LIST_TYPE = 4;
var SET_TYPE = 5;
var LAZY_ITERABLE_TYPE = 6;
var INSTANCE_TYPE = 7;
var TYPE_TAG = /* @__PURE__ */ Symbol.for("squint.core/type");
var SORTED_TAG = /* @__PURE__ */ Symbol.for("squint.core/sorted");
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
var REDUCED_DEREF = (self) => self.value;
var Reduced = class {
  value;
  constructor(x) {
    this.value = x;
    this[IDeref__deref] = REDUCED_DEREF;
  }
};
function reduced(x) {
  return new Reduced(x);
}
function reduced_QMARK_(x) {
  return x instanceof Reduced;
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
function lazyIter(coll, gen) {
  const it = es6_iterator(iterable(coll));
  return lazy(() => gen(it));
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
var IDeref__deref = /* @__PURE__ */ Symbol.for("squint.core/-deref");
var ISeqable__seq = /* @__PURE__ */ Symbol.for("squint.core/-seq");
var ILookup__lookup = /* @__PURE__ */ Symbol.for("squint.core/-lookup");
var ICounted__count = /* @__PURE__ */ Symbol.for("squint.core/-count");
var IEquiv__equiv = /* @__PURE__ */ Symbol.for("squint.core/-equiv");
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
function ensure_reduced(x) {
  if (reduced_QMARK_(x)) {
    return x;
  } else {
    return reduced(x);
  }
}
function take1(n) {
  return transducer((rf) => {
    let na = n;
    return (r, x) => {
      const nn = --na + 1;
      if (nn > 0) r = rf(r, x);
      return nn > 1 ? r : ensure_reduced(r);
    };
  });
}
function assertNumber(n) {
  if (typeof n !== "number") {
    throw new Error("Assert failed: (number? n)");
  }
  return n;
}
function take(n, coll) {
  assertNumber(n);
  if (arguments.length === 1) {
    return take1(n);
  }
  return lazyIter(coll, function* (it) {
    let i = n - 1;
    for (const x of it) {
      if (i-- >= 0) {
        yield x;
      }
      if (i < 0) {
        return;
      }
    }
  });
}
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

var limits = { "worktrees": { "mean": 20, "max": 30 }, "freeGiB": { "ideal": 300, "mean": 50, "min": 30, "release": 55 } };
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
        if (free < get(get(limits, "freeGiB"), "ideal")) {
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
      if (truth_((() => {
        const or_3_4 = get(w, "merged");
        if (truth_(or_3_4)) {
          return or_3_4;
        } else {
          return get(w, "shipped");
        }
        ;
      })())) {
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
var host_score = { "urgent": 100, "busy": 60, "watch": 10 };
var host_levels = function(r) {
  const free_1 = get(get(r, "cpu"), "free");
  const pressure_2 = get(get(r, "memory"), "pressure");
  const ms_3 = get(get(r, "disk"), "msPerOperation");
  const e_4 = get(r, "energy");
  const pct_5 = get(e_4, "batteryPercent");
  const down_QMARK__6 = (() => {
    const or_7_8 = get(e_4, "onBattery");
    if (truth_(or_7_8)) {
      return or_7_8;
    } else {
      return (() => {
        const or_9_10 = get(e_4, "batteryMilliamps");
        if (truth_(or_9_10)) {
          return or_9_10;
        } else {
          return 0;
        }
        ;
      })() < 0;
    }
    ;
  })();
  return { "cpu": free_1 == null ? "unknown" : free_1 < 0.1 ? "urgent" : free_1 < 0.3 ? "busy" : "ok", "memory": !(pressure_2 > 0) ? "unknown" : pressure_2 >= 4 ? "urgent" : pressure_2 >= 2 ? "busy" : "ok", "disk": ms_3 == null ? "unknown" : ms_3 >= 50 ? "urgent" : ms_3 >= 20 ? "busy" : "ok", "energy": e_4 == null ? "unknown" : truth_(truth_(down_QMARK__6) ? !(pct_5 == null) && pct_5 <= 20 : down_QMARK__6) ? "urgent" : truth_((() => {
    const or_11_12 = get(e_4, "hot");
    if (truth_(or_11_12)) {
      return or_11_12;
    } else {
      if (truth_(down_QMARK__6)) {
        if (!(pct_5 == null)) {
          return pct_5 <= 40;
        } else {
          return false;
        }
      } else {
        return down_QMARK__6;
      }
    }
    ;
  })()) ? "busy" : !(pct_5 == null) && pct_5 <= 20 ? "watch" : "ok", "network": "unjudged" };
};
var host_measure = { "cpu": "cores", "memory": "memoryBytes", "disk": "diskBytesPerSec", "energy": "energy", "network": "networkBytesPerSec" };
var host_plan = function(r, before) {
  const levels_1 = host_levels(r);
  const rank_2 = (function(k) {
    return get(host_score, get(levels_1, k), 0);
  });
  const top_3 = first(sort_by((function(k) {
    return -rank_2(k);
  }), ["cpu", "memory", "disk", "energy"]));
  const constraint_4 = rank_2(top_3) >= 60 ? top_3 : null;
  const users_5 = (function(k) {
    const m_6 = get(host_measure, k);
    return vec(take(5, sort_by((function(g) {
      return -get(g, m_6);
    }), filter((function(g) {
      return get(g, m_6) > 0;
    }), get(r, "groups")))));
  });
  return { "levels": levels_1, "constraint": constraint_4, "sustained": !(constraint_4 == null) && _EQ_(constraint_4, before), "users": { "cpu": users_5("cpu"), "memory": users_5("memory"), "disk": users_5("disk"), "network": users_5("network"), "energy": users_5("energy") } };
};
export {
  disk_level,
  host_levels,
  host_measure,
  host_plan,
  host_score,
  limits,
  plan,
  score,
  stage,
  stages,
  worktree_level
};
