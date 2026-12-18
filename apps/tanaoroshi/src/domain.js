// Generated from tanaoroshi/domain.cljc by scripts/domain.mts. Do not edit.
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
function _PLUS_(...xs) {
  return xs.reduce((x, y) => x + y, 0);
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
    const next = chunkCursor(coll);
    let base = 0;
    let ch;
    while ((ch = next()) !== null) {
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
  const next = chunkCursor(coll);
  let ch = next();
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
    ch = next();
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
var ISEQABLE_SYM = /* @__PURE__ */ Symbol.for("squint.core/ISeqable");
var IDeref__deref = /* @__PURE__ */ Symbol.for("squint.core/-deref");
var ISeqable__seq = /* @__PURE__ */ Symbol.for("squint.core/-seq");
var ILookup__lookup = /* @__PURE__ */ Symbol.for("squint.core/-lookup");
var IMap__dissoc = /* @__PURE__ */ Symbol.for("squint.core/-dissoc");
var M3_C1 = 3432918353 | 0;
var M3_C2 = 461845907 | 0;
var IIndexed__nth = /* @__PURE__ */ Symbol.for("squint.core/-nth");
function max(x, ...more) {
  let m = x;
  for (const y of more) m = isNaN(m) ? m : isNaN(y) ? y : m > y ? m : y;
  return m;
}
function truth_(x) {
  return x != null && x !== false;
}

var recorded = 4;
var traced = 3;
var inherited = 2;
var inferred = 1;
var unknown = 0;
var labels = { "4": "\u8A18\u9332\u3042\u308A", "3": "\u95A2\u9023\u306E\u8A18\u9332", "2": "\u89AA\u304B\u3089\u5224\u660E", "1": "\u540D\u524D\u304B\u3089\u63A8\u5B9A", "0": "\u4E0D\u660E" };
var meanings = { "4": "\u3053\u306E\u30D5\u30A1\u30A4\u30EB\u305D\u306E\u3082\u306E\u3092\u540D\u6307\u3057\u3059\u308B\u8A18\u9332\u304C\u3042\u308B\uFF08package\u3001git\u3001build\u3001\u30E2\u30C7\u30EB\u306E\u53F0\u5E33\uFF09", "3": "log \u3084\u4F5C\u696D\u306E\u8A18\u9332\u306B\u3053\u306E path \u304C\u51FA\u3066\u304F\u308B\u3002\u4F5C\u3063\u305F\u8A3C\u660E\u3067\u306F\u306A\u3044", "2": "\u4E0A\u306E\u30D5\u30A9\u30EB\u30C0\u30FC\u306E\u8A18\u9332\u304B\u3089\u3001\u3069\u3053\u306E\u4E00\u90E8\u304B\u308F\u304B\u308B", "1": "\u30D5\u30A9\u30EB\u30C0\u30FC\u540D\u3084\u30D5\u30A1\u30A4\u30EB\u540D\u306E\u6C7A\u307E\u308A\u3060\u3051\u304C\u624B\u304C\u304B\u308A", "0": "\u6839\u62E0\u304C\u307E\u3060\u898B\u3064\u304B\u3089\u306A\u3044" };
var label = function(grade) {
  return get(labels, `${grade ?? ""}`);
};
var meaning = function(grade) {
  return get(meanings, `${grade ?? ""}`);
};
var down = function(grade) {
  if (grade >= traced) {
    return inherited;
  } else {
    return grade;
  }
  ;
};
var effective = function(own, ancestors) {
  return reduce(max, truth_(own) ? own : unknown, map(down, ancestors));
};
var coverage = function(rows) {
  const total_1 = reduce(_PLUS_, 0, map((function(r) {
    return nth(r, 2);
  }), rows));
  const over_2 = (function(g) {
    return reduce(_PLUS_, 0, map((function(r) {
      return nth(r, 2);
    }), filter((function(r) {
      return nth(r, 0) >= g;
    }), rows)));
  });
  const part_3 = (function(g) {
    if (total_1 > 0) {
      return over_2(g) / total_1;
    } else {
      return null;
    }
    ;
  });
  return { "bytes": total_1, "entries": reduce(_PLUS_, 0, map((function(r) {
    return nth(r, 1);
  }), rows)), "known": part_3(inferred), "evidenced": part_3(inherited), "recorded": part_3(recorded) };
};
var size = function(n) {
  let v_1 = n;
  let units_2 = ["B", "KB", "MB", "GB", "TB"];
  while (true) {
    if (truth_(v_1 >= 1024 && seq(rest(units_2)))) {
      let G__3 = v_1 / 1024;
      let G__4 = rest(units_2);
      v_1 = G__3;
      units_2 = G__4;
      continue;
    } else {
      return `${v_1.toFixed("B" === first(units_2) || v_1 >= 100 ? 0 : 1) ?? ""}${" "}${first(units_2) ?? ""}`;
    }
    ;
    ;
    break;
  }
  ;
};
var percent = function(x) {
  if (x == null) {
    return "\u2014";
  } else {
    if (x < 1 && x > 0.999) {
      return "99.9%";
    } else {
      if (x > 0 && x < 1e-3) {
        return "0.1% \u672A\u6E80";
      } else {
        return `${(100 * x).toFixed(x === 1 ? 0 : 1) ?? ""}${"%"}`;
      }
    }
  }
  ;
};
export {
  coverage,
  down,
  effective,
  inferred,
  inherited,
  label,
  labels,
  meaning,
  meanings,
  percent,
  recorded,
  size,
  traced,
  unknown
};
