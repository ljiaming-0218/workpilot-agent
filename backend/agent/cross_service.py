"""Deterministic cross-service correlation and branch-handoff selection."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
import re
from typing import Any

from backend.schemas.agent import AgentTaskResult, CrossServiceLink


TEMPORAL_WINDOW_SECONDS = 900
DEPENDENCY_HINT_RE = re.compile(
    r"(?:等待|依赖|调用|请求|超时|downstream|upstream|calling|waiting\s+on|timeout\s+from)",
    re.I,
)


def _parse_timestamp(raw: Any) -> datetime | None:
    if isinstance(raw, datetime):
        return raw if raw.tzinfo else raw.replace(tzinfo=timezone.utc)
    if not isinstance(raw, str) or not raw.strip():
        return None
    text = raw.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _format_delta(seconds: float) -> str:
    abs_s = abs(seconds)
    if abs_s < 1:
        return f"{round(abs_s * 1000)} ms"
    if abs_s < 60:
        return f"{abs_s:.1f} 秒"
    return f"{abs_s / 60:.1f} 分钟"


def correlate_services(
    services: list[str],
    evidence: list[dict[str, Any]],
) -> list[CrossServiceLink]:
    """Extract deterministic cross-service links from merged tool observations."""
    unique_services = list(dict.fromkeys(services))
    if len(unique_services) < 2 or not evidence:
        return []

    links: list[CrossServiceLink] = []
    seen_keys: set[tuple[str, str, str, str]] = set()

    # 1. Shared request_id across distinct services in error logs.
    by_request_id: dict[str, list[dict[str, Any]]] = defaultdict(list)
    service_logs: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for obs in evidence:
        service = obs.get("service")
        tool = obs.get("tool")
        ev_id = obs.get("evidence_id")
        items = (obs.get("output") or {}).get("items") or []
        if not service or not ev_id or not isinstance(items, list):
            continue
        if tool == "query_error_logs":
            for item in items:
                if not isinstance(item, dict):
                    continue
                ts = _parse_timestamp(item.get("created_at"))
                entry = {
                    "service": service,
                    "evidence_id": ev_id,
                    "record_id": item.get("id"),
                    "request_id": (item.get("request_id") or "").strip(),
                    "error_type": item.get("error_type"),
                    "message": str(item.get("message") or ""),
                    "timestamp": ts,
                    "raw_ts": item.get("created_at"),
                }
                service_logs[service].append(entry)
                if entry["request_id"]:
                    by_request_id[entry["request_id"]].append(entry)

    for request_id, entries in sorted(by_request_id.items()):
        involved_services = list(dict.fromkeys(e["service"] for e in entries))
        if len(involved_services) < 2:
            continue
        ordered = sorted(
            entries,
            key=lambda e: (e["timestamp"] is None, e["timestamp"] or datetime.max.replace(tzinfo=timezone.utc)),
        )
        earliest_by_service: dict[str, dict[str, Any]] = {}
        for entry in ordered:
            earliest_by_service.setdefault(entry["service"], entry)
        service_order = {name: idx for idx, name in enumerate(unique_services)}
        ordered_services = sorted(
            earliest_by_service.values(),
            key=lambda e: (
                e["timestamp"] is None,
                e["timestamp"] or datetime.max.replace(tzinfo=timezone.utc),
                service_order.get(e["service"], len(service_order)),
            ),
        )
        involved_services = [e["service"] for e in ordered_services]
        for i in range(len(ordered_services)):
            ea = ordered_services[i]
            for j in range(i + 1, len(ordered_services)):
                eb = ordered_services[j]
                pair_entries = [e for e in ordered if e["service"] in {ea["service"], eb["service"]}]
                ev_ids = list(dict.fromkeys(e["evidence_id"] for e in pair_entries))
                delta_text = ""
                delta_seconds = None
                if ea["timestamp"] and eb["timestamp"]:
                    delta_seconds = (eb["timestamp"] - ea["timestamp"]).total_seconds()
                    delta_text = f"，日志时间差 {_format_delta(delta_seconds)}"
                key = ("shared_request_id", ea["service"], eb["service"], request_id)
                if key in seen_keys:
                    continue
                seen_keys.add(key)
                links.append(CrossServiceLink(
                    link_id=f"link-{len(links) + 1}",
                    source_service=ea["service"],
                    target_service=eb["service"],
                    relation_type="shared_request_id",
                    confidence="confirmed_link",
                    summary=(
                        f"共享请求链路 request_id={request_id}：{ea['service']} "
                        f"与 {target_service_label(eb)} 均出现关联错误{delta_text}"
                        "（日志先后不直接等同调用方向）。"
                    ),
                    evidence_ids=ev_ids,
                    details={
                        "request_id": request_id,
                        "delta_seconds": delta_seconds,
                        "directed": False,
                        "involved_services": involved_services,
                        "records": [
                            {
                                "service": e["service"],
                                "record_id": e["record_id"],
                                "error_type": e["error_type"],
                                "created_at": e["raw_ts"],
                            }
                            for e in pair_entries[:6]
                        ],
                    },
                ))

    # 2. Explicit service dependency mentions in logs, tickets, or knowledge docs.
    service_evidence_map: dict[str, list[str]] = defaultdict(list)
    for obs in evidence:
        svc = obs.get("service")
        ev_id = obs.get("evidence_id")
        if svc and ev_id and ((obs.get("output") or {}).get("items") or []):
            service_evidence_map[svc].append(ev_id)

    for obs in evidence:
        source = obs.get("service")
        ev_id = obs.get("evidence_id")
        tool = obs.get("tool")
        items = (obs.get("output") or {}).get("items") or []
        if not source or not ev_id or not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            text_parts = [
                str(item.get(field) or "")
                for field in ("title", "content", "resolution", "message", "stack_trace")
            ]
            combined = " ".join(part for part in text_parts if part).strip()
            if not combined:
                continue
            combined_lower = combined.lower()
            for target in unique_services:
                if target == source:
                    continue
                if target.lower() not in combined_lower:
                    continue
                pair_key = ("dependency_mention", source, target, tool or "")
                if pair_key in seen_keys:
                    continue
                seen_keys.add(pair_key)
                has_hint = bool(DEPENDENCY_HINT_RE.search(combined))
                ev_ids = list(dict.fromkeys([ev_id, *service_evidence_map.get(target, [])[:1]]))
                snippet = combined[:140] + ("..." if len(combined) > 140 else "")
                links.append(CrossServiceLink(
                    link_id=f"link-{len(links) + 1}",
                    source_service=source,
                    target_service=target,
                    relation_type="dependency_mention",
                    confidence="suspected_link" if has_hint or tool in {"query_error_logs", "search_tickets"} else "temporal_coincidence",
                    summary=(
                        f"{source} 的{tool_label(tool)}显式提及 {target}（“{snippet}”）"
                        + ("，存在上下游调用/等待线索。" if has_hint else "。")
                    ),
                    evidence_ids=ev_ids,
                    details={"tool": tool, "record_id": item.get("id", item.get("document_id")), "directed": True},
                ))

    # 3. Temporal overlap across error logs when not already linked by shared_request_id.
    linked_pairs = {
        frozenset((link.source_service, link.target_service))
        for link in links
        if link.relation_type == "shared_request_id"
    }
    for i, svc_a in enumerate(unique_services):
        logs_a = [e for e in service_logs.get(svc_a, []) if e["timestamp"] is not None]
        if not logs_a:
            continue
        for svc_b in unique_services[i + 1 :]:
            if frozenset((svc_a, svc_b)) in linked_pairs:
                continue
            logs_b = [e for e in service_logs.get(svc_b, []) if e["timestamp"] is not None]
            if not logs_b:
                continue
            best_pair: tuple[float, dict[str, Any], dict[str, Any]] | None = None
            for ea in logs_a:
                for eb in logs_b:
                    delta = abs((ea["timestamp"] - eb["timestamp"]).total_seconds())
                    if delta <= TEMPORAL_WINDOW_SECONDS and (best_pair is None or delta < best_pair[0]):
                        best_pair = (delta, ea, eb)
            if best_pair is not None:
                delta, ea, eb = best_pair
                ev_ids = list(dict.fromkeys([ea["evidence_id"], eb["evidence_id"]]))
                earlier, later = (ea, eb) if ea["timestamp"] <= eb["timestamp"] else (eb, ea)
                links.append(CrossServiceLink(
                    link_id=f"link-{len(links) + 1}",
                    source_service=earlier["service"],
                    target_service=later["service"],
                    relation_type="temporal_overlap",
                    confidence="temporal_coincidence",
                    summary=(
                        f"{earlier['service']} 与 {later['service']} 在 {_format_delta(delta)} 内先后出现错误日志"
                        "（时间窗口重合，仍需结合 request_id 或调用链核实因果）。"
                    ),
                    evidence_ids=ev_ids,
                    details={"min_delta_seconds": round(delta, 3), "directed": False},
                ))

    return links


def target_service_label(entry: dict[str, Any]) -> str:
    err = entry.get("error_type")
    return f"{entry['service']}({err})" if err else entry["service"]


def tool_label(tool: str | None) -> str:
    return {
        "query_error_logs": "错误日志",
        "search_tickets": "历史工单",
        "search_knowledge": "知识文档",
    }.get(tool or "", "记录")


def summarize_cross_service_links(services: list[str], links: list[CrossServiceLink]) -> str | None:
    if len(dict.fromkeys(services)) < 2:
        return None
    if not links:
        return "多服务分支未发现共享 request_id、显式互相提及或 15 分钟内日志时间重合；各服务可能存在独立故障或缺少跨服务追踪字段。"
    confirmed = [link for link in links if link.confidence == "confirmed_link"]
    suspected = [link for link in links if link.confidence == "suspected_link"]
    if confirmed:
        return f"已发现 {len(confirmed)} 条跨服务共享请求链路关联、{len(suspected)} 条上下游依赖提及，共 {len(links)} 条跨服务线索。"
    if suspected:
        return f"未发现相同 request_id，但识别到 {len(suspected)} 条显式跨服务依赖提及（共 {len(links)} 条关联线索），建议结合调用链核验。"
    return f"识别到 {len(links)} 条时间窗重合线索，尚无共享 request_id 或显式调用指向，不可直接等同于共同根因。"


def select_cross_service_handoff(
    services: list[str],
    tasks: list[AgentTaskResult],
    evidence: list[dict[str, Any]],
    links: list[CrossServiceLink],
    budget_used: int,
    budget_limit: int,
    max_agent_attempts: int,
) -> dict[str, Any] | None:
    """Pick one target service for a Round-2 peer handoff when cross-service clues leave an unqueried gap."""
    if len(dict.fromkeys(services)) < 2 or budget_used >= budget_limit or not links:
        return None

    prioritized = sorted(
        links,
        key=lambda item: (
            0 if item.relation_type == "shared_request_id" else
            1 if item.relation_type == "dependency_mention" else 2
        ),
    )
    for link in prioritized:
        if link.relation_type == "temporal_overlap":
            continue
        for candidate_service, peer_service in (
            (link.target_service, link.source_service),
            (link.source_service, link.target_service),
        ):
            matching = [
                (idx, task)
                for idx, task in enumerate(tasks, start=1)
                if task.service == candidate_service
            ]
            if not matching:
                continue
            branch_index, task = matching[-1]
            if task.attempts_used >= max_agent_attempts:
                continue
            used_tools = {
                item.get("tool")
                for item in evidence
                if item.get("service") == candidate_service
            }
            missing_tools = [
                tool for tool in ("search_tickets", "search_knowledge")
                if tool not in used_tools
            ]
            wider_logs_needed = (
                "logs_empty_in_initial_window" in task.gaps
                and not any(
                    item.get("service") == candidate_service
                    and item.get("tool") == "query_error_logs"
                    and (item.get("inputs") or {}).get("minutes") == 1_440
                    for item in evidence
                )
            )
            if not wider_logs_needed and not missing_tools:
                continue
            next_tool = "query_error_logs" if wider_logs_needed else missing_tools[0]
            return {
                "branch_index": branch_index,
                "from_service": peer_service,
                "to_service": candidate_service,
                "relation_type": link.relation_type,
                "link_id": link.link_id,
                "summary": link.summary,
                "shared_request_ids": [
                    link.details["request_id"]
                    for _ in [0]
                    if isinstance(link.details.get("request_id"), str)
                ],
                "peer_evidence_ids": list(link.evidence_ids),
                "recommended_tool": next_tool,
                "wider_logs": wider_logs_needed,
                "recommended_focus": (
                    f"来自 {peer_service} 分支的跨服务线索：{link.summary}"
                    f" 请补充核查 {candidate_service} 的 {tool_label(next_tool)}。"
                ),
            }
    return None
