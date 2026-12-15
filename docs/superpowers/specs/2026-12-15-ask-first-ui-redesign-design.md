# Cadence Ask-First UI & UX Redesign Spec

Date: 2026-12-15
Design Authority: `DESIGN.md` (Apple-design-analysis)

## 1. Intent & Why

Cadence currently pins three fixed columns open at once (meetings rail, transcript reader, and AI chat), wrapping list rows, utterances, and answers in bordered cards with multiple competing accent colors. Switching to an **Ask-first workspace (Option B)** styled strictly with `DESIGN.md` puts asking questions and acting on grounded answers front and center on a calm `#ffffff` canvas while keeping every meeting's transcript, decisions, and action items one click away in a right-hand **Source Reading Sheet**.

## 2. Design Constraints (`DESIGN.md`)

- **Surfaces:** Pure White `#ffffff` canvas (`#000000` dark), Parchment `#f5f5f7` (`#272729` dark) for collapsible rail, frosted bars, and user bubbles, Pearl `#fafafc` (`#2a2a2c` dark) for subtle capsules.
- **Single Interactive Accent:** Action Blue `#0066cc` (`#0071e3` focus ring, `#2997ff` on dark). No competing teal/amber/violet/rose badges on chrome.
- **Typography:** `SF Pro Display` / `SF Pro Text` (`Inter` fallback with `ss03` feature), weights strictly `300`, `400`, `600`, `700` (no `500`), negative letter-spacing on headlines, `17px` body copy (`1.47` line-height), `JetBrains Mono` strictly for timestamps and trace metrics.
- **Shapes & Elevation:** Pill (`9999px`) for primary CTAs, composer, search inputs, and chips; `18px` for modals; hairline `1px` borders (`#e0e0e0` / `rgba(0,0,0,0.08)`); `52px` frosted bars (`backdrop-filter: saturate(180%) blur(20px)`); zero decorative box-shadows on cards/chrome; `transform: scale(0.95)` press feedback.
- **Preserved Accessibility & Platform Rules:** Native `<dialog closedby="any">` (`useModalDialog`, `overscroll-behavior: contain`), IME-safe `Enter` submission (`isComposing || keyCode === 229`), `color-scheme: light dark` `<meta>` theme toggling, and dynamic Tauri v2 desktop bridge in `src/lib/platform.ts`.
