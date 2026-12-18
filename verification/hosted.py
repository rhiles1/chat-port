"""Exercise hosted login without contacting Google, sending mail, or creating accounts."""
import argparse
import http.client
import json
import secrets
from http.cookies import SimpleCookie
from urllib.parse import parse_qs, urlencode, urlsplit


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def verify(host, port):
    origin = "https://" + host
    jar = SimpleCookie()

    def call(path, status, body=None, csrf=None):
        if port:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=12)
        else:
            conn = http.client.HTTPSConnection(host, timeout=12)
        headers = {"Host": host, "Cookie": "; ".join(k + "=" + c.value for k, c in jar.items() if c.value)}
        if body is not None:
            headers.update({"Content-Type": "application/json", "Origin": origin, "X-CSRF-Token": csrf})
        try:
            conn.request("GET" if body is None else "POST", path,
                         None if body is None else json.dumps(body), headers)
            response = conn.getresponse()
            data = response.read()
            label = path.split("?")[0]
            check(response.status == status, f"{label} returned {response.status}, expected {status}")
            check("no-store" in response.getheader("Cache-Control", ""), f"{label} could be cached")
            for value in response.headers.get_all("Set-Cookie", []):
                if value.startswith(("MP_", "__Secure-MP_")):
                    jar.load(value)
            return response.headers, data
        finally:
            conn.close()

    for page in ("/", "/privacy"):
        check(b"mp-shell" in call(page, 200)[1], "Expected Angular entry page")
    headers, resume = call("/info", 200)
    check(headers.get_content_type() == "application/pdf" and headers.get_content_disposition() == "inline",
          "Expected an inline technical resume")
    check(resume.startswith(b"%PDF-") and resume.rstrip().endswith(b"%%EOF"), "Incomplete PDF")
    check(headers.get_filename() == "ModelPort-Technical-Resume.pdf", "Unexpected resume filename")
    boot = json.loads(call("/api/bootstrap", 200)[1])
    check(boot["googleEnabled"] and boot["authEnabled"] and not boot["localMail"], "Check login methods")
    check(not boot.get("account") and "accessEmail" not in boot and boot["turnstileSiteKey"], "Check guest mode")
    check(boot["model"] == "demo" and boot["available"], "Unexpected provider")
    catalog = boot.get("catalog", [])
    check({m["provider"] for m in catalog} == {"openai", "anthropic", "google"}, "Check provider list")
    check(all(m["id"].startswith(m["provider"] + "/") and m["name"] and isinstance(m["reasoning"], list)
              for m in catalog) and len({m["id"] for m in catalog}) == len(catalog), "Check model catalog")
    csrf = boot["csrfToken"]
    check(jar["MP_CSRF"].value == csrf and jar["MP_CSRF"]["secure"] and jar["MP_CSRF"]["httponly"],
          "Check CSRF cookie")
    call("/api/conversations", 401)
    call("/api/auth/access", 404, {}, csrf)
    call("/api/auth/google", 403, {}, "invalid")
    for path, body in (("sessions/guest", {}), ("auth/request", {"email": "reader@example.test"})):
        result = json.loads(call("/api/" + path, 403, body, csrf)[1])
        check(result["code"] == "verification_failed", "Missing Turnstile verification")
    print("Public pages, demo, private history, CSRF and both Turnstile checks passed.")

    target = urlsplit(json.loads(call("/api/auth/google", 200, {}, csrf)[1])["url"])
    check((target.scheme, target.netloc, target.path) ==
          ("https", "accounts.google.com", "/o/oauth2/v2/auth"), "Incorrect Google destination")
    params = parse_qs(target.query)
    callback = "/api/auth/google/callback"
    check(params["redirect_uri"] == [origin + callback] and params["response_type"] == ["code"],
          "Incorrect callback")
    check(set(params["scope"][0].split()) == {"openid", "email"} and "client_secret" not in params,
          "Unexpected Google scopes or client configuration")
    check(params["code_challenge_method"] == ["S256"] and len(params["code_challenge"][0]) == 43
          and params["nonce"][0] and params["state"][0], "Missing PKCE, nonce or state")
    binding = jar["__Secure-MP_OIDC"]
    check(binding["secure"] and binding["httponly"] and binding["samesite"].lower() == "lax"
          and binding["path"] == callback and not binding["domain"], "Incorrect callback cookie")
    jar.pop("MP_CSRF")  # Strict cookies are absent when coming back from Google.
    for state, result in ((secrets.token_urlsafe(32), "failed"), (params["state"][0], "cancelled"),
                          (params["state"][0], "failed")):
        query = urlencode({"state": state, "error": "access_denied"})
        headers, data = call(callback + "?" + query, 303)
        check(headers["Location"] == "/?signin=" + result and not data, "Unexpected callback result")
    check(not jar["__Secure-MP_OIDC"].value and "MP_ACCOUNT" not in jar, "Unexpected session")
    print("OIDC destination, PKCE, cookie binding, invalid state, cancellation and replay checks passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--fixture-port", type=int, help="Check the local chat.example.test hosted fixture")
    parser.add_argument("--public", action="store_true", help="Check the deployed public hostname over TLS")
    args = parser.parse_args()
    if args.public and args.fixture_port:
        parser.error("Choose one target")
    verify("chat.example.test" if args.fixture_port else "chat.robhiles.com",
           args.fixture_port or (None if args.public else 8080))
