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

export type LeadStep = "EMAIL" | "NAME" | "PHONE" | "DONE" | "ABANDONED";

export const OPEN_STEPS: readonly LeadStep[] = ["NAME", "EMAIL", "PHONE"];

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

export const RETRY_MESSAGES: Record<"EMAIL" | "NAME" | "PHONE", string> = {
  EMAIL: "Esse e-mail não parece certo. Pode mandar de novo? Exemplo: nome@gmail.com",
  NAME: "Me diz só o seu nome, por favor.",
  PHONE: "Não consegui ler esse número. Manda com DDD, só os números. Exemplo: 11 98765-4321",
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

/**
 * Phone, normalized when the format is unambiguous. With "+" it is kept as
 * typed. Without it: 12 or 13 digits starting with 55 are Brazil with the
 * country code, and 11 digits with a 9 after the area code are a Brazilian
 * mobile. Anything else from 10 to 15 digits is stored as digits, because a
 * 10-digit number is Brazilian landline or American, and guessing would be
 * wrong half the time. Returns `null` for "skip" and `undefined` for garbage.
 */
export function parsePhone(text: string): string | null | undefined {
  const trimmed = text.trim().toLowerCase();
  if (SKIP_WORDS.includes(trimmed.normalize("NFC"))) return null;
  const hasPlus = /^\s*\+/.test(text);
  const digits = text.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) return undefined;
  // Too few digits in the message relative to its letters: not a phone.
  if ((text.match(/\p{L}/gu)?.length ?? 0) > 6) return undefined;
  if (hasPlus) return `+${digits}`;
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith("55")) return `+${digits}`;
  if (digits.length === 11 && digits[2] === "9" && !digits.startsWith("0")) return `+55${digits}`;
  return digits;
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
  const retry = (step: "EMAIL" | "NAME" | "PHONE"): CaptureOutcome => {
    const attempts = state.invalidAttempts + 1;
    if (attempts >= MAX_INVALID_ATTEMPTS) {
      // Name and e-mail are already in: finish without the phone.
      if (step === "PHONE") {
        return { update: { phone: null, step: "DONE", invalidAttempts: 0 }, reply: null, completed: true };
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
      const phone = parsePhone(text);
      if (phone === undefined) return retry("PHONE");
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
