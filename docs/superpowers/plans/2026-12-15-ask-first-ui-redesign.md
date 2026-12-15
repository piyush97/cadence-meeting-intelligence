# Cadence Ask-First UI & UX Redesign Implementation Plan

**Spec:** `docs/superpowers/specs/2026-12-15-ask-first-ui-redesign-design.md`

## Tasks

- [x] **Task 0:** Create branch `feat/apple-ask-first-ux` and commit spec + plan.
- [ ] **Task 1:** Adopt `DESIGN.md` colors, `Inter`/`SF Pro` typography ladder (`300/400/600/700`), frosted bars, and press micro-interaction in `frontend/index.html` and `frontend/src/index.css`; build and commit.
- [ ] **Task 2:** Simplify `frontend/src/components/Sidebar.tsx` into a collapsible `#f5f5f7` parchment rail with borderless meeting rows; build and commit.
- [ ] **Task 3:** Rebuild `frontend/src/components/ChatPanel.tsx` into the centered Ask-first canvas with empty-state prompt pills, borderless `17px` prose answers, skeleton loading, and frosted pill bottom composer with inline scope & speaker selectors; build and commit.
- [ ] **Task 4:** Create `frontend/src/components/SourceSheet.tsx` and refine `TranscriptView.tsx` & `InsightsPanel.tsx` for quiet editorial transcript reading, clickable citation jumps, decisions, interactive action items, and single-accent participation bars; build and commit.
- [ ] **Task 5:** Restyle `TraceInspector.tsx`, `UploadModal.tsx`, and `SettingsModal.tsx` to `DESIGN.md`, wire `App.tsx` with `52px` frosted bar + keyboard shortcuts (`Cmd/Ctrl+B`, `Cmd/Ctrl+K`, `/`, `Esc`); build and commit.
- [ ] **Task 6:** Run full backend + frontend verification, rebuild & reinstall native `cadence-desktop`, capture & inspect updated screenshots + `walkthrough.gif`, commit, open & merge PR #8, and launch `cadence-desktop`.
