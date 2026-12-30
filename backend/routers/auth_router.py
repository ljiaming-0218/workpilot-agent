"""Login, self-registration, guest sandbox onboarding, and session APIs."""

from collections import defaultdict, deque
from datetime import timedelta
import re
import secrets
from threading import Lock
from time import monotonic
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from backend.dependencies import get_db
from backend.models.auth_session import AuthSession
from backend.models.common import utc_now
from backend.models.team import Team, TeamMember
from backend.models.user import User
from backend.services.auth_service import (
    COOKIE_NAME,
    get_current_user,
    hash_password,
    token_digest,
    verify_password,
)
from backend.services.sandbox_service import (
    GUEST_PREFIX,
    count_guest_runs_used,
    is_guest_username,
    provision_sandbox,
    upgrade_guest_account,
)


router = APIRouter(prefix="/auth", tags=["auth"])
Db = Annotated[Session, Depends(get_db)]
CurrentUser = Annotated[User, Depends(get_current_user)]

USERNAME_PATTERN = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{2,31}$")
_rate_lock = Lock()
_rate_buckets: dict[str, deque[float]] = defaultdict(deque)


class LoginInput(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=1024)


class RegisterInput(BaseModel):
    username: str = Field(min_length=3, max_length=32)
    password: str = Field(min_length=6, max_length=128)

    @field_validator("username")
    @classmethod
    def validate_username(cls, value: str) -> str:
        cleaned = value.strip()
        if not USERNAME_PATTERN.match(cleaned):
            raise ValueError("用户名需为 3–32 位字母、数字、下划线或短横线，且以字母或数字开头")
        if cleaned.lower().startswith(GUEST_PREFIX):
            raise ValueError("用户名不能以 guest- 开头")
        return cleaned


def _client_key(request: Request) -> str:
    forwarded = request.headers.get("X-Forwarded-For", "").split(",")[0].strip()
    if forwarded:
        return forwarded
    return request.client.host if request.client else "local"


def _enforce_auth_rate_limit(request: Request) -> None:
    settings = getattr(request.app.state, "settings", None)
    limit = getattr(settings, "auth_rate_limit_per_minute", 20)
    now = monotonic()
    key = _client_key(request)
    with _rate_lock:
        bucket = _rate_buckets[key]
        while bucket and now - bucket[0] > 60:
            bucket.popleft()
        if len(bucket) >= limit:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="请求过于频繁，请一分钟后再试",
            )
        bucket.append(now)


def _issue_session_cookie(db: Session, user: User, request: Request, response: Response) -> None:
    token = secrets.token_urlsafe(32)
    db.add(
        AuthSession(
            user_id=user.id,
            token_hash=token_digest(token),
            expires_at=utc_now() + timedelta(hours=12),
        )
    )
    db.commit()
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=12 * 3600,
        httponly=True,
        samesite="strict",
        secure=request.url.scheme == "https",
        path="/",
    )


def _profile(db: Session, user: User, request: Request | None = None) -> dict:
    memberships = db.execute(
        select(Team, TeamMember)
        .join(TeamMember, Team.id == TeamMember.team_id)
        .where(TeamMember.user_id == user.id)
        .order_by(Team.id)
    ).all()
    settings = getattr(request.app.state, "settings", None) if request else None
    guest = is_guest_username(user.username)
    quota_limit = getattr(settings, "guest_run_limit", 10) if guest else None
    quota_used = count_guest_runs_used(db, user.id) if guest else None
    return {
        "id": user.id,
        "username": user.username,
        "role": user.role.value,
        "is_guest": guest,
        "run_quota_limit": quota_limit,
        "run_quota_used": quota_used,
        "teams": [
            {
                "id": team.id,
                "name": team.name,
                "role": member.role.value if hasattr(member.role, "value") else member.role,
            }
            for team, member in memberships
        ],
    }


@router.get("/options")
def auth_options(request: Request):
    settings = getattr(request.app.state, "settings", None)
    llm_configured = bool(
        settings is not None and settings.llm_api_key is not None and settings.llm_model is not None
    )
    return {
        "success": True,
        "data": {
            "allow_guest_demo": bool(getattr(settings, "allow_guest_demo", True)),
            "allow_self_register": bool(getattr(settings, "allow_self_register", True)),
            "guest_run_limit": int(getattr(settings, "guest_run_limit", 10)),
            "llm_configured": llm_configured,
        },
        "error": None,
    }


@router.post("/login")
def login(payload: LoginInput, request: Request, response: Response, db: Db):
    user = db.scalar(select(User).where(User.username == payload.username))
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="用户名或密码错误")
    _issue_session_cookie(db, user, request, response)
    return {"success": True, "data": _profile(db, user, request), "error": None}


@router.post("/guest")
def guest_login(request: Request, response: Response, db: Db):
    settings = getattr(request.app.state, "settings", None)
    if settings is not None and not getattr(settings, "allow_guest_demo", True):
        raise HTTPException(status_code=403, detail="当前环境未开启访客体验模式")
    _enforce_auth_rate_limit(request)
    username = f"{GUEST_PREFIX}{secrets.token_hex(5)}"
    user, _team = provision_sandbox(db, username=username, password_hash=None)
    _issue_session_cookie(db, user, request, response)
    return {"success": True, "data": _profile(db, user, request), "error": None}


@router.post("/register", status_code=status.HTTP_201_CREATED)
def register(payload: RegisterInput, request: Request, response: Response, db: Db):
    settings = getattr(request.app.state, "settings", None)
    if settings is not None and not getattr(settings, "allow_self_register", True):
        raise HTTPException(status_code=403, detail="当前环境未开启自助注册")
    _enforce_auth_rate_limit(request)
    if db.scalar(select(User.id).where(User.username == payload.username)) is not None:
        raise HTTPException(status_code=409, detail="该用户名已被占用")
    try:
        user, _team = provision_sandbox(
            db,
            username=payload.username,
            password_hash=hash_password(payload.password),
        )
        _issue_session_cookie(db, user, request, response)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="该用户名已被占用") from exc
    return {"success": True, "data": _profile(db, user, request), "error": None}


@router.post("/upgrade")
def upgrade_guest(payload: RegisterInput, request: Request, db: Db, user: CurrentUser):
    if not is_guest_username(user.username):
        raise HTTPException(status_code=400, detail="当前账号已是正式账号")
    if db.scalar(select(User.id).where(User.username == payload.username, User.id != user.id)) is not None:
        raise HTTPException(status_code=409, detail="该用户名已被占用")
    try:
        upgrade_guest_account(
            db,
            user,
            new_username=payload.username,
            new_password_hash=hash_password(payload.password),
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="该用户名已被占用") from exc
    return {"success": True, "data": _profile(db, user, request), "error": None}


@router.get("/me")
def me(request: Request, db: Db, user: CurrentUser):
    return {"success": True, "data": _profile(db, user, request), "error": None}


@router.post("/logout")
def logout(request: Request, response: Response, db: Db):
    token = request.cookies.get(COOKIE_NAME)
    if token:
        db.execute(delete(AuthSession).where(AuthSession.token_hash == token_digest(token)))
        db.commit()
    response.delete_cookie(COOKIE_NAME, path="/")
    return {"success": True, "data": {"ok": True}, "error": None}
