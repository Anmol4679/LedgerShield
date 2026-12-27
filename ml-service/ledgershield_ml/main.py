"""Loopback health and versioned offline inference endpoints."""

import logging
import os
import re
from hmac import compare_digest
from pathlib import Path
from pickle import UnpicklingError

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .inference import LocalModel, load_bundle
from .report_integrity import HEX
from .schemas import AssessmentRequest, Organization

logger = logging.getLogger(__name__)
ASSESS_PATH = "/v1/assessments"
MAX_BODY_BYTES = 4 * 1024 * 1024


def create_app(model: LocalModel | None = None, tokens: dict[Organization, str] | None = None) -> FastAPI:
    service = FastAPI(title="LedgerShield ML Service")

    @service.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @service.get("/v1/models")
    async def models():
        return model.metadata() if model is not None else {"available": False}

    @service.middleware("http")
    async def authenticate_assessment(request: Request, next_handler):
        if request.url.path != ASSESS_PATH or request.method != "POST":
            return await next_handler(request)
        if model is None or not tokens:
            return JSONResponse({"detail": "A trusted local inference model and bank credentials are required."}, 503)
        authorization = request.headers.get("authorization", "")
        supplied = re.fullmatch(r"Bearer ([0-9a-f]{64})", authorization)
        if supplied is None:
            return JSONResponse({"detail": "Bank inference credential required."}, 401)
        bank = None
        for organization, secret in tokens.items():
            if compare_digest(secret, supplied.group(1)):
                bank = organization
        if bank is None:
            return JSONResponse({"detail": "Bank inference credential required."}, 401)
        length = request.headers.get("content-length", "")
        if not re.fullmatch(r"[0-9]{1,8}", length) or request.headers.get("transfer-encoding"):
            return JSONResponse({"detail": "A bounded Content-Length is required."}, 411)
        if int(length) > MAX_BODY_BYTES:
            return JSONResponse({"detail": "Inference payload exceeds 4 MiB."}, 413)
        request.state.bank = bank
        return await next_handler(request)

    @service.exception_handler(RequestValidationError)
    async def invalid_request(_request, _error):
        return JSONResponse({"detail": "Invalid candidate payment, cutoff or historical context."}, 422)

    @service.post(ASSESS_PATH)
    async def assess(request: Request, assessment: AssessmentRequest):
        bank = request.state.bank
        if bank not in (assessment.payment.senderMSP, assessment.payment.receiverMSP):
            raise HTTPException(403, "The authenticated bank must participate in the candidate payment.")
        assert model is not None
        return model.assess(assessment, bank)

    return service


def configured_app() -> FastAPI:
    path, pin = os.getenv("LS_ML_MODEL_DIR"), os.getenv("LS_ML_TRUSTED_MODEL_SHA256")
    model = None
    if path and pin:
        try:
            model = load_bundle(Path(path), pin)
        except (OSError, EOFError, AttributeError, TypeError, ValueError, KeyError, ImportError, UnpicklingError):
            logger.warning("The configured local inference bundle could not be loaded.")
    first, second = os.getenv("LS_ML_TOKEN_ORG1"), os.getenv("LS_ML_TOKEN_ORG2")
    tokens = None
    if first and second and first != second and re.fullmatch(HEX, first) and re.fullmatch(HEX, second):
        tokens = {"Org1MSP": first, "Org2MSP": second}
    return create_app(model, tokens)


app = configured_app()
