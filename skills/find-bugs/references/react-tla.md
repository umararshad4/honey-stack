# React behavior checks

Use this workflow for React QA, test requests and `find-bugs`. Follow the [upstream skill](https://github.com/kitten/react-tla/blob/cd81ba3b2bd58447dde2a1a6c710da5f018e6a9e/skills/react-tla/SKILL.md) shipped with the installed version. The command below prints its local path. Use this guide to select the relevant sections.

## 1. Identify the behavior and prepare the tools

Read the target package, component or hook, state owners, tests and lockfile. Name the React and renderer versions, mode, ordered inputs, bounds and what a user must see. Identify the observation point before comparing implementations. A final value can hide a missing intermediate publication.

Run `honey react-tla` from the app or pass `--cwd <app-directory>`. With only the plugin installed, substitute `python3 <plugin-root>/bin/honey` for `honey`. This joins any setup already started by Honey or prepares a locked, separate consumer with Node 22+, React and React DOM 19.3.1, TypeScript 6.0.3 and `@0no-co/react-tla` 0.0.1. For offline or no-install requests and incidental background edits use `--offline` on **each** command. Honor paused automation, explicit test scope and restrictions on running tools. Continue ordinary project tests and QA if unavailable. Report the missing coverage.

Read the returned `guide`. Record the package version, full revision and separate React source pin. In the printed `consumer` directory, confirm the runtime via `node -p "require('react/package.json').version"` and the library revision via `node --input-type=module -e "import {reactTlaRevision} from '@0no-co/react-tla'; console.log(reactTlaRevision())"`. If metadata is absent, follow upstream release matching instructions. Retain unknown-revision warnings. Leave `TLA_CHECKER` unset so Everystate runs the model checks. The JS/TS checker used elsewhere in Honey is a separate package.

## 2. Select and run the relevant check

Use the API, rule or property closest to the behavior. The examples below demonstrate different operations. Select the matching ones and use absolute paths for reports outside the shared cache.

```sh
honey react-tla -- find useSyncExternalStore --json
honey react-tla -- explain 'SelectorStore#FreshSelection' --walk
honey react-tla -- check --list
honey react-tla -- check --only l5/library-contracts/SelectorStore.alt.cfg
honey react-tla -- conformance --source release --mode development --host mutation --leaf strict-mode --strict
```

- `find`, `explain` and listing commands read existing information. Follow the walk to a runnable configuration. Read the expected outcome, verdict, bounds, exclusions and any ruling's status and disposition. A matching fixture may deliberately expect a violation.
- Run at least one applicable fresh check and connect it to the user's behavior. For a React runtime question, select the actual host, leaf, mode and build. For an absolute `--report` path, inspect each check in the saved reports, including allowed failures, skips, witness counts and drift. The strict release check for generated update-queue cases requires a React build unless using an adapter. For webpack Flight replay install matching `react-server-dom-webpack@19.3.1` only in a separate authorized consumer. Investigate unexpected rows by their proof key. Release conformance tests the isolated runtime. A source pin, custom adapter, React Native host or Flight replay requires the corresponding artifacts and upstream instructions. Never substitute a different runtime silently.
- For app QA, reproduce the relevant sequence against the app's actual renderer or test harness. Compare visible output, state and cleanup to an independent expectation. Use the app's existing tests and browser evidence alongside the model. Match the app's version and environment before transferring a conclusion. If no relevant profile exists, model the behavior below or report the gap. Avoid running unrelated fixtures just to get a pass.

## 3. Choose the evidence that supports the claim

Read the matching section in the installed guide and its linked files under the package. Work in an isolated scratch consumer with access to the pinned dependencies. Keep generated scripts and app code out of the shared checker directory. Use `node --input-type=module` on stdin from the printed consumer directory for short isolated models.

- **Hooks, transitions and stores.** Use the supplied React instance throughout `captureReleaseTrace` or `captureReleaseTraceAsync`. Label inputs, keep raw frames, observe pending, rollback and completion, and drain after each input. For hook order vary one argument in both directions, also across remounts. For stores, check first publication and later repair separately. Use `replayStoreTrace` with an independent projection, preserve original rows, version, codec and events, and require rejection of a tampered trace. For Suspense or queues follow the respective replay instructions. A pending state cannot establish progress.
- **Refactors.** Use separate roots, the same ordered inputs and a verified reference. Compare every publication and settled output separately in both directions. Report the earliest observed divergence and retain its trace. Check completion separately. See `examples/check-rewrite.mjs`.
- **New app or library models.** Map each branch to a bounded action and observable property. Use public contracts and admitted relations. Stage independent pristine, fault and reachability runs with `stageProfile`, resolve dependencies with `moduleLibraries` and check via `checkModule`. Audit the caller and local helpers with `auditPublicBoundary`. Justify every premise. Require a clean control, a fault violating only its intended property per rule, and a negated reachability witness with at least two states. Grade original results with `consumerVerdict`, including `pristineConfig` and a justification in `declaredPremises` for every required premise. Pass the original accepted replay and a per-property `replayMapping`. Check `claim.traceOrigin`, artifact revision and projection. Retain caveats, notices, non-guarantees, trace origin and per-property correspondence warnings. See `examples/check-store-consumer.mjs`.
- **Interacting models.** Use a joint profile or `checkIntegration` for shared executions. Model all allowed interleavings, service and handoffs. Require completion of the search, coverage, no missing obligations or unexpected deadlocks, and a passing verdict. Separate checks cannot prove ordering on one execution.

## 4. Report

Use **checked at bounds** for successful model checks. Name property, configuration, inputs, projection, assumptions and exclusions. Separate recorded evidence, freshly checked models, isolated release results and actual app reproduction. Include failing steps, impact, file and line, recommended change and regression coverage. Never attribute an expected counterexample or an unrelated React ruling to the user's app.
