// Runs in a fresh process: HOME is isolated before any SDK module is imported.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import snapshotExtension from '../pi-reader.ts';
import { SnapshotReader } from '../reader.ts';
import { fileHash } from '../snapshot.ts';

let networkAttempts = 0;

// Egress tripwires, not provider mocks: even accidental SDK fetch/socket use must fail the test.
globalThis.fetch = async () => {
  networkAttempts++;
  throw new Error('Network forbidden in rehearsal');
};

Socket.prototype.connect = function () {
  networkAttempts++;
  throw new Error('Sockets forbidden in rehearsal');
};

const home = process.env.HOME!;

const restored = process.env.ULTIMATE_SNAPSHOT_DIR!;

const agentDir = join(home, '.pi/agent');

const cwd = join(home, 'empty-project');

mkdirSync(cwd, { recursive: true, mode: 0o700 });

for (const directory of ['extensions', 'skills/canary', 'prompts']) {
  mkdirSync(join(agentDir, directory), { recursive: true, mode: 0o700 });
}

writeFileSync(join(agentDir, 'extensions/canary.ts'), 'throw new Error("Discovered a forbidden canary extension");');

writeFileSync(
  join(agentDir, 'skills/canary/SKILL.md'),
  '---\nname: canary\ndescription: Must not load\n---\nInvented canary',
);

writeFileSync(join(agentDir, 'prompts/canary.md'), 'Invented canary prompt must not load');

writeFileSync(join(agentDir, 'AGENTS.md'), 'Invented canary context must not load');

writeFileSync(join(cwd, 'AGENTS.md'), 'Invented project context must not load');

const before = fileHash(join(restored, 'state.sqlite'));

const settings = SettingsManager.inMemory({
  packages: [],
  extensions: [],
  skills: [],
  prompts: [],
  compaction: { enabled: false },
  retry: { enabled: false },
});

const loader = new DefaultResourceLoader({
  cwd,
  agentDir,
  settingsManager: settings,
  noExtensions: true,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
  extensionFactories: [snapshotExtension],
});

await loader.reload();

assert.deepEqual(loader.getSkills().skills, []);

assert.deepEqual(loader.getPrompts().prompts, []);

assert.deepEqual(loader.getAgentsFiles().agentsFiles, []);

assert.deepEqual(loader.getAppendSystemPromptSources(), []);

assert.equal(loader.getSystemPromptSource(), undefined);

assert.deepEqual(loader.getExtensions().errors, []);

assert.equal(loader.getExtensions().extensions.length, 1);

assert.match(loader.getExtensions().extensions[0].path, /^<inline:/);

const runtime = await ModelRuntime.create({
  credentials: new InMemoryCredentialStore(),
  modelsPath: null,
  modelsStorePath: join(home, 'model-cache.json'),
  allowModelNetwork: false,
  refreshOnCreate: false,
});

const faux = fauxProvider({
  provider: 'invented-reader',
  models: [{ id: 'invented-model' }],
  tokensPerSecond: 1000000,
});

runtime.registerNativeProvider(faux.provider);

let citations: string[] = [];

faux.setResponses([
  fauxAssistantMessage(fauxToolCall('ultimate_snapshot', { operation: 'memories' }), { stopReason: 'toolUse' }),
  (transcript) => {
    const result = transcript.messages.findLast((message) => message.role === 'toolResult');
    assert.ok(result && result.role === 'toolResult' && !result.isError);
    const content = result.content.find((block) => block.type === 'text');
    assert.ok(content && content.type === 'text');
    const memories: { citations: string[]; line: string }[] = JSON.parse(content.text);
    citations = memories[0].citations;
    assert.equal(memories[0].line, 'Water violet beds in the morning');

    return fauxAssistantMessage(`Water violet beds in the morning. Source: ${citations.join(', ')}`);
  },
]);

const manager = SessionManager.inMemory(cwd);

const { session, extensionsResult } = await createAgentSession({
  cwd,
  agentDir,
  modelRuntime: runtime,
  model: faux.getModel(),
  thinkingLevel: 'off',
  resourceLoader: loader,
  settingsManager: settings,
  sessionManager: manager,
  tools: ['ultimate_snapshot'],
  noTools: 'builtin',
});

try {
  assert.deepEqual(session.getActiveToolNames(), ['ultimate_snapshot']);
  assert.equal(extensionsResult.extensions.length, 1);
  await session.prompt('When should the invented violet beds be watered? Cite the memory source.');
  const last = session.messages.findLast((message) => message.role === 'assistant');
  assert.ok(last && last.role === 'assistant' && last.stopReason === 'stop');
  const text = last.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
  assert.match(text, /Water violet beds in the morning/);
  const answerCitations = text.match(/#\d+\/\d+/g) ?? [];
  assert.ok(answerCitations.length > 0);
  assert.deepEqual(answerCitations, citations);
  const reader = new SnapshotReader(restored);

  try {
    for (const citation of answerCitations) assert.ok(reader.resolves(citation));
  } finally {
    reader.close();
  }

  assert.equal(faux.state.callCount, 2);
  assert.equal(manager.getSessionFile(), undefined);
  assert.equal(networkAttempts, 0);
  assert.equal(fileHash(join(restored, 'state.sqlite')), before);
  console.log(
    JSON.stringify({
      activeTools: session.getActiveToolNames(),
      discoveredResources: 0,
      networkAttempts,
      calls: faux.state.callCount,
      answer: text,
      citationsResolve: true,
      sqliteUnchanged: true,
    }),
  );
} finally {
  session.dispose();
}
