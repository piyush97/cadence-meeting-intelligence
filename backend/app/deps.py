"""FastAPI dependency helpers for settings, DB connections, and provider bundle."""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Request

from app.config import Settings
from app.providers.factory import ProviderBundle


def get_app_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_provider_bundle(request: Request) -> ProviderBundle:
    return request.app.state.providers


SettingsDep = Annotated[Settings, Depends(get_app_settings)]
ProvidersDep = Annotated[ProviderBundle, Depends(get_provider_bundle)]
