import { prisma } from "@/lib/db/client";
import { sendDirectMessage } from "@/lib/meta/client";
import { advance, FIRST_STEP, isOpen, OPEN_STEPS, promptsFor, type CaptureState, type LeadStep } from "./flow";
import { subscribeLead } from "./listmonk";
import { applyFirstName, firstNameOf } from "@/lib/tracking/message";

/**
 * Lead capture inside the DM: the part that touches the database, Instagram
 * and Listmonk. The worker calls `startLeadCapture` where it would have sent
 * the link, and `continueLeadCapture` for every inbound DM before the keyword
 * triggers run.
 */

export type CaptureAutomation = {
  id: string;
  name: string;
  workspaceId: string;
  instagramAccountId: string;
  leadCaptureEmailPrompt: string | null;
  leadCaptureNamePrompt: string | null;
  leadCapturePhonePrompt: string | null;
  leadCaptureListIds: number[];
  instagramAccount: { instagramId: string };
};

/**
 * Open (or reopen) the conversation and ask for the name. Returns
 * "already_done" when this person already finished it for this campaign: the
 * caller then delivers the usual message, without asking everything again.
 */
export async function startLeadCapture(
  accessToken: string,
  automation: CaptureAutomation,
  igUserId: string,
  firstName: string | null = null
): Promise<"started" | "already_done"> {
  const existing = await prisma.leadCapture.findUnique({
    where: { automationId_igUserId: { automationId: automation.id, igUserId } },
    select: { step: true },
  });
  if (existing?.step === "DONE") return "already_done";

  await prisma.leadCapture.upsert({
    where: { automationId_igUserId: { automationId: automation.id, igUserId } },
    create: {
      workspaceId: automation.workspaceId,
      automationId: automation.id,
      instagramAccountId: automation.instagramAccountId,
      igUserId,
      step: FIRST_STEP,
    },
    update: { step: FIRST_STEP, invalidAttempts: 0, lastMessageId: null },
  });

  await sendDirectMessage(
    accessToken,
    automation.instagramAccount.instagramId,
    igUserId,
    applyFirstName(promptsFor(automation).name, firstName)
  );
  return "started";
}

/** The conversation waiting for this person's answer on this account, if any. */
export async function findOpenCapture(instagramId: string, igUserId: string) {
  const capture = await prisma.leadCapture.findFirst({
    where: {
      igUserId,
      step: { in: [...OPEN_STEPS] },
      automation: { isActive: true, leadCaptureEnabled: true, instagramAccount: { instagramId } },
    },
    orderBy: { updatedAt: "desc" },
  });
  if (!capture || !isOpen(capture)) return null;
  return capture;
}

export type ContinueResult =
  | { status: "duplicate" }
  | { status: "asked" }
  | { status: "abandoned" }
  | { status: "completed"; listmonk: "synced" | "skipped" | "failed" };

/**
 * Handle one answer. When the lead completes, subscribe it to Listmonk and
 * return "completed": the caller sends the campaign message (`dmMessage`, with
 * its link buttons) as the closing reply. A Listmonk failure does not stop the
 * conversation: the lead is stored with the reason and an operational warning.
 */
export async function continueLeadCapture(
  accessToken: string,
  capture: { id: string; step: string; invalidAttempts: number; email: string | null; name: string | null; phone: string | null; lastMessageId: string | null; igUserId: string; workspaceId: string },
  automation: CaptureAutomation,
  messageId: string,
  text: string
): Promise<ContinueResult> {
  if (capture.lastMessageId === messageId) return { status: "duplicate" };

  const state: CaptureState = {
    step: capture.step as LeadStep,
    invalidAttempts: capture.invalidAttempts,
    email: capture.email,
    name: capture.name,
    phone: capture.phone,
  };
  const outcome = advance(state, text, promptsFor(automation));

  // Reply first, then store: if the send fails the job is retried and the
  // answer is handled again from the same step, instead of being swallowed.
  // The name typed in this conversation fills {first_name} from the next prompt on.
  if (outcome.reply) {
    await sendDirectMessage(accessToken, automation.instagramAccount.instagramId, capture.igUserId, applyFirstName(outcome.reply, firstNameOf(outcome.update.name ?? state.name)));
  }
  await prisma.leadCapture.update({
    where: { id: capture.id },
    data: {
      ...outcome.update,
      lastMessageId: messageId,
      ...(outcome.completed ? { completedAt: new Date() } : {}),
    },
  });
  if (outcome.update.step === "ABANDONED") return { status: "abandoned" };
  if (!outcome.completed) return { status: "asked" };

  const lead = { ...state, ...outcome.update };
  let listmonk: "synced" | "skipped" | "failed";
  try {
    const result = await subscribeLead(
      {
        email: lead.email ?? "",
        name: lead.name,
        phone: lead.phone,
        igUserId: capture.igUserId,
        automationName: automation.name,
      },
      automation.leadCaptureListIds
    );
    listmonk = result.ok ? "synced" : result.skipped ? "skipped" : "failed";
    await prisma.leadCapture.update({
      where: { id: capture.id },
      data: {
        listmonkStatus: listmonk,
        listmonkError: result.ok ? null : result.reason,
        listmonkId: result.ok ? result.id : null,
      },
    });
    if (!result.ok) {
      await recordListmonkProblem(capture.workspaceId, capture.id, result.reason);
    }
  } catch (error) {
    listmonk = "failed";
    const reason = error instanceof Error ? error.message : String(error);
    await prisma.leadCapture.update({
      where: { id: capture.id },
      data: { listmonkStatus: "failed", listmonkError: reason.slice(0, 500) },
    });
    await recordListmonkProblem(capture.workspaceId, capture.id, reason);
  }
  return { status: "completed", listmonk };
}

async function recordListmonkProblem(workspaceId: string, captureId: string, reason: string) {
  await prisma.operationalEvent
    .create({
      data: {
        workspaceId,
        source: "SYSTEM",
        level: "WARNING",
        message: "Lead captured in DM was not subscribed to Listmonk",
        payload: { leadCaptureId: captureId, reason: reason.slice(0, 500) },
      },
    })
    .catch(() => undefined);
}
