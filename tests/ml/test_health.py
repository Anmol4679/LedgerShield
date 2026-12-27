import unittest

from httpx import ASGITransport, AsyncClient

from ledgershield_ml.main import app


class HealthTests(unittest.IsolatedAsyncioTestCase):
    async def test_health_returns_ok(self):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            response = await client.get("/health")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})
