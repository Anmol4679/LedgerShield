from fastapi import FastAPI

app = FastAPI(title="LedgerShield ML Service")


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
