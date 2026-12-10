# MosAIQ visual reference

The PM portal is the visual baseline for a separate legacy product. Inside MosAIQ, match the shell of the portal being edited. Use the values below as the starting palette. Read the target project’s shared layout and theme before mapping these roles. The rendered PM components contain brand decisions beyond the generic Tailwind primary and sidebar tokens.

| Role | PM implementation |
| --- | --- |
| Application shell | Gray-50 canvas, white content surfaces and sticky white header. Desktop navigation occupies a 220 px grid column, collapsing to 56 px. The main content area owns vertical scrolling. Preserve the target’s established mobile drawer or navigation. |
| Sidebar | Near-black #000408 rail. Active item uses #F5F5F5 with #000408 ink. Resting text is white, with lower-opacity icons. Expanded rows are 40 px high with 12 px horizontal padding, 12 px gap, 10 px corners, 16 px icons and 14 px medium labels. Collapsed buttons are 32 px square. |
| Type and hierarchy | Inter, then Arial or a system sans fallback. Header titles use 15 px semibold. Use #081F40 for strong text, #384A65 for body text and #526279 for secondary labels. Compact analytical tables use 12 px text. Preserve the target’s reading hierarchy and use tabular digits for animated metrics. |
| Actions and selection | Header actions use #00AB7D and sidebar count badges use #009E74. Analytics links use #16845C. A light segmented control can use a #FAFBFB track, #ECECEE border and a white selected segment with navy text and a small shadow. Map colors by role. For a new small-text action, check the actual text/fill contrast and use a darker green pairing where needed. |
| Surfaces and charts | White panels, quiet #ECECEE or #E4E9EF rules, 8 px controls, restrained elevation on menus and selected segments. Preserve chart-series meanings. The client analytics screen uses #1558E8, #FFA600 and #F24343 for distinct series and a separate green scale for its heatmap. |

Start with the shell, typography and shared components. Within an unrelated app retain its logo, page names, domain status meanings and user data. Apply the reel’s moving highlight in the **surface’s selected color**. This makes it pale in the PM rail and white on the segmented-control track. The reel’s orange belongs to the source artwork.
