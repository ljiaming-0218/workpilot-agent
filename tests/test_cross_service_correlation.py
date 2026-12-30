"""Verify cross-service correlation, branch handoff, and LLM synthesis."""

import json
from types import SimpleNamespace
from unittest.mock import MagicMock

from sqlalchemy.orm import Session

from backend.agent.cross_service import correlate_services
from backend.agent.diagnostic_agents import DiagnosticAgents
from backend.agent.planner import Planner
from backend.agent.risk import RiskChecker
from backend.agent.router import IntentRouter
from backend.schemas.agent import (
    CrossServiceClaim,
    CrossServiceSynthesis,
    DiagnosticClaim,
    InvestigatorDecision,
    SemanticReview,
)
from backend.services import multi_agent_service as multi
from backend.services.multi_agent_service import MultiAgentOptions
from backend.tools import create_default_registry
from backend.utils.trace_context import emit_llm_trace


def test_correlate_services_detects_request_id_dependency_and_temporal_links():
    evidence = [
        {
            "evidence_id": "1:s1:1:1",
            "service": "order-service",
            "tool": "query_error_logs",
            "output": {
                "items": [{
                    "id": 10,
                    "service_name": "order-service",
                    "error_type": "DownstreamTimeout",
                    "message": "POST /orders timed out waiting on inventory-service",
                    "request_id": "req-999",
                    "created_at": "2026-12-11T10:00:02Z",
                }],
                "total": 1,
            },
        },
        {
            "evidence_id": "1:s2:1:1",
            "service": "inventory-service",
            "tool": "query_error_logs",
            "output": {
                "items": [{
                    "id": 20,
                    "service_name": "inventory-service",
                    "error_type": "UpstreamTimeout",
                    "message": "Warehouse gateway 504",
                    "request_id": "req-999",
                    "created_at": "2026-12-11T10:00:00Z",
                }],
                "total": 1,
            },
        },
        {
            "evidence_id": "1:s3:1:1",
            "service": "payment-service",
            "tool": "query_error_logs",
            "output": {
                "items": [{
                    "id": 30,
                    "service_name": "payment-service",
                    "error_type": "500",
                    "message": "QueuePool timeout",
                    "request_id": "req-other",
                    "created_at": "2026-12-11T10:01:00Z",
                }],
                "total": 1,
            },
        },
    ]
    links = correlate_services(["order-service", "inventory-service", "payment-service"], evidence)
    types = {link.relation_type for link in links}
    assert "shared_request_id" in types
    assert "dependency_mention" in types
    assert "temporal_overlap" in types

    req_link = next(link for link in links if link.relation_type == "shared_request_id")
    assert req_link.confidence == "confirmed_link"
    assert req_link.details["request_id"] == "req-999"
    assert set(req_link.evidence_ids) == {"1:s1:1:1", "1:s2:1:1"}


class CrossServiceClient:
    def call_tool(self, name, arguments):
        service = arguments.get("service_name")
        if name == "query_error_logs":
            if service == "order-service":
                return {"items": [{
                    "id": 1, "service_name": "order-service", "level": "ERROR",
                    "error_type": "DownstreamTimeout",
                    "message": "waiting on inventory-service stock-lock timed out",
                    "stack_trace": None,
                    "request_id": "trace-ord-inv-1", "created_at": "2026-12-11T10:00:02Z",
                }], "total": 1}
            return {"items": [{
                "id": 2, "service_name": "inventory-service", "level": "ERROR",
                "error_type": "UpstreamTimeout",
                "message": "warehouse gateway 504 timeout",
                "stack_trace": None,
                "request_id": "trace-ord-inv-1", "created_at": "2026-12-11T10:00:00Z",
            }], "total": 1}
        if name == "search_tickets":
            return {"items": [{
                "id": 11, "service_name": service, "status": "open", "priority": "high",
                "category": "incident", "title": f"{service} ticket",
                "content": "waiting on inventory-service", "resolution": None,
                "created_at": "2026-12-11T09:50:00Z", "updated_at": "2026-12-11T09:55:00Z",
            }], "total": 1}
        if name == "search_knowledge":
            return {"items": [{
                "document_id": 5, "title": "订单链路下游延迟定位",
                "excerpt": "按 Trace 区分 order-service 与 inventory-service 耗时。",
                "category": "runbook", "source": "seed://workpilot/order-inventory-latency",
                "score": 3.5,
            }], "total": 1}
        raise AssertionError(name)


class CrossServiceModel:
    def __init__(self):
        self.payloads = []

    def generate_structured(self, system_prompt, user_prompt, response_model):
        payload = json.loads(user_prompt)
        self.payloads.append((response_model.__name__, payload))
        emit_llm_trace(
            model="scripted-cross", response_schema=response_model.__name__,
            latency_ms=1, status="success", error=None, tokens={"total": 12},
        )
        if response_model is InvestigatorDecision:
            eid = payload["observations"][0]["evidence_id"]
            return InvestigatorDecision(
                summary=f"{payload['service']} 证据已收集",
                claims=[DiagnosticClaim(
                    claim_type="fact",
                    text=f"{payload['service']} 存在异常记录",
                    evidence_ids=[eid],
                )],
                gaps=[],
                next_tool="stop",
                reason="核心记录已获取",
            )
        if response_model is CrossServiceSynthesis:
            eids = payload["available_evidence_ids"]
            order_eid = next(eid for eid in eids if ":service-1:" in eid)
            inv_eid = next(eid for eid in eids if ":service-2:" in eid)
            return CrossServiceSynthesis(
                summary="order-service 超时由下游 inventory-service 网关 504 引发。",
                causal_chain="order-service -> inventory-service -> warehouse-gateway (504)",
                claims=[CrossServiceClaim(
                    claim_type="hypothesis",
                    text="共享请求 trace-ord-inv-1 表明 order-service 等待 inventory-service 时发生级联超时。",
                    evidence_ids=[order_eid, inv_eid],
                )],
            )
        if response_model is SemanticReview:
            return SemanticReview(claims=[
                {"claim_id": c["claim_id"], "support": "supported", "reason": "证据一致支持。"}
                for c in payload["claims"]
            ])
        raise AssertionError(response_model)


def test_cross_service_handoff_and_synthesis_pipeline(monkeypatch):
    events = []

    class Trace:
        def __init__(self, *args):
            pass

        def record_multi_event(self, **event):
            events.append(event)

        def persist(self, session):
            pass

    monkeypatch.setattr(multi, "TraceRecorder", Trace)
    parent = MagicMock(spec=Session)
    parent.get.return_value = SimpleNamespace()

    def factory():
        session = MagicMock(spec=Session)
        session.__enter__.return_value = session
        session.get.return_value = SimpleNamespace(
            team_id=1, creator_user_id=1, service_scope_recorded=True,
        )
        session.scalar.return_value = SimpleNamespace(team_id=1, user_id=1)
        session.scalars.side_effect = lambda *_args: ["order-service", "inventory-service"]
        return session

    query = "分析 order-service 和 inventory-service 最近的超时故障"
    routing, planned = multi.prepare_multi_scope(query, IntentRouter(None), Planner(None))
    model = CrossServiceModel()
    result = multi.execute_multi_agent_run(
        parent,
        create_default_registry(mcp_client=CrossServiceClient()),
        RiskChecker(),
        77,
        "req-77",
        query,
        routing,
        planned,
        session_factory=factory,
        options=MultiAgentOptions(
            enable_cross_service_handoff=True,
            enable_cross_service_llm=True,
        ),
        agents=DiagnosticAgents(model),
    )

    event_types = [ev.get("event_type") for ev in events]
    assert "cross_service_correlated" in event_types
    assert "branch_handoff_dispatched" in event_types

    # Handoff branch received peer_handoff context in InvestigatorDecision.
    decisions = [p for name, p in model.payloads if name == "InvestigatorDecision"]
    assert any("peer_handoff" in d for d in decisions)

    # Cross-service synthesis & handoff link are surfaced in result and final_answer.
    link_types = {link.relation_type for link in result.cross_service_links}
    assert {"shared_request_id", "dependency_mention", "handoff_followup"} <= link_types
    assert result.cross_service_summary == "order-service -> inventory-service -> warehouse-gateway (504)"
    assert "跨服务关联分析：" in result.final_answer
    assert "级联超时" in result.final_answer
    assert any(c.claim_id.startswith("supervisor:cross-service:") for c in result.verifier.claims)
