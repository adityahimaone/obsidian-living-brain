# MCP Client Configuration Snippets

Ready-to-use Model Context Protocol (MCP) configuration files for connecting local coding agents and co-located VPS agents to `braind`.

## Transport Architecture

| Client | Config File | Transport | Endpoint |
| :--- | :--- | :--- | :--- |
| **Antigravity** | `antigravity.json` | Streamable HTTP over Tailnet | `http://brain-vps.tailnet.ts.net:8787/mcp` |
| **Claude Code** | `claude-code.json` | Streamable HTTP over Tailnet | `http://brain-vps.tailnet.ts.net:8787/mcp` |
| **Codex CLI** | `codex.toml` | Streamable HTTP over Tailnet | `http://brain-vps.tailnet.ts.net:8787/mcp` |
| **Cursor** | `cursor.json` | Streamable HTTP over Tailnet | `http://brain-vps.tailnet.ts.net:8787/mcp` |
| **Hermes Agent** | `hermes.yaml` | VPS Local Unix Socket | `/run/braind/brain.sock` (`POST /mcp`) |

> **Transport security note:** Port `8787` is bound exclusively to the Tailscale WireGuard interface (`100.x.y.z:8787`) and blocked from the public internet by UFW. All traffic over Tailnet is end-to-end WireGuard-encrypted. If your client requires `https://`, front `:8787` with `tailscale serve --https=8787 http://127.0.0.1:8787` and update `http://` → `https://`.

## Quick Setup

1. Generate a unique Bearer token per agent and place it in `/etc/braind/braind.toml` under `[[agents]]`:
   ```bash
   openssl rand -hex 32
   ```
2. Export the corresponding environment variable on your local machine (or VPS service unit):
   ```bash
   export BRAIN_ANTIGRAVITY_TOKEN="<token>"
   export BRAIN_CLAUDE_CODE_TOKEN="<token>"
   export BRAIN_CODEX_TOKEN="<token>"
   export BRAIN_CURSOR_TOKEN="<token>"
   export BRAIN_HERMES_TOKEN="<token>"
   ```
3. Replace `brain-vps.tailnet.ts.net` with your VPS MagicDNS hostname or Tailscale IPv4 (`tailscale ip -4`).
4. Copy the snippet into the client's MCP config location:
   - **Claude Code:** `.mcp.json` in repo root or `~/.claude.json`
   - **Codex CLI:** append to `~/.codex/config.toml`
   - **Cursor:** `.cursor/mcp.json` or `~/.cursor/mcp.json`
   - **Antigravity:** Antigravity MCP settings JSON
   - **Hermes Agent:** merge into Hermes VPS config and add user `hermes` to group `brain` (`sudo usermod -aG brain hermes`).

## Quick Curl Verification (from a Tailnet machine)

```bash
curl -sS -X POST "http://brain-vps.tailnet.ts.net:8787/mcp" \
  -H "Authorization: Bearer ${BRAIN_CLAUDE_CODE_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | jq '.result.tools[].name'
```

On the VPS via Unix socket (for Hermes / Stockpick):
```bash
curl --unix-socket /run/braind/brain.sock -sS -X POST "http://localhost/mcp" \
  -H "Authorization: Bearer ${BRAIN_HERMES_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | jq '.result.tools[].name'
```
