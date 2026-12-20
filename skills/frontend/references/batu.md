# Mandatory UI skills

Before planning or changing a UI, match each affected screen, state and interaction against **every row**. Open and follow **all matching skills** before implementation. Always include UX writing for a build or revamp, even if copy stays fixed. For UI reviews and QA, use the same table to check the affected work without making unrequested edits.

| Skill | Apply when the work involves |
|---|---|
| [ux-writing](../../ux-writing/SKILL.md) | Every UI build and revamp, including retained copy. Also apply when changing interface text, errors, actions or terminology. |
| [ui-casing](../../ui-casing/SKILL.md) | Visible labels, buttons, headings, menus and other text with casing conventions. |
| [typography-details](../../typography-details/SKILL.md) | Text layout, punctuation, spacing, line breaks, truncation and localized typography. |
| [data-formatting](../../data-formatting/SKILL.md) | Displayed counts, currencies, units, dates, times, durations or relative values. |
| [date-craft](../../date-craft/SKILL.md) | Date and time input, calendars, ranges, shortcuts and natural-language date parsing. |
| [interaction-states](../../interaction-states/SKILL.md) | Interactive controls, including hover, focus, press, disabled, pending and destructive states. |
| [focus-flow](../../focus-flow/SKILL.md) | Keyboard access, focus order, shortcuts, overlays, dynamic content and focus restoration. |
| [hover-intent](../../hover-intent/SKILL.md) | Hover menus, nested submenus, hover cards and tooltip timing. |
| [perceived-speed](../../perceived-speed/SKILL.md) | Loading, skeletons, progress, optimistic updates and transitions to ready content. |
| [toast-stack](../../toast-stack/SKILL.md) | Transient notifications, queues, dismissals, actions and Undo. |
| [surface-morph](../../surface-morph/SKILL.md) | Opening and closing surfaces, including popovers, dialogs, menus and expanding cards. |
| [page-transitions](../../page-transitions/SKILL.md) | Screen changes, navigation direction, shared elements and route transitions. |
| [text-motion](../../text-motion/SKILL.md) | Changing labels, animated words, counters and rolling digits. |
| [list-motion](../../list-motion/SKILL.md) | List or grid insertions, removals, reordering, filtering and sorting. |
| [chart-motion](../../chart-motion/SKILL.md) | Charts that load, rescale, switch series, scrub or stream data. |
| [drag-physics](../../drag-physics/SKILL.md) | Dragging, swiping, momentum, snap points, sheets and release behavior. |
| [table-behaviors](../../table-behaviors/SKILL.md) | Data tables, sticky columns, sorting, selection, editing and keyboard navigation. |
| [resizable-panels](../../resizable-panels/SKILL.md) | Adjustable panels, splitters, sidebars, constraints and size persistence. |
| [editor-craft](../../editor-craft/SKILL.md) | Rich text, editor selections, slash commands and formatting controls. |
| [media-controls](../../media-controls/SKILL.md) | Media controls, timelines, playback, captions and chapter navigation. |
| [canvas-navigation](../../canvas-navigation/SKILL.md) | Navigable canvases, pan, pinch, zoom and viewport controls. |
| [marquee-select](../../marquee-select/SKILL.md) | Selection rectangles, modifiers and multi-select on grids, files or canvases. |
| [smart-guides](../../smart-guides/SKILL.md) | Object placement, snapping, alignment lines and spacing guides. |
| [cursor-craft](../../cursor-craft/SKILL.md) | Custom pointers, cursor motion, hit targets and native pointer fallback. |
| [line-illustrations](../../line-illustrations/SKILL.md) | Line art, isometric spot illustrations or related SVG sets. |
| [dimensional-icons](../../dimensional-icons/SKILL.md) | 3D icon sets, consistent materials, cutouts and icon motion. |
| [liquid-glass](../../liquid-glass/SKILL.md) | Requested or existing Liquid Glass surfaces, optical effects and legibility fallbacks. |

A date filter on a sales table needs date entry, table behavior, data formatting, control states, focus and text checks together. If it also changes chart transitions, apply chart motion too.

## Apply the matched guidance

- Keep the user's scope, platform conventions, design system, accessibility, reduced motion and existing behavior. A match requires checking the pattern. It never requires introducing a new effect, style, component, dependency or product capability. Keep optional effects off unless already used or requested.
- Use the project's existing implementation first. Resolve each helper relative to its own skill directory and quote paths. Run applicable local scans against the affected files, including relevant locales, and review findings in context. Keep demos, generated assets and diagnostic overlays out of the app unless requested.
- Only change project-wide conventions, agent instructions or persistent configuration when in scope. Never spend money, send project data to a provider or run external generators without authorization. Local checks and dry runs remain available.
- Before handoff, recheck the final diff against this table. Record the applicable skills and the checks performed for each, grouping shared evidence. Exercise the relevant states on the actual surface. For unsupported stacks use the skill's behavioral criteria manually. An empty scan or an unavailable tool does not prove success. Report missing evidence and unresolved conflicts. Do not mark skipped applicable checks verified.
