# Zero-Cost Policy

Yakou is designed to operate permanently at **\$0 recurring developer operational cost**:

1. **No mandatory backend or cloud database** — all data persists locally in browser IndexedDB.
2. **No shared developer API keys** — Phase 2 Gemini integration is strictly Bring Your Own Key (BYOK), and Chrome Built-in Translator runs on-device without keys.
3. **No mandatory paid services or automatic paid upgrades** — failed/exhausted requests degrade gracefully to local dictionary mode.
4. **No subscriptions, ads, tracking, or telemetry**.
5. **No unofficial/scraping APIs** — never use unofficial Google Translate endpoints, Search scraping, or quota bypasses.
6. **Static deployability** — Yakou Studio builds into static assets (`apps/web/dist`) compatible with any free static host or offline local serving.
