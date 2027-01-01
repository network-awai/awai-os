"""LinkType specs, validation, and local traversal helpers for Awai Python ontology clients (codex:awaios-polyglot-osdk).

Stdlib only; loaded after ``_query.py`` and before ``_runtime.py`` (including inside ``polyglot/host-bundle.mts``).
"""
from __future__ import annotations

import dataclasses
import enum
import urllib.parse
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from ._query import Aggregation, AggregateResponse, OrderBy, OsdkError, compute_aggregations, sort_rows, validate_aggregations, validate_order_by

__all__ = [
    "DirectedLink", "LinkCardinality", "LinkDescriptor", "LinkTypeSpec",
]


class LinkCardinality(str, enum.Enum):
    ONE_TO_MANY = "ONE_TO_MANY"
    MANY_TO_ONE = "MANY_TO_ONE"


@dataclasses.dataclass(frozen=True)
class LinkTypeSpec:
    """One compiled ontology ``oneToMany`` link definition and its reverse ``manyToOne`` name."""

    id: str
    one_side: str
    many_side: str
    one_primary_key: str
    many_foreign_key: str
    forward_api_name: str
    reverse_api_name: str
    metadata_swapped: bool = False


@dataclasses.dataclass(frozen=True)
class DirectedLink:
    """A resolved directional traversal starting from ``source_type`` over ``api_name``."""

    spec: LinkTypeSpec
    direction: LinkCardinality
    source_type: str
    target_type: str
    source_key: str
    target_key: str
    api_name: str
    reverse_api_name: str

    def target_filter(self, source_value: Any) -> Dict[str, Any]:
        return {"type": "eq", "field": self.target_key, "value": source_value}


@dataclasses.dataclass(frozen=True)
class LinkDescriptor:
    """Typed link handle exposed on generated ``<Type>.link_types`` and ``<Type>Links`` classes."""

    api_name: str
    source_type: str
    target_type: str
    cardinality: LinkCardinality
    link_id: str


def validate_primary_key(source_type: str, pk: Any) -> Any:
    if pk is None or isinstance(pk, bool):
        raise OsdkError("INVALID_PRIMARY_KEY", f"{source_type} primary key is required")
    if isinstance(pk, str) and pk == "":
        raise OsdkError("INVALID_PRIMARY_KEY", f"{source_type} primary key is empty")
    if not isinstance(pk, (str, int)):
        raise OsdkError("INVALID_PRIMARY_KEY", f"{source_type} primary key must be string or int, got {type(pk).__name__}")
    return pk


def validate_link_page_args(page_size: Any, page_token: Optional[str]) -> Tuple[int, Optional[str]]:
    if isinstance(page_size, bool) or not isinstance(page_size, int) or page_size <= 0:
        raise OsdkError("INVALID_ARGUMENT", f"page_size must be a positive integer, got {page_size!r}")
    if page_token is not None:
        if not isinstance(page_token, str) or page_token == "":
            raise OsdkError("INVALID_ARGUMENT", f"page_token must be a non-empty string or None, got {page_token!r}")
    return page_size, page_token


def parse_link_page_token(page_token: Optional[str]) -> int:
    if page_token is None:
        return 0
    if not isinstance(page_token, str) or not page_token.isascii() or not page_token.isdigit():
        raise OsdkError("INVALID_ARGUMENT", f"page_token must be a non-negative integer offset, got {page_token!r}")
    return int(page_token)


def format_link_query(page_size: int, page_token: Optional[str]) -> str:
    validate_link_page_args(page_size, page_token)
    params: List[Tuple[str, str]] = [("pageSize", str(page_size))]
    if page_token is not None:
        params.append(("pageToken", page_token))
    return urllib.parse.urlencode(params)


def check_single_row_response(directed: DirectedLink, rows: Sequence[Mapping[str, Any]]) -> None:
    if directed.direction is LinkCardinality.MANY_TO_ONE and len(rows) > 1:
        raise OsdkError(
            "INVALID_LINK_RESPONSE",
            f"{directed.source_type}.{directed.api_name} (MANY_TO_ONE) returned {len(rows)} rows",
        )


def resolve_link(
    link_types: Mapping[str, LinkTypeSpec],
    object_types: Mapping[str, Any],
    source_type: str,
    link_or_name: Any,
    expected_target_type: Optional[str] = None,
) -> DirectedLink:
    if source_type not in object_types:
        raise OsdkError("UNKNOWN_OBJECT_TYPE", source_type)
    if isinstance(link_or_name, DirectedLink):
        if link_or_name.source_type != source_type:
            raise OsdkError("LINK_TYPE_MISMATCH", f"link {link_or_name.api_name} expects source {link_or_name.source_type}, got {source_type}")
        name = link_or_name.api_name
        desc_target = link_or_name.target_type
    elif isinstance(link_or_name, LinkDescriptor):
        if link_or_name.source_type != source_type:
            raise OsdkError("LINK_TYPE_MISMATCH", f"link {link_or_name.api_name} expects source {link_or_name.source_type}, got {source_type}")
        name = link_or_name.api_name
        desc_target = link_or_name.target_type
    elif isinstance(link_or_name, str):
        name = link_or_name
        desc_target = None
    else:
        raise OsdkError("INVALID_ARGUMENT", f"expected link api name or descriptor, got {type(link_or_name).__name__}")
    if not name:
        raise OsdkError("UNKNOWN_LINK", f"{source_type}.<empty>")
    found: Optional[DirectedLink] = None
    for spec in link_types.values():
        if spec.one_side == source_type and spec.forward_api_name == name:
            found = DirectedLink(
                spec=spec,
                direction=LinkCardinality.ONE_TO_MANY,
                source_type=spec.one_side,
                target_type=spec.many_side,
                source_key=spec.one_primary_key,
                target_key=spec.many_foreign_key,
                api_name=spec.forward_api_name,
                reverse_api_name=spec.reverse_api_name,
            )
            break
        if spec.many_side == source_type and spec.reverse_api_name == name:
            found = DirectedLink(
                spec=spec,
                direction=LinkCardinality.MANY_TO_ONE,
                source_type=spec.many_side,
                target_type=spec.one_side,
                source_key=spec.many_foreign_key,
                target_key=spec.one_primary_key,
                api_name=spec.reverse_api_name,
                reverse_api_name=spec.forward_api_name,
            )
            break
    if found is None:
        raise OsdkError("UNKNOWN_LINK", f"{source_type}.{name}")
    if desc_target is not None and desc_target != found.target_type:
        raise OsdkError("LINK_TYPE_MISMATCH", f"{source_type}.{name} targets {found.target_type}, not {desc_target}")
    if expected_target_type is not None and expected_target_type != found.target_type:
        raise OsdkError("LINK_TYPE_MISMATCH", f"{source_type}.{name} targets {found.target_type}, not {expected_target_type}")
    if found.target_type not in object_types:
        raise OsdkError("UNKNOWN_OBJECT_TYPE", found.target_type)
    return found


def pk_sort_key(pk: Any) -> Tuple[int, Any]:
    if isinstance(pk, (int, float)) and not isinstance(pk, bool):
        return (0, pk)
    return (1, str(pk))


def slice_rows(
    rows: Sequence[Dict[str, Any]],
    page_size: int,
    page_token: Optional[str],
) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    size, tok = validate_link_page_args(page_size, page_token)
    start = parse_link_page_token(tok)
    end = start + size
    return list(rows[start:end]), (str(end) if end < len(rows) else None)


def list_local_linked_rows(
    table_fn: Callable[[str], Mapping[Any, Dict[str, Any]]],
    directed: DirectedLink,
    source_pk: Any,
    page_size: int,
    page_token: Optional[str],
) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    pk = validate_primary_key(directed.source_type, source_pk)
    size, tok = validate_link_page_args(page_size, page_token)
    start = parse_link_page_token(tok)
    if directed.direction is LinkCardinality.ONE_TO_MANY:
        target_table = table_fn(directed.target_type)
        matches = [dict(row) for k, row in sorted(target_table.items(), key=lambda kv: pk_sort_key(kv[0]))
                   if row.get(directed.target_key) == pk]
    else:
        source_row = table_fn(directed.source_type).get(pk)
        fk = source_row.get(directed.source_key) if source_row is not None else None
        if fk is None:
            matches = []
        else:
            target_row = table_fn(directed.target_type).get(fk)
            matches = [dict(target_row)] if target_row is not None else []
    end = start + size
    return matches[start:end], (str(end) if end < len(matches) else None)


def pivot_local_rows(
    table_fn: Callable[[str], Mapping[Any, Dict[str, Any]]],
    directed: DirectedLink,
    source_rows: Sequence[Mapping[str, Any]],
) -> List[Dict[str, Any]]:
    keys = {r.get(directed.source_key) for r in source_rows if r.get(directed.source_key) is not None}
    if not keys:
        return []
    target_table = table_fn(directed.target_type)
    if directed.direction is LinkCardinality.ONE_TO_MANY:
        matches = [dict(row) for k, row in sorted(target_table.items(), key=lambda kv: pk_sort_key(kv[0]))
                   if row.get(directed.target_key) in keys]
    else:
        matches = [dict(target_table[k]) for k in sorted(keys, key=pk_sort_key) if k in target_table]
    return matches


def collect_linked_rows_via_backend(
    client: Any,
    source_spec: Any,
    directed: DirectedLink,
    source_rows: Sequence[Mapping[str, Any]],
) -> List[Dict[str, Any]]:
    target_pk = client._object_types[directed.target_type].primary_key
    dedup: Dict[Any, Dict[str, Any]] = {}
    for srow in source_rows:
        spk = srow.get(source_spec.primary_key)
        if spk is None:
            continue
        token: Optional[str] = None
        while True:
            rows, token = client._backend.list_linked_objects(
                client, source_spec, spk, directed.api_name, 1000, token, directed.target_type,
            )
            for trow in rows:
                tpk = trow.get(target_pk)
                if tpk is not None and tpk not in dedup:
                    dedup[tpk] = dict(trow)
            if not token:
                break
    return [dedup[k] for k in sorted(dedup, key=pk_sort_key)]


def link_page_for_object_set(
    obj_set: Any,
    FilterCls: Any,
    page_size: int,
    page_token: Optional[str],
) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    spec = obj_set._cls.__ontology_object_type__
    validate_order_by(spec, obj_set._order_by)
    size, tok = validate_link_page_args(page_size, page_token)
    if obj_set._pivot_source is not None:
        source_set, directed = obj_set._pivot_source
        rows = obj_set._pivot_rows(source_set, directed)
        where_fn = obj_set._where.matches if obj_set._where is not None else None
        return finalize_local_rows(spec, rows, where_fn, obj_set._order_by, size, tok)
    source_spec, source_pk, directed = obj_set._link_binding
    if obj_set._where is None and obj_set._order_by is None:
        return obj_set._client._backend.list_linked_objects(
            obj_set._client, source_spec, source_pk, directed.api_name, size, tok, directed.target_type,
        )
    if directed.direction is LinkCardinality.ONE_TO_MANY:
        fk_filter = FilterCls(directed.target_filter(source_pk))
        clause = fk_filter if obj_set._where is None else (fk_filter & obj_set._where)
        return obj_set._client._backend.search(obj_set._client, spec, clause.wire, size, tok, obj_set._order_by)
    rows, _ = obj_set._client._backend.list_linked_objects(
        obj_set._client, source_spec, source_pk, directed.api_name, 1, None, directed.target_type,
    )
    where_fn = obj_set._where.matches if obj_set._where is not None else None
    return finalize_local_rows(spec, rows, where_fn, obj_set._order_by, size, tok)


def link_aggregate_for_object_set(
    obj_set: Any,
    FilterCls: Any,
    aggregations: Sequence[Aggregation],
) -> AggregateResponse:
    spec = obj_set._cls.__ontology_object_type__
    items = validate_aggregations(spec, aggregations)
    if obj_set._pivot_source is not None:
        source_set, directed = obj_set._pivot_source
        rows = obj_set._pivot_rows(source_set, directed)
        where_fn = obj_set._where.matches if obj_set._where is not None else None
        return aggregate_local_rows(spec, rows, where_fn, items)
    source_spec, source_pk, directed = obj_set._link_binding
    if directed.direction is LinkCardinality.ONE_TO_MANY:
        fk_filter = FilterCls(directed.target_filter(source_pk))
        clause = fk_filter if obj_set._where is None else (fk_filter & obj_set._where)
        return obj_set._client._backend.aggregate(obj_set._client, spec, clause.wire, items)
    rows, _ = obj_set._client._backend.list_linked_objects(
        obj_set._client, source_spec, source_pk, directed.api_name, 1, None, directed.target_type,
    )
    where_fn = obj_set._where.matches if obj_set._where is not None else None
    return aggregate_local_rows(spec, rows, where_fn, items)


def link_get_for_object_set(
    obj_set: Any,
    pk: Any,
) -> Optional[Dict[str, Any]]:
    spec = obj_set._cls.__ontology_object_type__
    if obj_set._pivot_source is not None:
        source_set, directed = obj_set._pivot_source
        for row in obj_set._pivot_rows(source_set, directed):
            if row.get(spec.primary_key) == pk and (obj_set._where is None or obj_set._where.matches(row)):
                return row
        return None
    source_spec, source_pk, directed = obj_set._link_binding
    if directed.direction is LinkCardinality.ONE_TO_MANY:
        row = obj_set._client._backend.get_object(obj_set._client, spec, pk)
        if row is None or row.get(directed.target_key) != source_pk:
            return None
        if obj_set._where is not None and not obj_set._where.matches(row):
            return None
        return row
    rows, _ = obj_set._client._backend.list_linked_objects(
        obj_set._client, source_spec, source_pk, directed.api_name, 1, None, directed.target_type,
    )
    if rows and rows[0].get(spec.primary_key) == pk and (obj_set._where is None or obj_set._where.matches(rows[0])):
        return rows[0]
    return None


def finalize_local_rows(
    spec: Any,
    rows: Sequence[Dict[str, Any]],
    where_fn: Optional[Callable[[Mapping[str, Any]], bool]],
    order_by: Optional[OrderBy],
    page_size: int,
    page_token: Optional[str],
) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    validate_order_by(spec, order_by)
    size, tok = validate_link_page_args(page_size, page_token)
    out = [r for r in rows if where_fn is None or where_fn(r)]
    if order_by is not None:
        out = sort_rows(spec, out, order_by)
    return slice_rows(out, size, tok)


def aggregate_local_rows(
    spec: Any,
    rows: Sequence[Dict[str, Any]],
    where_fn: Optional[Callable[[Mapping[str, Any]], bool]],
    aggregations: Sequence[Aggregation],
) -> AggregateResponse:
    items = validate_aggregations(spec, aggregations)
    out = [r for r in rows if where_fn is None or where_fn(r)]
    return compute_aggregations(spec, out, items)
