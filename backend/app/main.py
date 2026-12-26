from contextlib import asynccontextmanager
import logging

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.api import android_updates, auth, bot_admin, bot_nutrition, focus, notes, tasks, progress, nutrition, planner, workouts
from app.core.config import CORS_ORIGINS
from app.core import rate_limit
from app.core.rate_limit import enforce_rate_limit
from app.database import SessionLocal
from app.services import voice_gemini, voice_nutrition

logger = logging.getLogger(__name__)


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    yield
    await rate_limit.close_limiter()
    await voice_gemini.close_clients()
    voice_nutrition.close_stt_client()


# Schema changes are applied exclusively by Alembic (`alembic upgrade head`).
# The application must not create or patch tables at import time: a fresh
# process, a reload and multiple workers would otherwise race each other and
# could leave databases at the same revision with different schemas.
app=FastAPI(title="Telegram Personal Hub API",version="1.0.0",description="Personal tools authenticated with Telegram Mini App initData.",lifespan=_lifespan)
_allowed_origins = list(dict.fromkeys([
    "http://localhost:5173",
    "https://localhost",
    "http://localhost",
    "capacitor://localhost",
    *CORS_ORIGINS,
]))
app.add_middleware(CORSMiddleware,allow_origins=_allowed_origins,allow_credentials=True,allow_methods=["*"],allow_headers=["*"])
app.include_router(auth.public_router, prefix="/api/v1")
app.include_router(bot_admin.router, prefix="/api/v1")
app.include_router(bot_nutrition.router, prefix="/api/v1")
for module in (android_updates,auth,progress,notes,tasks,focus,nutrition,planner,workouts): app.include_router(module.router,prefix="/api/v1",dependencies=[Depends(enforce_rate_limit)])
@app.get("/health",tags=["health"])
def health():
    try:
        with SessionLocal() as db:
            db.execute(text("SELECT 1"))
    except SQLAlchemyError as error:
        # Never return or log driver details: they can contain host names or
        # database names. The Docker healthcheck only needs a boolean answer.
        logger.warning("Database health check failed (%s)", type(error).__name__)
        raise HTTPException(503, "Database unavailable") from None
    return {"status":"ok"}
