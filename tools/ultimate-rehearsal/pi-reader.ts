import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Value } from 'typebox/value';
import { Query, SnapshotReader } from './reader.ts';

/** Opt-in only: pi -e ./tools/ultimate-rehearsal/pi-reader.ts. Never deployed. */
export default function snapshotExtension(pi: ExtensionAPI) {
  pi.registerFlag('ultimate-snapshot-dir', {
    type: 'string',
    description: 'Verified synthetic restored snapshot directory',
  });
  pi.registerTool({
    name: 'ultimate_snapshot',
    label: 'Synthetic snapshot (read only)',
    description:
      'Read an invented local snapshot. Operations: conversations, lineage, search, memories, todos, questions. Cite the returned #conversation/entry sources. No imports, writes, or execution.',
    parameters: Query,
    execute: async (_id, input) => {
      if (!Value.Check(Query, input)) throw new Error('Invalid snapshot query');
      const configured = pi.getFlag('ultimate-snapshot-dir');
      const dir = configured || process.env.ULTIMATE_SNAPSHOT_DIR;

      if (!dir || dir === true) throw new Error('Set --ultimate-snapshot-dir or ULTIMATE_SNAPSHOT_DIR');
      const reader = new SnapshotReader(dir);

      try {
        const results = reader.query(input);

        return { content: [{ type: 'text', text: JSON.stringify(results) }], details: { results } };
      } finally {
        reader.close();
      }
    },
  });
}
