import { describe, expect, it, vi } from "vitest";
import {
  advance,
  DEFAULT_PROMPTS,
  GIVE_UP_MESSAGE,
  isOpen,
  parseEmail,
  parseName,
  parsePhone,
  readCountry,
  readPhone,
  COUNTRY_QUESTION,
  RETRY_MESSAGES,
  type CaptureState,
} from "../lib/lead-capture/flow";
import { listmonkConfig, subscribeLead, subscriberPayload } from "../lib/lead-capture/listmonk";

const state = (s: Partial<CaptureState>): CaptureState => ({
  step: "EMAIL",
  invalidAttempts: 0,
  email: null,
  name: null,
  phone: null,
  ...s,
});

describe("parseEmail", () => {
  it("finds the e-mail inside a sentence and lowercases it", () => {
    expect(parseEmail("meu email é Ana.Souza@Gmail.com.")).toBe("ana.souza@gmail.com");
    expect(parseEmail("  joao+news@empresa.com.br ")).toBe("joao+news@empresa.com.br");
  });
  it("refuses what is not an e-mail", () => {
    expect(parseEmail("NEWS")).toBeNull();
    expect(parseEmail("ana@gmail")).toBeNull();
    expect(parseEmail("ana gmail.com")).toBeNull();
  });
});

describe("parseName", () => {
  it("keeps the name and drops the lead-in", () => {
    expect(parseName("Ana Souza")).toBe("Ana Souza");
    expect(parseName("meu nome é João  Pedro.")).toBe("João Pedro");
    expect(parseName("me chamo Zé")).toBe("Zé");
  });
  it("refuses e-mail, numbers and one letter", () => {
    expect(parseName("ana@gmail.com")).toBeNull();
    expect(parseName("11987654321")).toBeNull();
    expect(parseName("a")).toBeNull();
  });
});

describe("parsePhone", () => {
  it("normalizes a Brazilian mobile and keeps an explicit country code", () => {
    expect(parsePhone("(11) 98765-4321")).toBe("+5511987654321");
    expect(parsePhone("+1 (305) 555-0123")).toBe("+13055550123");
    expect(parsePhone("55 21 99876 5432")).toBe("+5521998765432");
  });
  it("puts the country on US numbers typed without +1", () => {
    expect(parsePhone("305 555 0123")).toBe("+13055550123");
    expect(parsePhone("(646) 555-1234")).toBe("+16465551234");
    expect(parsePhone("1 305 555 0123")).toBe("+13055550123");
    expect(parsePhone("1-917-555-1234")).toBe("+19175551234");
  });

  it("tells a Brazilian mobile from a US number with the 1", () => {
    expect(parsePhone("11 98765-4321")).toBe("+5511987654321");
    expect(parsePhone("19 99876-5432")).toBe("+5519998765432");
  });

  it("puts +55 on a Brazilian landline that cannot be American", () => {
    // Area 11 cannot start a US number.
    expect(parsePhone("11 3456-7890")).toBe("+551134567890");
  });

  it("asks the country when a number fits both Brazil and the US", () => {
    // Rio landline 21 2555-1234 and New York-ish 212-555-1234 share the digits.
    expect(readPhone("21 2555 1234")).toEqual({ kind: "ambiguous", digits: "2125551234" });
    expect(parsePhone("21 2555 1234")).toBeUndefined();
  });

  it("needs the + for any other country", () => {
    expect(parsePhone("+44 20 7946 0958")).toBe("+442079460958");
    expect(parsePhone("44 20 7946 0958")).toBeUndefined();
  });
  it("accepts skip, refuses garbage", () => {
    expect(parsePhone("pular")).toBeNull();
    expect(parsePhone("Não")).toBeNull();
    expect(parsePhone("1234")).toBeUndefined();
    expect(parsePhone("meu número é segredo 123")).toBeUndefined();
  });
});

describe("advance", () => {
  it("walks name, e-mail and phone, and completes", () => {
    const a = advance(state({ step: "NAME" }), "pode me chamar de Ana", DEFAULT_PROMPTS);
    expect(a).toEqual({ update: { name: "Ana", step: "EMAIL", invalidAttempts: 0 }, reply: DEFAULT_PROMPTS.email, completed: false });
    const b = advance(state({ step: "EMAIL", name: "Ana" }), "ana@gmail.com", DEFAULT_PROMPTS);
    expect(b.update).toEqual({ email: "ana@gmail.com", step: "PHONE", invalidAttempts: 0 });
    expect(b.reply).toBe(DEFAULT_PROMPTS.phone);
    const c = advance(state({ step: "PHONE", email: "ana@gmail.com", name: "Ana" }), "11 98765 4321", DEFAULT_PROMPTS);
    expect(c).toEqual({ update: { phone: "+5511987654321", step: "DONE", invalidAttempts: 0 }, reply: null, completed: true });
  });

  it("fixes the case of a name typed all lower or all upper", () => {
    expect(parseName("ana maria da silva")).toBe("Ana Maria da Silva");
    expect(parseName("JOÃO")).toBe("João");
    expect(parseName("McKenzie")).toBe("McKenzie");
  });

  it("an ambiguous number asks Brasil or EUA, and the answer sets the country", () => {
    const a = advance(state({ step: "PHONE", email: "ana@gmail.com", name: "Ana" }), "21 2555-1234", DEFAULT_PROMPTS);
    expect(a).toEqual({ update: { phone: "2125551234", step: "PHONE_COUNTRY", invalidAttempts: 0 }, reply: COUNTRY_QUESTION, completed: false });
    const us = advance(state({ step: "PHONE_COUNTRY", phone: "2125551234" }), "EUA", DEFAULT_PROMPTS);
    expect(us).toEqual({ update: { phone: "+12125551234", step: "DONE", invalidAttempts: 0 }, reply: null, completed: true });
    const br = advance(state({ step: "PHONE_COUNTRY", phone: "2125551234" }), "do Brasil 🇧🇷", DEFAULT_PROMPTS);
    expect(br.update.phone).toBe("+552125551234");
    const again = advance(state({ step: "PHONE_COUNTRY", phone: "2125551234" }), "sei la", DEFAULT_PROMPTS);
    expect(again.reply).toBe(RETRY_MESSAGES.PHONE_COUNTRY);
  });

  it("reads the country answer in several forms", () => {
    expect(readCountry("Brasil")).toBe("BR");
    expect(readCountry("é do brasil")).toBe("BR");
    expect(readCountry("🇺🇸")).toBe("US");
    expect(readCountry("Estados Unidos")).toBe("US");
    expect(readCountry("usa")).toBe("US");
    expect(readCountry("talvez")).toBeNull();
  });

  it("the phone prompt never offers a skip", () => {
    expect(DEFAULT_PROMPTS.phone.toLowerCase()).not.toContain("pular");
    expect(RETRY_MESSAGES.PHONE.toLowerCase()).not.toContain("pular");
  });

  it("an unreadable phone on the last try still subscribes with name and e-mail", () => {
    const c = advance(state({ step: "PHONE", email: "ana@gmail.com", name: "Ana", invalidAttempts: 2 }), "sei lá", DEFAULT_PROMPTS);
    expect(c).toEqual({ update: { phone: null, step: "DONE", invalidAttempts: 0 }, reply: null, completed: true });
  });

  it("completes without phone when the person skips", () => {
    const c = advance(state({ step: "PHONE" }), "pular", DEFAULT_PROMPTS);
    expect(c.completed).toBe(true);
    expect(c.update.phone).toBeNull();
  });

  it("asks again on a bad answer and gives up on the third", () => {
    const first = advance(state({}), "NEWS", DEFAULT_PROMPTS);
    expect(first).toEqual({ update: { invalidAttempts: 1 }, reply: RETRY_MESSAGES.EMAIL, completed: false });
    const third = advance(state({ invalidAttempts: 2 }), "não sei", DEFAULT_PROMPTS);
    expect(third).toEqual({ update: { step: "ABANDONED", invalidAttempts: 3 }, reply: GIVE_UP_MESSAGE, completed: false });
  });

  it("does nothing on a closed conversation", () => {
    expect(advance(state({ step: "DONE" }), "ana@gmail.com", DEFAULT_PROMPTS)).toEqual({ update: {}, reply: null, completed: false });
  });
});

describe("isOpen", () => {
  const now = new Date("2026-12-02T12:00:00Z");
  it("is open while waiting and inside 24 hours", () => {
    expect(isOpen({ step: "NAME", updatedAt: new Date("2026-12-02T01:00:00Z") }, now)).toBe(true);
    expect(isOpen({ step: "NAME", updatedAt: new Date("2026-12-01T11:00:00Z") }, now)).toBe(false);
    expect(isOpen({ step: "DONE", updatedAt: now }, now)).toBe(false);
  });
});

const ENV = { LISTMONK_URL: "http://listmonk:9000/", LISTMONK_API_USER: "api", LISTMONK_API_TOKEN: "t0k", LISTMONK_LIST_IDS: "3" };
const LEAD = { email: "ana@gmail.com", name: "Ana", phone: "+5511987654321", igUserId: "ig1", automationName: "NEWS" };
const resp = (status: number, body: unknown = {}) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

describe("Listmonk", () => {
  it("reads the config and builds the subscriber", () => {
    expect(listmonkConfig(ENV)).toMatchObject({ enabled: true, url: "http://listmonk:9000", listIds: [3] });
    expect(listmonkConfig({}).enabled).toBe(false);
    expect(subscriberPayload(LEAD, [3])).toEqual({
      email: "ana@gmail.com",
      name: "Ana",
      status: "enabled",
      lists: [3],
      preconfirm_subscriptions: true,
      attribs: { telefone: "+5511987654321", origem: "instagram_dm", instagram_user_id: "ig1", campanha: "NEWS" },
    });
  });

  it("creates the subscriber on the campaign lists, or the default", async () => {
    const fetcher = vi.fn().mockResolvedValue(resp(200, { data: { id: 42 } }));
    expect(await subscribeLead(LEAD, [], ENV, fetcher)).toEqual({ ok: true, id: 42, existing: false });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("http://listmonk:9000/api/subscribers");
    expect(init.headers.Authorization).toBe("token api:t0k");
    expect(JSON.parse(init.body).lists).toEqual([3]);
    await subscribeLead(LEAD, [7], ENV, fetcher);
    expect(JSON.parse(fetcher.mock.calls[1][1].body).lists).toEqual([7]);
  });

  it("adds an existing subscriber to the lists, confirmed, with no opt-in e-mail", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(resp(409))
      .mockResolvedValueOnce(resp(200, { data: { results: [{ id: 9 }] } }))
      .mockResolvedValueOnce(resp(200))
      .mockResolvedValueOnce(resp(200));
    expect(await subscribeLead(LEAD, [3], ENV, fetcher)).toEqual({ ok: true, id: 9, existing: true });
    expect(String(fetcher.mock.calls[1][0])).toContain("subscribers.email%3D%27ana%40gmail.com%27");
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ ids: [9], action: "add", target_list_ids: [3], status: "confirmed" });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("says why it did not subscribe", async () => {
    expect(await subscribeLead(LEAD, [], {}, vi.fn())).toEqual({ ok: false, skipped: true, reason: "listmonk_not_configured" });
    expect(await subscribeLead(LEAD, [], { ...ENV, LISTMONK_LIST_IDS: "" }, vi.fn())).toEqual({ ok: false, skipped: true, reason: "listmonk_no_list" });
    expect(await subscribeLead(LEAD, [3], ENV, vi.fn().mockResolvedValue(resp(500)))).toEqual({ ok: false, skipped: false, reason: "listmonk_create_failed_500" });
  });
});
