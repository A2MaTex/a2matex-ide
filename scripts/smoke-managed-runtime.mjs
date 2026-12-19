import assert from 'node:assert/strict';
import { accessSync, constants, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executableName = process.platform === 'win32' ? 'a2matex-runtime.exe' : 'a2matex-runtime';
const executable = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(
      studioRoot,
      'resources',
      'runtime',
      `${process.platform}-${process.arch}`,
      executableName,
    );

accessSync(executable, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
const { RuntimeProcessManager } =
  await import('../dist-electron/electron/main/runtime/process/runtime-process-manager.js');
const { RuntimeHttpClient } =
  await import('../dist-electron/electron/main/runtime/http/runtime-http-client.js');
// Managed smoke runs must never open the developer's execution store.
const store = mkdtempSync(path.join(tmpdir(), 'a2matex-studio-runtime-smoke-'));
process.env.XDG_STATE_HOME = path.join(store, 'state');
process.env.XDG_CONFIG_HOME = path.join(store, 'config');
process.env.LOCALAPPDATA = path.join(store, 'local');
const manager = new RuntimeProcessManager({ resolveExecutable: () => executable });
const timeout = setTimeout(() => {
  process.stderr.write('Managed Runtime smoke test timed out.\n');
  process.exit(1);
}, 20_000);

try {
  await manager.ensureReady();
  const status = manager.getStatus();
  if (status.state !== 'READY') {
    throw new Error(`Expected READY Runtime status, received ${status.state}`);
  }
  const { session } = await manager.acquireReadySession();
  const client = new RuntimeHttpClient(session);
  const expectedVersion = process.env.A2MATEX_RUNTIME_VERSION ?? '0.5.0';
  assert.equal(status.runtimeVersion, expectedVersion);
  const input = {
    editorGraph: {
      schemaVersion: 1,
      entryNodeId: 'start',
      nodes: [
        {
          id: 'start',
          type: 'flow.start',
          config: {},
          bindings: {},
          errorPolicy: 'STOP',
          editor: { x: 0, y: 0 },
          postDelayMs: 0,
        },
        {
          id: 'delay',
          type: 'flow.delay',
          config: {},
          bindings: { durationMs: { kind: 'LITERAL', value: 1 } },
          errorPolicy: 'STOP',
          editor: { x: 200, y: 0 },
          postDelayMs: 1000,
        },
        {
          id: 'end',
          type: 'flow.end',
          config: {},
          bindings: {},
          errorPolicy: 'STOP',
          editor: { x: 400, y: 0 },
        },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', sourcePort: 'success', targetNodeId: 'delay' },
        { id: 'e2', sourceNodeId: 'delay', sourcePort: 'success', targetNodeId: 'end' },
      ],
    },
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  };
  const compiled = await client.compile(input);
  assert.equal(compiled.validation.status, 'VALID');
  assert.equal(compiled.runtimeIr.minimumRuntimeVersion, '0.3.0');
  assert.equal(compiled.runtimeIr.nodes.find((node) => node.id === 'delay').postDelayMs, 1000);
  assert.equal(
    Object.hasOwn(
      compiled.runtimeIr.nodes.find((node) => node.id === 'start'),
      'postDelayMs',
    ),
    false,
  );
  input.editorGraph.nodes[1].postDelayMs = 0;
  const withoutDelay = await client.compile(input);
  assert.equal(withoutDelay.validation.status, 'VALID');
  assert.equal(
    withoutDelay.runtimeIr.nodes.some((node) => Object.hasOwn(node, 'postDelayMs')),
    false,
  );
  assert.notEqual(withoutDelay.runtimeIr.minimumRuntimeVersion, '0.3.0');
  const info = await client.runtimeInfo();
  for (const type of ['android.read_text', 'android.check_element']) {
    assert.ok(
      info.supportedNodes.some((node) => node.type === type && node.runtimeHandler === type),
      `${type} handler is missing from the bundled Runtime`,
    );
  }
  // This public graph is also checked against the authoring/serializer pipeline in Vitest.
  const graph = JSON.parse(
    readFileSync(path.join(studioRoot, 'tests/fixtures/element-query-workflow.json'), 'utf8'),
  );
  const queries = await client.compile({
    editorGraph: graph,
    inputSchema: input.inputSchema,
  });
  assert.equal(queries.validation.status, 'VALID');
  assert.equal(queries.runtimeIr.minimumRuntimeVersion, '0.3.0');
  assert.equal(queries.runtimeIr.nodes.find((node) => node.id === 'read').timeoutMs, 30000);
  const check = queries.runtimeIr.nodes.find((node) => node.id === 'check');
  assert.equal(check.timeoutMs, 330000);
  assert.equal(Object.hasOwn(check.inputs, 'waitMs'), false);
  graph.nodes.find((node) => node.id === 'check').bindings.waitMs = { kind: 'LITERAL', value: 0 };
  const explicitZero = await client.compile({
    editorGraph: graph,
    inputSchema: input.inputSchema,
  });
  assert.equal(explicitZero.validation.status, 'VALID');
  assert.deepEqual(explicitZero.runtimeIr.nodes.find((node) => node.id === 'check').inputs.waitMs, {
    source: 'LITERAL',
    value: 0,
  });
  const targeting = JSON.parse(
    readFileSync(path.join(studioRoot, 'tests/fixtures/dynamic-targeting-workflow.json'), 'utf8'),
  );
  const dynamic = await client.compile({
    editorGraph: targeting.editorGraph,
    inputSchema: targeting.inputSchema,
  });
  assert.equal(dynamic.validation.status, 'VALID');
  assert.equal(dynamic.runtimeIr.minimumRuntimeVersion, '0.4.0');
  const tap = dynamic.runtimeIr.nodes.find((node) => node.id === 'target');
  assert.deepEqual(tap.inputs.x, {
    source: 'NODE_OUTPUT',
    nodeId: 'producer',
    field: 'durationMs',
  });
  assert.deepEqual(tap.inputs.y, { source: 'WORKFLOW_INPUT', inputName: 'tapY' });
  const literalGraph = structuredClone(targeting.editorGraph);
  literalGraph.nodes.find((node) => node.id === 'target').bindings = {
    x: { kind: 'LITERAL', value: 200 },
    y: { kind: 'LITERAL', value: 450 },
  };
  const literalTarget = await client.compile({
    editorGraph: literalGraph,
    inputSchema: targeting.inputSchema,
  });
  assert.equal(literalTarget.validation.status, 'VALID');
  assert.equal(literalTarget.runtimeIr.minimumRuntimeVersion, '0.1.0');
  const invalidSchema = structuredClone(targeting.inputSchema);
  invalidSchema.properties.tapY.type = 'number';
  const incompatibleTarget = await client.compile({
    editorGraph: targeting.editorGraph,
    inputSchema: invalidSchema,
  });
  assert.equal(incompatibleTarget.validation.status, 'INVALID');
  assert.ok(
    incompatibleTarget.validation.errors.some(
      (issue) => issue.code === 'NODE_VALUE_BINDING_INVALID',
    ),
  );
  const findExample = JSON.parse(
    readFileSync(path.join(studioRoot, 'examples/find-item/compile-workflow.json'), 'utf8'),
  );
  assert.ok(
    info.supportedNodes.some((node) => node.type === 'android.find_item'),
    'Selected Runtime binary lacks android.find_item. Use a current Runtime build; version 0.4.0 alone does not prove handler support.',
  );
  const findCompiled = await client.compile(findExample);
  assert.equal(
    findCompiled.validation.status,
    'VALID',
    JSON.stringify(findCompiled.validation.errors),
  );
  assert.equal(findCompiled.runtimeIr.minimumRuntimeVersion, '0.4.0');
  const findSource = findExample.editorGraph.nodes.find(
    (node) => node.type === 'android.find_item',
  );
  const findNode = findCompiled.runtimeIr.nodes.find((node) => node.id === findSource.id);
  assert.deepEqual(findNode.config, findSource.config);
  assert.deepEqual(findNode.inputs.keyword, { source: 'WORKFLOW_INPUT', inputName: 'wantedTitle' });
  assert.deepEqual(findNode.inputs.containerResourceId, {
    source: 'LITERAL',
    value: 'com.example:id/list',
  });
  for (const type of ['android.tap', 'android.long_press']) {
    const action = findCompiled.runtimeIr.nodes.find((node) => node.type === type);
    for (const field of ['x', 'y'])
      assert.deepEqual(action.inputs[field], {
        source: 'NODE_OUTPUT',
        nodeId: findSource.id,
        field,
      });
  }
  // The same raw ID must compile through both query nodes, both actions and Find.
  for (const resourceId of ['android:id/button1', 'homeLazyColumn', '  Tiếng Việt 🐱  ']) {
    const queryGraph = structuredClone(graph);
    for (const node of queryGraph.nodes) {
      if (node.type === 'android.read_text' || node.type === 'android.check_element')
        node.bindings.selector_id = { kind: 'LITERAL', value: resourceId };
    }
    const queryResult = await client.compile({
      editorGraph: queryGraph,
      inputSchema: input.inputSchema,
    });
    assert.equal(
      queryResult.validation.status,
      'VALID',
      JSON.stringify(queryResult.validation.errors),
    );
    for (const node of queryResult.runtimeIr.nodes) {
      if (node.type === 'android.read_text' || node.type === 'android.check_element')
        assert.deepEqual(node.inputs.selector_id, { source: 'LITERAL', value: resourceId });
    }
    const actionGraph = structuredClone(findExample);
    for (const node of actionGraph.editorGraph.nodes) {
      if (node.type === 'android.find_item')
        node.bindings.containerResourceId = { kind: 'LITERAL', value: resourceId };
      if (node.type === 'android.tap' || node.type === 'android.long_press') {
        const duration = node.bindings.durationMs;
        node.config = { targetMode: 'SELECTOR_ID' };
        node.bindings = {
          selector_id: { kind: 'LITERAL', value: resourceId },
          ...(duration ? { durationMs: duration } : {}),
        };
      }
    }
    const actionResult = await client.compile(actionGraph);
    assert.equal(
      actionResult.validation.status,
      'VALID',
      JSON.stringify(actionResult.validation.errors),
    );
    for (const node of actionResult.runtimeIr.nodes) {
      const field = node.type === 'android.find_item' ? 'containerResourceId' : 'selector_id';
      if (node.inputs[field])
        assert.deepEqual(node.inputs[field], { source: 'LITERAL', value: resourceId });
    }
  }
  const oldFind = structuredClone(findExample);
  oldFind.editorGraph.nodes.find((node) => node.id === findSource.id).config = {
    container: { steps: [] },
    item: { steps: [] },
    conditions: [],
    target: { kind: 'SELF' },
    matchPolicy: 'FIRST',
    search: findSource.config.search,
  };
  const rejectedOldFind = await client.compile(oldFind);
  assert.equal(rejectedOldFind.validation.status, 'INVALID');
  assert.ok(
    rejectedOldFind.validation.errors.some((issue) => issue.code === 'NODE_CONFIG_INVALID'),
  );
  const bypass = structuredClone(findExample);
  bypass.editorGraph.nodes.find((node) => node.id === findSource.id).errorPolicy = 'ERROR_BRANCH';
  bypass.editorGraph.edges.push({
    id: 'find-bypass',
    sourceNodeId: findSource.id,
    sourcePort: 'error',
    targetNodeId: bypass.editorGraph.nodes.find((node) => node.type === 'android.tap').id,
  });
  const rejectedBypass = await client.compile(bypass);
  assert.equal(rejectedBypass.validation.status, 'INVALID');
  assert.ok(
    rejectedBypass.validation.errors.some((issue) => issue.code === 'NODE_VALUE_BINDING_INVALID'),
  );
  const httpInfo = await client.runtimeInfo();
  assert.ok(
    httpInfo.supportedNodes.some(
      (node) =>
        node.type === 'network.http.request' && node.runtimeHandler === 'network.http.request',
    ),
    'Bundled Runtime must include the executable T38 handler',
  );
  const httpExamples = JSON.parse(
    readFileSync(path.join(studioRoot, 'tests', 'fixtures', 'call-api-workflows.json'), 'utf8'),
  );
  for (const example of httpExamples) {
    const result = await client.compile({
      editorGraph: example.editorGraph,
      inputSchema: example.inputSchema,
    });
    assert.equal(
      result.validation.status,
      'VALID',
      `${example.name}: ${JSON.stringify(result.validation.errors)}`,
    );
    assert.equal(result.runtimeIr.minimumRuntimeVersion, '0.4.0');
    assert.ok(result.runtimeIr.requiredCapabilities.includes('network.http.request'));
    assert.ok(result.runtimeIr.networkRequirements.destinations.length > 0);
    const requestNode = result.runtimeIr.nodes.find((node) => node.type === 'network.http.request');
    assert.equal(requestNode.retryPolicy.maxAttempts, 1);
  }
  const variableFixture = JSON.parse(
    readFileSync(
      path.join(studioRoot, 'tests', 'fixtures', 'set-variable-operations-parity.json'),
      'utf8',
    ),
  );
  for (const example of variableFixture.cases.filter((example) => !example.definitionOverrides)) {
    const graph = structuredClone(variableFixture.editorGraph);
    for (const [id, override] of Object.entries(example.nodeOverrides ?? {})) {
      Object.assign(
        graph.nodes.find((node) => node.id === id),
        override,
      );
    }
    const result = await client.compile({
      editorGraph: graph,
      inputSchema: variableFixture.inputSchema,
    });
    assert.equal(
      result.validation.status,
      example.valid ? 'VALID' : 'INVALID',
      `${example.name}: ${JSON.stringify(result.validation.errors)}`,
    );
    if (!example.valid) continue;
    assert.equal(result.runtimeIr.minimumRuntimeVersion, '0.5.0');
    const source = graph.nodes.find((node) => node.id === 'set');
    const compiled = result.runtimeIr.nodes.find((node) => node.id === source.id);
    assert.deepEqual(compiled.config, source.config, example.name);
    assert.deepEqual(
      compiled.inputs,
      Object.fromEntries(
        Object.entries(source.bindings).map(([key, { kind, ...value }]) => [
          key,
          { source: kind, ...value },
        ]),
      ),
      example.name,
    );
  }
  // Compilation and runtime-info only: never POST /runs or contact the configured receiver.
  process.stdout.write(
    `Managed Runtime ${status.runtimeVersion} is ready on ${process.platform}; post-delay, typed query/dynamic targeting and Find Item action binding compilation, cross-node qualified/unqualified resource IDs, literal version floor invalid-source/old-Find-shape/bypass rejection, Call API JSON/form/multipart/token-chain and Set Variable operation/binding/invalid-input compilation passed.\n`,
  );
} finally {
  try {
    await manager.shutdown();
  } finally {
    clearTimeout(timeout);
    rmSync(store, { recursive: true, force: true });
  }
}
