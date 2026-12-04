import { defineProvider, oauth2 } from "apps";
import { mcpHealth } from "apps/mcp";

export const url = "https://mcp.lucid.app/mcp";

export const headers = (account: { fields: { access_token: string } }) => ({
  Authorization: "Bearer " + account.fields.access_token,
});

export const provider = defineProvider({
  name: "Lucid",
  hosts: ["mcp.lucid.app"],
  auth: { oauth: oauth2({ discover: url, scopes: ["offline_access"] }) },
  health: (check) => mcpHealth(check, { url, headers: headers(check.account) }),
});
