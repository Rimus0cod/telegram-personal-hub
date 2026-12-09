"""Workout module: exercise library, programs, templates and weekly schedule."""

from fastapi import APIRouter

from .exercises import router as exercises_router
from .programs import router as programs_router
from .sessions import router as sessions_router
from .templates import router as templates_router

router = APIRouter(prefix="/workouts", tags=["workouts"])
router.include_router(exercises_router)
router.include_router(programs_router)
router.include_router(sessions_router)
router.include_router(templates_router)
