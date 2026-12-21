// ../../../proto1364-compat/packages/awai-ui/node_modules/squint-cljs/src/squint/core.js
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
function copyMeta(from, to) {
  const f = from?.[IMeta__meta];
  if (f !== void 0) {
    to[IMeta__meta] = f;
    to[IWithMeta__with_meta] = from[IWithMeta__with_meta];
  }
  return to;
}
function copy(o) {
  switch (typeConst(o)) {
    case MAP_TYPE:
      return copyMeta(o, new o.constructor(o));
    case SET_TYPE:
      return copyMeta(o, new o.constructor(o));
    case ARRAY_TYPE:
      return copyMeta(o, [...o]);
    case INSTANCE_TYPE:
      return copyMeta(o, Object.assign(Object.create(Object.getPrototypeOf(o)), o));
    case OBJECT_TYPE:
      return copyMeta(o, { ...o });
    case LIST_TYPE:
      return copyMeta(o, new List(...o));
    default:
      throw new Error(`Don't know how to copy object of type ${typeof o}.`);
  }
}
function seq_to_map_for_destructuring(s) {
  const arr = Array.isArray(s) ? s : [...iterable(s)];
  const n = arr.length;
  if (n < 2) return n ? arr[0] : {};
  const m = {};
  for (let i = 0; i < n; i += 2) {
    if (i === n - 1) for (const [k, v] of iterable(arr[i])) m[k] = v;
    else m[arr[i]] = arr[i + 1];
  }
  return m;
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
var EDUCTION = /* @__PURE__ */ Symbol.for("squint.core/eduction");
// @__NO_SIDE_EFFECTS__
function defclass(c) {
  return c;
}
function emptyOfType(type) {
  switch (type) {
    case MAP_TYPE:
      return /* @__PURE__ */ new Map();
    case ARRAY_TYPE:
      return [];
    case OBJECT_TYPE:
      return {};
    // Object.create?
    case LIST_TYPE:
      return new List();
    case SET_TYPE:
      return /* @__PURE__ */ new Set();
    case LAZY_ITERABLE_TYPE:
      return lazy(function* () {
        return;
      });
  }
  return void 0;
}
function isObj(coll) {
  return coll.constructor === Object;
}
function isVectorArray(x) {
  return Array.isArray(x) && x[TYPE_TAG] !== LIST_TYPE;
}
function object_QMARK_(coll) {
  return coll != null && isObj(coll);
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
function conj_BANG_set(o, rest2) {
  for (const x of rest2) {
    o.add(x);
  }
  return o;
}
function conj_BANG_(...xs) {
  const n = xs.length;
  if (n === 0) {
    return vector();
  }
  if (n === 1) {
    return xs[0];
  }
  let o = xs[0];
  if (o === null || o === void 0) {
    o = [];
  }
  if (n === 2) {
    switch (typeConst(o)) {
      case ARRAY_TYPE:
        o.push(xs[1]);
        return o;
      case SET_TYPE:
        o.add(xs[1]);
        return o;
    }
  }
  const rest2 = xs.slice(1);
  switch (typeConst(o)) {
    case SET_TYPE:
      conj_BANG_set(o, rest2);
      break;
    case LIST_TYPE:
      o.unshift(...rest2.reverse());
      break;
    case ARRAY_TYPE:
      o.push(...rest2);
      break;
    case MAP_TYPE:
      for (const x of rest2) {
        if (isVectorArray(x)) {
          asMapEntry(x);
          o.set(x[0], x[1]);
        } else for (const kv of mapEntriesOf(x)) o.set(kv[0], kv[1]);
      }
      break;
    case INSTANCE_TYPE:
      if (o[ITransientCollection__conj_BANG_] !== void 0) {
        let acc = o[ITransientCollection__conj_BANG_](o, rest2[0]);
        for (let i = 1; i < rest2.length; i++) acc = conj_BANG_(acc, rest2[i]);
        return acc;
      }
    // fall through: an instance without -conj! keeps the object behavior
    case OBJECT_TYPE:
      for (const x of rest2) {
        if (isVectorArray(x)) {
          asMapEntry(x);
          o[x[0]] = x[1];
        } else for (const kv of mapEntriesOf(x)) o[kv[0]] = kv[1];
      }
      break;
    default:
      throw new Error(
        "Illegal argument: conj! expects a Set, Array, List, Map, or Object as the first argument."
      );
  }
  return o;
}
function* mapEntriesOf(x) {
  if (isMapLike(x)) {
    yield* iterable(x);
    return;
  }
  for (const kv of iterable(x)) {
    if (!isVectorArray(kv)) {
      throw new Error("conj on a map takes map entries or seqables of map entries");
    }
    yield kv;
  }
}
function asMapEntry(x) {
  if (x.length < 2) {
    throw new Error("Vector arg to map conj must be a pair");
  }
  return x;
}
function contains_QMARK_(coll, v) {
  if (typeof coll === "string") {
    return int_QMARK_(v) && v >= 0 && v < coll.length;
  }
  switch (typeConst(coll)) {
    case SET_TYPE:
    case MAP_TYPE:
      return coll.has(v);
    case void 0:
      return false;
    case INSTANCE_TYPE:
      if (coll[IAssociative__contains_key_QMARK_] !== void 0) {
        return !!coll[IAssociative__contains_key_QMARK_](coll, v);
      }
    // fall through
    default:
      return v in coll;
  }
}
function nth(coll, idx, orElse) {
  if (typeof idx !== "number") {
    throw new Error("Index argument to nth must be a number");
  }
  const hasDefault = arguments.length > 2;
  if (coll == null) return hasDefault ? orElse : null;
  if (Array.isArray(coll)) {
    if (idx >= 0 && idx < coll.length) {
      return coll[idx];
    }
  } else if (coll[IIndexed__nth] !== void 0) {
    return hasDefault ? coll[IIndexed__nth](coll, idx, orElse) : coll[IIndexed__nth](coll, idx);
  } else if (idx >= 0) {
    const next2 = chunkCursor(coll);
    let base = 0;
    let ch;
    while ((ch = next2()) !== null) {
      if (idx < base + ch.length) return ch[idx - base];
      base += ch.length;
    }
  }
  if (hasDefault) return orElse;
  throw new Error("Index out of bounds: " + idx);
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
function sequential_QMARK_(x) {
  return Array.isArray(x) || x?.[TYPE_TAG] === LAZY_ITERABLE_TYPE || x?.[EDUCTION] !== void 0 || x != null && x[IVector.__sym] !== void 0;
}
function seqable_QMARK_(x) {
  return x === null || x === void 0 || // plain objects (squint maps) are seqable via Object.entries in `iterable`,
  // even though they lack Symbol.iterator.
  object_QMARK_(x) || // we used to check instanceof Object but this returns false for TC39 Records
  // also we used to write `Symbol.iterator in` but this does not work for strings and some other types
  !!x[Symbol.iterator] || !!x[ISEQABLE_SYM];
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
function seq(x) {
  if (x == null) return x;
  if (!seqable_QMARK_(x)) throw new TypeError(x + " is not ISeqable");
  if (typeof x === "string") return x.length ? [...x] : null;
  const iter = iterable(x);
  if (iter.length === 0 || iter.size === 0) {
    return null;
  }
  if (iter instanceof Set || iter[TYPE_TAG] === SET_TYPE) {
    return [...iter];
  }
  if (iter instanceof Map || iter[TYPE_TAG] === MAP_TYPE) {
    return [...iter].map(tagMapEntry);
  }
  if (iter[IMap__dissoc] !== void 0) {
    const entries = [...iter].map(tagMapEntry);
    return entries.length === 0 ? null : entries;
  }
  const _i = iter[Symbol.iterator]();
  if (_i.next().done) return null;
  return iter;
}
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
function rest(coll) {
  const cell = chunkCells(coll);
  cell.force();
  const ch = cell.chunk;
  if (ch === null) return cell;
  if (ch.length > 1) {
    const c = new LazyIterable(null);
    c.realized = true;
    c.chunk = ch.slice(1);
    c._rest = cell._rest;
    return c;
  }
  return cell._rest;
}
var REDUCED_DEREF = (self) => self.value;
var Reduced = class {
  value;
  constructor(x) {
    this.value = x;
    this[IDeref__deref] = REDUCED_DEREF;
  }
};
function reduce(f, arg1, arg2) {
  f = __toFn(f);
  const hasInit = arguments.length !== 2;
  const coll = hasInit ? arg2 : arg1;
  let val = hasInit ? arg1 : void 0;
  if (Array.isArray(coll)) {
    let i2 = 0;
    if (!hasInit) {
      if (coll.length === 0) return f();
      val = coll[0];
      i2 = 1;
    }
    if (val instanceof Reduced) return val.value;
    for (; i2 < coll.length; i2++) {
      val = f(val, coll[i2]);
      if (val instanceof Reduced) return val.value;
    }
    return val;
  }
  const next2 = chunkCursor(coll);
  let ch = next2();
  let i = 0;
  if (!hasInit) {
    if (ch === null) return f();
    val = ch[0];
    i = 1;
  }
  if (val instanceof Reduced) return val.value;
  while (ch !== null) {
    for (; i < ch.length; i++) {
      val = f(val, ch[i]);
      if (val instanceof Reduced) return val.value;
    }
    ch = next2();
    i = 0;
  }
  return val;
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
      const rest2 = c._rest;
      b += ch.length;
      if (out.length !== 0) return [out, step(rest2, b)];
      c = rest2;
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
function remove(pred, coll) {
  if (arguments.length === 1) {
    return filter1(complement(pred));
  }
  return filter(complement(pred), coll);
}
function name(x) {
  if (typeof x === "string") {
    const i = x.indexOf("/");
    return i >= 1 ? x.slice(i + 1) : x;
  }
  throw new Error("Doesn't support name: " + typeof x);
}
function not(expr) {
  return !truth_(expr);
}
function nil_QMARK_(v) {
  return v == null;
}
var ISEQABLE_SYM = /* @__PURE__ */ Symbol.for("squint.core/ISeqable");
var IDeref__deref = /* @__PURE__ */ Symbol.for("squint.core/-deref");
var ISeqable__seq = /* @__PURE__ */ Symbol.for("squint.core/-seq");
var ILookup__lookup = /* @__PURE__ */ Symbol.for("squint.core/-lookup");
var IAssociative__contains_key_QMARK_ = /* @__PURE__ */ Symbol.for("squint.core/-contains-key?");
var IMap = { __sym: /* @__PURE__ */ Symbol.for("squint.core/IMap") };
var IMap__dissoc = /* @__PURE__ */ Symbol.for("squint.core/-dissoc");
var ICollection__conj = /* @__PURE__ */ Symbol.for("squint.core/-conj");
var IEmptyableCollection__empty = /* @__PURE__ */ Symbol.for("squint.core/-empty");
var IEquiv__equiv = /* @__PURE__ */ Symbol.for("squint.core/-equiv");
var ITransientCollection__conj_BANG_ = /* @__PURE__ */ Symbol.for("squint.core/-conj!");
var IMeta__meta = /* @__PURE__ */ Symbol.for("squint.core/-meta");
var IWithMeta__with_meta = /* @__PURE__ */ Symbol.for("squint.core/-with-meta");
var M3_C1 = 3432918353 | 0;
var M3_C2 = 461845907 | 0;
var IIndexed__nth = /* @__PURE__ */ Symbol.for("squint.core/-nth");
var IVector = { __sym: /* @__PURE__ */ Symbol.for("squint.core/IVector") };
function re_matches(re, s) {
  const matches = re.exec(s);
  if (matches && s === matches[0]) {
    if (matches.length === 1) {
      return matches[0];
    } else {
      return matches;
    }
  }
  return null;
}
function vector(...args) {
  return args;
}
function vector_QMARK_(x) {
  if (x == null) return false;
  return isVectorArray(x) || x[IVector.__sym] !== void 0;
}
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
function complement(f) {
  f = __toFn(f);
  return (...args) => not(f(...args));
}
var List = class extends Array {
  constructor(...args) {
    super();
    this[TYPE_TAG] = LIST_TYPE;
    this.push(...args);
  }
};
function empty(coll) {
  const type = typeConst(coll);
  if (type != null) {
    if (type === INSTANCE_TYPE) {
      if (coll[IEmptyableCollection__empty] !== void 0) return coll[IEmptyableCollection__empty](coll);
      return coll.constructor === void 0 ? copyMeta(coll, {}) : null;
    }
    if (coll[SORTED_TAG]) return copyMeta(coll, new coll.constructor(null, coll._cmp));
    return copyMeta(coll, emptyOfType(type));
  }
  return null;
}
function merge(...args) {
  if (!args.some(truth_)) return null;
  const firstArg = args[0];
  let obj;
  if (firstArg === null || firstArg === void 0) {
    obj = {};
  } else if (typeConst(firstArg) === void 0) {
    obj = firstArg;
  } else if (firstArg[ICollection__conj] !== void 0) {
    obj = firstArg;
  } else {
    obj = into(empty(firstArg), firstArg);
  }
  if (obj != null && obj[ICollection__conj] !== void 0) {
    for (let i = 1; i < args.length; i++) {
      obj = obj != null && obj[ICollection__conj] !== void 0 ? obj[ICollection__conj](obj, args[i]) : conj_BANG_(obj, args[i]);
    }
    return obj;
  }
  return conj_BANG_(obj, ...args.slice(1));
}
function into(...args) {
  let to, xform, from, c, rf;
  switch (args.length) {
    case 0:
      return [];
    case 1:
      return args[0];
    case 2:
      to = args[0] ?? [];
      if (isVectorArray(to)) {
        return pushAll(copy(to), args[1]);
      }
      if (to[ICollection__conj] !== void 0) {
        return reduce(
          (acc, x) => acc != null && acc[ICollection__conj] !== void 0 ? acc[ICollection__conj](acc, x) : conj_BANG_(acc, x),
          to,
          args[1]
        );
      }
      return reduce(conj_BANG_, copy(to), args[1]);
    case 3:
      to = args[0] ?? [];
      xform = args[1];
      from = args[2];
      c = to[ICollection__conj] !== void 0 ? to : copy(to);
      rf = function(coll, v) {
        if (arguments.length === 1) {
          return coll;
        }
        return coll != null && coll[ICollection__conj] !== void 0 ? coll[ICollection__conj](coll, v) : conj_BANG_(coll, v);
      };
      return transduce(xform, rf, c, from);
    default:
      throw TypeError(`Invalid arity call of into: ${args.length}`);
  }
}
function true_QMARK_(x) {
  return x === true;
}
function false_QMARK_(x) {
  return x === false;
}
function map_QMARK_(coll) {
  if (coll == null) return false;
  if (isObj(coll)) return true;
  if (coll instanceof Map) return true;
  if (coll[TYPE_TAG] === MAP_TYPE) return true;
  if (coll[IMap.__sym] !== void 0) return true;
  return false;
}
function next(x) {
  if (Array.isArray(x)) {
    const ret = x.slice(1);
    if (ret.length > 0) {
      return ret;
    } else {
      return null;
    }
  } else {
    return seq(rest(x));
  }
}
function truth_(x) {
  return x != null && x !== false;
}
function subs(s, start, end) {
  return s.substring(start, end);
}
function fn_QMARK_(x) {
  return "function" === typeof x;
}
function number_QMARK_(x) {
  return typeof x == "number";
}
function string_QMARK_(s) {
  return typeof s === "string";
}
function keyword(arg1, arg2) {
  if (arg2 !== void 0) {
    return (arg1 != null ? arg1 + "/" : "") + arg2;
  }
  return arg1;
}
var ExceptionInfo = class extends Error {
  constructor(message, data, cause) {
    super(message);
    this._data = data;
    this._cause = cause;
  }
};
function ex_info(message, data, cause) {
  return new ExceptionInfo(message, data, cause);
}
function int_QMARK_(x) {
  return Number.isInteger(x);
}
function transduce(xform, ...args) {
  switch (args.length) {
    case 2: {
      const f = args[0];
      const coll = args[1];
      return transduce(xform, f, f(), coll);
    }
    default: {
      let f = args[0];
      const init = args[1];
      const coll = args[2];
      f = xform(f);
      const ret = reduce(f, init, coll);
      return f(ret);
    }
  }
}
function not_empty(x) {
  const isSeq = seq(x);
  if (isSeq) {
    return x;
  } else return null;
}

// ../../../proto1364-compat/packages/awai-ui/node_modules/squint-cljs/src/squint/string.js
function blank_QMARK_(s) {
  if (s == null) return true;
  if (typeof s !== "string") return false;
  if (s.length === 0) return true;
  if (s.trimStart().length === 0) return true;
  return false;
}
function join(sep, coll) {
  if (arguments.length === 1) {
    coll = sep;
    sep = "";
  }
  if (coll instanceof Array) {
    return coll.join(sep);
  }
  let ret = "";
  let addSep = false;
  for (const o of iterable(coll)) {
    if (addSep) ret += sep;
    if (o != null) ret += o;
    addSep = true;
  }
  return ret;
}
function starts_with_QMARK_(s, substr) {
  return s.startsWith(substr);
}

// .build/awai/ui.mjs
var classes = /* @__PURE__ */ (() => {
  const impl3_1 = (function(xs) {
    return join(" ", remove(blank_QMARK_, xs));
  });
  const f1 = (function(...rest2) {
    const self__23132__auto___2 = this;
    return impl3_1.call(self__23132__auto___2, rest2.length === 0 ? null : rest2);
  });
  f1["squint$lang$variadic"] = impl3_1;
  return f1;
})();
var button = function(label, opts) {
  const map___1_3 = opts;
  const map___1_4 = truth_(sequential_QMARK_(map___1_3)) ? truth_(vector_QMARK_(map___1_3)) ? map___1_3 : seq_to_map_for_destructuring(map___1_3) : map___1_3;
  const variant_5 = get(map___1_4, "variant");
  const disabled_6 = get(map___1_4, "disabled");
  const busy_7 = get(map___1_4, "busy");
  const destructive_8 = get(map___1_4, "destructive");
  const attrs_9 = get(map___1_4, "attrs");
  const variant_10 = truth_(variant_5) ? variant_5 : "primary";
  if (contains_QMARK_(/* @__PURE__ */ new Set(["primary", "tonal", "text"]), variant_10)) {
  } else {
    throw ex_info("unknown button variant", {});
  }
  ;
  return ["button", merge(attrs_9, { "type": (() => {
    const or_11_12 = get(attrs_9, "type");
    if (truth_(or_11_12)) {
      return or_11_12;
    } else {
      return "button";
    }
    ;
  })(), "class": classes("awai-button", `awai-button--${variant_10 ?? ""}`, get(attrs_9, "class")), "disabled": truth_(disabled_6) ? disabled_6 : busy_7, "aria-busy": truth_(busy_7) ? "true" : null, "data-destructive": truth_(destructive_8) ? "true" : null }), label];
};
var heading = function(level, label) {
  if (contains_QMARK_(/* @__PURE__ */ new Set([1, 2, 3, 4, 5, 6]), level)) {
  } else {
    throw ex_info("heading level", {});
  }
  ;
  return [keyword(`h${level ?? ""}`), { "class": "awai-heading" }, label];
};
var card = /* @__PURE__ */ (() => {
  const impl6_1 = (function(children) {
    return into(["section", { "class": "awai-card" }], children);
  });
  const f4 = (function(...rest5) {
    const self__23132__auto___2 = this;
    return impl6_1.call(self__23132__auto___2, rest5.length === 0 ? null : rest5);
  });
  f4["squint$lang$variadic"] = impl6_1;
  return f4;
})();
var stack = /* @__PURE__ */ (() => {
  const impl9_1 = (function(children) {
    return into(["div", { "class": "awai-stack" }], children);
  });
  const f7 = (function(...rest8) {
    const self__23132__auto___2 = this;
    return impl9_1.call(self__23132__auto___2, rest8.length === 0 ? null : rest8);
  });
  f7["squint$lang$variadic"] = impl9_1;
  return f7;
})();
var container = /* @__PURE__ */ (() => {
  const impl12_1 = (function(children) {
    return into(["div", { "class": "awai-ui awai-container" }], children);
  });
  const f10 = (function(...rest11) {
    const self__23132__auto___2 = this;
    return impl12_1.call(self__23132__auto___2, rest11.length === 0 ? null : rest11);
  });
  f10["squint$lang$variadic"] = impl12_1;
  return f10;
})();
var local_icon = function(path) {
  if (truth_(path)) {
    if (truth_(string_QMARK_(path) && (() => {
      const and_1_2 = re_matches(/[A-Za-z0-9._/-]+/, path);
      if (truth_(and_1_2)) {
        return not(starts_with_QMARK_(path, "//"));
      } else {
        return and_1_2;
      }
      ;
    })())) {
    } else {
      throw ex_info("icon requires a bundled local path", {});
    }
  }
  ;
  return path;
};
var search_field = function(p__13) {
  const map___1_3 = p__13;
  const map___1_4 = truth_(sequential_QMARK_(map___1_3)) ? truth_(vector_QMARK_(map___1_3)) ? map___1_3 : seq_to_map_for_destructuring(map___1_3) : map___1_3;
  const id_5 = get(map___1_4, "id");
  const label_6 = get(map___1_4, "label");
  const value_7 = get(map___1_4, "value");
  const placeholder_8 = get(map___1_4, "placeholder");
  const on_input_9 = get(map___1_4, "on-input");
  const on_composition_end_10 = get(map___1_4, "on-composition-end");
  const disabled_11 = get(map___1_4, "disabled");
  const error_12 = get(map___1_4, "error");
  const icon_src_13 = get(map___1_4, "icon-src");
  if (truth_((() => {
    const or_14_15 = blank_QMARK_(id_5);
    if (truth_(or_14_15)) {
      return or_14_15;
    } else {
      return blank_QMARK_(label_6);
    }
    ;
  })())) {
    throw ex_info("search needs id and label", {});
  }
  ;
  local_icon(icon_src_13);
  return ["div", { "class": "awai-field" }, ["label", { "for": id_5, "class": "awai-sr-only" }, label_6], ["div", { "class": "awai-search", "data-invalid": truth_(error_12) ? "true" : null }, truth_(icon_src_13) ? ["img", { "src": icon_src_13, "alt": "", "width": "24", "height": "24", "class": "awai-icon" }] : null, ["input", { "placeholder": truth_(placeholder_8) ? placeholder_8 : label_6, "disabled": disabled_11, "value": value_7, "aria-invalid": truth_(error_12) ? "true" : null, "type": "search", "id": id_5, "aria-describedby": truth_(error_12) ? `${id_5 ?? ""}-error` : null, "on-input": on_input_9, "on-compositionend": on_composition_end_10 }]], truth_(error_12) ? ["p", { "id": `${id_5 ?? ""}-error`, "class": "awai-error" }, error_12] : null];
};
var field = function(p__14, control) {
  const map___1_3 = p__14;
  const map___1_4 = truth_(sequential_QMARK_(map___1_3)) ? truth_(vector_QMARK_(map___1_3)) ? map___1_3 : seq_to_map_for_destructuring(map___1_3) : map___1_3;
  const id_5 = get(map___1_4, "id");
  const label_6 = get(map___1_4, "label");
  const hint_7 = get(map___1_4, "hint");
  const error_8 = get(map___1_4, "error");
  if (truth_((() => {
    const or_9_10 = blank_QMARK_(id_5);
    if (truth_(or_9_10)) {
      return or_9_10;
    } else {
      return blank_QMARK_(label_6);
    }
    ;
  })())) {
    throw ex_info("field needs id and label", {});
  }
  ;
  return ["div", { "class": "awai-field" }, ["label", { "for": id_5 }, label_6], (() => {
    const vec___11_14 = control;
    const seq___12_15 = seq(vec___11_14);
    const first___13_16 = first(seq___12_15);
    const seq___12_17 = next(seq___12_15);
    const tag_18 = first___13_16;
    const first___13_19 = first(seq___12_17);
    const seq___12_20 = next(seq___12_17);
    const attrs_21 = first___13_19;
    const children_22 = seq___12_20;
    return into([tag_18, merge(attrs_21, { "id": id_5, "aria-invalid": truth_(error_8) ? "true" : null, "aria-describedby": not_empty(join(" ", remove(nil_QMARK_, [truth_(hint_7) ? `${id_5 ?? ""}-hint` : null, truth_(error_8) ? `${id_5 ?? ""}-error` : null]))) })], children_22);
  })(), truth_(hint_7) ? ["p", { "id": `${id_5 ?? ""}-hint`, "class": "awai-muted awai-caption" }, hint_7] : null, truth_(error_8) ? ["p", { "id": `${id_5 ?? ""}-error`, "class": "awai-error" }, error_8] : null];
};
var navigation = function(label, items, current) {
  return ["nav", { "class": "awai-navigation", "aria-label": label }, ["ul", map((function(p__15) {
    const map___1_3 = p__15;
    const map___1_4 = truth_(sequential_QMARK_(map___1_3)) ? truth_(vector_QMARK_(map___1_3)) ? map___1_3 : seq_to_map_for_destructuring(map___1_3) : map___1_3;
    const id_5 = get(map___1_4, "id");
    const label_6 = get(map___1_4, "label");
    const href_7 = get(map___1_4, "href");
    const icon_src_8 = get(map___1_4, "icon-src");
    if (truth_(string_QMARK_(href_7) && re_matches(/#[A-Za-z][A-Za-z0-9_-]*/, href_7))) {
    } else {
      throw ex_info("navigation requires local fragment", {});
    }
    ;
    local_icon(icon_src_8);
    return ["li", ["a", { "href": href_7, "aria-current": _EQ_(id_5, current) ? "page" : null }, ["span", { "class": "awai-nav-indicator", "aria-hidden": "true" }, truth_(icon_src_8) ? ["img", { "src": icon_src_8, "width": "24", "height": "24", "alt": "", "class": "awai-icon" }] : ["span", { "class": "awai-nav-mark" }]], ["span", label_6]]];
  }), items)]];
};
var disclosure = /* @__PURE__ */ (() => {
  const impl19_1 = (function(label, children) {
    return into(["details", { "class": "awai-disclosure" }, ["summary", label]], children);
  });
  const f16 = (function(arg17, ...rest18) {
    const self__23132__auto___2 = this;
    return impl19_1.call(self__23132__auto___2, arg17, rest18.length === 0 ? null : rest18);
  });
  f16["squint$lang$variadic"] = impl19_1;
  return f16;
})();
var status = function(text, opts) {
  return ["p", merge({ "class": "awai-status", "role": "status", "aria-live": "polite", "aria-atomic": "true" }, opts), text];
};

// .build/awai/dom.mjs
var node = function(x) {
  if (x == null) {
    return document.createTextNode("");
  } else {
    if (string_QMARK_(x) || number_QMARK_(x)) {
      return document.createTextNode(`${x ?? ""}`);
    } else {
      if (vector_QMARK_(x)) {
        const vec___1_4 = x;
        const seq___2_5 = seq(vec___1_4);
        const first___3_6 = first(seq___2_5);
        const seq___2_7 = next(seq___2_5);
        const tag_8 = first___3_6;
        const xs_9 = seq___2_7;
        const attrs_10 = map_QMARK_(first(xs_9)) ? first(xs_9) : {};
        const children_11 = map_QMARK_(first(xs_9)) ? rest(xs_9) : xs_9;
        const el_12 = document.createElement(name(tag_8));
        for (let G__13 of iterable(attrs_10)) {
          const vec___14_17 = G__13;
          const k_18 = nth(vec___14_17, 0, null);
          const v_19 = nth(vec___14_17, 1, null);
          if (v_19 == null) {
          } else {
            if (truth_(starts_with_QMARK_(name(k_18), "on-"))) {
              if (fn_QMARK_(v_19)) {
                el_12.addEventListener(subs(name(k_18), 3), v_19);
              }
            } else {
              if (truth_(starts_with_QMARK_(name(k_18), "on"))) {
                throw new Error("inline event attributes are not supported");
              } else {
                if (k_18 === "value") {
                  el_12.value = v_19;
                } else {
                  if (false_QMARK_(v_19)) {
                  } else {
                    if (true_QMARK_(v_19)) {
                      el_12.setAttribute(name(k_18), "");
                    } else {
                      el_12.setAttribute(name(k_18), `${v_19 ?? ""}`);
                    }
                  }
                }
              }
            }
          }
        }
        ;
        for (let G__20 of iterable(children_11)) {
          const c_21 = G__20;
          el_12.appendChild(node(c_21));
        }
        ;
        if (contains_QMARK_(attrs_10, "value")) {
          el_12.value = get(attrs_10, "value");
        }
        ;
        return el_12;
      } else {
        if (sequential_QMARK_(x)) {
          const f_22 = document.createDocumentFragment();
          for (let G__23 of iterable(x)) {
            const c_24 = G__23;
            f_22.appendChild(node(c_24));
          }
          ;
          return f_22;
        } else {
          return document.createTextNode(`${x ?? ""}`);
        }
      }
    }
  }
  ;
};
var mount = function(element, tree) {
  return element.replaceChildren(node(tree));
};

// .build/awai/native.mjs
var bind_native = function(root, opts) {
  const selector_1 = (() => {
    const or_2_3 = get(opts, "buttons");
    if (truth_(or_2_3)) {
      return or_2_3;
    } else {
      return "button";
    }
    ;
  })();
  const tonal_4 = (() => {
    const or_5_6 = get(opts, "tonal");
    if (truth_(or_5_6)) {
      return or_5_6;
    } else {
      return ".tonal,.secondary";
    }
    ;
  })();
  const text_7 = (() => {
    const or_8_9 = get(opts, "text");
    if (truth_(or_8_9)) {
      return or_8_9;
    } else {
      return ".text-button";
    }
    ;
  })();
  const skip_10 = (() => {
    const or_11_12 = get(opts, "skip");
    if (truth_(or_11_12)) {
      return or_11_12;
    } else {
      return ".kotoba-client-consent";
    }
    ;
  })();
  const decorate_13 = (function() {
    for (let G__14 of iterable(root.querySelectorAll(selector_1))) {
      const b_15 = G__14;
      if (truth_(b_15.closest(skip_10))) {
      } else {
        b_15.classList.add("awai-button");
        for (let G__16 of iterable([["awai-button--tonal", b_15.matches(tonal_4)], ["awai-button--text", b_15.matches(text_7)], ["awai-button--primary", not((() => {
          const or_17_18 = b_15.matches(tonal_4);
          if (truth_(or_17_18)) {
            return or_17_18;
          } else {
            return b_15.matches(text_7);
          }
          ;
        })())]])) {
          const vec___19_22 = G__16;
          const cls_23 = nth(vec___19_22, 0, null);
          const active_24 = nth(vec___19_22, 1, null);
          b_15.classList.toggle(cls_23, active_24);
        }
      }
    }
    return null;
  });
  const observer_25 = new MutationObserver((function(_) {
    return decorate_13();
  }));
  root.classList.add("awai-ui", "awai-native-host");
  decorate_13();
  observer_25.observe(root, { "childList": true, "subtree": true });
  return function() {
    return observer_25.disconnect();
  };
};

// .build/awai/index.mjs
var button2 = button;
var heading2 = heading;
var card2 = card;
var stack2 = stack;
var container2 = container;
var search_field2 = search_field;
var field2 = field;
var navigation2 = navigation;
var disclosure2 = disclosure;
var status2 = status;
var node2 = node;
var mount2 = mount;
var bind_native2 = bind_native;
export {
  bind_native2 as bind_native,
  button2 as button,
  card2 as card,
  container2 as container,
  disclosure2 as disclosure,
  field2 as field,
  heading2 as heading,
  mount2 as mount,
  navigation2 as navigation,
  node2 as node,
  search_field2 as search_field,
  stack2 as stack,
  status2 as status
};
