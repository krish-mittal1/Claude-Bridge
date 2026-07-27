import httpx

# Use 127.0.0.1 — on Windows, "localhost" often resolves to IPv6 (::1),
# and Docker may already be bound to [::]:8000, stealing those requests.
BASE_URL = "http://127.0.0.1:8010"


def main() -> None:
    print("Testing proxy health endpoint...")
    with httpx.Client(timeout=30.0) as client:
        health = client.get(f"{BASE_URL}/health")
        print(f"Health status: {health.status_code} -> {health.text}")

        models = client.get(f"{BASE_URL}/v1/models")
        print(f"Models status: {models.status_code} -> {models.text[:200]}")

        payload = {
            "messages": [
                {"role": "system", "content": "Reply briefly."},
                {"role": "user", "content": "Hello! Can you help me with Python?"},
            ]
        }
        print("Sending a test chat completion request...")
        response = client.post(f"{BASE_URL}/v1/chat/completions", json=payload, timeout=180.0)
        print(f"Completion status: {response.status_code}")
        print(response.text[:1000])

        if response.status_code == 503:
            print(
                "Proxy is up but Claude is not ready. "
                "Log in in the browser window, then: curl -X POST http://127.0.0.1:8010/reset"
            )
            return
        if response.status_code != 200:
            raise SystemExit(f"Expected 200, got {response.status_code}")


if __name__ == "__main__":
    main()
