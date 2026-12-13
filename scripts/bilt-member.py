#!/usr/bin/env python3
"""Link a live Bilt venue suggestion to an active Out of Sight seeker."""
import argparse
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
import re
import secrets
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen

MCP = "https://mcp.bilt.com/mcp"
REALM = "https://www.bilt.com/realms/BILT/protocol/openid-connect"
CALLBACK = "http://localhost:45454/callback"
CLIENT = "hackathon-connector"


def request(url, body, headers=None, form=False):
    content = urlencode(body) if form else json.dumps(body)
    content_type = "application/x-www-form-urlencoded" if form else "application/json"
    with urlopen(Request(url, content.encode(), {"Content-Type": content_type, **(headers or {})}), timeout=25) as response:
        raw = response.read().decode()
        if response.headers.get_content_type() == "text/event-stream":
            messages = [json.loads(line[5:]) for line in raw.splitlines() if line.startswith("data:")]
            return next((msg for msg in messages if "result" in msg or "error" in msg), {}), response.headers
        return json.loads(raw) if raw else {}, response.headers


def authorize():
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    query = urlencode({
        "response_type": "code", "client_id": CLIENT, "redirect_uri": CALLBACK,
        "scope": "member:account:manage", "resource": MCP, "state": state,
        "code_challenge": challenge, "code_challenge_method": "S256",
    })
    codes = []

    class Callback(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            url = urlsplit(self.path)
            params = parse_qs(url.query)
            valid = url.path == "/callback" and secrets.compare_digest(params.get("state", [""])[0], state)
            if valid:
                codes.append(params.get("code", [None])[0])
            self.send_response(200 if valid else 400)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.end_headers()
            self.wfile.write(b"Return to the Out of Sight terminal." if valid else b"Invalid callback.")

    with HTTPServer(("127.0.0.1", 45454), Callback) as server:
        print(f"Open this URL to authorize Bilt Member MCP:\n{REALM}/auth?{query}", flush=True)
        server.timeout = 2
        expires = time.monotonic() + 180
        while not codes and time.monotonic() < expires:
            server.handle_request()
    if not codes or not codes[0]:
        raise ValueError("Bilt consent was declined or timed out.")
    token, _ = request(f"{REALM}/token", {
        "grant_type": "authorization_code", "client_id": CLIENT, "redirect_uri": CALLBACK,
        "code": codes[0], "code_verifier": verifier,
    }, form=True)
    return token["access_token"]


def search(token, location="Union Square, Manhattan, New York, NY", category="restaurants"):
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json, text/event-stream"}

    def rpc(method, params=None):
        envelope = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            envelope["params"] = params
        if method != "notifications/initialized":
            envelope["id"] = secrets.randbelow(2**31)
        result, returned_headers = request(MCP, envelope, headers)
        if "error" in result or result.get("result", {}).get("isError"):
            raise ValueError(f"Bilt MCP rejected {method}.")
        return result.get("result", {}), returned_headers

    init, response_headers = rpc("initialize", {
        "protocolVersion": "2025-06-18", "capabilities": {},
        "clientInfo": {"name": "Out of Sight", "version": "1"},
    })
    headers["MCP-Protocol-Version"] = init["protocolVersion"]
    if response_headers.get("Mcp-Session-Id"):
        headers["Mcp-Session-Id"] = response_headers["Mcp-Session-Id"]
    rpc("notifications/initialized")
    tools, _ = rpc("tools/list")
    schema = next(item["inputSchema"] for item in tools["tools"] if item["name"] == "omnisearch")
    properties = schema.get("properties", {})
    args = {"query": f"{category} near {location}", "location_name": location}
    for key, value in {
        "latitude": 40.734646, "longitude": -73.990684, "lat": 40.734646, "lng": -73.990684,
        "lon": -73.990684, "limit": 5, "page_limit": 5, "page_size": 5,
    }.items():
        if key in properties and (key in ("limit", "page_limit", "page_size") or location == "Union Square, Manhattan, New York, NY"):
            args[key] = value
    result, _ = rpc("tools/call", {"name": "omnisearch", "arguments": args})
    records = [result.get("structuredContent")]
    for part in result.get("content", []):
        if part.get("type") == "text":
            try:
                records.append(json.loads(part.get("text", "")))
            except ValueError:
                continue
    names = {}

    def collect(value):
        if isinstance(value, list):
            for item in value:
                collect(item)
        elif isinstance(value, dict):
            for key in ("restaurantName", "restaurant_name", "venueName", "venue_name", "name", "displayName"):
                if isinstance(value.get(key), str) and 0 < len(value[key]) <= 100:
                    address = value.get("formattedAddress") or value.get("address") or ""
                    names.setdefault(value[key], address if isinstance(address, str) else "")
                    break
            for item in value.values():
                collect(item)

    collect(records)
    if not names:
        raise ValueError("Bilt returned no selectable venues.")
    return list(names.items())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--supabase-url", default=os.getenv("VITE_SUPABASE_URL"))
    parser.add_argument("--publishable-key", default=os.getenv("VITE_SUPABASE_PUBLISHABLE_KEY"))
    parser.add_argument("--near", default="Union Square, Manhattan, New York, NY", help="Seeker-side station or neighborhood")
    parser.add_argument("--challenge", choices=("restaurant", "cat", "cart"), default="restaurant")
    args = parser.parse_args()
    if not args.supabase_url or urlsplit(args.supabase_url).scheme != "https" or not args.publishable_key:
        parser.error("Provide the hosted Supabase URL and publishable key.")
    category = {"restaurant": "restaurants", "cat": "convenience stores or bodegas", "cart": "halal food carts"}[args.challenge]
    venues = search(authorize(), args.near, category)
    for index, (name, address) in enumerate(venues, 1):
        print(f"{index}. {name}" + (f" · {address}" if address else ""))
    choice = int(input("Select a returned venue for the challenge: "))
    if not 1 <= choice <= len(venues):
        raise ValueError("Choose a listed result.")
    pairing = input("Paste the seeker’s pairing code: ").strip()
    if not re.fullmatch(r"[A-Z0-9]{6}\.[a-f0-9]{48}", pairing):
        raise ValueError("Invalid pairing code.")
    room, pair = pairing.split(".")
    base = args.supabase_url.rstrip("/")
    headers = {"apikey": args.publishable_key}
    account, _ = request(f"{base}/auth/v1/signup", {}, headers)
    response, _ = request(f"{base}/functions/v1/game-api", {
        "path": f"/api/rooms/{room}/bilt-publish", "method": "POST",
        "body": {"pair": pair, "venue": venues[choice - 1][0]},
    }, {**headers, "Authorization": f"Bearer {account['access_token']}"})
    if response.get("linked") is not True:
        raise ValueError("The venue was not linked.")
    print(f"Linked {venues[choice - 1][0]} to room {room}.")


if __name__ == "__main__":
    try:
        main()
    except HTTPError as error:
        raise SystemExit(f"The service returned HTTP {error.code}. Check consent, hosted anonymous sign-in, and the pairing code.")
    except URLError:
        raise SystemExit("The service could not be reached.")
    except (ValueError, KeyError, StopIteration, OSError, EOFError) as error:
        raise SystemExit(f"Venue handoff stopped: {type(error).__name__}. {error}")
