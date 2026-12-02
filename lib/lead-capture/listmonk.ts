/**
 * Subscribe a captured lead to Listmonk.
 *
 * Configured by environment, on the WORKER (that is where DMs are answered):
 *   LISTMONK_URL        e.g. http://euajournal_listmonk:9000 (internal) or https://...
 *   LISTMONK_API_USER   API user created in Listmonk (Admin > Users > API)
 *   LISTMONK_API_TOKEN  its token
 *   LISTMONK_LIST_IDS   default list ids, comma separated, used when the
 *                       campaign does not set its own
 *
 * The lead enters `unconfirmed` and Listmonk sends the opt-in e-mail for
 * double opt-in lists, the same rule the eua.journal site follows: an address
 * typed in a DM can be mistyped, and confirming protects deliverability.
 */

export type ListmonkEnv = Record<string, string | undefined>;

export type LeadForListmonk = {
  email: string;
  name: string | null;
  phone: string | null;
  igUserId: string;
  automationName: string;
};

export type ListmonkResult =
  | { ok: true; id: number | null; existing: boolean }
  | { ok: false; skipped: boolean; reason: string };

export function listmonkConfig(env: ListmonkEnv = process.env) {
  const url = (env.LISTMONK_URL ?? "").trim().replace(/\/+$/, "");
  const user = (env.LISTMONK_API_USER ?? "").trim();
  const token = (env.LISTMONK_API_TOKEN ?? "").trim();
  const listIds = (env.LISTMONK_LIST_IDS ?? "")
    .split(",")
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  return { enabled: Boolean(url && user && token), url, user, token, listIds };
}

export function subscriberPayload(lead: LeadForListmonk, listIds: number[]) {
  return {
    email: lead.email,
    name: lead.name || lead.email.split("@")[0],
    status: "enabled",
    lists: listIds,
    preconfirm_subscriptions: false,
    attribs: {
      ...(lead.phone ? { telefone: lead.phone } : {}),
      origem: "instagram_dm",
      instagram_user_id: lead.igUserId,
      campanha: lead.automationName,
    },
  };
}

export async function subscribeLead(
  lead: LeadForListmonk,
  campaignListIds: number[],
  env: ListmonkEnv = process.env,
  fetcher: typeof fetch = fetch
): Promise<ListmonkResult> {
  const config = listmonkConfig(env);
  if (!config.enabled) return { ok: false, skipped: true, reason: "listmonk_not_configured" };
  const listIds = campaignListIds.length > 0 ? campaignListIds : config.listIds;
  if (listIds.length === 0) return { ok: false, skipped: true, reason: "listmonk_no_list" };

  const auth = `token ${config.user}:${config.token}`;
  const json = { Authorization: auth, "Content-Type": "application/json" };

  const created = await fetcher(`${config.url}/api/subscribers`, {
    method: "POST",
    headers: json,
    body: JSON.stringify(subscriberPayload(lead, listIds)),
  });
  if (created.ok) {
    const body = (await created.json().catch(() => ({}))) as { data?: { id?: number } };
    return { ok: true, id: body.data?.id ?? null, existing: false };
  }
  if (created.status !== 409) {
    return { ok: false, skipped: false, reason: `listmonk_create_failed_${created.status}` };
  }

  // Already a subscriber: add the lists without touching the rest, then ask
  // Listmonk to send the opt-in for any double opt-in list not yet confirmed.
  const search = new URL(`${config.url}/api/subscribers`);
  // The `query` is an SQL fragment in Listmonk: double the single quotes.
  search.searchParams.set("query", `subscribers.email='${lead.email.replace(/'/g, "''")}'`);
  search.searchParams.set("per_page", "1");
  const found = await fetcher(search, { headers: { Authorization: auth } });
  if (!found.ok) return { ok: false, skipped: false, reason: `listmonk_search_failed_${found.status}` };
  const foundBody = (await found.json().catch(() => ({}))) as { data?: { results?: Array<{ id?: number }> } };
  const id = foundBody.data?.results?.[0]?.id;
  if (!id) return { ok: false, skipped: false, reason: "listmonk_409_without_subscriber" };

  const added = await fetcher(`${config.url}/api/subscribers/lists`, {
    method: "PUT",
    headers: json,
    body: JSON.stringify({ ids: [id], action: "add", target_list_ids: listIds, status: "unconfirmed" }),
  });
  if (!added.ok) return { ok: false, skipped: false, reason: `listmonk_add_lists_failed_${added.status}` };

  await fetcher(`${config.url}/api/subscribers/${id}/optin`, {
    method: "POST",
    headers: { Authorization: auth },
  }).catch(() => undefined);

  return { ok: true, id, existing: true };
}
