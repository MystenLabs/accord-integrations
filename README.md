# Accord integrations

Accord for agent frameworks. Each package offers Accord's tools and framework helpers. The LangChain packages use the
same names, arguments and answers as Accord's MCP server, `@getaccord/mcp`; the AI SDK package names its tools for the AI SDK.

| Package | Framework | Folder |
|---|---|---|
| `langchain-accord` (PyPI) | LangChain, LangGraph (Python) | [python/langchain-accord](python/langchain-accord) |
| `@getaccord/langchain` (npm) | LangChain.js, LangGraph.js | [js/langchain](js/langchain) |
| `@getaccord/ai-sdk` (npm) | Vercel AI SDK: tools, `WorkflowAgent` steps, React cards | [js/ai-sdk](js/ai-sdk) |
| Next.js template | Chat trip booker on the AI SDK, with a durable `WorkflowAgent` variant | [templates/next-trip](templates/next-trip) |

Every package reads the agent key from `ACCORD_AGENT_KEY` or `./.env` (`npx @getaccord/cli init`) and never takes or
returns it. Limits are enforced by Accord when money moves.

`@getaccord/ai-sdk` reads the key from `ACCORD_AGENT_KEY` only (it runs in deployed Node functions), needs `@getaccord/sdk`
0.10.2 or later, and names its tools for the AI SDK (`findSellers`, `buyTogether`, `reviewWork`, …).

The LangChain packages need Accord 0.10.2 or later (`getaccord`, `@getaccord/sdk`, `@getaccord/mcp`, published
2026-11-28): `purchase_ref` on linked purchases, `resume_link`, `user_agent`, `@getaccord/mcp/tools`, and seller text
that can't escape its marking.

[docs/mcp-recipe.md](docs/mcp-recipe.md) is a draft for the site: Accord's MCP server in LangChain.

Apache-2.0. Built by Mysten Labs.
