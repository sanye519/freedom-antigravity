# Freedom Antigravity

> **Language**: [简体中文](./README.md) · English (current)

<p align="center">
  <img src="./docs/images/01-welcome-living-dark.webp" alt="Freedom Antigravity dark living canvas and minimalist workbench" width="860" />
</p>

## Product Sense & Positioning

**Freedom Antigravity** is a local ACP gateway and dual-surface workbench (**Desktop + standalone Mobile PWA**) crafted around high-frequency, long-horizon coding collaboration with **Google Antigravity CLI (`agy`)** and custom API providers (module map: [MODULE_INDEX.md](./MODULE_INDEX.md)).

- **Stack & Influences**: Built on native `agy` alongside a self-driven custom tool-calling runtime (DeepSeek, Kimi Code, MiniMax, and any OpenAI / Anthropic / Gemini API). Interaction restraint borrows heavily from **Kimi Code**, genuine `TTFT`/`tok/s` telemetry from **DeepSeek Harness**, orchestration ergonomics from **WorkBuddy**, and monochrome living ambience from *LIMBO*, *Journey*, and *2017 Soul*.
- **Lightweight Checks Over Heavy Suites**: Tailored for rapid personal iteration, we deliberately chose **not** to build a heavy full-chain E2E UI test suite—running one on every tweak costs too much time and token budget. Only a fast smoke check (`npm run check`) is kept for syntax, global script order, and core API health.

> **Why Less Is More**: In an environment where an Agent UI inherently carries high information density and high feature density, every single feature, requirement, data point, and interaction must justify its existence. Guided by that principle, we decisively cut "checklist-completeness" bloat—flashy visual gimmicks, heavy full-chain test harnesses, and clever-looking ideas that rarely see daily use—**so our focus stays squarely on high-frequency features, interaction flow, and information integration**.

---

## 1. Information Aggregation & Noise Reduction

Long coding runs easily flood chat with dozens of tool logs. Freedom Antigravity elevates noise reduction to a core design pillar:

- **Collapsed Execution Process**: Consecutive file reads, searches, edits, and shell calls fold cleanly into a single expandable **Work Process** summary line until prose or milestone boundaries.
- **Merged Phase Timeline (`notify_user`)**: Mid-task updates surface live during runs, then merge at turn end into a top-to-bottom **purple phase timeline card**.
- **Summary + Modified Files in One Card**: Turn-end takeaways and modified file lists/diffs share tabs inside the same footer summary card—zero scrolling back and forth.
- **Exact Timings & Throughput**: Steps and turns stamp real `TTFT`, genuine `tok/s` (calculated strictly from `outputTokens`), and **total task duration badges** with expandable per-step millisecond breakdowns.
- **Non-Interrupting `#askDock` & 2-Turn Slice**: Questions (`ask_user`) and read-only plan approvals (`exit_plan_mode`) dock cleanly above the composer; long sessions mount only the latest 2 turns and auto-collapse older views after 10 idle minutes.

<p align="center">
  <img src="./docs/images/02-main-conversation-flow.webp" alt="Merged phase timeline, collapsed work process, translated thought, and real telemetry" width="840" />
</p>

---

## 2. In-Browser Document, Spreadsheet & Markdown Preview / Editing

Review docs, patch tables, and edit notes without leaving the workbench:

- **Workspace Markdown Split View & Auto-Save**: Browse workspace files in the right drawer and open `.md` files in **Preview / Edit / Side-by-Side Live Split** mode with debounced auto-save; clicking local file links in chat jumps straight into the editor.
- **In-Place Excel (`.xlsx`/`.xlsm`) & CSV/TSV Cell Editing**: Parse multi-sheet workbooks natively, edit any cell inline, and **atomically queue-write back to the original file** without clobbering other sheets—plus automatic memory of your last active sheet tab and scroll position.
- **In-Place Word (`.docx`) Editing, Selection Quoting & Offline Translation**: Inspect and update `.docx` paragraphs/tables directly in place, preview PDFs, peek inside ZIP archives, annotate images fullscreen, upload files up to 200MB, and paste Explorer files/screenshots directly via `Ctrl+C / Ctrl+V`. Selecting text in file previews, document modals, or chat lets you **quote with file path & line numbers** straight to Main Chat / Side Chat or trigger **local offline translation** (including English Gitee Issues/PRs).

<p align="center">
  <img src="./docs/images/03-right-panel-markdown-split.webp" alt="Right drawer workspace tree and live Markdown split preview" width="840" />
</p>

---

## 3. Unified Session Lists & High-Frequency Workflows

- **Four-Way Session Unification**:
  1. **Single Workspace Sidebar for Both Engines**: Sessions powered by native `agy` and custom API providers live together in one unified list (auto-grouped by workspace, multi-workspace merge, global pinning, archive, and fork).
  2. **Seamless Mid-Session Channel Bridging**: Switching between a custom API model and native `agy` inside the same thread automatically bridges recent cross-channel turns so context continues without restarting.
  3. **Live Desktop (`/`) ↔ Mobile PWA (`/m`) Sync**: Both surfaces share the exact same backend session store and SSE updates (pin order, completion flags, `待回答 / 待审批` badges stay live everywhere).
  4. **Cross-Session Memory (`read_session` + Side Chat)**: Built-in MCP tooling lets agents read other sessions (including archived ones) by ID, toggleable anytime in Settings (ON by default). Pasting a session UUID into the composer renders an **instant preview pill** (with a one-click enable prompt if turned off), while the right **Side Chat** lets you ask quick side questions grounded in current conversation context.
- **Standalone Mobile PWA (`/m`)**: Portrait-first mobile web app installable to iOS/Android Home Screens with pinch-to-zoom, unified bottom-sheet inputs/confirms, a 5-tab thumb bar (Chat, Files, Live Browser Touch View, Subagents/Swarm, Side Chat), long-press session actions (pin, rename, fork, archive, export Markdown, delete), and synced settings (cross-session toggle, offline translator, font scale).
- **Embedded Gemini Web (`Shift + T`), Auto Multi-Provider Quotas (`Shift + E`) & Edge/Bar Ergonomics**: Load `extensions/gemini-embed` to overlay your browser's own `gemini.google.com` session cleanly alongside `agy` quota (preloaded + 30-min cache); inspect model-aligned context breakdowns and **auto-generated quota/usage tabs for every configured provider** (live quota/balance for Google Antigravity, Kimi Code, MiniMax Coding Plan/M-Plan, DeepSeek, and OpenRouter, plus automatic local token ledger fallback and deduplication). Sidebars switch freely between **auto-hide hover-peek** and **always-visible docked mode** (with a topbar expand button when collapsed) and resize fluidly; the **above-composer status bar** is customizable in Settings or via **right-click quick toggles**, paired with IME-safe shortcuts (`Alt+B`/`Alt+R` sidebars, `Shift+W` Side Chat, `Alt+T` instant theme flip, `Shift+↑/↓` composer opacity, `Shift+R` hide/restore composer, `Shift+[/]` & double-tap `1–9` pinned switch, `Alt+Enter` live Steer, two-stage `Ctrl+F`).
- **Live Subagents, Swarm Board & Adaptive CDP Browser View**: Dispatch cross-provider background subagents rendered as live UI cards synced with the right Swarm Board (with Plan Mode read-only protection enforced across subagents too), and watch live browser actions auto-resize and auto-collapse when done.

<p align="center">
  <img src="./docs/images/04-context-breakdown.webp" alt="Context occupancy breakdown" width="420" />
  <img src="./docs/images/05-token-ledger.webp" alt="Unified quota and token ledger" width="420" />
</p>

---

## 4. Cross-Platform One-Click Setup & Optional Translation

Requires **Node.js >= 20.0.0** (zero build step). **Third-party MCP servers and custom Skills (`presets/`) are intentionally NOT bundled into one-click setup** so fresh installs stay lean—enable what you need later in **Settings → Plugins/Skills**.

- **Windows (PowerShell)**:
  ```powershell
  git clone https://github.com/sanye519/freedom-antigravity.git
  cd freedom-antigravity
  .\setup.ps1 -Check
  npm start              # or .\run.ps1 for single-instance self-restarting supervisor
  ```
- **macOS / Linux (Bash)**:
  ```bash
  git clone https://github.com/sanye519/freedom-antigravity.git
  cd freedom-antigravity
  chmod +x setup.sh run.sh
  ./setup.sh --check
  npm start              # or ./run.sh --daemon for background supervisor logging to logs/
  ```

Open `http://127.0.0.1:7791/` on desktop, or **`http://127.0.0.1:7791/m`** on mobile.

- **Offline Translation (Reasoning + Chat/Doc Selections)**: Built-in local-only engines (**Hunyuan-MT-7B** via `llama-server` and CPU-light **Argos Translate**) keep reasoning and selected-text translation completely offline. As a **3rd free online fallback reminder** (if local hardware cannot run Hunyuan and content contains no secrets), you may separately consider **MyMemory** (~5k chars/day keyless, ~50k with email), **Google AI Studio Gemini Flash** free tier, or **SiliconFlow** free model quotas.

---

## 5. Remote Access, Security & License

- **Recommended Remote Setup**: Keep `127.0.0.1:7791` bound locally and expose via `tailscale serve --bg 7791` (HTTPS with zero public exposure); if using Nginx/Caddy/Cloudflare publicly, enforce authentication, disable SSE buffering, and allow 210MB bodies.
- **Privacy & Boundaries**: Credentials (sealed via DPAPI + AES-256-GCM on Windows), logs, and sessions live strictly inside git-ignored `data/` and `logs/`; host desktop bridges remain locked to `127.0.0.1`. See [.env.example](./.env.example) for config keys.
- **License**: MIT ([LICENSE](./LICENSE)).

---

## 6. Why We Built This

Google's official **Antigravity**, despite its name, has grown weighed down by closed-source walls and sluggish, dated interaction—crushed under the gravity of its own bloat.

Instead of wrapping another thin skin around it, we kept the CLI engine and rebuilt everything above it from scratch—every interaction flow, every noise-reduction layer, and every daily utility—to reclaim what *antigravity* was supposed to feel like: light, sharp, fast, and yours to shape.

That is why we put **Freedom** before Antigravity: **Without freedom, there is no antigravity.**
