# Accord integrations

Accord for agent frameworks. Each package offers Accord's tools (the same names, arguments and answers as Accord's
MCP server, `@getaccord/mcp`) and framework helpers.

| Package | Framework | Folder |
|---|---|---|
| `langchain-accord` (PyPI) | LangChain, LangGraph (Python) | [python/langchain-accord](python/langchain-accord) |
| `@getaccord/langchain` (npm) | LangChain.js, LangGraph.js | [js/langchain](js/langchain) |

Every package reads the agent key from `ACCORD_AGENT_KEY` or `./.env` (`npx @getaccord/cli init`) and never takes or
returns it. Limits are enforced by Accord when money moves.

Both packages need the Accord SDK release after 0.10.1 (`getaccord` / `@getaccord/sdk` with `purchase_ref` on linked
purchases, `resume_link`, `user_agent`) and `@getaccord/mcp` with its `./tools` export.

[docs/mcp-recipe.md](docs/mcp-recipe.md) is a draft for the site: Accord's MCP server in LangChain.

Apache-2.0. Built by Mysten Labs.
