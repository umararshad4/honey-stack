---
name: frontend
description: "Use for web UI design, builds, fixes and reviews, including CSS, accessibility, AI SDK UI, React hooks and Next.js rendering."
license: MIT
metadata:
  reviewed: "2026-11-24"
  sources: "MCT (local) ~/.claude/skills/frontend-ui-ux-harness, ~/.claude/skills/ui-system, ~/.claude/skills/design-consistency, ~/.claude/skills/frontend-architecture, ~/.claude/skills/react-quality, ~/.claude/skills/nextjs-app-router, ~/.claude/skills/performance-audit, ~/.claude/skills/react-doctor; emilkowalski/skills (MIT) emil-design-eng/SKILL.md + performance-cheatsheet.md; emilkowalski/skills a81dbca07f2217b7103e510c0f13f8d5b017afc9 skills/review-animations/{SKILL.md,STANDARDS.md}, skills/improve-animations/SKILL.md, skills/animation-performance/SKILL.md, skills/mobile-native/SKILL.md (adapted); Vercel Web Interface Guidelines, Google web.dev and Vercel AI SDK UI (reviewed 2026-11-20): https://vercel.com/design/guidelines, https://web.dev/baseline, https://web.dev/learn/design, https://web.dev/learn/accessibility, https://web.dev/articles/vitals, https://ai-sdk.dev/docs/ai-sdk-ui/overview; emilkowalski/skills 64eb3deb9a5fbfa041faf783e0bc3fd635872e9c (MIT, vendored verbatim in references/aiforui/ with entry filenames adapted to GUIDE.md; see references/aiforui/UPSTREAM.md)"
---

# Frontend

Match the product that exists before adding to it. A narrow request gets a narrow change with visual parity. A redesign happens only when the user asks for one.

For all UI work, consult the [27 Batu design skills](references/batu.md) first. All matches are mandatory alongside the applicable aiforui guides.

Every UI build and revamp requires [UX writing](../ux-writing/SKILL.md) before layout or implementation, even when reusing existing copy. Plan the words for each state with the controls they describe.

Before changing frontend requests, caching, data loading or rendering of API results, follow the mandatory [API performance checks](../perf/references/api-performance.md).

**Quality bar (Apple design review):** Build every surface as if a ruthless design director and hostile accessibility auditor are inspecting it at 400% zoom across a 375px phone and a 4K monitor looking for any excuse to reject it—zero layout shift, zero unwanted scrollbars, zero flicker, crisp hierarchy, full keyboard/focus perfection, instant-feeling motion, and total parity with the existing design system. Verify the rendered page yourself before calling it done.

For every web UI task, consult the current [Vercel Web Interface Guidelines](https://vercel.com/design/guidelines) and the applicable Google web.dev guidance below when planning the change. Use those rules to check the result. Apply them to the affected user journey, including shared components. If a source is unavailable, use the checks below and disclose that the live guidance could not be verified.

### Google web.dev guidance

- **Browser support.** When introducing an HTML, CSS or JavaScript feature, check its current Baseline status against the project's supported browsers. If a supported browser lacks the feature, provide a working fallback and test the affected action there. [Baseline](https://web.dev/baseline)
- **Responsive layouts.** Resize through intermediate widths and test shared components in their narrowest real container. Set breakpoints where content stops fitting. For image-heavy layouts, verify the browser selects an appropriately sized asset. [Learn Responsive Design](https://web.dev/learn/design)
- **Accessibility.** Walk the changed flow by keyboard. For custom controls or dynamic updates, check accessible names, roles, states and announcements with a screen reader. [Learn Accessibility](https://web.dev/learn/accessibility)
- **Performance.** For changes affecting loading, interaction latency or layout stability, check available field data at the 75th percentile for mobile and desktop separately. Google's good thresholds are LCP ≤ 2.5 s, INP ≤ 200 ms and CLS ≤ 0.1. If field data is unavailable, use a local performance trace to diagnose the changed journey and label the evidence as a lab measurement. [Core Web Vitals](https://web.dev/articles/vitals)

## 0. Follow the `aiforui.dev/skills` guides precisely

For any UI, interaction, motion, gesture, library-choice, or mobile-web task, open and follow the matching vendored guide verbatim from `references/aiforui/` (exact upstream `emilkowalski/skills` rules; do not improvise around them). On an existing product surface, existing-system parity wins over stylistic preferences.

- **Default UI baseline** (every UI build or polish task): read [emil-design-eng](references/aiforui/skills/emil-design-eng/GUIDE.md) and [ui-cheatsheet](references/aiforui/ui-cheatsheet.md).
- **Load the exact task skill(s)** that match the work:

| UI Task | Vendored guide (follow verbatim) |
|---|---|
| Unsure which UI skill or sequence fits | [ask-emil](references/aiforui/skills/ask-emil/GUIDE.md) |
| Choosing a UI library (toast, drawer, dialog, dropdown, DnD, charts) | [pick-ui-library](references/aiforui/skills/pick-ui-library/GUIDE.md) |
| Exploring multiple UI variants behind a switcher | [prototype](references/aiforui/skills/prototype/GUIDE.md) |
| Building an animation from scratch | [animate](references/aiforui/skills/animate/GUIDE.md) |
| Coordinating multi-element motion / staggers / view swaps | [choreograph](references/aiforui/skills/choreograph/GUIDE.md) |
| Drag, swipe, sheets, snap points, velocity dismissal | [gestures](references/aiforui/skills/gestures/GUIDE.md) |
| Apple HIG & fluid physical motion translated to web | [apple-design](references/aiforui/skills/apple-design/GUIDE.md) |
| Naming / describing animation concepts accurately | [animation-vocabulary](references/aiforui/skills/animation-vocabulary/GUIDE.md) |
| Phone / PWA native polish (hover, 100vh, input zoom, safe areas) | [mobile-native](references/aiforui/skills/mobile-native/GUIDE.md) |
| Stress-testing UI with worst-case data (long names, empty, emoji) | [break-ui](references/aiforui/skills/break-ui/GUIDE.md) |
| Strict animation review on a diff | [review-animations](references/aiforui/skills/review-animations/GUIDE.md) |
| Auditing all app animations into prioritized plans | [improve-animations](references/aiforui/skills/improve-animations/GUIDE.md) |
| Finding places that genuinely benefit from motion | [find-animation-opportunities](references/aiforui/skills/find-animation-opportunities/GUIDE.md) |
| Removing unnecessary or sluggish animations | [remove-animations](references/aiforui/skills/remove-animations/GUIDE.md) |
| Fixing dropped frames / animation performance | [animation-performance](references/aiforui/skills/animation-performance/GUIDE.md) + [performance-cheatsheet](references/aiforui/performance-cheatsheet.md) |
| React Native / Expo animations, gestures, haptics | [animate-expo](references/aiforui/skills/animate-expo/GUIDE.md) |
| Sonner toast setup, styling, recipes, fixes | [ask-sonner](references/aiforui/skills/ask-sonner/GUIDE.md) |
| Capturing session UI corrections into `DESIGN.md` | [learn-taste](references/aiforui/skills/learn-taste/GUIDE.md) |
| Native Swift / Swift 6 iOS UI code | [write-swift](references/aiforui/skills/write-swift/GUIDE.md) |

Done when: you have read the applicable `aiforui` guide(s) before editing and followed their rules verbatim.

## 1. Read the existing UI

Open the nearest screen and the shared components it uses. Find the system the repo already has:

- Components: `components/ui/` and `components.json` (shadcn), Storybook, a design-system package.
- Tokens: `tailwind.config.*`, `@theme` blocks in CSS (Tailwind v4), CSS custom properties, a tokens file.
- Patterns: spacing scale, type scale, radius, shadows, density, icon set, how nearby forms, tables, dialogs and menus behave.

Done when: you can name the components, tokens and icon set the change will reuse.

## 2. Build with what's there

- Reuse an existing component or variant before writing a new one. Add a variant (`cva`, a `variant` prop) rather than one-off classes on a copy.
- shadcn present: add missing primitives with the shadcn CLI so they land where `components.json` says, then compose them. Keep the Radix primitives underneath; they carry the keyboard and ARIA behavior.
- Tailwind present: use theme scale classes and `cn()` for conditional classes. Use an arbitrary value (`p-[13px]`, `bg-[#3b82f6]`) only when no token fits, and say why.
- New colors, radii, shadows, fonts or animation styles need a one-line reason. One-off values drift the system.
- Operational screens (dashboards, settings, tables) stay dense and plain. Hero sections, big gradients and decorative motion belong on marketing pages.
- Use the project's icon set (lucide when it's already installed).
- Text fits its container at mobile and desktop widths, including long names, empty values and translated strings.
- For application motion, read [animation](references/animation.md) and use the existing stack. For a motion audit or review, follow [motion review](references/motion-review.md); for dropped frames, follow [motion performance](references/motion-performance.md). Mocked product illustrations and animated cursor demos use `stageshow`; its demo kit is not an application dependency.
- For phone or PWA interactions, read [mobile behavior](references/mobile.md). Fix the relevant viewport, touch, keyboard or safe-area behavior without device sniffing or disabling zoom.

Done when: every visual value in the diff traces to an existing token, component or variant, or carries its one-line reason.

## 3. Make every state explicit

| State | Provide |
|---|---|
| Loading | A skeleton or spinner sized like the content so nothing jumps; submit buttons disabled while pending |
| Empty | What's missing and the next action |
| Error | What failed, what the user can do, a retry where it makes sense |
| Hover, focus, active, disabled | Visible styles for each; a `focus-visible` ring whenever an outline is removed |
| Overflow | Long text, many items, narrow widths: wrap, truncate with the full value available, or scroll inside the component |

Done when: each state that can occur on the changed surface renders something deliberate.

## 4. Accessibility basics

- `<button>` for actions, `<a href>` for navigation, a `<label>` tied to every input.
- Every control is reachable with Tab and works with Enter or Space. Escape closes overlays and focus returns to the trigger.
- Images have `alt` (empty for decorative ones). Icon-only buttons have `aria-label`.
- Text contrast is at least 4.5:1 (3:1 for large text). Color is never the only signal for a state.
- Touch targets are at least 24x24 CSS px, ideally 44x44 on mobile.

Done when: the changed controls work with the keyboard alone and every input has a label.

- Forms preserve input after validation errors, allow paste and autofill, and associate field-level errors with the relevant controls. Test an invalid submission and recovery.
- Check browser Back and Forward on navigable views. Preserve meaningful filters in the URL when users need to bookmark or share the view.
- Check reduced-motion preferences, zoom, and the supported color schemes. Reserve space for late-loading media and verify focus stays visible under sticky headers.
- Format dates, numbers and currencies for the user's locale. Test realistic long values in controls, tables and status messages.

## 5. React and Next.js

Inline defaults, with detail in the references:

- Server components by default in the App Router. Put `"use client"` on the smallest leaf that needs state, effects, event handlers or browser APIs.
- Keep feature code next to the route or feature that owns it. Promote to shared only when a second owner uses it.
- A component past roughly 300 lines of logic is a candidate for extraction along a real ownership line.
- Prefer composition (`children`, slots) over passing props through three or more layers.

Read the reference that matches the change:

- Components, hooks, state, effects, context, forms, data fetching: `references/react.md`.
- App Router routes, layouts, server/client boundaries, metadata, `loading`/`error` files, route handlers, server actions, caching: `references/nextjs.md`.
- Slow pages, bundle size, rerenders, images, Core Web Vitals: `references/perf.md`.

Done when: the change respects the server/client boundary and the conventions of the folder it lives in.

### Vercel AI SDK UI

For chat, completion or generative UI using Vercel's SDK, check the installed SDK and framework adapter versions before choosing APIs. Follow the matching [AI SDK UI documentation](https://ai-sdk.dev/docs/ai-sdk-ui/overview). For chat, render each supported message part and derive controls from the request status. Exercise submission, partial output, stop, completion and retry after failure. When tools appear in the transcript, test pending, result and error states. Keep focus in the composer and announce status changes without reading every streamed token.

## 6. Check it

- **UX writing.** Run the bundled copy checker on affected files and verify the words in the rendered flow. Report accepted exceptions and coverage gaps.
- **React Doctor** after any React change:

  ```bash
  npx -y react-doctor@latest . --verbose --diff
  ```

  A lower score or a new error against the base is a regression: fix it before calling the work done. If the command can't run (offline, unsupported setup), record it as skipped with the error.
- **Typecheck** when props, shared types or route params changed.
- **Responsive.** View the changed surface at 1440x900 and 390x844: no horizontal scroll, no clipped or overlapping text, controls still reachable. Run this through the `qa` skill, which owns the browser tool choice and the evidence line.

Done when: each matching Batu skill has evidence or a stated gap, React Doctor ran or has a skip reason, and every visible change has a browser evidence line from `qa`.

## Companion design skills

For new screens and redesigns, load these by name when installed: `frontend-design`, `design-taste-frontend`, `hallmark` (audits and redesigns), `ui-ux-pro-max`. They set direction and taste. On an existing surface, this skill's parity rules win. If none are installed, continue with the mandatory frontend and UX writing checks.

## Report

For reviews, tie each finding to a file and line, the affected interaction and a concrete fix. Name the system you followed (components, tokens, variants), any new value with its reason, the React Doctor result and the responsive check.
