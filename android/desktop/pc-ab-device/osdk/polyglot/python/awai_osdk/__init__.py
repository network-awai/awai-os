"""Awai ontology clients for Python, generated from awai-os's compiled ontology JSON (codex:awaios-polyglot-osdk).

One module per ontology (fleet, decision, device_inventory, disk, emulator, maturity, ownership, pipeline, home,
agent_os, dapp_package), each with its FoundryClient, object types and actions. Stdlib only. A program started
with `python3 -I` (no script directory on sys.path) loads the package by path, as lab/fleet-server.py does:

    spec = importlib.util.spec_from_file_location("awai_osdk", PATH / "__init__.py", submodule_search_locations=[str(PATH)])
    sys.modules["awai_osdk"] = module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    fleet = importlib.import_module("awai_osdk.fleet")
"""
from ._runtime import (  # noqa: F401
    ActionConfig, ActionMode, ActionResponse, ActionValidationError, AggregateResponse, Aggregation, AggregationGroup,
    AggregationType, DirectedLink, JournalBackend, LinkCardinality, LinkDescriptor, LinkTypeSpec, LoopbackBackend,
    MemoryBackend, MetricResult, ObjectEdit, OrderBy, OrderDirection, OrderField, OsdkError, ParameterEvaluationResult,
    ReturnEditsMode, ValidateActionResponse, ValidateOnlyBackend, ValidationResult,
)
