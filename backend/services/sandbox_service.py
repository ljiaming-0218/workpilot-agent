"""Self-service sandbox provisioning for guest visitors and registered users."""

from __future__ import annotations

from datetime import timedelta
import secrets

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.models.agent_run import AgentRun, AgentRunService
from backend.models.common import utc_now
from backend.models.enums import AgentRunStatus, RiskLevel, ToolCallStatus, TraceStatus, UserRole
from backend.models.knowledge import KnowledgeDoc
from backend.models.team import ServiceGrant, Team, TeamMember
from backend.models.tool_call import ToolCallLog
from backend.models.trace_event import AgentTraceEvent
from backend.models.user import User


DEMO_SANDBOX_SERVICES = (
    "payment-service",
    "order-service",
    "inventory-service",
    "auth-service",
    "monitoring-service",
)
GUEST_PREFIX = "guest-"
SHOWCASE_REQUEST_PREFIX = "demo-showcase-"


def is_guest_username(username: str | None) -> bool:
    return isinstance(username, str) and username.startswith(GUEST_PREFIX)


def count_guest_runs_used(session: Session, user_id: int) -> int:
    return int(
        session.scalar(
            select(func.count())
            .select_from(AgentRun)
            .where(
                AgentRun.creator_user_id == user_id,
                ~AgentRun.request_id.like(f"{SHOWCASE_REQUEST_PREFIX}%"),
            )
        )
        or 0
    )


def provision_sandbox(
    session: Session,
    *,
    username: str,
    password_hash: str | None,
) -> tuple[User, Team]:
    """Create a user with an isolated personal sandbox team, demo grants, knowledge, and showcase runs."""
    user = User(username=username, password_hash=password_hash, role=UserRole.DEVELOPER)
    session.add(user)
    session.flush()

    team_name = f"sandbox-{username}"[:64]
    team = Team(name=team_name)
    session.add(team)
    session.flush()

    session.add(TeamMember(team_id=team.id, user_id=user.id, role="admin"))
    for service_name in DEMO_SANDBOX_SERVICES:
        session.add(ServiceGrant(team_id=team.id, service_name=service_name))

    # Clone shared [DEMO] knowledge docs (team_id IS NULL) into this isolated sandbox team.
    shared_docs = session.scalars(
        select(KnowledgeDoc).where(KnowledgeDoc.team_id.is_(None)).order_by(KnowledgeDoc.id)
    ).all()
    for doc in shared_docs:
        session.add(KnowledgeDoc(
            team_id=team.id,
            title=doc.title,
            content=doc.content,
            category=doc.category,
            source=doc.source,
        ))
    session.flush()

    _seed_showcase_runs(session, user_id=user.id, team_id=team.id)
    return user, team


def upgrade_guest_account(
    session: Session,
    user: User,
    *,
    new_username: str,
    new_password_hash: str,
) -> User:
    old_team_name = f"sandbox-{user.username}"[:64]
    user.username = new_username
    user.password_hash = new_password_hash
    team = session.scalar(select(Team).where(Team.name == old_team_name))
    if team is not None:
        candidate = f"sandbox-{new_username}"[:64]
        existing = session.scalar(select(Team).where(Team.name == candidate, Team.id != team.id))
        if existing is None:
            team.name = candidate
    session.flush()
    return user


def _seed_showcase_runs(session: Session, *, user_id: int, team_id: int) -> None:
    now = utc_now()
    suffix = secrets.token_hex(4)

    # Showcase 1: Cross-service cascading timeout (order-service -> inventory-service)
    run = AgentRun(
        request_id=f"{SHOWCASE_REQUEST_PREFIX}cross-{suffix}",
        creator_user_id=user_id,
        team_id=team_id,
        service_scope_recorded=True,
        user_query="[示例] 分析 order-service 和 inventory-service 最近的超时故障，核对调用链关联并给出排查建议。",
        intent="incident_analysis",
        status=AgentRunStatus.COMPLETED,
        final_answer="\n".join([
            "服务调查与诊断：",
            "已完成 order-service 与 inventory-service 的并发分支取证及跨服务关联核验。",
            "服务状态：",
            "- order-service: completed，证据 2 条",
            "- inventory-service: completed，证据 2 条",
            "跨服务关联分析：",
            "- 共享链路 demo-trace-ord-inv-001 显示 order-service 在调用 inventory-service stock-lock 接口时触发 2200 ms 超时，inventory-service 同链路记录下游 warehouse gateway 返回 504。",
            "- order-service ↔ inventory-service（shared_request_id）：两条错误日志共享 request_id=demo-trace-ord-inv-001，日志时间差 2.0 秒。",
            "- order-service ↔ inventory-service（dependency_mention）：order-service 历史工单指出“下单请求等待 inventory-service，订单服务自身无数据库错误”。",
            "已核验事实：",
            "- order-service 在 request_id=demo-trace-ord-inv-001 记录 POST /api/orders timed out waiting on inventory-service stock-lock after 2200 ms。[证据 ev-order-logs]",
            "- inventory-service 同请求记录 warehouse gateway 返回 504（httpx.ReadTimeout）。[证据 ev-inv-logs]",
            "证据支持的原因分析：",
            "- 订单接口超时属于下游 inventory-service 调用仓库网关 504 引发的级联超时，而非 order-service 自身数据库故障。[证据 ev-order-logs, ev-inv-logs, ev-order-tickets]",
            "建议的修复或验证步骤：",
            "- 优先排查 inventory-service 到 warehouse gateway 的连接池与上游可用性，核对 2000ms 超时阈值设置。[证据 ev-inv-logs, ev-inv-kb]",
        ]),
        started_at=now - timedelta(minutes=12),
        finished_at=now - timedelta(minutes=11, seconds=46),
        latency_ms=14_200,
    )
    session.add(run)
    session.flush()
    for svc in ("order-service", "inventory-service"):
        session.add(AgentRunService(agent_run_id=run.id, service_name=svc))

    ev_order_logs = f"{run.id}:service-1:service-1-1:1"
    ev_order_tickets = f"{run.id}:service-1:service-1-2:1"
    ev_inv_logs = f"{run.id}:service-2:service-2-1:1"
    ev_inv_kb = f"{run.id}:handoff-2:handoff-2-1:1"

    # Replace placeholder evidence IDs in showcase final_answer with actual run-scoped IDs.
    run.final_answer = (
        run.final_answer
        .replace("ev-order-logs", ev_order_logs)
        .replace("ev-inv-logs", ev_inv_logs)
        .replace("ev-order-tickets", ev_order_tickets)
        .replace("ev-inv-kb", ev_inv_kb)
    )

    order_log_input = {"service_name": "order-service", "minutes": 60, "limit": 20}
    order_log_output = {
        "items": [
            {
                "id": 9001,
                "service_name": "order-service",
                "level": "ERROR",
                "error_type": "DownstreamTimeout",
                "message": "POST /api/orders timed out waiting on inventory-service stock-lock after 2200 ms.",
                "request_id": "demo-trace-ord-inv-001",
                "created_at": (now - timedelta(minutes=15)).isoformat() + "Z",
            },
        ],
        "total": 1,
    }
    order_ticket_input = {"service_name": "order-service", "limit": 10}
    order_ticket_output = {
        "items": [
            {
                "id": 9002,
                "title": "[DEMO] order-service 库存服务响应缓慢",
                "service_name": "order-service",
                "status": "closed",
                "priority": "medium",
                "content": "下单请求等待 inventory-service，订单服务自身无数据库错误。",
                "resolution": "库存服务恢复后延迟恢复。",
            },
        ],
        "total": 1,
    }
    inv_log_input = {"service_name": "inventory-service", "minutes": 60, "limit": 20}
    inv_log_output = {
        "items": [
            {
                "id": 9003,
                "service_name": "inventory-service",
                "level": "ERROR",
                "error_type": "UpstreamTimeout",
                "message": "Inventory stock-lock failed with 504 from warehouse gateway after 2000 ms.",
                "request_id": "demo-trace-ord-inv-001",
                "created_at": (now - timedelta(minutes=15, seconds=2)).isoformat() + "Z",
            },
        ],
        "total": 1,
    }
    inv_kb_input = {"query": "inventory-service order-service 关联 超时 排查", "limit": 5}
    inv_kb_output = {
        "items": [
            {
                "document_id": 1,
                "title": "订单链路下游延迟定位",
                "category": "runbook",
                "excerpt": "按 Trace 区分 order-service、inventory-service 和 payment-service 的耗时，避免只看入口总延迟。",
                "score": 4.28,
            },
        ],
        "total": 1,
    }

    for tool_name, inp, out, lat in (
        ("query_error_logs", order_log_input, order_log_output, 42),
        ("search_tickets", order_ticket_input, order_ticket_output, 31),
        ("query_error_logs", inv_log_input, inv_log_output, 38),
        ("search_knowledge", inv_kb_input, inv_kb_output, 24),
    ):
        session.add(ToolCallLog(
            agent_run_id=run.id,
            tool_name=tool_name,
            input_json=inp,
            output_json=out,
            risk_level=RiskLevel.LOW,
            status=ToolCallStatus.COMPLETED,
            latency_ms=lat,
        ))

    links_json = [
        {
            "link_id": "link-1",
            "source_service": "inventory-service",
            "target_service": "order-service",
            "relation_type": "shared_request_id",
            "confidence": "confirmed_link",
            "summary": "共享请求链路 request_id=demo-trace-ord-inv-001：inventory-service 与 order-service(DownstreamTimeout) 均出现关联错误，日志时间差 2.0 秒。",
            "evidence_ids": [ev_inv_logs, ev_order_logs],
            "details": {"request_id": "demo-trace-ord-inv-001", "delta_seconds": 2.0},
        },
        {
            "link_id": "link-2",
            "source_service": "order-service",
            "target_service": "inventory-service",
            "relation_type": "dependency_mention",
            "confidence": "suspected_link",
            "summary": "order-service 的历史工单显式提及 inventory-service（“下单请求等待 inventory-service，订单服务自身无数据库错误。”），存在上下游调用/等待线索。",
            "evidence_ids": [ev_order_tickets, ev_inv_logs],
            "details": {"tool": "search_tickets"},
        },
        {
            "link_id": "link-3",
            "source_service": "order-service",
            "target_service": "inventory-service",
            "relation_type": "handoff_followup",
            "confidence": "confirmed_link",
            "summary": "Supervisor 根据 order-service 分支线索向 inventory-service 发起协同补查（search_knowledge），新增 1 条交叉证据。",
            "evidence_ids": [ev_order_tickets, ev_inv_kb],
            "details": {"from_service": "order-service", "tool": "search_knowledge"},
        },
    ]
    tasks_json = [
        {
            "task_id": "service-1",
            "parent_task_id": "supervisor",
            "agent_id": "investigator-1",
            "service": "order-service",
            "status": "completed",
            "decisions": [],
            "evidence_ids": [ev_order_logs, ev_order_tickets],
            "errors": [],
            "gaps": [],
            "attempts": [],
            "attempts_used": 2,
            "stop_reason": "investigation_complete",
            "summary": "order-service 在等待 inventory-service stock-lock 时发生下游调用超时。",
            "findings": [],
            "model_source": "llm",
        },
        {
            "task_id": "service-2",
            "parent_task_id": "supervisor",
            "agent_id": "investigator-2",
            "service": "inventory-service",
            "status": "completed",
            "decisions": [],
            "evidence_ids": [ev_inv_logs],
            "errors": [],
            "gaps": [],
            "attempts": [],
            "attempts_used": 1,
            "stop_reason": "investigation_complete",
            "summary": "inventory-service 调用 warehouse gateway 超时返回 504。",
            "findings": [],
            "model_source": "llm",
        },
        {
            "task_id": "handoff-2",
            "parent_task_id": "supervisor",
            "agent_id": "investigator-2",
            "service": "inventory-service",
            "status": "completed",
            "decisions": [],
            "evidence_ids": [ev_inv_kb],
            "errors": [],
            "gaps": [],
            "attempts": [],
            "attempts_used": 1,
            "stop_reason": "investigation_complete",
            "summary": "接收 order-service 分支交接线索后补充检索下游延迟定位 Runbook。",
            "findings": [],
            "model_source": "llm",
        },
    ]
    verifier_json = {
        "status": "completed",
        "error": None,
        "claims": [
            {
                "claim_id": "investigator-1:service-1:claim-1",
                "claim_type": "fact",
                "text": "order-service 在 request_id=demo-trace-ord-inv-001 记录调用 inventory-service stock-lock 超时 2200 ms。",
                "evidence_ids": [ev_order_logs],
                "support": "supported",
                "reason": "错误日志 ID 9001 明确记录该请求 ID 与超时信息。",
            },
            {
                "claim_id": "investigator-2:service-2:claim-1",
                "claim_type": "fact",
                "text": "inventory-service 同请求记录 warehouse gateway 返回 504（httpx.ReadTimeout）。",
                "evidence_ids": [ev_inv_logs],
                "support": "supported",
                "reason": "错误日志 ID 9003 存在相同的 request_id=demo-trace-ord-inv-001 与 504 描述。",
            },
            {
                "claim_id": "supervisor:cross-service:claim-1",
                "claim_type": "hypothesis",
                "text": "order-service 超时系下游 inventory-service 触发仓库网关 504 引起的级联超时，而非订单服务自身数据库问题。",
                "evidence_ids": [ev_order_logs, ev_inv_logs, ev_order_tickets],
                "support": "supported",
                "reason": "两条日志共享 request_id 且工单 9002 记录订单服务无数据库错误。",
            },
            {
                "claim_id": "supervisor:cross-service:claim-2",
                "claim_type": "recommendation",
                "text": "优先排查 inventory-service 到 warehouse gateway 的连接池、超时配置及上游网关状态。",
                "evidence_ids": [ev_inv_logs, ev_inv_kb],
                "support": "supported",
                "reason": "Runbook 与下游错误日志均指向排查下游仓库网关瓶颈。",
            },
        ],
    }

    trace_rows = [
        ("intent_router", "node_completed", None, {"intent": "incident_analysis", "routing_source": "rule", "routing_confidence": 0.92}, 12),
        ("planner", "node_completed", None, {
            "planner_source": "rule",
            "services": ["order-service", "inventory-service"],
            "plan": [
                {"tool": "query_error_logs", "inputs": order_log_input},
                {"tool": "search_tickets", "inputs": order_ticket_input},
                {"tool": "query_error_logs", "inputs": inv_log_input},
                {"tool": "search_knowledge", "inputs": inv_kb_input},
            ],
        }, 8),
        ("risk_checker", "node_completed", None, {"risk_level": "LOW", "risk_reasons": ["全部为只读调查工具"]}, 4),
        ("supervisor", "tasks_dispatched", None, {"services": ["order-service", "inventory-service"], "budget": 9, "concurrency": 2}, 5),
        ("service_investigator", "tool_completed", {"agent_id": "investigator-1", "task_id": "service-1", "service": "order-service", "tool": "query_error_logs", "inputs": order_log_input}, {"evidence_id": ev_order_logs, "result_status": "success_with_data", "total": 1}, 42),
        ("service_investigator", "tool_completed", {"agent_id": "investigator-1", "task_id": "service-1", "service": "order-service", "tool": "search_tickets", "inputs": order_ticket_input}, {"evidence_id": ev_order_tickets, "result_status": "success_with_data", "total": 1}, 31),
        ("service_investigator", "tool_completed", {"agent_id": "investigator-2", "task_id": "service-2", "service": "inventory-service", "tool": "query_error_logs", "inputs": inv_log_input}, {"evidence_id": ev_inv_logs, "result_status": "success_with_data", "total": 1}, 38),
        ("supervisor", "cross_service_correlated", None, {"services": ["order-service", "inventory-service"], "links": links_json[:2], "summary": "发现共享 request_id 与显式服务依赖提及。"}, 18),
        ("supervisor", "branch_handoff_dispatched", None, {"from_service": "order-service", "to_service": "inventory-service", "relation_type": "dependency_mention", "recommended_tool": "search_knowledge"}, 9),
        ("service_investigator", "tool_completed", {"agent_id": "investigator-2", "task_id": "handoff-2", "service": "inventory-service", "tool": "search_knowledge", "inputs": inv_kb_input}, {"evidence_id": ev_inv_kb, "result_status": "success_with_data", "total": 1}, 24),
        ("evidence_verifier", "review_completed", None, verifier_json, 480),
        ("supervisor", "results_merged", None, {
            "mode": "multi",
            "tasks": tasks_json,
            "evidence_ids": [ev_order_logs, ev_order_tickets, ev_inv_logs, ev_inv_kb],
            "status": "completed",
            "investigation_status": "completed",
            "tool_budget": {"used": 4, "limit": 9},
            "model_budget": {"used": 5, "limit": 8},
            "verifier": verifier_json,
            "cross_service_links": links_json,
            "cross_service_summary": "order-service -> inventory-service -> warehouse-gateway (504)",
        }, 14),
    ]
    for step, (node, ev_type, inp, out, lat) in enumerate(trace_rows, start=1):
        session.add(AgentTraceEvent(
            agent_run_id=run.id,
            step=step,
            node=node,
            event_type=ev_type,
            intent="incident_analysis",
            tool_name=(inp or {}).get("tool"),
            input_json=inp,
            output_json=out,
            latency_ms=lat,
            status=TraceStatus.SUCCESS,
        ))
