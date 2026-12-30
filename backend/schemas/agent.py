"""HTTP contracts for one synchronous basic Agent run."""

from typing import Any, Literal, TypeAlias

from pydantic import BaseModel, ConfigDict, Field

from backend.models.enums import AgentRunStatus, RiskLevel


AgentIntent: TypeAlias = Literal[
    "operation",
    "ticket_search",
    "log_analysis",
    "knowledge_search",
    "data_query",
    "incident_analysis",
    "general",
]
AgentToolName: TypeAlias = Literal[
    "simulate_high_risk_operation",
    "search_tickets",
    "get_ticket_detail",
    "query_error_logs",
    "query_database",
    "search_knowledge",
]


class LLMRoutingDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    intent: AgentIntent
    confidence: float = Field(ge=0, le=1)


class RoutingDecision(LLMRoutingDecision):
    source: Literal["rule", "llm", "fallback"]


class PlanStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool: AgentToolName
    inputs: dict[str, Any]


class ServiceInvestigation(BaseModel):
    """Serializable progress and evidence for one service subtask."""

    model_config = ConfigDict(extra="forbid")

    service: str = Field(min_length=1, max_length=128)
    status: Literal["pending", "running", "completed", "partial", "failed"] = "pending"
    evidence: list[dict[str, Any]] = Field(default_factory=list)
    error: str | None = None
    citations: list[int] = Field(default_factory=list)


class GeneratedPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    steps: list[PlanStep] = Field(min_length=1, max_length=5)


class PlannerDecision(BaseModel):
    steps: list[PlanStep] = Field(max_length=5)
    source: Literal["rule", "llm", "fallback"]
    investigations: list[ServiceInvestigation] = Field(default_factory=list, max_length=3)


class IncidentAnalysis(BaseModel):
    model_config = ConfigDict(extra="forbid")

    summary: str = Field(min_length=1, max_length=2_000)
    confirmed_facts: list[str] = Field(min_length=1, max_length=10)
    hypotheses: list[str] = Field(max_length=5)
    recommended_actions: list[str] = Field(min_length=1, max_length=8)
    evidence_steps: list[int] = Field(max_length=5)


class IncidentAnalysisDecision(BaseModel):
    analysis: IncidentAnalysis
    source: Literal["llm", "fallback"]
    evidence_links: list[str] = Field(default_factory=list, max_length=3)


class AgentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    query: str = Field(min_length=1, max_length=2_000)


class DiagnosticClaim(BaseModel):
    claim_id: str = ""
    claim_type: Literal["fact", "hypothesis", "recommendation"]
    text: str = Field(min_length=1, max_length=700)
    evidence_ids: list[str] = Field(min_length=1, max_length=6)


class InvestigatorDecision(BaseModel):
    summary: str = Field(max_length=700)
    claims: list[DiagnosticClaim] = Field(default_factory=list, max_length=4)
    gaps: list[str] = Field(default_factory=list, max_length=4)
    next_tool: Literal["search_tickets", "search_knowledge", "stop"]
    reason: str = Field(min_length=1, max_length=400)


class ClaimReview(BaseModel):
    claim_id: str
    support: Literal["supported", "unsupported", "unverified"]
    reason: str = Field(min_length=1, max_length=700)


class SemanticReview(BaseModel):
    claims: list[ClaimReview] = Field(max_length=15)


class AgentTaskResult(BaseModel):
    task_id: str
    parent_task_id: str
    agent_id: str
    service: str
    status: Literal["completed", "partial", "failed"]
    decisions: list[dict[str, Any]] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)
    gaps: list[str] = Field(default_factory=list)
    attempts: list[dict[str, Any]] = Field(default_factory=list)
    attempts_used: int = 0
    stop_reason: str
    summary: str | None = None
    findings: list[DiagnosticClaim] = Field(default_factory=list)
    model_source: Literal["llm", "rule", "failed"] = "rule"


class VerifiedClaim(BaseModel):
    claim_id: str
    claim_type: Literal["fact", "hypothesis", "recommendation"]
    text: str
    evidence_ids: list[str] = Field(default_factory=list)
    support: Literal["supported", "unsupported", "unverified"]
    reason: str


class VerifierReport(BaseModel):
    status: Literal["completed", "failed", "timeout", "skipped"]
    claims: list[VerifiedClaim] = Field(default_factory=list)
    error: str | None = None


class CrossServiceLink(BaseModel):
    link_id: str
    source_service: str
    target_service: str
    relation_type: Literal[
        "shared_request_id",
        "dependency_mention",
        "temporal_overlap",
        "handoff_followup",
    ]
    confidence: Literal["confirmed_link", "suspected_link", "temporal_coincidence"]
    summary: str
    evidence_ids: list[str] = Field(default_factory=list)
    details: dict[str, Any] = Field(default_factory=dict)


class CrossServiceClaim(BaseModel):
    claim_type: Literal["fact", "hypothesis", "recommendation"]
    text: str = Field(min_length=1, max_length=700)
    evidence_ids: list[str] = Field(min_length=2, max_length=8)


class CrossServiceSynthesis(BaseModel):
    summary: str = Field(min_length=1, max_length=800)
    causal_chain: str | None = Field(default=None, max_length=500)
    claims: list[CrossServiceClaim] = Field(default_factory=list, max_length=4)


class AgentRunAccepted(BaseModel):
    run_id: int = Field(ge=1)
    request_id: str
    status: Literal["running"] = "running"
    queue_status: str | None = None
    events_url: str


ApprovalAction: TypeAlias = Literal["approve", "reject", "cancel"]
ApprovalStatus: TypeAlias = Literal["pending", "approved", "rejected", "cancelled"]


class AgentApprovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: ApprovalAction


class AgentResult(BaseModel):
    run_id: int
    request_id: str
    intent: AgentIntent
    routing_source: Literal["rule", "llm", "fallback"]
    routing_confidence: float
    plan: list[PlanStep]
    planner_source: Literal["rule", "llm", "fallback"]
    steps_executed: int
    selected_tool: str | None
    final_answer: str
    tool_results: list[dict[str, Any]]
    evidence: list[dict[str, Any]]
    service_investigations: list[ServiceInvestigation] = Field(default_factory=list)
    analysis: IncidentAnalysis | None
    analysis_source: Literal["llm", "fallback"] | None
    risk_level: RiskLevel
    requires_approval: bool
    risk_reasons: list[str]
    status: AgentRunStatus
    approval_status: ApprovalStatus | None
    error: str | None
    mode: Literal["single", "multi"] = "single"
    agent_tasks: list[AgentTaskResult] = Field(default_factory=list)
    investigation_status: Literal["completed", "partial", "failed"] | None = None
    tool_budget: dict[str, int] | None = None
    verifier: VerifierReport | None = None
    model_budget: dict[str, int] | None = None
    cross_service_links: list[CrossServiceLink] = Field(default_factory=list)
    cross_service_summary: str | None = None
