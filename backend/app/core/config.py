import os

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./hub.db")
BOT_TOKEN = os.getenv("BOT_TOKEN", "")
BOT_USERNAME = os.getenv("BOT_USERNAME", "").strip().lstrip("@")
WEBAPP_URL = os.getenv("WEBAPP_URL", "http://localhost:5173")
CORS_ORIGINS = [
    origin.strip()
    for origin in os.getenv("CORS_ORIGINS", "").split(",")
    if origin.strip()
]
INIT_DATA_MAX_AGE = int(os.getenv("INIT_DATA_MAX_AGE", "86400"))
# Empty disables rate limiting (local tests without Redis). Compose always
# provides an internal Redis URL.
REDIS_URL = os.getenv("REDIS_URL", "")
REDIS_TIMEOUT_SECONDS = float(os.getenv("REDIS_TIMEOUT_SECONDS", "0.25"))
STT_URL = os.getenv("STT_URL", "").strip().rstrip("/")
STT_TIMEOUT_SECONDS = float(os.getenv("STT_TIMEOUT_SECONDS", "30"))
VOICE_GEMINI_ENABLED = os.getenv("VOICE_GEMINI_ENABLED", "0") == "1"
VOICE_GEMINI_API_KEY = os.getenv("VOICE_GEMINI_API_KEY", "").strip()
