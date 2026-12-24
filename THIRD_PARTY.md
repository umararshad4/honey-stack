# Third-party sources

honey-stack distills ideas and text from the projects below and vendors some upstream files. Each skill's `metadata.sources` frontmatter identifies its sources. License texts are in `licenses/` or alongside the vendored skill.

| Project | Version used | URL | License | Copyright |
|---|---|---|---|---|
| Superpowers | 7.0.0 | https://github.com/obra/superpowers | MIT (`licenses/superpowers.MIT`) | Jesse Vincent |
| Ponytail | 4.7.0 / 5.3.2 | https://github.com/DietrichGebert/ponytail | MIT (`licenses/ponytail.MIT`) | DietrichGebert |
| Matt Pocock skills | 2026-08 snapshot; workflow additions at `4ae2317ddb22b046e26455e4f9c9b3aaaf62212d` | https://github.com/mattpocock/skills | MIT (`licenses/mattpocock-skills.MIT`) | Matt Pocock |
| pstack | 0.15.25; workflow additions at `4dd1d05818d19792e7cd6e818f1667f95f7e1dbe` | https://github.com/cursor/plugins/tree/main/pstack | MIT (`licenses/pstack.MIT`) | Lauren Tan |
| gstack | 1.60.1.0 | https://github.com/garrytan/gstack | MIT (`licenses/gstack.MIT`) | Garry Tan |
| skill-creator | d4226d0 | https://github.com/anthropics/skills | Apache-2.0 (`licenses/skill-creator.Apache-2.0`); modified | Anthropic |
| REA (reverse-engineer-anything) — vendored in skills/reverse-engineer/references/rea/ @ 39275420 | v6.7.0 | https://github.com/morluto/rea | MIT (`licenses/rea.MIT`) | morluto |
| MCT toolkit | 3.2.0 | https://github.com/umararshad4/skills-hub | the author's own | King Umar |
| Emil Kowalski skills (`aiforui.dev/skills`) — vendored in `skills/frontend/references/aiforui/` @ `64eb3deb` | `64eb3deb` (2026-11-15) | https://github.com/emilkowalski/skills | MIT (`licenses/emilkowalski-skills.MIT`, `skills/frontend/references/aiforui/LICENSE`); entry filenames adapted to `GUIDE.md` | Emil Kowalski |
| [Batu’s 27 design skills](skills/frontend/references/batu.md) | `13b8cc03` | https://github.com/batuhankarasakal/Skills/tree/13b8cc03768e03fa30c6b4f65ff233ab5667dac5/skills | MIT ([license](skills/ux-writing/LICENSE)), adapted invocation metadata, scope, helper paths, module loading and `<Trans>` extraction | Batuhan Karasakal |
| Stageshow | 8020574 | https://github.com/benjitaylor/skills/tree/802057409787133703c56001080169e347305572/stageshow | MIT (`skills/stageshow/LICENSE`); third-party assets have separate terms in `skills/stageshow/NOTICE.md` | Benji Taylor and asset owners |
| e2e (TesterArmy) | 1d671f6 (2026-11-01) | https://github.com/tester-army/e2e | Apache-2.0; skill entry filenames adapted (`skills/qa/references/tester-army/LICENSE`, `NOTICE`) | TesterArmy, Inc. |

The `find-bugs` workflow draws on [TLA-ts guidance](https://github.com/aidenybai/tla-ts/blob/4ea69991002dead65383e46f5451d5dadd971306/skills/tla/SKILL.md) by Aiden Bai. Honey ships its own integration. The optional `tla` package is distributed separately under its [upstream license](https://github.com/aidenybai/tla-ts/blob/4ea69991002dead65383e46f5451d5dadd971306/LICENSE).

The React workflow follows [react-tla's consumer guide](https://github.com/kitten/react-tla/blob/cd81ba3b2bd58447dde2a1a6c710da5f018e6a9e/skills/react-tla/SKILL.md) by Phil Pluckthun. Honey fetches `@0no-co/react-tla@0.0.1` separately on demand under its [MIT license](https://github.com/kitten/react-tla/blob/cd81ba3b2bd58447dde2a1a6c710da5f018e6a9e/LICENSE).

The standalone Super Animation demo embeds the [Inter font](https://github.com/rsms/inter). The Inter Project Authors’ copyright notice and SIL Open Font License 1.1 are included in the HTML.

Research that shaped RSI, credited for the ideas only: ACE (arXiv 2510.04618), TRACE (2606.13174), Dynamic Cheatsheet (2504.07952), Learning on the Job (2607.22157), SkillsBench (2602.12670), Every's compound-engineering `ce-compound`, Lance Martin's Claude Diary, claude-reflect and Hermes Agent's curator.
