"""OrderBy and Aggregation helpers for the Awai Python ontology client runtime (codex:awaios-polyglot-osdk).

Stdlib only; loaded before ``_runtime.py`` (including inside ``polyglot/host-bundle.mts``).
"""
from __future__ import annotations

import dataclasses
import datetime as _dt
import enum
import math
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

__all__ = [
    "AggregateResponse", "Aggregation", "AggregationGroup", "AggregationType",
    "MetricResult", "OrderBy", "OrderDirection", "OrderField", "OsdkError",
]


class OsdkError(Exception):
    """A refusal with a stable code (INVALID_ARGUMENT, NOT_FOUND, ALREADY_EXISTS, NON_LOOPBACK_REFUSED, ...)."""

    def __init__(self, code: str, message: str):
        super().__init__(f"{code}: {message}")
        self.code = code


class OrderDirection(str, enum.Enum):
    ASC = "asc"
    DESC = "desc"


def _field_name(field_or_prop: Any) -> str:
    if isinstance(field_or_prop, str):
        name = field_or_prop
    elif hasattr(field_or_prop, "api_name") and isinstance(field_or_prop.api_name, str):
        name = field_or_prop.api_name
    else:
        raise OsdkError("INVALID_ARGUMENT", f"expected property name or descriptor, got {type(field_or_prop).__name__}")
    if not name:
        raise OsdkError("INVALID_ARGUMENT", "property name must not be empty")
    return name


def _parse_direction(direction: Any) -> OrderDirection:
    if isinstance(direction, OrderDirection):
        return direction
    if isinstance(direction, str) and direction == "asc":
        return OrderDirection.ASC
    if isinstance(direction, str) and direction == "desc":
        return OrderDirection.DESC
    raise OsdkError("INVALID_ARGUMENT", f"orderBy direction must be 'asc' or 'desc', got {direction!r}")


@dataclasses.dataclass(frozen=True)
class OrderField:
    """One sort key in a Foundry v2 SearchJsonQueryV2 ``orderBy.fields`` array."""

    field: str
    direction: OrderDirection = OrderDirection.ASC

    def __post_init__(self) -> None:
        object.__setattr__(self, "field", _field_name(self.field))
        object.__setattr__(self, "direction", _parse_direction(self.direction))

    def to_wire(self) -> Dict[str, str]:
        return {"field": self.field, "direction": self.direction.value}


@dataclasses.dataclass(frozen=True)
class OrderBy:
    """Foundry v2 SearchOrderByV2 clause: ``{\"fields\": [{\"field\": ..., \"direction\": \"asc\"|\"desc\"}]}``."""

    fields: Tuple[OrderField, ...]

    def __post_init__(self) -> None:
        items = tuple(self.fields)
        if not items:
            raise OsdkError("INVALID_ARGUMENT", "orderBy requires at least one field")
        for item in items:
            if not isinstance(item, OrderField):
                raise OsdkError("INVALID_ARGUMENT", f"expected OrderField, got {type(item).__name__}")
        object.__setattr__(self, "fields", items)

    @classmethod
    def asc(cls, field: Any) -> "OrderBy":
        return cls((OrderField(_field_name(field), OrderDirection.ASC),))

    @classmethod
    def desc(cls, field: Any) -> "OrderBy":
        return cls((OrderField(_field_name(field), OrderDirection.DESC),))

    @classmethod
    def of(cls, *fields: OrderField) -> "OrderBy":
        return cls(tuple(fields))

    def then_by(self, *fields: OrderField) -> "OrderBy":
        return OrderBy(self.fields + tuple(fields))

    def to_wire(self) -> Dict[str, Any]:
        return {"fields": [f.to_wire() for f in self.fields]}


def coerce_order_by(existing: Optional[OrderBy], args: Sequence[Any]) -> OrderBy:
    if not args:
        raise OsdkError("INVALID_ARGUMENT", "order_by requires at least one field")
    items: List[OrderField] = list(existing.fields) if existing is not None else []
    for arg in args:
        if isinstance(arg, OrderBy):
            items.extend(arg.fields)
        elif isinstance(arg, OrderField):
            items.append(arg)
        elif isinstance(arg, tuple) and len(arg) == 2:
            items.append(OrderField(_field_name(arg[0]), _parse_direction(arg[1])))
        else:
            raise OsdkError("INVALID_ARGUMENT", f"expected OrderField, OrderBy, or (field, direction), got {arg!r}")
    return OrderBy(tuple(items))


class AggregationType(str, enum.Enum):
    COUNT = "count"
    MIN = "min"
    MAX = "max"
    SUM = "sum"
    AVG = "avg"
    EXACT_DISTINCT = "exactDistinct"


@dataclasses.dataclass(frozen=True)
class Aggregation:
    """One Foundry v2 AggregationV2 metric specification."""

    type: AggregationType
    field: Optional[str] = None
    name: Optional[str] = None

    def __post_init__(self) -> None:
        if not isinstance(self.type, AggregationType):
            raise OsdkError("INVALID_ARGUMENT", f"invalid aggregation type: {self.type!r}")
        if self.type is AggregationType.COUNT:
            if self.field is not None:
                raise OsdkError("INVALID_ARGUMENT", "count aggregation does not take a field")
            metric_name = self.name if self.name is not None else "count"
        else:
            if self.field is None:
                raise OsdkError("INVALID_ARGUMENT", f"{self.type.value} aggregation requires a field")
            fname = _field_name(self.field)
            object.__setattr__(self, "field", fname)
            metric_name = self.name if self.name is not None else f"{self.type.value}_{fname}"
        if not isinstance(metric_name, str) or not metric_name:
            raise OsdkError("INVALID_ARGUMENT", "aggregation name must be a non-empty string")
        object.__setattr__(self, "name", metric_name)

    @classmethod
    def count(cls, name: Optional[str] = None) -> "Aggregation":
        return cls(AggregationType.COUNT, None, name)

    @classmethod
    def min(cls, field: Any, name: Optional[str] = None) -> "Aggregation":
        return cls(AggregationType.MIN, _field_name(field), name)

    @classmethod
    def max(cls, field: Any, name: Optional[str] = None) -> "Aggregation":
        return cls(AggregationType.MAX, _field_name(field), name)

    @classmethod
    def sum(cls, field: Any, name: Optional[str] = None) -> "Aggregation":
        return cls(AggregationType.SUM, _field_name(field), name)

    @classmethod
    def avg(cls, field: Any, name: Optional[str] = None) -> "Aggregation":
        return cls(AggregationType.AVG, _field_name(field), name)

    @classmethod
    def exact_distinct(cls, field: Any, name: Optional[str] = None) -> "Aggregation":
        return cls(AggregationType.EXACT_DISTINCT, _field_name(field), name)

    def to_wire(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {"type": self.type.value, "name": self.name}
        if self.field is not None:
            out["field"] = self.field
        return out


@dataclasses.dataclass(frozen=True)
class MetricResult:
    name: str
    value: Any


@dataclasses.dataclass(frozen=True)
class AggregationGroup:
    group: Mapping[str, Any]
    metrics: Tuple[MetricResult, ...]

    def metric(self, name: str) -> Any:
        for m in self.metrics:
            if m.name == name:
                return m.value
        raise OsdkError("INVALID_ARGUMENT", f"unknown metric {name}")

    def metrics_dict(self) -> Dict[str, Any]:
        return {m.name: m.value for m in self.metrics}


@dataclasses.dataclass(frozen=True)
class AggregateResponse:
    data: Tuple[AggregationGroup, ...]
    excluded_items: int = 0
    accuracy: str = "ACCURATE"

    def metric(self, name: str) -> Any:
        if not self.data:
            return None
        return self.data[0].metric(name)

    def metrics_dict(self) -> Dict[str, Any]:
        return self.data[0].metrics_dict() if self.data else {}


_NUMERIC_TYPES = {"integer", "long", "double"}
_ORDERED_TYPES = {"integer", "long", "double", "timestamp", "string"}
_TS_RE = re.compile(r"(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})")
_EPOCH = _dt.datetime(1970, 1, 1, tzinfo=_dt.timezone.utc)


def _parse_timestamp_key(value: Any) -> Tuple[int, int]:
    if not isinstance(value, str):
        raise OsdkError("INVALID_ARGUMENT", f"expected timestamp string, got {type(value).__name__}")
    match = _TS_RE.fullmatch(value)
    if not match:
        raise OsdkError("INVALID_ARGUMENT", f"expected an ISO-8601 timestamp with a zone, got {value!r}")
    yr, mo, dy, hr, mi, sc, frac, tz_text = match.groups()
    if tz_text == "Z":
        tz = _dt.timezone.utc
    else:
        sign = 1 if tz_text[0] == "+" else -1
        tz_h, tz_m = int(tz_text[1:3]), int(tz_text[4:6])
        tz = _dt.timezone(sign * _dt.timedelta(hours=tz_h, minutes=tz_m))
    try:
        utc = _dt.datetime(int(yr), int(mo), int(dy), int(hr), int(mi), int(sc), tzinfo=tz).astimezone(_dt.timezone.utc)
    except ValueError as err:
        raise OsdkError("INVALID_ARGUMENT", f"invalid timestamp {value!r}: {err}") from None
    delta = utc - _EPOCH
    epoch_seconds = delta.days * 86400 + delta.seconds
    nanos = int((frac or "").ljust(9, "0"))
    return (epoch_seconds, nanos)


def _sort_key(kind: str, value: Any) -> Any:
    if kind == "timestamp":
        return _parse_timestamp_key(value)
    if kind in _NUMERIC_TYPES:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise OsdkError("INVALID_ARGUMENT", f"expected {kind}, got {type(value).__name__}")
        if isinstance(value, float) and not math.isfinite(value):
            raise OsdkError("INVALID_ARGUMENT", f"{kind} must be finite")
        return value
    if kind == "boolean":
        if not isinstance(value, bool):
            raise OsdkError("INVALID_ARGUMENT", f"expected boolean, got {type(value).__name__}")
        return 1 if value else 0
    if isinstance(value, str):
        return value
    raise OsdkError("INVALID_ARGUMENT", f"expected {kind}, got {type(value).__name__}")


def _distinct_key(kind: str, value: Any) -> Any:
    if kind == "timestamp":
        return _parse_timestamp_key(value)
    if kind == "double":
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
            raise OsdkError("INVALID_ARGUMENT", f"invalid double value {value!r}")
        f = float(value)
        return 0.0 if f == 0.0 else f
    if kind in ("integer", "long"):
        if isinstance(value, bool) or not isinstance(value, int):
            raise OsdkError("INVALID_ARGUMENT", f"expected {kind}, got {type(value).__name__}")
        return value
    if kind == "boolean":
        if not isinstance(value, bool):
            raise OsdkError("INVALID_ARGUMENT", f"expected boolean, got {type(value).__name__}")
        return ("bool", value)
    if isinstance(value, str):
        return value
    raise OsdkError("INVALID_ARGUMENT", f"expected {kind}, got {type(value).__name__}")


def validate_order_by(spec: Any, order_by: Optional[OrderBy]) -> None:
    if order_by is None:
        return
    if not isinstance(order_by, OrderBy):
        raise OsdkError("INVALID_ARGUMENT", f"expected OrderBy, got {type(order_by).__name__}")
    for item in order_by.fields:
        spec.property(item.field)


def sort_rows(spec: Any, rows: Sequence[Dict[str, Any]], order_by: Optional[OrderBy]) -> List[Dict[str, Any]]:
    validate_order_by(spec, order_by)
    out = list(rows)
    if order_by is None:
        return out
    for item in reversed(order_by.fields):
        kind = spec.property(item.field).type
        present = [r for r in out if r.get(item.field) is not None]
        missing = [r for r in out if r.get(item.field) is None]
        present.sort(key=lambda r: _sort_key(kind, r[item.field]), reverse=(item.direction is OrderDirection.DESC))
        out = present + missing
    return out


def validate_aggregations(spec: Any, aggregations: Sequence[Aggregation]) -> Tuple[Aggregation, ...]:
    items = tuple(aggregations)
    if not items:
        raise OsdkError("INVALID_ARGUMENT", "aggregate requires at least one aggregation")
    seen: set[str] = set()
    for agg in items:
        if not isinstance(agg, Aggregation):
            raise OsdkError("INVALID_ARGUMENT", f"expected Aggregation, got {type(agg).__name__}")
        assert agg.name is not None
        if agg.name in seen:
            raise OsdkError("INVALID_ARGUMENT", f"duplicate aggregation name {agg.name}")
        seen.add(agg.name)
        if agg.type is AggregationType.COUNT:
            continue
        prop = spec.property(agg.field)
        if agg.type in (AggregationType.SUM, AggregationType.AVG) and prop.type not in _NUMERIC_TYPES:
            raise OsdkError("INVALID_ARGUMENT", f"{agg.type.value} requires a numeric property, got {spec.api_name}.{prop.api_name} ({prop.type})")
        if agg.type in (AggregationType.MIN, AggregationType.MAX) and prop.type not in _ORDERED_TYPES:
            raise OsdkError("INVALID_ARGUMENT", f"{agg.type.value} does not support {spec.api_name}.{prop.api_name} ({prop.type})")
    return items


def compute_aggregations(spec: Any, rows: Sequence[Mapping[str, Any]], aggregations: Sequence[Aggregation]) -> AggregateResponse:
    items = validate_aggregations(spec, aggregations)
    metrics: List[MetricResult] = []
    for agg in items:
        assert agg.name is not None
        if agg.type is AggregationType.COUNT:
            metrics.append(MetricResult(agg.name, len(rows)))
            continue
        prop = spec.property(agg.field)
        values = [r[prop.api_name] for r in rows if r.get(prop.api_name) is not None]
        if agg.type is AggregationType.EXACT_DISTINCT:
            metrics.append(MetricResult(agg.name, len({_distinct_key(prop.type, v) for v in values})))
        elif not values:
            metrics.append(MetricResult(agg.name, None))
        elif agg.type is AggregationType.MIN:
            metrics.append(MetricResult(agg.name, min(values, key=lambda v: _sort_key(prop.type, v))))
        elif agg.type is AggregationType.MAX:
            metrics.append(MetricResult(agg.name, max(values, key=lambda v: _sort_key(prop.type, v))))
        elif agg.type is AggregationType.SUM:
            for v in values:
                _sort_key(prop.type, v)
            total = sum(values)
            metrics.append(MetricResult(agg.name, float(total) if prop.type == "double" else int(total)))
        elif agg.type is AggregationType.AVG:
            for v in values:
                _sort_key(prop.type, v)
            metrics.append(MetricResult(agg.name, float(sum(values) / len(values))))
    return AggregateResponse((AggregationGroup({}, tuple(metrics)),), 0, "ACCURATE")


def parse_aggregate_response(spec: Any, raw: Any, aggregations: Sequence[Aggregation]) -> AggregateResponse:
    items = validate_aggregations(spec, aggregations)
    if not isinstance(raw, Mapping):
        raw = {}
    excluded = int(raw.get("excludedItems", 0) or 0)
    accuracy = str(raw.get("accuracy", "ACCURATE"))
    raw_data = raw.get("data")
    if not isinstance(raw_data, list) or not raw_data:
        empty_metrics = tuple(
            MetricResult(a.name or a.type.value, 0 if a.type in (AggregationType.COUNT, AggregationType.EXACT_DISTINCT) else None)
            for a in items
        )
        return AggregateResponse((AggregationGroup({}, empty_metrics),), excluded, accuracy)
    groups: List[AggregationGroup] = []
    for entry in raw_data:
        if not isinstance(entry, Mapping):
            continue
        grp = entry.get("group") if isinstance(entry.get("group"), Mapping) else {}
        ms: List[MetricResult] = []
        raw_metrics = entry.get("metrics")
        if isinstance(raw_metrics, list):
            for m in raw_metrics:
                if isinstance(m, Mapping) and isinstance(m.get("name"), str):
                    ms.append(MetricResult(m["name"], m.get("value")))
        groups.append(AggregationGroup(dict(grp), tuple(ms)))
    return AggregateResponse(tuple(groups), excluded, accuracy)
