"use server";

import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db/client";
import { ensureWorkspaceForUser } from "@/lib/workspace";
import { checkAdminCredentials, SESSION_MAX_AGE_SECONDS, sessionCookieName } from "@/lib/admin-login";

/** Only same-site paths: an absolute callbackUrl would turn the login into an open redirect. */
function safeRedirect(target: string): string {
  return target.startsWith("/") && !target.startsWith("//") ? target : "/dashboard";
}

/**
 * Checks the password and creates the same database session the magic link
 * creates, so every `auth()` call in the app keeps working unchanged.
 */
export async function signInWithPassword(formData: FormData): Promise<void> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const callbackUrl = safeRedirect(String(formData.get("callbackUrl") ?? "/dashboard"));

  if (!checkAdminCredentials(email, password)) {
    // Slows down guessing; the page shows a generic message.
    await new Promise((r) => setTimeout(r, 800));
    redirect(`/login?error=credentials&callbackUrl=${encodeURIComponent(callbackUrl)}`);
  }

  // The same user the magic link used, so the workspace and the connected accounts carry over.
  let user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    user = await prisma.user.create({ data: { email, emailVerified: new Date() } });
    await ensureWorkspaceForUser(user.id, user.email);
  }

  const sessionToken = randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000);
  await prisma.session.create({ data: { sessionToken, userId: user.id, expires } });

  const proto = (await headers()).get("x-forwarded-proto");
  const secure = proto ? proto.split(",")[0].trim() === "https" : (process.env.NEXTAUTH_URL ?? "").startsWith("https://");
  (await cookies()).set(sessionCookieName(secure), sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    expires,
  });
  redirect(callbackUrl);
}
