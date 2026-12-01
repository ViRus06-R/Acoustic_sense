import { connection } from "next/server";
import { notFound } from "next/navigation";
import { getSetting } from "@/lib/server/settings";
import { SignupForm } from "@/components/app/signup-form";

// Server component: when Settings > Security > Self-registration is Off, this page is a 404.
export default async function SignupPage() {
  await connection();
  if ((await getSetting("security")).selfRegistration === "off") notFound();
  return <SignupForm />;
}
