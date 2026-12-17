from pathlib import Path

from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

# Mounted read-only. The publisher replaces latest.json after the APK is in place.
RELEASES = Path("/srv/android-releases")
HEADERS = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
router = APIRouter(prefix="/android", tags=["android"])


class Release(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    code: int = Field(gt=0, le=2100000000)
    version: str = Field(pattern=r"^[0-9]+\.[0-9]+\.[0-9]+$", max_length=32)
    size: int = Field(gt=0, le=64 * 1024 * 1024)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")

    @property
    def apk(self) -> Path:
        return RELEASES / f"{self.sha256}.apk"


def current_release() -> Release:
    try:
        release = Release.model_validate_json((RELEASES / "latest.json").read_bytes())
        if release.apk.is_file() and release.apk.stat().st_size == release.size:
            return release
    except (OSError, ValueError):
        pass
    raise HTTPException(503, "Android release unavailable", headers=HEADERS)


@router.get("/latest")
def latest(response: Response) -> Release:
    response.headers.update(HEADERS)
    return current_release()


@router.get("/apk/{digest}", response_class=FileResponse)
def download(digest: str):
    release = current_release()
    if digest != release.sha256:
        raise HTTPException(404, "Release changed", headers=HEADERS)
    return FileResponse(release.apk, media_type="application/vnd.android.package-archive",
                        filename=f"personal-hub-{release.version}.apk", headers=HEADERS)
