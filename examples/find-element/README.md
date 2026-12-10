# Find Element example — Runtime 0.4.0

```text
Start → Find Element → Tap → Long Press → End
```

This editable graph demonstrates binding Find's `x`/`y` outputs to both actions.
For a real app use the appropriate action; do not reuse coordinates after a Tap
navigates or moves the screen. Find searches but never taps by itself.

1. Refresh the published Backend catalog and use the matching Runtime build.
2. In Find Element choose **Pick on device**, click inside the list, select its
   container from **Elements at this point**, then **Use this container**.
   The usual picker shows crosshair, point marker, highlights and metadata.
   Both `com.example:id/list` and unqualified IDs such as `homeLazyColumn` work.
3. Select **Contains** or **Equals**, then enter the **Keyword**. Runtime checks
   text OR content description automatically. Case, accents and spaces matter.
   Both inputs support Literal, Workflow input, Node output, Flow or Run-group variable.
4. **Advanced search** contains all defaults: Down, 5 scrolls, 30000 ms total,
   100% of the safe container span, 500 ms swipe, 1000 ms delay after scroll.
   Set scrolls to 0 to inspect only the current view. No custom gesture area.
5. **Save** commits the pending config, bindings and newly created workflow inputs.
   **Discard** restores saved values. Old structured Find nodes require explicit
   **Reconfigure Find Element**; opening them does not rewrite stored data.
6. Connect success to Tap or Long Press, choose **Absolute Pixels**, then choose
   **Node output → Find Element → x/y** for X/Y. Re-find after any screen movement.

`compile-workflow.json` is the complete JSON body for authenticated
`POST /api/v1/workflow-compilation`. Replace the example container ID. Compile,
then use the returned Runtime IR with a fresh request ID and selected device in
`POST /api/v1/runs`. Example per-device inputs:

```json
{ "wantedTitle": "Phiếu A" }
```

Expected compilation: VALID, minimumRuntimeVersion 0.4.0, exact match/search config,
static containerResourceId/keyword inputs and typed NODE_OUTPUT x/y references.
A duplicate container fails; otherwise the first matching independent descendant
is returned, preferring matching children over their matching parents. The raw
text output can be empty when content description matched.

For a detail-screen filter, build this with existing nodes:

```text
Find title → Tap x/y → Check Element (wait for detail) → Read Text → Switch
                                                                 ├─ accept → action/End
                                                                 └─ reject → Back → Check Element (wait for list)
                                                                                 → Swipe → Switch → Find title
```

Read Text requires a unique visible resource ID. Publishers choose the detail
field and Switch rule. Find has no card/seller grouping, visited-item tracking,
reset-to-top or exhaustive-list guarantee. Back can reset scroll position and a
swipe can repeat/skip items. Route missing/error results deliberately; looping
back starts a fresh search budget. Test these behaviors in the target app (T32).

## Controlled checks — no device commands

```bash
npm test
npm run smoke:runtime
```

The smoke launches the resource Runtime with disposable state, compiles this
example and rejects an invalid output-bypass path. It also tests the rejected old
Find shape. Handler inventory/version alone cannot detect an obsolete 0.4.0 contract.
To check the retained sibling build directly:

```bash
npm run build:electron
node scripts/smoke-managed-runtime.mjs ../a2matex-runtime/bin/a2matex-runtime
```

Actual-app capture/scroll/tap and native Windows observations are separate T32
manual acceptance. The smoke does not contact the Backend or publish the catalog.
