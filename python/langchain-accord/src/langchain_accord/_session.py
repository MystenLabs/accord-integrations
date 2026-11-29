"""What the tools share: one Accord client, and the purchases, linked purchases and x402 offers of this session.

The agent key is never here. The Accord SDK reads it from ACCORD_AGENT_KEY or ./.env each time it signs; no tool takes
it as an argument or returns it.
"""

from __future__ import annotations

import re
import threading
from decimal import Decimal, InvalidOperation
from typing import Any, Dict, Optional, Set

from getaccord import Accord, AccordError, Intent, LinkedPurchase
from getaccord.money import micros, usd

from ._version import __version__

#: Added to the Accord SDK's user-agent, so purchases made through this package can be counted.
USER_AGENT = f"langchain-accord/{__version__}"

#: The smallest amount the service takes: $0.0001.
MIN_MICROS = 100

_INTENT_ID = re.compile(r"^0x[0-9a-fA-F]{1,64}$")
_LINK_ID = re.compile(r"^lnk_[A-Za-z0-9_-]{8,40}$")


def exact(dollars: float) -> int:
    """Dollars from the model, exactly: up to 6 decimals ($0.0001 is fine). Anything else is refused, never rounded."""
    if isinstance(dollars, bool):
        raise AccordError("invalid_amount", "An amount is a number of US dollars.")
    try:
        text = format(Decimal(str(dollars)), "f")
    except (InvalidOperation, ValueError):
        raise AccordError("invalid_amount", f"{dollars!r} isn't a dollar amount.") from None
    return micros(text)


def dollars(m: int) -> str:
    return usd(m)


class AccordSession:
    """One Accord client and what this session started. Tools made from the same toolkit share one session.

    ``accord``: an Accord client to use (tests pass one with a fake transport); by default ``Accord(url)``, which
    reads ACCORD_URL from the environment or ./.env and adds ``langchain-accord/<version>`` to its user-agent."""

    def __init__(self, accord: Optional[Accord] = None, url: Optional[str] = None):
        self._accord = accord
        self._url = url
        self._lock = threading.Lock()
        self.purchases: Dict[str, Intent] = {}
        self.links: Dict[str, LinkedPurchase] = {}
        #: x402: offers quoted in this session (by URL), each completed purchase's commit digest, and the paid holds
        #: already used to fetch a resource (one hold pays for one fetch).
        self.offers: Dict[str, Any] = {}
        self.commits: Dict[str, str] = {}
        self.used_holds: Dict[str, Set[int]] = {}
        self._counter = 0

    @property
    def accord(self) -> Accord:
        if self._accord is None:
            with self._lock:
                if self._accord is None:
                    self._accord = Accord(self._url, user_agent=USER_AGENT)
        return self._accord

    def add_purchase(self, intent: Intent) -> str:
        with self._lock:
            self._counter += 1
            handle = f"purchase_{self._counter}"
            self.purchases[handle] = intent
            return handle

    def purchase(self, purchase_id: str) -> Intent:
        """A purchase by the handle start_purchase gave (purchase_1), or by its Accord ID (0x...), which works in any
        session or process: it is picked up from Accord with this key."""
        p = self.purchases.get(purchase_id)
        if p is not None:
            return p
        if _INTENT_ID.match(purchase_id or ""):
            p = self.accord.resume(purchase_id)
            self.purchases[purchase_id] = p
            return p
        e = AccordError("unknown_purchase", f'No purchase "{purchase_id}" in this session. Start one with start_purchase.')
        raise e

    def link(self, link_id: str) -> LinkedPurchase:
        """A linked purchase by its ID (lnk_...): from this session, or picked up from Accord (after a restart)."""
        lp = self.links.get(link_id)
        if lp is not None:
            return lp
        if _LINK_ID.match(link_id or ""):
            lp = self.accord.resume_link(link_id)
            self.links[link_id] = lp
            for i in lp.members.values():
                if i.id:
                    self.purchases.setdefault(i.id, i)
            return lp
        raise AccordError("unknown_link", f'No linked purchase "{link_id}" in this session. Start one with start_linked_purchase.')
