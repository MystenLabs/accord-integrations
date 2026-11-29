"""The person's side of the examples: approving a purchase that waits for sign-off, as the key's owner.

The owner token `npx @getaccord/cli init` saved (~/.accord/owner-<key ID>) is read here, by the person running the
example, never by the agent or the graph: it never enters graph state, interrupt payloads or tool results.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import List, Optional

from getaccord import Accord, AccordError
from getaccord.keys import load_key


def owner_token() -> Optional[str]:
    if os.environ.get("ACCORD_OWNER_TOKEN"):
        return os.environ["ACCORD_OWNER_TOKEN"]
    f = Path(os.environ.get("ACCORD_OWNER_DIR") or Path.home() / ".accord") / f"owner-{load_key().address}"
    m = re.search(r"^ACCORD_OWNER_TOKEN=(own_\S+)$", f.read_text(), re.M) if f.exists() else None
    return m.group(1) if m else None


def approve(accord: Accord, payload: dict, token: Optional[str], allow_prompt: bool = True) -> bool:
    """Approves what the interrupt names with the owner token, or asks the person to approve it in the dashboard.
    False when neither is possible (no token, and no one at the terminal)."""
    print(f"[paused]    {payload['message']} Approve at {payload['approve_at']}.")
    if token and payload.get("purchase_ids"):
        for pid in payload["purchase_ids"]:
            try:
                accord.test.approve(pid, token)
            except AccordError as e:
                if e.code != "not_awaiting_approval":  # approved already (an earlier run did it before stopping)
                    raise
        print("[person]    approved (as the key's owner, outside the graph).")
        return True
    if allow_prompt and os.isatty(0):
        input("            Approve it there, then press Enter to resume… ")
        return True
    print("            Nobody here to approve it: run again with --approve to approve as the key's owner (test mode).")
    return False


def ids(payload: dict) -> List[str]:
    return list(payload.get("purchase_ids") or [])
