"""Regression coverage for query-window excerpts, archive demotion, and team index caching."""

from sqlalchemy import create_engine
from sqlalchemy.dialects.mysql import LONGTEXT
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

from backend.models.knowledge import KnowledgeDoc
from backend.models.team import Team
from backend.retrieval.retriever import BM25Retriever, RetrievalDocument
from backend.services import retrieval_service
from backend.services.retrieval_service import _excerpt, search_knowledge


@compiles(LONGTEXT, "sqlite")
def _sqlite_longtext(_type, _compiler, **_kw):
    return "TEXT"


def test_excerpt_deduplicates_boilerplate_and_keeps_tail_key_text():
    boilerplate = "本节说明操作背景和记录规范，需要保留现场信息。"
    key_text = "核对 Redis URL scheme 与服务器 TLS 监听端口。"
    content = boilerplate * 35 + key_text
    excerpt = _excerpt(content, query="Redis TLS handshake rediss")
    assert len(excerpt) <= 500
    assert key_text in excerpt


def test_excerpt_centers_around_query_hit_when_unique_text_is_long():
    prefix = " ".join(f"通用背景条目{i}用于记录巡检上下文。" for i in range(40))
    target = "关键定位步骤：必须核对证书有效期和受信任根证书链。"
    suffix = " ".join(f"附录说明条目{i}记录归档流程细节。" for i in range(40))
    excerpt = _excerpt(prefix + target + suffix, query="证书有效期 受信任根证书链", max_length=240)
    assert len(excerpt) <= 240
    assert target in excerpt


def test_active_runbook_outranks_archive_stub_unless_archive_requested():
    docs = [
        RetrievalDocument(
            id=201,
            title="旧版 Redis TLS handshake 明文端口协议",
            content="旧文档，当前环境适用性未验证。",
            category="archive",
            source="old/redis_tls",
        ),
        RetrievalDocument(
            id=1,
            title="Redis TLS handshake 明文端口协议",
            content="本节说明操作背景和记录规范。" * 40 + "核对 Redis URL scheme 与服务器 TLS 监听端口。",
            category="runbook",
            source="active/redis_tls",
        ),
    ]
    retriever = BM25Retriever(docs)
    normal = retriever.search("Redis TLS handshake 明文端口协议", limit=2)
    assert [hit.document.id for hit in normal.hits] == [1, 201]

    archive_query = retriever.search("旧版 Redis TLS handshake", limit=2)
    assert archive_query.hits[0].document.id == 201


def test_team_scoped_cache_isolates_teams_and_invalidates_on_insert():
    retrieval_service._index_cache.clear()
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Team.__table__.create(engine)
    KnowledgeDoc.__table__.create(engine)
    try:
        with Session(engine) as session:
            session.add_all([Team(id=1, name="team-a"), Team(id=2, name="team-b")])
            session.add_all([
                KnowledgeDoc(
                    id=1,
                    team_id=1,
                    title="Redis 连接池超时",
                    content="team 1 runbook",
                    category="runbook",
                    source="t1/redis",
                ),
                KnowledgeDoc(
                    id=2,
                    team_id=2,
                    title="Redis 连接池超时",
                    content="team 2 private runbook",
                    category="runbook",
                    source="t2/redis",
                ),
            ])
            session.commit()

            hits_1, _ = search_knowledge(session, "Redis 连接池超时", team_id=1)
            hits_2, _ = search_knowledge(session, "Redis 连接池超时", team_id=2)
            assert [h.document_id for h in hits_1] == [1]
            assert [h.document_id for h in hits_2] == [2]

            retriever_before = retrieval_service._get_retriever(session, None, team_id=1)
            retriever_cached = retrieval_service._get_retriever(session, None, team_id=1)
            assert retriever_cached is retriever_before

            session.add(KnowledgeDoc(
                id=3,
                team_id=1,
                title="Redis 哨兵切换排查",
                content="检查 sentinel failover 记录",
                category="runbook",
                source="t1/sentinel",
            ))
            session.commit()

            hits_after, _ = search_knowledge(session, "sentinel failover", team_id=1)
            assert [h.document_id for h in hits_after] == [3]
            retriever_after = retrieval_service._get_retriever(session, None, team_id=1)
            assert retriever_after is not retriever_before

            hits_2_after, _ = search_knowledge(session, "sentinel failover", team_id=2)
            assert hits_2_after == []
    finally:
        retrieval_service._index_cache.clear()
        engine.dispose()
