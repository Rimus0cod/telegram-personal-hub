import os
BOT_TOKEN=os.environ["BOT_TOKEN"]
WEBAPP_URL=os.getenv("WEBAPP_URL","https://example.com")
BACKEND_INTERNAL_URL=os.getenv("BACKEND_INTERNAL_URL","http://backend:8000").rstrip("/")
def _parse_int_set(raw: str) -> frozenset[int]:
    ids: set[int] = set()
    for token in raw.split(","):
        cleaned = token.strip()
        if not cleaned:
            continue
        try:
            ids.add(int(cleaned))
        except ValueError:
            continue
    return frozenset(ids)


ANDROID_APK_URL=os.getenv("ANDROID_APK_URL","").strip()
ADMIN_TELEGRAM_IDS=_parse_int_set(os.getenv("ADMIN_TELEGRAM_IDS",""))
PRO_STARS_PRICE=max(0,int(os.getenv("PRO_STARS_PRICE","0")))
