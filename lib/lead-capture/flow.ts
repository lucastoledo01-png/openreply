/**
 * Lead capture inside the DM: the pure part. Given where a conversation
 * stands and what the user just typed, decide what to store and what to say
 * next. No database and no network here, so every branch is unit-tested.
 *
 * The order is fixed: name first (an easy question, and it lets every next
 * message greet the person by name), then e-mail, then phone. The phone is
 * asked for without offering a skip, but a person who cannot give a valid one
 * after the attempts run out is still subscribed with name and e-mail: losing
 * a lead who already gave the address would be the worse outcome.
 */

export type LeadStep = "EMAIL" | "NAME" | "PHONE" | "PHONE_COUNTRY" | "DONE" | "ABANDONED";

export const OPEN_STEPS: readonly LeadStep[] = ["NAME", "EMAIL", "PHONE", "PHONE_COUNTRY"];

/** Where every conversation starts. */
export const FIRST_STEP: LeadStep = "NAME";

/** Invalid answers tolerated on one step before the conversation gives up. */
export const MAX_INVALID_ATTEMPTS = 3;

/** A conversation untouched for this long is stale: Instagram's window is closed. */
export const CAPTURE_TTL_MS = 24 * 60 * 60 * 1000;

export type LeadPrompts = {
  email: string;
  name: string;
  phone: string;
};

export const DEFAULT_PROMPTS: LeadPrompts = {
  name: "Boa! Como você prefere ser chamado?",
  email: "Prazer, {first_name}! Qual e-mail você quer cadastrar para receber a newsletter?",
  phone: "Por último, qual é seu WhatsApp com DDD?",
};

export const RETRY_MESSAGES: Record<"EMAIL" | "NAME" | "PHONE" | "PHONE_COUNTRY", string> = {
  EMAIL: "Esse e-mail não parece certo. Pode mandar de novo? Exemplo: nome@gmail.com",
  NAME: "Me diz só o seu nome, por favor.",
  PHONE: "Não consegui ler esse número. Manda com DDD, só os números. Se não for do Brasil nem dos EUA, comece com + e o código do país.",
  PHONE_COUNTRY: "Me responde só Brasil ou EUA, por favor.",
};

export const GIVE_UP_MESSAGE = "Sem problema! Quando quiser se cadastrar, é só comentar de novo no post.";

export function promptsFor(automation: {
  leadCaptureEmailPrompt?: string | null;
  leadCaptureNamePrompt?: string | null;
  leadCapturePhonePrompt?: string | null;
}): LeadPrompts {
  return {
    email: automation.leadCaptureEmailPrompt?.trim() || DEFAULT_PROMPTS.email,
    name: automation.leadCaptureNamePrompt?.trim() || DEFAULT_PROMPTS.name,
    phone: automation.leadCapturePhonePrompt?.trim() || DEFAULT_PROMPTS.phone,
  };
}

const EMAIL_IN_TEXT = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/i;

/** The e-mail inside the message ("meu email é Ana@Gmail.com" works), lowercased. */
export function parseEmail(text: string): string | null {
  const match = text.match(EMAIL_IN_TEXT);
  if (!match) return null;
  const email = match[0].toLowerCase().replace(/\.+$/, "");
  return email.length <= 254 ? email : null;
}

/** A plausible name: letters, 2 to 80 characters, not an e-mail, not a number. */
export function parseName(text: string): string | null {
  const name = text
    .replace(/^(meu nome é|meu nome e|me chamo|pode me chamar de|pode chamar de|me chama de|me chamam de|sou o|sou a|sou)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!]+$/, "");
  if (name.length < 2 || name.length > 80) return null;
  if (name.includes("@")) return null;
  const letters = name.match(/\p{L}/gu)?.length ?? 0;
  const digits = name.match(/\d/g)?.length ?? 0;
  if (letters < 2 || digits > 0) return null;
  // "ana silva" or "ANA SILVA" is stored as "Ana Silva"; mixed case is kept.
  if (name === name.toLowerCase() || name === name.toUpperCase()) {
    return name
      .toLowerCase()
      .replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase())
      .replace(/ (Da|De|Do|Das|Dos|E)(?= )/g, (w) => w.toLowerCase());
  }
  return name;
}

export const SKIP_WORDS = ["pular", "pula", "nao", "não", "prefiro nao", "prefiro não", "skip"];

/** Brazilian area codes (DDD) in use. */
const BR_DDDS = new Set(
  "11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 51 53 54 55 61 62 63 64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 91 92 93 94 95 96 97 98 99".split(" ")
);

/** A Brazilian mobile without country code: valid DDD, then 9, then 8 digits. */
function isBrazilianMobile(d: string): boolean {
  return d.length === 11 && BR_DDDS.has(d.slice(0, 2)) && d[2] === "9";
}

/** A Brazilian landline without country code: valid DDD, then 2 to 5, then 7 digits. */
function isBrazilianLandline(d: string): boolean {
  return d.length === 10 && BR_DDDS.has(d.slice(0, 2)) && /[2-5]/.test(d[2]);
}

/** A US/Canada number without the 1: area code and exchange both start 2 to 9. */
function isNorthAmerican(d: string): boolean {
  return d.length === 10 && /[2-9]/.test(d[0]) && /[2-9]/.test(d[3]);
}

export type PhoneReading =
  | { kind: "ok"; phone: string }
  | { kind: "skip" }
  | { kind: "ambiguous"; digits: string }
  | { kind: "invalid" };

/**
 * Read a WhatsApp number. The DM is plain text, so there is no country picker:
 * the country comes from the shape of the number. Brazil and the US cover
 * almost every reader, and their formats rarely collide:
 *
 * - with "+": kept as typed (any country), 8 to 15 digits;
 * - 55 plus 10 or 11 digits: Brazil;
 * - 11 digits, valid DDD, then 9: Brazilian mobile;
 * - 1 plus a valid US number, or a valid US number alone: US;
 * - 10 digits that fit both a Brazilian landline and a US number (a Rio
 *   number and a New York one can look the same): ambiguous, and the
 *   conversation asks which country;
 * - anything else without "+": invalid, and the retry asks for the "+".
 */
export function readPhone(text: string): PhoneReading {
  const trimmed = text.trim().toLowerCase();
  if (SKIP_WORDS.includes(trimmed.normalize("NFC"))) return { kind: "skip" };
  // Too many letters around the digits: not a phone.
  if ((text.match(/\p{L}/gu)?.length ?? 0) > 6) return { kind: "invalid" };
  const digits = text.replace(/\D/g, "");

  if (/^\s*\+/.test(text)) {
    return digits.length >= 8 && digits.length <= 15 ? { kind: "ok", phone: `+${digits}` } : { kind: "invalid" };
  }
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith("55")) {
    const local = digits.slice(2);
    if (isBrazilianMobile(local) || isBrazilianLandline(local)) return { kind: "ok", phone: `+${digits}` };
  }
  if (isBrazilianMobile(digits)) return { kind: "ok", phone: `+55${digits}` };
  if (digits.length === 11 && digits.startsWith("1") && isNorthAmerican(digits.slice(1))) {
    return { kind: "ok", phone: `+${digits}` };
  }
  if (digits.length === 10) {
    const br = isBrazilianLandline(digits);
    const us = isNorthAmerican(digits);
    if (br && us) return { kind: "ambiguous", digits };
    if (us) return { kind: "ok", phone: `+1${digits}` };
    if (br) return { kind: "ok", phone: `+55${digits}` };
  }
  return { kind: "invalid" };
}

/** The answer to "Brasil ou EUA?", or null when it names neither. */
export function readCountry(text: string): "BR" | "US" | null {
  const t = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (/\u{1F1E7}\u{1F1F7}/u.test(text) || /\b(brasil|brazil|br|bra|brasileiro)\b/.test(t)) return "BR";
  if (/\u{1F1FA}\u{1F1F8}/u.test(text) || /\b(eua|usa|us|estados unidos|united states|america|americano)\b/.test(t)) return "US";
  return null;
}

export const COUNTRY_QUESTION = "Esse número é do Brasil ou dos EUA?";

/**
 * Phone as one value, for callers that do not handle the country question:
 * the normalized number, `null` for skip, `undefined` for garbage or ambiguous.
 */
export function parsePhone(text: string): string | null | undefined {
  const r = readPhone(text);
  if (r.kind === "ok") return r.phone;
  if (r.kind === "skip") return null;
  return undefined;
}

export type CaptureState = {
  step: LeadStep;
  invalidAttempts: number;
  email: string | null;
  name: string | null;
  phone: string | null;
};

export type CaptureOutcome = {
  /** What to persist on the conversation. */
  update: Partial<CaptureState>;
  /** Text to send back, or `null` when the conversation just finished (the caller sends the reveal). */
  reply: string | null;
  /** True when the lead is complete and should go to Listmonk. */
  completed: boolean;
};

/** One answer moves the conversation one step forward, or asks again. */
export function advance(state: CaptureState, text: string, prompts: LeadPrompts): CaptureOutcome {
  const retry = (step: "EMAIL" | "NAME" | "PHONE" | "PHONE_COUNTRY"): CaptureOutcome => {
    const attempts = state.invalidAttempts + 1;
    if (attempts >= MAX_INVALID_ATTEMPTS) {
      // Name and e-mail are already in: finish without the phone.
      if (step === "PHONE") {
        return { update: { phone: null, step: "DONE", invalidAttempts: 0 }, reply: null, completed: true };
      }
      // No answer on the country: keep the digits as typed rather than lose them.
      if (step === "PHONE_COUNTRY") {
        return { update: { step: "DONE", invalidAttempts: 0 }, reply: null, completed: true };
      }
      return { update: { step: "ABANDONED", invalidAttempts: attempts }, reply: GIVE_UP_MESSAGE, completed: false };
    }
    return { update: { invalidAttempts: attempts }, reply: RETRY_MESSAGES[step], completed: false };
  };

  switch (state.step) {
    case "NAME": {
      const name = parseName(text);
      if (!name) return retry("NAME");
      return { update: { name, step: "EMAIL", invalidAttempts: 0 }, reply: prompts.email, completed: false };
    }
    case "EMAIL": {
      const email = parseEmail(text);
      if (!email) return retry("EMAIL");
      return { update: { email, step: "PHONE", invalidAttempts: 0 }, reply: prompts.phone, completed: false };
    }
    case "PHONE": {
      const reading = readPhone(text);
      if (reading.kind === "invalid") return retry("PHONE");
      if (reading.kind === "ambiguous") {
        // The digits wait in `phone` until the person says the country.
        return { update: { phone: reading.digits, step: "PHONE_COUNTRY", invalidAttempts: 0 }, reply: COUNTRY_QUESTION, completed: false };
      }
      const phone = reading.kind === "ok" ? reading.phone : null;
      return { update: { phone, step: "DONE", invalidAttempts: 0 }, reply: null, completed: true };
    }
    case "PHONE_COUNTRY": {
      const country = readCountry(text);
      if (!country) return retry("PHONE_COUNTRY");
      const digits = (state.phone ?? "").replace(/\D/g, "");
      const phone = `${country === "BR" ? "+55" : "+1"}${digits}`;
      return { update: { phone, step: "DONE", invalidAttempts: 0 }, reply: null, completed: true };
    }
    default:
      return { update: {}, reply: null, completed: false };
  }
}

/** Whether a stored conversation is still waiting for an answer. */
export function isOpen(capture: { step: string; updatedAt: Date }, now = new Date()): boolean {
  return (
    (OPEN_STEPS as readonly string[]).includes(capture.step) &&
    now.getTime() - capture.updatedAt.getTime() < CAPTURE_TTL_MS
  );
}
