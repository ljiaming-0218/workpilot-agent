"""Document-level BM25 retrieval independent of database and API models."""

from dataclasses import dataclass
from typing import Callable

from backend.retrieval.bm25 import BM25Index
from backend.retrieval.tokenizer import tokenize


_ARCHIVE_CATEGORIES = frozenset({"archive", "archived", "deprecated", "legacy", "obsolete"})
_ARCHIVE_SOURCE_PREFIXES = ("old/", "archive/", "archived/", "deprecated/", "legacy/")
_ARCHIVE_TITLE_PREFIXES = ("旧版", "已废弃", "过期", "归档", "[deprecated]", "deprecated:")
_ARCHIVE_QUERY_HINTS = ("旧版", "历史版本", "已废弃", "归档", "archive", "deprecated", "legacy")


def _is_archived_document(document: "RetrievalDocument") -> bool:
    category = (document.category or "").strip().casefold()
    source = (document.source or "").strip().casefold()
    title = document.title.strip().casefold()
    return (
        category in _ARCHIVE_CATEGORIES
        or source.startswith(_ARCHIVE_SOURCE_PREFIXES)
        or title.startswith(_ARCHIVE_TITLE_PREFIXES)
    )


def _query_requests_archive(query: str) -> bool:
    normalized = query.casefold()
    return any(hint in normalized for hint in _ARCHIVE_QUERY_HINTS)


@dataclass(frozen=True, slots=True)
class RetrievalDocument:
    id: int
    title: str
    content: str
    category: str | None = None
    source: str | None = None

    @property
    def searchable_text(self) -> str:
        return "\n".join(
            value for value in (self.title, self.category, self.content) if value
        )


@dataclass(frozen=True, slots=True)
class RetrievalHit:
    document: RetrievalDocument
    score: float


@dataclass(frozen=True, slots=True)
class RetrievalResult:
    hits: tuple[RetrievalHit, ...]
    total: int


class BM25Retriever:
    """Tokenize a document collection once, then expose deterministic search."""

    def __init__(
        self,
        documents: list[RetrievalDocument],
        *,
        tokenizer: Callable[[str], list[str]] = tokenize,
        k1: float = 1.5,
        b: float = 0.75,
    ) -> None:
        self._documents = documents
        self._tokenizer = tokenizer
        self._index = BM25Index(
            [tokenizer(document.searchable_text) for document in documents],
            k1=k1,
            b=b,
        )
        self._title_index = BM25Index(
            [tokenizer(document.title) for document in documents],
            k1=k1,
            b=b,
        )

    def search(self, query: str, limit: int = 5) -> RetrievalResult:
        if limit < 1:
            raise ValueError("limit must be positive.")
        query_tokens = self._tokenizer(query)
        full_scores = self._index.scores(query_tokens)
        title_scores = self._title_index.scores(query_tokens)
        wants_archive = _query_requests_archive(query)
        scored: list[tuple[float, int]] = []
        for index, full_score in enumerate(full_scores):
            if full_score <= 0:
                continue
            score = full_score + 0.6 * title_scores[index]
            if _is_archived_document(self._documents[index]) and not wants_archive:
                score *= 0.35
            scored.append((score, index))
        scored.sort(key=lambda item: (-item[0], item[1]))
        return RetrievalResult(
            hits=tuple(
                RetrievalHit(
                    document=self._documents[index],
                    score=score,
                )
                for score, index in scored[:limit]
            ),
            total=len(scored),
        )
