# ==============================================================================
# Obsidian Living Brain — Unified Build, Test & Smoke-Test Makefile
# ==============================================================================
SHELL := /usr/bin/env bash
.SHELLFLAGS := -euo pipefail -c

ROOT_DIR        := $(CURDIR)
WEB_DIR         := $(ROOT_DIR)/brain-web
PLUGIN_DIR      := $(ROOT_DIR)/brain-companion
RUST_DIR        := $(ROOT_DIR)/braind
BRAIND_BIN      := $(RUST_DIR)/target/release/braind
DEV_VAULT       ?= /tmp/obsidian-living-brain-dev-vault
DEV_DB          ?= /tmp/obsidian-living-brain-dev.db
DEV_PORT        ?= 8080
DEV_TAILNET_PORT ?= 8787
DEV_OWNER_TOKEN ?= dev-owner-token-local

.PHONY: help dev build-web build-plugin build-braind test check-ops release smoke-test clean

help: ## Show available targets
	@echo "Obsidian Living Brain — Available Make Targets:"
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-16s %s\n", $$1, $$2}'

build-web: ## Typecheck and build ViteJS + React portal (brain-web/dist)
	@echo "==> Building brain-web..."
	cd "$(WEB_DIR)" && ([[ -d node_modules ]] || npm ci) && npm run typecheck && npm run build

build-plugin: ## Build mobile-compatible Obsidian plugin (brain-companion/main.js)
	@echo "==> Building brain-companion..."
	cd "$(PLUGIN_DIR)" && ([[ -d node_modules ]] || npm ci) && npm run build

build-braind: build-web ## Compile single release Rust braind binary (with embedded brain-web/dist)
	@echo "==> Building braind (release)..."
	cd "$(RUST_DIR)" && cargo build --release

check-ops: ## Validate ops shell scripts (bash -n) and YAML/JSON/TOML configs
	@echo "==> Validating shell scripts..."
	bash -n ops/*.sh scripts/*.sh
	@echo "==> Validating YAML, JSON, and TOML files..."
	python3 -c 'import json, glob, tomllib; \
	  [json.load(open(f)) for f in glob.glob("ops/mcp-configs/*.json")]; \
	  [tomllib.load(open(f, "rb")) for f in ["ops/braind.toml.example", "ops/mcp-configs/codex.toml"]]; \
	  print("JSON & TOML OK")'
	@if python3 -c "import yaml" 2>/dev/null; then \
	  python3 -c 'import yaml; yaml.safe_load(open("ops/taxonomy.yaml")); yaml.safe_load(open("ops/mcp-configs/hermes.yaml")); print("YAML OK")'; \
	elif command -v ruby >/dev/null 2>&1; then \
	  ruby -ryaml -e 'YAML.load_file("ops/taxonomy.yaml"); YAML.load_file("ops/mcp-configs/hermes.yaml"); puts "YAML OK"'; \
	else \
	  echo "WARN: Neither PyYAML nor ruby installed; skipping YAML parse check."; \
	fi

test: check-ops ## Run all Rust, TypeScript, plugin, and ops checks
	@echo "==> Testing brain-web (typecheck)..."
	cd "$(WEB_DIR)" && ([[ -d node_modules ]] || npm ci) && npm run typecheck
	@echo "==> Testing brain-companion..."
	cd "$(PLUGIN_DIR)" && ([[ -d node_modules ]] || npm ci) && npm run typecheck && npm test
	@echo "==> Testing braind (cargo test --workspace)..."
	cd "$(RUST_DIR)" && cargo test --workspace

release: ## Full unified release build (web + plugin + single braind binary + SHA256SUMS)
	./scripts/build-release.sh

dev: ## Start local dev braind (temp vault) + Vite dev server with live reload
	@echo "==> Bootstrapping local dev vault at $(DEV_VAULT)..."
	@mkdir -p "$(DEV_VAULT)"/{00-Inbox,10-Projects,20-Areas,30-Knowledge/Dev,40-Agents/Memory,50-Daily,60-Canvases,90-Archive,_system/_conflicts}
	@cp -n ops/taxonomy.yaml "$(DEV_VAULT)/_system/taxonomy.yaml" || true
	@if [[ ! -f "$(DEV_VAULT)/30-Knowledge/Dev/welcome.md" ]]; then \
	  printf '%s\n' '---' 'title: "Living Brain Dev Welcome"' 'zone: public' 'publish: true' 'tree_path: engineering/backend' 'note_type: evergreen' 'maturity: 4' '---' '' '# Living Brain Local Dev' '' 'Edit this note or open Owner Studio using dev token `$(DEV_OWNER_TOKEN)`.' > "$(DEV_VAULT)/30-Knowledge/Dev/welcome.md"; \
	fi
	@echo "==> Starting braind on http://127.0.0.1:$(DEV_PORT) & Tailnet plane on http://127.0.0.1:$(DEV_TAILNET_PORT)..."
	@echo "==> Starting Vite dev server in parallel (Ctrl+C stops both)..."
	trap 'kill 0' EXIT INT TERM; \
	(cd "$(RUST_DIR)" && \
	  BRAIN_VAULT_DIR="$(DEV_VAULT)" \
	  BRAIN_DB_PATH="$(DEV_DB)" \
	  BRAIN_PUBLIC_LISTEN="127.0.0.1:$(DEV_PORT)" \
	  BRAIN_TAILNET_LISTEN="127.0.0.1:$(DEV_TAILNET_PORT)" \
	  BRAIN_OWNER_DEV_TOKEN="$(DEV_OWNER_TOKEN)" \
	  cargo run -p brain-server -- serve) & \
	(cd "$(WEB_DIR)" && ([[ -d node_modules ]] || npm ci) && npm run dev) & \
	wait

smoke-test: build-braind ## Boot release braind against an isolated temp vault and verify zero-leak & MCP
	@echo "==> Running end-to-end smoke test against isolated temp vault..."
	@TMP_DIR="$$(mktemp -d /tmp/braind-smoke.XXXXXX)"; \
	trap 'if [[ -n "$${BRAIND_PID:-}" ]]; then kill "$$BRAIND_PID" 2>/dev/null || true; fi; rm -rf "$$TMP_DIR"' EXIT; \
	VAULT="$$TMP_DIR/vault"; \
	DB="$$TMP_DIR/index.db"; \
	CFG="$$TMP_DIR/braind.toml"; \
	mkdir -p "$$VAULT"/{00-Inbox,30-Knowledge/Dev,40-Agents/Memory,60-Canvases,_system,Keys,Finance}; \
	cp ops/taxonomy.yaml "$$VAULT/_system/taxonomy.yaml"; \
	printf '%s\n' '---' 'title: "Public Smoke Note"' 'publish: true' 'zone: public' 'tree_path: engineering/backend' '---' '# Public Smoke Note' 'Safe link to [[Private Smoke Note]].' > "$$VAULT/30-Knowledge/Dev/public-smoke.md"; \
	printf '%s\n' '---' 'title: "Private Smoke Note"' 'publish: false' 'zone: private' 'tree_path: engineering/security' '---' '# Private Smoke Note' 'Confidential note body.' > "$$VAULT/30-Knowledge/Dev/private-smoke.md"; \
	printf '%s\n' '---' 'title: "Vault Only Secret"' 'publish: true' '---' 'API_KEY=sk-test-secret-never-index' > "$$VAULT/Keys/secret.md"; \
	printf '%s\n' \
	  "vault_dir = \"$$VAULT\"" \
	  "db_path = \"$$DB\"" \
	  "taxonomy_path = \"$$VAULT/_system/taxonomy.yaml\"" \
	  "public_listen = \"127.0.0.1:18080\"" \
	  "tailnet_listen = \"127.0.0.1:18787\"" \
	  "owner_dev_token = \"smoke-owner-token\"" \
	  "session_secret = \"smoke-session-secret-0123456789abcdef\"" \
	  "[[agents]]" \
	  "id = \"smoke-agent\"" \
	  "token = \"smoke-agent-token\"" \
	  "read_prefixes = [\"*\"]" \
	  "write_prefixes = [\"00-Inbox/\", \"40-Agents/Memory/\"]" \
	  "can_propose = true" > "$$CFG"; \
	"$(BRAIND_BIN)" serve --config "$$CFG" >"$$TMP_DIR/braind.log" 2>&1 & \
	BRAIND_PID=$$!; \
	for i in $$(seq 1 40); do \
	  if curl -fsS http://127.0.0.1:18080/api/health >/dev/null 2>&1; then break; fi; \
	  sleep 0.25; \
	done; \
	curl -fsS http://127.0.0.1:18080/api/health >/dev/null || { echo "FAIL: braind health check failed"; cat "$$TMP_DIR/braind.log"; exit 1; }; \
	RSS_KB=$$(ps -o rss= -p "$$BRAIND_PID" | tr -d ' '); \
	echo "  [OK] braind healthy (PID=$$BRAIND_PID, RSS=$${RSS_KB} KB)"; \
	PRIV_CODE=$$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:18080/api/notes/private-smoke); \
	[[ "$$PRIV_CODE" == "404" ]] || { echo "FAIL: private note returned $$PRIV_CODE instead of 404"; exit 1; }; \
	echo "  [OK] Zero-leak private note -> 404"; \
	STUDIO_CODE=$$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:18080/api/studio/triage); \
	[[ "$$STUDIO_CODE" == "404" ]] || { echo "FAIL: unauth studio triage returned $$STUDIO_CODE instead of 404"; exit 1; }; \
	echo "  [OK] Zero-leak unauth studio -> 404"; \
	NOTES_JSON=$$(curl -fsS http://127.0.0.1:18080/api/notes); \
	if echo "$$NOTES_JSON" | grep -qi "Vault Only Secret\|sk-test-secret\|private-smoke"; then \
	  echo "FAIL: vault-only or private note leaked in public /api/notes"; exit 1; \
	fi; \
	echo "  [OK] Public /api/notes excludes private & vault-only notes"; \
	MCP_RES=$$(curl -fsS -X POST http://127.0.0.1:18787/mcp \
	  -H "Authorization: Bearer smoke-agent-token" \
	  -H "Content-Type: application/json" \
	  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'); \
	echo "$$MCP_RES" | grep -q "get_tree_branch" || { echo "FAIL: MCP tools/list missing get_tree_branch"; exit 1; }; \
	echo "  [OK] Tailnet MCP tools/list responded cleanly"; \
	echo "==> Smoke test PASSED!"

clean: ## Remove build artifacts (dist-release, brain-web/dist, brain-companion/main.js, braind/target)
	rm -rf dist-release "$(WEB_DIR)/dist" "$(PLUGIN_DIR)/main.js" "$(RUST_DIR)/target"
