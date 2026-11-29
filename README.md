# Accord integrations

Accord for agent frameworks. Each package offers Accord's tools (the same names, arguments and answers as Accord's
MCP server, `@getaccord/mcp`) and framework helpers.

| Package | Framework | Folder |
|---|---|---|
| `langchain-accord` (PyPI) | LangChain, LangGraph (Python) | [python/langchain-accord](python/langchain-accord) |
| `@getaccord/langchain` (npm) | LangChain.js, LangGraph.js | [js/langchain](js/langchain) |
| `@getaccord/ai-sdk` (npm) | Vercel AI SDK: tools, `WorkflowAgent` steps, React cards | [js/ai-sdk](js/ai-sdk) |
| Next.js template | Chat trip booker on the AI SDK, with a durable `WorkflowAgent` variant | [templates/next-trip](templates/next-trip) |

Every package reads the agent key from `ACCORD_AGENT_KEY` or `./.env` (`npx @getaccord/cli init`) and never takes or
returns it. Limits are enforced by Accord when money moves.

`@getaccord/ai-sdk` reads the key from `ACCORD_AGENT_KEY` only (it runs in deployed Node functions), works with `@getaccord/sdk`
0.10.1, and names its tools for the AI SDK (`findSellers`, `buyTogether`, `reviewWork`, …).

The LangChain packages need the Accord SDK release after 0.10.1 (`getaccord` / `@getaccord/sdk` with `purchase_ref` on linked
purchases, `resume_link`, `user_agent`) and `@getaccord/mcp` with its `./tools` export.

[docs/mcp-recipe.md](docs/mcp-recipe.md) is a draft for the site: Accord's MCP server in LangChain.

Apache-2.0. Built by Mysten Labs.
