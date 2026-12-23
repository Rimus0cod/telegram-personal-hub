import os
BOT_TOKEN=os.environ["BOT_TOKEN"]
WEBAPP_URL=os.getenv("WEBAPP_URL","https://example.com")
BACKEND_INTERNAL_URL=os.getenv("BACKEND_INTERNAL_URL","http://backend:8000").rstrip("/")
ANDROID_APK_URL=os.getenv("ANDROID_APK_URL","").strip()
