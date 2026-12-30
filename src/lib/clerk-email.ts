import { clerkClient } from "@clerk/nextjs/server";

/** The signed-in user's primary email, resolved server-side from Clerk. */
export async function primaryEmailOf(userId: string): Promise<string | null> {
  const client = await clerkClient();
  const user = await client.users.getUser(userId);
  const primary = user.emailAddresses.find((address) => address.id === user.primaryEmailAddressId);
  return primary?.emailAddress ?? user.emailAddresses[0]?.emailAddress ?? null;
}
