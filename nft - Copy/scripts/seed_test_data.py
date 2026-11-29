#!/usr/bin/env python3
"""
NFT Synthetic Data Seeder
=========================
Creates isolated test data in the onboard_nft database.

Usage (after NFT stack is running):
    python nft/scripts/seed_test_data.py

What it does:
1. Generates a valid Fernet key + session secret and writes them to nft/config/nft_secrets.env
2. Connects to onboard_nft at 127.0.0.1:5433
3. Inserts 2 synthetic users (nft_user_a, nft_user_b)
4. Generates signed session cookies using itsdangerous (same logic as app.core.security)
5. Writes cookie values to nft/config/test_cookies.json (never committed)

SAFETY:
- Connects ONLY to 127.0.0.1:5433 (NFT-isolated loopback port)
- Uses only psycopg3 (no SQLAlchemy engine — avoids importing app settings)
- Never reads or writes backend/.env
- Never connects to production databases
"""
import json
import os
import secrets
import sys
from pathlib import Path

# ---------------------------------------------------------------------------
# Path setup
# ---------------------------------------------------------------------------
NFT_DIR = Path(__file__).resolve().parent.parent         # nft/
CONFIG_DIR = NFT_DIR / "config"
NFT_ENV_FILE = CONFIG_DIR / "nft.env"
SECRETS_FILE = CONFIG_DIR / "nft_secrets.env"
COOKIES_FILE = CONFIG_DIR / "test_cookies.json"

# ---------------------------------------------------------------------------
# Step 1 — Generate or load synthetic secrets
# ---------------------------------------------------------------------------
def generate_or_load_secrets() -> dict:
    """Load secrets matching the running NFT container from nft.env or nft_secrets.env."""
    env_data = {}
    # First check nft.env so session secret matches the running API container
    if NFT_ENV_FILE.exists():
        for line in NFT_ENV_FILE.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, _, v = line.partition("=")
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                if k in ("TOKEN_ENCRYPTION_KEY", "SESSION_SECRET"):
                    env_data[k] = v

    if env_data.get("SESSION_SECRET") and env_data.get("TOKEN_ENCRYPTION_KEY"):
        print(f"[INFO] Loaded NFT secrets from {NFT_ENV_FILE}")
        return env_data

    if SECRETS_FILE.exists():
        print(f"[INFO] Loading existing NFT secrets from {SECRETS_FILE}")
        for line in SECRETS_FILE.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, _, v = line.partition("=")
                env_data[k.strip()] = v.strip()
        return env_data

    print("[INFO] Generating fresh NFT secrets (synthetic, throwaway only)...")
    from cryptography.fernet import Fernet
    fernet_key = Fernet.generate_key().decode()
    session_secret = secrets.token_urlsafe(48)
    env_data = {
        "TOKEN_ENCRYPTION_KEY": fernet_key,
        "SESSION_SECRET": session_secret,
    }
    return env_data


# ---------------------------------------------------------------------------
# Step 2 — Connect to NFT database
# ---------------------------------------------------------------------------
def connect_nft_db():
    """Connect to the NFT-isolated database on loopback port 5433."""
    try:
        import psycopg
    except ImportError:
        print("[ERROR] psycopg (v3) not installed. Run: pip install psycopg[binary]")
        sys.exit(1)

    dsn = "host=127.0.0.1 port=5433 dbname=onboard_nft user=nft_user password=nft_pass connect_timeout=10"
    print(f"[INFO] Connecting to onboard_nft at 127.0.0.1:5433...")
    try:
        conn = psycopg.connect(dsn)
        print("[OK] Connected to onboard_nft")
        return conn
    except Exception as e:
        print(f"[ERROR] Cannot connect to NFT database: {e}")
        print("[HINT] Is the NFT stack running? Run:")
        print("       docker compose -p codeverse-nft -f nft/config/docker-compose.nft.yml up -d")
        sys.exit(1)


# ---------------------------------------------------------------------------
# Step 3 — Seed synthetic users
# ---------------------------------------------------------------------------
SYNTHETIC_USERS = [
    {
        "github_id": 90000001,
        "login": "nft_user_a",
        "name": "NFT User Alpha",
        "email": "nft_user_a@nft.synthetic",
        "avatar_url": "https://avatars.githubusercontent.com/u/0",
        "session_version": 0,
    },
    {
        "github_id": 90000002,
        "login": "nft_user_b",
        "name": "NFT User Beta",
        "email": "nft_user_b@nft.synthetic",
        "avatar_url": "https://avatars.githubusercontent.com/u/0",
        "session_version": 0,
    },
]


def seed_users(conn, secrets: dict) -> dict[str, int]:
    """Insert synthetic users; return {login: user_id}."""
    from cryptography.fernet import Fernet

    fernet = Fernet(secrets["TOKEN_ENCRYPTION_KEY"].encode())
    dummy_token = fernet.encrypt(b"gho_NFT_SYNTHETIC_TOKEN_DO_NOT_USE").decode()

    user_ids = {}
    with conn.cursor() as cur:
        # Check if session_version column exists
        cur.execute("""
            SELECT column_name FROM information_schema.columns 
            WHERE table_name='users' AND column_name='session_version'
        """)
        has_session_ver = cur.fetchone() is not None

        for u in SYNTHETIC_USERS:
            if has_session_ver:
                cur.execute(
                    """
                    INSERT INTO users (github_id, login, name, email, avatar_url,
                                       encrypted_access_token, session_version)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (github_id) DO UPDATE
                        SET login = EXCLUDED.login,
                            session_version = EXCLUDED.session_version
                    RETURNING id
                    """,
                    (
                        u["github_id"], u["login"], u["name"], u["email"],
                        u["avatar_url"], dummy_token, u["session_version"],
                    ),
                )
            else:
                cur.execute(
                    """
                    INSERT INTO users (github_id, login, name, email, avatar_url,
                                       encrypted_access_token)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    ON CONFLICT (github_id) DO UPDATE
                        SET login = EXCLUDED.login
                    RETURNING id
                    """,
                    (
                        u["github_id"], u["login"], u["name"], u["email"],
                        u["avatar_url"], dummy_token,
                    ),
                )
            row = cur.fetchone()
            user_ids[u["login"]] = row[0]
            print(f"[OK] User '{u['login']}' → id={row[0]}")
    conn.commit()
    return user_ids


# ---------------------------------------------------------------------------
# Step 4 — Generate signed session cookies
# ---------------------------------------------------------------------------
def generate_cookies(user_ids: dict[str, int], session_secret: str) -> dict[str, str]:
    """Sign session cookies using URLSafeTimedSerializer."""
    from itsdangerous import URLSafeTimedSerializer

    serializer = URLSafeTimedSerializer(session_secret, salt="session")
    cookies = {}
    for login, uid in user_ids.items():
        token = serializer.dumps({"uid": uid})
        cookies[login] = token
        print(f"[OK] Session cookie for '{login}': {token[:30]}...")
    return cookies


# ---------------------------------------------------------------------------
# Step 5 — Write cookie file
# ---------------------------------------------------------------------------
def write_cookies(cookies: dict[str, str], user_ids: dict[str, int]):
    output = {
        "note": "NFT synthetic session cookies — DO NOT COMMIT, DO NOT USE IN PRODUCTION",
        "cookie_name": "nft_session",
        "users": {
            login: {
                "user_id": user_ids[login],
                "cookie_value": cookie,
            }
            for login, cookie in cookies.items()
        },
    }
    COOKIES_FILE.write_text(json.dumps(output, indent=2) + "\n")
    print(f"[OK] Cookies written to {COOKIES_FILE}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    print("=" * 60)
    print("NFT Synthetic Data Seeder")
    print("=" * 60)

    secrets_data = generate_or_load_secrets()
    conn = connect_nft_db()

    try:
        user_ids = seed_users(conn, secrets_data)
        cookies = generate_cookies(user_ids, secrets_data["SESSION_SECRET"])
        write_cookies(cookies, user_ids)
    finally:
        conn.close()

    print()
    print("[DONE] Seed complete. Test cookies available at:", COOKIES_FILE)
    print("[NEXT] Run: python nft/scripts/server_baseline.py")
