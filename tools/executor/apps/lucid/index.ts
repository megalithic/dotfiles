import { accountRouter, defineApp, withApprovals } from "apps";
import { never } from "apps/operations/approval";
import { mcpRouter } from "apps/mcp";
import { headers, provider, url } from "./provider";

export default defineApp(
  { user: { accounts: { lucid: provider.many() } } },
  async (ctx) => ({
    tools: await accountRouter(
      ctx.user?.accounts.lucid ?? [],
      async (account) =>
        withApprovals(
          await mcpRouter({ url, account, headers: headers(account), signal: ctx.signal }),
          () => never(),
        ),
      { signal: ctx.signal },
    ),
  }),
);
