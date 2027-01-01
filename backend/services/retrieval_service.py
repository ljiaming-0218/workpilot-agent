"""Cache BM25 corpora by database content version and return bounded evidence."""

from collections import Counter
from dataclasses import dataclass
from datetime import datetime
import re
from threading import RLock

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.models.knowledge import KnowledgeDoc
from backend.retrieval.retriever import BM25Retriever, RetrievalDocument
from backend.retrieval.tokenizer import tokenize
from backend.schemas.knowledge import KnowledgeSearchHit
from backend.services.knowledge_service import list_knowledge_documents


_SENTENCE_RE = re.compile(r"[^。！？!?；;]+[。！？!?；;]?|.+")


@dataclass(frozen=True, slots=True)
class _KnowledgeVersion:
    count: int
    latest_update: datetime | None
    highest_id: int | None


@dataclass(frozen=True, slots=True)
class _CachedIndex:
    version: _KnowledgeVersion
    retriever: BM25Retriever


_index_lock = RLock()
_index_cache: dict[tuple[int, int | None, str | None], _CachedIndex] = {}


def search_knowledge(
    session: Session,
    query: str,
    *,
    category: str | None = None,
    limit: int = 5,
    team_id: int | None = None,
) -> tuple[list[KnowledgeSearchHit], int]:
    retriever = _get_retriever(session, category, team_id=team_id)
    result = retriever.search(query, limit)
    hits = [
        KnowledgeSearchHit(
            document_id=hit.document.id,
            title=hit.document.title,
            excerpt=_excerpt(hit.document.content, query=query),
            category=hit.document.category,
            source=hit.document.source,
            score=round(hit.score, 6),
        )
        for hit in result.hits
    ]
    return hits, result.total


def _get_retriever(
    session: Session,
    category: str | None,
    *,
    team_id: int | None = None,
) -> BM25Retriever:
    """Reuse an immutable index until the database corpus version changes."""
    version = _knowledge_version(session, category, team_id=team_id)
    cache_key = (id(session.get_bind()), team_id, category)
    with _index_lock:
        cached = _index_cache.get(cache_key)
        if cached is not None and cached.version == version:
            return cached.retriever

        if team_id is None:
            rows = list_knowledge_documents(session, category)
        else:
            statement = select(KnowledgeDoc).where(KnowledgeDoc.team_id == team_id)
            if category is not None:
                statement = statement.where(KnowledgeDoc.category == category)
            rows = list(session.scalars(statement.order_by(KnowledgeDoc.id)))
        documents = [
            RetrievalDocument(
                id=row.id,
                title=row.title,
                content=row.content,
                category=row.category,
                source=row.source,
            )
            for row in rows
        ]
        retriever = BM25Retriever(documents)
        _index_cache[cache_key] = _CachedIndex(version=version, retriever=retriever)
        return retriever


def _knowledge_version(
    session: Session,
    category: str | None,
    *,
    team_id: int | None = None,
) -> _KnowledgeVersion:
    statement = select(
        func.count(KnowledgeDoc.id),
        func.max(KnowledgeDoc.updated_at),
        func.max(KnowledgeDoc.id),
    )
    if team_id is not None:
        statement = statement.where(KnowledgeDoc.team_id == team_id)
    if category is not None:
        statement = statement.where(KnowledgeDoc.category == category)
    count, latest_update, highest_id = session.execute(statement).one()
    return _KnowledgeVersion(
        count=int(count),
        latest_update=latest_update,
        highest_id=highest_id,
    )


def _excerpt(content: str, query: str = "", max_length: int = 500) -> str:
    normalized = " ".join(content.split())
    if len(normalized) <= max_length:
        return normalized

    raw_segments = [seg.strip() for seg in _SENTENCE_RE.findall(normalized) if seg.strip()]
    if not raw_segments:
        return normalized[: max_length - 3].rstrip() + "..."

    counts = Counter(raw_segments)
    unique_segments: list[str] = []
    seen: set[str] = set()
    for seg in raw_segments:
        if seg in seen:
            continue
        seen.add(seg)
        unique_segments.append(seg)

    joined_unique = "".join(unique_segments)
    if len(joined_unique) <= max_length:
        return joined_unique

    query_tokens = set(tokenize(query)) if query else set()
    best_idx = len(unique_segments) - 1
    best_score = -1.0
    for idx, seg in enumerate(unique_segments):
        seg_tokens = set(tokenize(seg))
        overlap = len(seg_tokens & query_tokens) if query_tokens else 0
        uniqueness_bonus = 1.5 if counts[seg] == 1 else 0.0
        score = 3.0 * overlap + uniqueness_bonus
        if score > best_score or (score == best_score and overlap == 0 and idx > best_idx):
            best_score = score
            best_idx = idx

    budget = max(1, max_length - 6)
    selected_start = best_idx
    selected_end = best_idx
    total_len = len(unique_segments[best_idx])

    while True:
        expanded = False
        if selected_end + 1 < len(unique_segments):
            next_len = len(unique_segments[selected_end + 1])
            if total_len + next_len <= budget:
                selected_end += 1
                total_len += next_len
                expanded = True
        if selected_start - 1 >= 0:
            prev_len = len(unique_segments[selected_start - 1])
            if total_len + prev_len <= budget:
                selected_start -= 1
                total_len += prev_len
                expanded = True
        if not expanded:
            break

    snippet = "".join(unique_segments[selected_start : selected_end + 1])
    if len(snippet) > budget:
        snippet = snippet[:budget].rstrip()
    prefix = "..." if selected_start > 0 else ""
    suffix = "..." if selected_end < len(unique_segments) - 1 else ""
    return f"{prefix}{snippet}{suffix}"[:max_length]
