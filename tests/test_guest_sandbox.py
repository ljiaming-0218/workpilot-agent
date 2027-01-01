"""End-to-end checks for guest sandbox, self-registration, account upgrade, and quota."""

from types import SimpleNamespace

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.dialects.mysql import LONGTEXT
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

from backend.config import Settings
from backend.database import Base
import backend.main as app_main
from backend.models.knowledge import KnowledgeDoc
from backend.routers import auth_router


@compiles(LONGTEXT, "sqlite")
def sqlite_longtext(element, compiler, **kwargs):
    return "TEXT"


class DummyMCPClient:
    def __init__(self, *args, **kwargs):
        pass

    def connect(self):
        pass

    def list_tools(self):
        return ["query_error_logs", "search_tickets", "search_knowledge"]

    def call_tool(self, name, arguments):
        return {"items": [], "total": 0}

    def close(self):
        pass


@pytest.fixture
def sandbox_client(tmp_path, monkeypatch):
    engine = create_engine(
        "sqlite:///" + str(tmp_path / "sandbox.db"),
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        session.add(KnowledgeDoc(
            team_id=None,
            title="[DEMO] 订单链路延迟定位",
            content="按 Trace 区分 order-service 和 inventory-service 耗时。",
            category="runbook",
            source="seed://workpilot/order-inventory-latency",
        ))
        session.commit()

    monkeypatch.setattr(app_main, "build_engine", lambda _settings: engine)
    monkeypatch.setattr(app_main, "WorkPilotMCPClient", DummyMCPClient)
    auth_router._rate_buckets.clear()

    settings = Settings(
        _env_file=None,
        mysql_user="test",
        mysql_password="unused",
        allow_guest_demo=True,
        allow_self_register=True,
        guest_run_limit=2,
        auth_rate_limit_per_minute=50,
    )
    with TestClient(app_main.create_app(settings, reconcile_approvals=False)) as client:
        yield client
    engine.dispose()


def test_auth_options_guest_sandbox_isolation_and_upgrade(sandbox_client):
    opts = sandbox_client.get("/auth/options")
    assert opts.status_code == 200
    assert opts.json()["data"]["allow_guest_demo"] is True
    assert opts.json()["data"]["guest_run_limit"] == 2

    # Visitor 1 enters via one-click guest sandbox.
    guest1 = sandbox_client.post("/auth/guest")
    assert guest1.status_code == 200, guest1.text
    profile1 = guest1.json()["data"]
    assert profile1["is_guest"] is True
    assert profile1["run_quota_limit"] == 2
    assert profile1["run_quota_used"] == 0
    team1 = profile1["teams"][0]["id"]
    headers1 = {"X-WorkPilot-Team-Id": str(team1)}

    # Showcase cross-service run & cloned knowledge are immediately visible.
    runs1 = sandbox_client.get("/agent/runs?page=1&page_size=8", headers=headers1)
    assert runs1.status_code == 200
    assert runs1.json()["data"]["total"] == 1
    showcase_id = runs1.json()["data"]["items"][0]["id"]

    detail1 = sandbox_client.get(f"/agent/runs/{showcase_id}", headers=headers1)
    assert detail1.status_code == 200
    detail_data = detail1.json()["data"]
    assert len(detail_data["cross_service_links"]) == 3
    assert detail_data["cross_service_summary"]

    kb1 = sandbox_client.get("/knowledge?page=1&page_size=10", headers=headers1)
    assert kb1.status_code == 200
    assert kb1.json()["data"]["total"] == 1

    # Guest can run live queries up to guest_run_limit (2); showcase does not count toward limit.
    for idx in range(2):
        res = sandbox_client.post(
            "/agent/runs",
            headers=headers1,
            json={"query": f"分析 order-service 超时 #{idx}"},
        )
        assert res.status_code == 200, res.text

    blocked = sandbox_client.post(
        "/agent/runs",
        headers=headers1,
        json={"query": "分析 order-service 超时 #3"},
    )
    assert blocked.status_code == 429

    # Upgrading guest account preserves runs and lifts guest quota.
    bad_upgrade = sandbox_client.post(
        "/auth/upgrade",
        json={"username": "guest-spoof", "password": "secret123"},
    )
    assert bad_upgrade.status_code == 422

    upgraded = sandbox_client.post(
        "/auth/upgrade",
        json={"username": "alice_dev", "password": "secret123"},
    )
    assert upgraded.status_code == 200, upgraded.text
    up_data = upgraded.json()["data"]
    assert up_data["is_guest"] is False
    assert up_data["username"] == "alice_dev"

    after_upgrade = sandbox_client.post(
        "/agent/runs",
        headers=headers1,
        json={"query": "分析 order-service 超时 #after-upgrade"},
    )
    assert after_upgrade.status_code == 200

    # A second visitor registers and gets a completely isolated team.
    sandbox_client.post("/auth/logout")
    reg = sandbox_client.post(
        "/auth/register",
        json={"username": "bob_sre", "password": "password123"},
    )
    assert reg.status_code == 201, reg.text
    team2 = reg.json()["data"]["teams"][0]["id"]
    assert team2 != team1
    assert sandbox_client.get(f"/agent/runs/{showcase_id}", headers={"X-WorkPilot-Team-Id": str(team2)}).status_code == 404

    dup = sandbox_client.post(
        "/auth/register",
        json={"username": "bob_sre", "password": "password123"},
    )
    assert dup.status_code == 409


def test_console_assets_and_dom_selectors_match(sandbox_client):
    import pathlib
    import re

    resp = sandbox_client.get("/console/")
    assert resp.status_code == 200
    assert resp.headers.get("cache-control") == "no-cache"
    assert "styles.css?v=" in resp.text and "app.js?v=" in resp.text
    assert "一键以访客沙箱进入" in resp.text

    css_resp = sandbox_client.get("/console/styles.css")
    assert css_resp.status_code == 200
    assert css_resp.headers.get("cache-control") == "no-cache"

    js_resp = sandbox_client.get("/console/app.js")
    assert js_resp.status_code == 200
    assert js_resp.headers.get("cache-control") == "no-cache"

    html = pathlib.Path("frontend/index.html").read_text(encoding="utf-8")
    js = pathlib.Path("frontend/app.js").read_text(encoding="utf-8")
    html_ids = set(re.findall(r'id="([^"]+)"', html))
    queried_ids = set(re.findall(r'querySelector\("#([^"]+)"\)', js))
    assert not (queried_ids - html_ids)

