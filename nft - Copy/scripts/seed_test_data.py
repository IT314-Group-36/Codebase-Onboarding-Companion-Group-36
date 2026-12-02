"""Create local Git fixtures and synthetic sessions inside the disposable API container."""

import asyncio
import json
import subprocess
from pathlib import Path

from app.core.security import create_session_token
from app.db.session import SessionLocal
from app.models import User


def make_repo(root: Path, file_count: int) -> str:
    root.mkdir(parents=True)
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=root, check=True)
    for index in range(file_count):
        path = root / f"module_{index // 25:03d}" / f"component_{index:04d}.py"
        path.parent.mkdir(exist_ok=True)
        dependency = ""
        if index:
            previous = index - 1
            dependency = (
                f"from module_{previous // 25:03d}.component_{previous:04d} "
                f"import component_{previous:04d}\n\n"
            )
        result = f"component_{index - 1:04d}() + 1" if index else "1"
        path.write_text(
            f'{dependency}def component_{index:04d}():\n'
            f'    """Return the synthetic onboarding component value."""\n'
            f'    return {result}\n',
            encoding="utf-8",
        )
    (root / ".env").write_text("NFT_PLACEHOLDER=synthetic\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=root, check=True)
    subprocess.run(
        ["git", "-c", "user.name=NFT", "-c", "user.email=nft@example.invalid",
         "commit", "-qm", "Synthetic test repository"],
        cwd=root,
        check=True,
    )
    # The local upload-pack runs under the client's clone memory limit, unlike
    # GitHub's remote upload-pack. Set its repo config to keep packing single-threaded.
    subprocess.run(["git", "config", "--local", "pack.threads", "1"], cwd=root, check=True)
    return str(root)


async def main() -> None:
    async with SessionLocal.begin() as session:
        users = [User(github_id=90000000 + n, login=f"nft-user-{n}") for n in range(1, 4)]
        session.add_all(users)
        await session.flush()
        sessions = [create_session_token(user.id, user.session_version) for user in users]

    root = Path("/home/app/nft-fixtures")
    print(json.dumps({
        "owner": sessions[0],
        "other": sessions[1],
        "guardrail": sessions[2],
        "small": make_repo(root / "small", 50),
        "large": make_repo(root / "large", 2100),
    }))


if __name__ == "__main__":
    asyncio.run(main())
